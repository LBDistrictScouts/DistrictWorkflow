# DistrictWorkflow Kubernetes and Infrastructure Deployment

*   **Author:** Jacob Tyler
*   **Status:** Draft
*   **Date:** 2026-11-18

--------------------------------------------------------------------------------

## Overview

DistrictWorkflow runs district processes such as Training Fund applications,
activity notifications and awards. It has a Next.js web app and a Temporal
worker, and it stores its records in PostgreSQL. Today it runs only on a
developer machine.

This design deploys it to the existing k3s cluster through Argo CD, as two
separate stacks:

1.  **Temporal stack:** a self-hosted Temporal server for each environment,
    defined in the Homelab repository and reachable only by that environment's
    workloads.
2.  **App stack:** the web app, the Temporal worker and one-off jobs, defined in
    this repository.

Public users reach the app through AWS CloudFront, which connects to the cluster
through a private Cloudflare Tunnel. DistrictWorkflow is the first application
on this cluster with public access.

## The Problem

District volunteers cannot use DistrictWorkflow until it runs somewhere other
than a developer machine. Approvers and applicants need to open emailed links
from home or on a phone, and long-running approvals must survive restarts.

The repository has no deployable form today:

*   There are no container images, Kubernetes manifests or release pipeline.
*   Temporal runs as a local development server that stores its data in SQLite.
*   The worker has no AWS identity for reading queues or sending email.
*   The Training Fund queue exists only as an unmanaged CloudFormation template.

The sibling applications (DistrictBadges, District Team and District CMS) give a
starting pattern, but it cannot be copied as it stands:

| Sibling pattern | Why it does not fit this app |
| --- | --- |
| Web traffic arrives on a private MetalLB address | Public DNS for the siblings returns private addresses, so there is no public route to reuse. |
| Images track the `latest` tag | A restarted pod could run new code before migrations finish, and new worker code can break running workflows when Temporal replays them. |
| One Secret for each application | The web app would receive database administration rights and email credentials that it does not need. |
| No application-level recovery plan | The app ledger and Temporal history must agree after a restore. If they do not, Training Fund decisions can fail. |

Intake also has a failure that the current code hides. The activity notification
intake catches every error and keeps looping, so bad AWS credentials leave the
workflow showing as running while it processes nothing. Queued submissions can
then expire without anyone being told.

## Goals

*   **Repeatable install:** an empty test or production environment reaches a
    healthy state from Git in a defined order, once its secrets exist in
    1Password.
*   **Single public entry point:** CloudFront is the only route to the web app.
    A direct request to the tunnel's origin hostname is refused, and the app has
    no address on the home network.
*   **Isolated environments:** each environment's Temporal accepts traffic only
    from that environment's workloads.
*   **Safe releases:** a release is one reviewed Git change to the pinned web and
    worker image digests. Database migrations finish before new code starts.
*   **Protected intake:** when the ledger is down, messages stay in SQS with no
    added receives, and intake resumes without manual action when the ledger
    returns. A malformed message does not stop valid messages.
*   **Visible failures:** a stalled intake or an unreachable app raises an alert
    from outside the cluster.
*   **Tested recovery:** the app and Temporal databases are backed up every hour,
    so at most about one hour of data is lost. A rehearsed restore finishes
    within one working day.
*   **Protected personal data:** Temporal database backups are encrypted, and
    Temporal history has a fixed retention period longer than 14 days.
*   **Safe test environment:** the test environment cannot send email to real
    people unless they are on an allow list.

## Non-Goals

*   Multi-node PostgreSQL replication at launch.
*   Temporal Cloud, ECS Fargate or any other non-Kubernetes host.
*   A separate Deployment for the Training Fund SQS consumer.
*   Public access to the Temporal UI or API.
*   A deployed dev environment.
*   A cluster-wide metrics and alerting platform.
*   A generic intake framework for the two queues.
*   Automated image promotion to production at launch.
*   Automated reconcile or repair tooling after a restore. Affected cases are
    fixed or re-entered by hand.
*   Importing existing production data or Temporal history. Go-live is a fresh
    start.
*   Keeping the app available during a failure of the home connection or the
    cluster.
*   Load testing to a target at launch. Memory use is measured during the test
    environment checks.

## Open Questions

*   **Temporal memory use:** what do two Temporal installations use on this
    cluster? The capacity budget below is an estimate until a test install is
    measured.
*   **Temporal chart support:** does Temporal Helm chart 1.8.0 run on k3s
    v1.30.3? A test install must prove it.
*   **NetworkPolicy enforcement:** does this cluster enforce NetworkPolicy? A
    denial test must prove it before go-live.
*   **CloudFront timeout:** is a 60-second origin response timeout long enough
    for Training Fund approvals? Testing through the full route must confirm it.
*   **Argo CD ordering:** do hook Jobs and sync waves run in the planned order on
    an empty namespace? A first sync in test must prove it.
*   **Strict service token mode:** can Terraform set this Cloudflare organisation
    setting? If it cannot, it becomes a documented manual step.

## Critical User Journeys (CUJs)

### CUJ 1: Approver acts on an emailed task

*   **Given**: An approver is away from the home network and has an emailed task
    link. They belong to the Cognito group for that environment.
*   **When**: They open the link, sign in and approve the task.
*   **Then**: The request reaches the app through CloudFront and the tunnel. The
    decision is saved in the ledger and the workflow moves to its next step.

### CUJ 2: Someone tries to bypass CloudFront

*   **Given**: A person knows the tunnel's origin hostname but does not have the
    service token.
*   **When**: They send a request directly to that hostname.
*   **Then**: Cloudflare Access refuses the request, and it never reaches the
    cluster.

### CUJ 3: Submission arrives during a ledger outage

*   **Given**: The ledger database is down and the intake workflow is running.
*   **When**: A new application arrives on the SQS queue.
*   **Then**: Intake stops receiving messages and the application waits in SQS.
    When the ledger returns, intake resumes without manual action and processes
    the application once.

### CUJ 4: Intake stalls because of a credential failure

*   **Given**: The worker's AWS credentials have stopped working.
*   **When**: Intake can no longer read its queue.
*   **Then**: The failure shows on the pending Temporal activity, and a CloudWatch
    alarm notifies the digital team.

### CUJ 5: Operator releases a new version

*   **Given**: A new image has been built and tested in the test environment.
*   **When**: The operator merges a reviewed change to the production image digests.
*   **Then**: Argo CD runs the database migration first, then rolls out the web app
    and worker. If the migration fails, the running version stays in place.

### CUJ 6: Operator recovers from a database node failure

*   **Given**: The database node has failed and the volumes are unavailable.
*   **When**: The operator follows the restore runbook.
*   **Then**: Web, worker and intake stay stopped while both databases are restored
    to another database node and compared. The operator fixes or re-enters affected
    cases by hand, then resumes intake. The service returns within one working day.

--------------------------------------------------------------------------------

## Technical Plan (Architecture)

### System overview

```text
                     PUBLIC INTERNET
 Browser
    |  HTTPS: workflow.lbdscouts.org.uk
    v
 AWS CloudFront  ---- adds the Cloudflare service token to each origin request
    |  HTTPS: workflow-origin.lbd.org.uk
    v
 Cloudflare Access  -- refuses any request without the service token
    |
 Cloudflare Tunnel  -- outbound connection from the cluster, no inbound port
    |
====|=============== k3s CLUSTER ==========================================
    v
 cloudflared (2 pods)
    |  HTTP, allowed by NetworkPolicy
    v
 Next.js web  --------------------> App Postgres (ledger)
    |                                    ^
    |  Temporal client                   |
    v                                    |
 Temporal frontend <--- polls --- Temporal worker
    |                                    |
    v                                    |  outbound to AWS and District Team
 Temporal Postgres                       v
                               SQS queues, SES email, District Team API

 Databasus --- hourly backups ---> replicated TrueNAS dataset (second building)
```

### Environments

| Setting | Test | Production |
| --- | --- | --- |
| App Kubernetes namespace | `district-workflow-test` | `district-workflow-prod` |
| Temporal Kubernetes namespace | `temporal-test` | `temporal-prod` |
| Temporal namespace for workflows | `district-workflow` | `district-workflow` |
| Temporal retention | 30 days | 30 days |
| Public hostname | `test-workflow.lbdscouts.org.uk` | `workflow.lbdscouts.org.uk` |
| Tunnel origin hostname | `test-workflow-origin.lbd.org.uk` | `workflow-origin.lbd.org.uk` |
| Database node | `node4` | `node3` |
| Web replicas | 1 | 2 |
| Email | Allow list only | All recipients |

Both environments deploy from the `main` branch. Each overlay pins its own image
digests, so a change reaches an environment only when its overlay changes.

### Temporal stack

The Temporal stack lives in `Homelab/K8S/Temporal` and has one Argo CD
Application per environment under the `infrastructure` project. Each Application
combines two sources, as Databasus does:

1.  **Temporal Helm chart 1.8.0**, which runs Temporal server 1.32.2. The server
    image is published for arm64.
2.  **A Kustomize bundle** with the Temporal Postgres server, its 1Password item
    and the NetworkPolicies.

Chart settings:

*   One replica each of the frontend, history, matching and worker services.
*   128 history shards. This value cannot change after the first install, and it
    is sized for a low-volume service.
*   PostgreSQL storage for the workflow and visibility databases, with the chart
    creating the databases and managing their schemas.
*   The `district-workflow` namespace is created by the chart with 30-day
    retention. This is longer than the 14 days a message can stay in a dead-letter
    queue.
*   The web UI is internal. Operators reach it with `kubectl port-forward`.

NetworkPolicies deny all ingress to the Temporal namespace by default, then allow
only:

*   traffic between Temporal's own pods
*   port 7233 on the frontend from the matching `district-workflow-<env>` namespace
*   port 5432 on Temporal Postgres from Temporal pods and from Databasus

### App stack

The app stack lives in `K8S/` in this repository, with a Kustomize base and
`test` and `prod` overlays. Two Argo CD Applications sit under the `lbd-apps`
project.

| Workload | Kind | Purpose |
| --- | --- | --- |
| `web` | Deployment and `ClusterIP` Service | Next.js pages and APIs |
| `worker` | Deployment, 1 replica | Temporal workflows, activities and both intake loops |
| `cloudflared` | Deployment, 2 replicas | Connects the private tunnel to `web` |
| `postgres` | StatefulSet, 1 replica | Application ledger |
| `db-roles` | Argo hook Job | Creates or updates database roles and grants |
| `migrate` | Argo hook Job | Applies committed database migrations |
| `bootstrap` | Argo PostSync Job | Applies schedules and ensures both intakes are running |

CI builds two arm64 images from one commit with one shared tag:
`districtworkflow-web` and `districtworkflow-worker`. The worker image uses a
Debian base because the Temporal TypeScript SDK does not support Alpine. It also
runs the three Jobs.

**Sync order.** Argo CD applies each step only after the previous step is healthy:

| Wave | Resources | Reason |
| --- | --- | --- |
| -3 | ServiceAccounts, 1Password items, ConfigMaps, NetworkPolicies | Everything later depends on them |
| -2 | Postgres PersistentVolumeClaim, StatefulSet and Service | The database must exist before roles |
| -1 | `db-roles` Job | Roles must exist before migrations |
| 0 | `migrate` Job | The schema must be ready before new code |
| 1 | `web` and `worker` | New code starts on the migrated schema |
| 2 | `cloudflared` | Public traffic arrives only after web is ready |
| PostSync | `bootstrap` Job | A running worker is required |

If `db-roles` or `migrate` fails, the sync stops and the running version stays in
place.

**Database roles.** The `db-roles` Job connects with the Postgres admin credentials
and is safe to run repeatedly. It maintains two roles:

| Role | Used by | Rights |
| --- | --- | --- |
| `district_migrate` | `migrate` Job | Owns the schema and runs DDL |
| `district_app` | `web`, `worker`, `bootstrap` | Reads and writes data, with no DDL. Audit tables allow only read and insert. |

Default privileges give `district_app` read, insert and update access to tables
that migrations create. The tables do not exist when `db-roles` first runs, so the
`migrate` Job reapplies the table-specific rules after each migration. A new audit
table needs a matching change to the role definitions.

**Backup access.** Databasus connects with the Postgres admin credentials and creates
its own read-only user. Tables added later by `district_migrate` must remain readable
by that user, so the test environment proves that a backup succeeds after a migration
adds a table.

**Volume protection.** The Postgres claims are declared in Git with Argo CD's
`Delete=false,Prune=false` annotation, following Databasus. The storage class
deletes a volume when its claim is deleted, so deleting an app namespace is never
a rollback step.

**Secrets.** Each consumer gets only what it needs:

| 1Password item | Consumer | Contents |
| --- | --- | --- |
| `DistrictWorkflow <Env> Web` | `web` | Runtime database URL, Cognito secret, SQS send key, signing and encryption keys |
| `DistrictWorkflow <Env> Worker` | `worker`, `bootstrap` | Runtime database URL, AWS keys, District Team credentials, signing and encryption keys, Training Fund routing file |
| `DistrictWorkflow <Env> Migrate` | `migrate` | Migration database URL |
| `DistrictWorkflow <Env> Postgres` | `postgres`, `db-roles` | Admin credentials and the two role passwords |
| `DistrictWorkflow <Env> Tunnel` | `cloudflared` | Tunnel token |
| `ArgoCD - LBD Repo Creds` | All pods | Existing GHCR pull credentials |

The Training Fund routing file names real people, so it is stored in 1Password and
mounted into the worker as a file. It is not kept in Git.

**Health checks.**

*   `web` serves live and ready routes that are excluded from the sign-in proxy
    and return only a status.
*   `worker` updates a heartbeat file while it runs, and a liveness probe checks
    its age, as the Badges workers do.

### Intake design

Both queues use the same loop inside the Temporal worker. Temporal's activity
retries act as the circuit breaker, so no breaker library or stored breaker state
is added.

```text
 start
   |
   v
 paused? ---- yes ---> wait for the resume signal
   | no
   v
 check ledger health  <----------------------------+
   |  retries with backoff while the ledger is down |
   v                                                |
 receive one SQS message                            |
   |  no message: loop                              |
   v                                                |
 record or check for a duplicate --- fails ---------+
   |
   v
 start the case workflow
   |
   v
 acknowledge the SQS message
   |
   v
 after 100 polls: continue as new, keeping the paused state
```

| Breaker state | Behaviour |
| --- | --- |
| Closed | The health check passes and messages flow. |
| Open | The health check is retrying and no messages are received. |
| Half-open | The next retry tests the ledger. Success resumes intake. |

Rules for each step:

*   **Health check:** runs a short ledger query and retries without limit, waiting
    up to one minute between attempts.
*   **Receive:** retries SQS and credential failures with backoff, so the error
    shows on the pending activity instead of being hidden.
*   **Record:** has a retry limit that fits inside the 120-second SQS visibility
    timeout. On failure, the loop returns to the health check.
*   **Malformed messages:** are logged without their contents and left on the queue.
    They reach the dead-letter queue after five receives and do not stop intake.
*   **Pause:** a signal holds the loop before it takes a message. Production starts
    paused at first go-live, and the restore runbook uses the same control.

The Training Fund consumer process is removed. Its parse, duplicate check, start
and acknowledge steps become separate activities. The routing file is read in an
activity for each message, and each application workflow keeps the `persistState`
behaviour.

**Activity approvals.** After the web app saves an approval, it sends the
`activityApprovalChanged` signal to the case workflow. The workflow also rechecks the
ledger every 5 minutes, in place of the current 30-second poll. If the signal fails,
the approval stays saved and the next recheck picks it up.

### Public route

| Layer | Configuration |
| --- | --- |
| Route 53 | An alias record for each public hostname points to its CloudFront distribution. |
| CloudFront | One distribution per environment with an ACM certificate. Caching is off for app routes and on for `/_next/static/*`. Viewer headers, cookies and query strings are forwarded except `Host`. The origin response timeout is 60 seconds. Standard access logs stay off, because email status links carry a token in the query string. |
| Cloudflare Access | A self-hosted application covers each origin hostname, with a Service Auth policy and strict service token mode. |
| Cloudflare Tunnel | One tunnel per environment. The only route is the origin hostname, and every other hostname returns 404. |
| `cloudflared` | Requires a valid Access token and sets `httpHostHeader` to the public hostname, so Next.js sees the public address. |
| NetworkPolicy | Only `cloudflared` pods in the same namespace can reach `web`. |

The service token lasts one year and is rotated by a documented procedure before
it expires.

### AWS resources

All AWS resources are in `eu-west-1`.

| Resource | Design |
| --- | --- |
| Training Fund queue | Created per environment with `modules/sqs-queue`: 120-second visibility, 4-day retention, five receives before the dead-letter queue. |
| Web IAM user | Can send to the Training Fund queue. |
| Worker IAM user | Can receive and delete on both intake queues, and send email only from that environment's address. |
| Access keys | Stored in 1Password, one set per user and environment, with a rotation procedure. |

**Alarms.** CloudWatch runs outside the cluster and notifies the existing
`digital-team-notifications` topic, which emails the digital team mailbox. The digital
team owns the response to these alarms.

| Alarm | Fires when |
| --- | --- |
| Intake backlog | The oldest message on an intake queue is older than 30 minutes |
| Intake not polling | A queue records no empty receives for 30 minutes |
| Dead-letter messages | Any message is visible on a dead-letter queue |
| App unreachable | CloudFront 5xx errors exceed 10% for 10 minutes |
| Email feedback | Any bounce or complaint is waiting on the shared SES feedback queue |

The SES feedback queue is shared with other district senders, so this alarm can fire
for another application. Bad addresses are not suppressed automatically.

### Backup and restore

Databasus backs up the ledger and both Temporal databases every hour at the same
minute, avoiding the 03:00 member sync. The jobs run separately, so the backups can
differ by a few minutes. The restore process must allow for that gap.

The ledger is the authority for business state. The restore runbook is:

1.  Pause intake if Temporal is reachable, and scale `web` and `worker` to zero.
2.  Restore the ledger and Temporal databases from the same backup hour.
3.  If a node failed, point the overlay at the other database node.
4.  Run a read-only comparison report in the worker image. It lists open ledger
    cases with no workflow, and running workflows with no ledger case.
5.  Fix or re-enter each listed case by hand.
6.  Start `worker` and `web`, then resume intake.

Encryption and signing keys come from 1Password during a restore. The runbook records
this, and the rehearsal does not test the keys separately.

One pending application with no workflow must not break an approver's action list,
so the Training Fund gateway will skip that item and log it.

### Releases and rollback

1.  CI builds both images, runs tests and replays captured workflow histories.
2.  One reviewed change updates the web and worker digests in the test overlay. Both
    digests must come from the same CI build.
3.  After testing, one reviewed change copies both digests to the production overlay.
4.  Argo CD runs the ordered sync.

Rollback reverts the digest change. Migrations only move forward, so each schema
change must keep working with the previous application version.

### Temporal contract

| Item | Value |
| --- | --- |
| Address | `temporal-frontend.temporal-<env>.svc.cluster.local:7233` |
| Workflow namespace | `district-workflow` |
| Task queue | `district-workflow` |
| Server and SDK | Server 1.32.2, TypeScript SDK 1.24 |
| Owner | Homelab owns the server, and this repository owns workflows and schedules |

### Capacity budget

These figures are estimates and must be replaced with measured values from test.

| Component | Memory request | Memory limit |
| --- | --- | --- |
| Web, per replica | 256 MiB | 512 MiB |
| Worker | 256 MiB | 1 GiB |
| `cloudflared`, both replicas | 128 MiB | 256 MiB |
| App Postgres | 256 MiB | 1 GiB |
| Temporal frontend, matching and worker, each | 128 MiB | 512 MiB |
| Temporal history | 256 MiB | 1 GiB |
| Temporal web UI | 64 MiB | 128 MiB |
| Temporal Postgres | 256 MiB | 1 GiB |
| **Both environments, total** | **About 4 GiB** | **About 13 GiB** |

The cluster has about 38 GiB free.

### Ownership

| Repository or system | Owns |
| --- | --- |
| `DistrictWorkflow` | Application code, images, CI and the app stack manifests |
| `Homelab` | Argo CD projects and Applications, the Temporal stack and Databasus |
| `DistrictInfrastructure` | CloudFront, Route 53, Cloudflare Tunnels and Access, SQS, IAM and alarms |
| 1Password | All runtime secrets |

**Merge order:**

1.  `DistrictInfrastructure`
2.  Homelab: Argo CD projects and test Temporal
3.  `DistrictWorkflow`
4.  Homelab: the test app Application
5.  Homelab: production Temporal, after all test checks pass
6.  Homelab: the production app Application

--------------------------------------------------------------------------------

## Alternatives Considered

### Alternative A: ECS Fargate or another non-Kubernetes host

*   **Pros**: AWS would run the hosts, and a home connection failure would not take
    the app offline.
*   **Cons**: It adds a second hosting model and a monthly compute cost, and it does
    not use the existing cluster or deployment tools.
*   **Reason for Rejection**: Rejected by author: an existing cluster and deployment
    paradigm are already in use.

### Alternative B: Temporal Cloud

*   **Pros**: Temporal's vendor would handle upgrades, backups, capacity and server
    availability.
*   **Cons**: It adds a recurring cost. Workflow data, including personal data, would
    leave the district's infrastructure unless it was encrypted first.
*   **Reason for Rejection**: Rejected by author: Temporal must be self-hosted on
    Kubernetes. Upgrades, backups, access control and capacity remain operating
    duties for the district.

### Alternative C: One Temporal server shared by test and production

*   **Pros**: It uses less memory and leaves one server to upgrade and back up.
*   **Cons**: Self-hosted Temporal has no access control by default, so a test pod
    could signal production workflows. Upgrades could not be rehearsed separately.
*   **Reason for Rejection**: Rejected by author: each environment has its own
    Temporal installation to keep test and production isolated.

### Alternative D: Multi-node PostgreSQL replication at launch

*   **Pros**: A database node failure could recover in minutes instead of through a
    restore.
*   **Cons**: It needs a PostgreSQL operator that the cluster does not run, and adds
    failover to operate for four database servers. Replication also copies bad
    writes and deletes straight away, so backups are still required.
*   **Reason for Rejection**: Rejected by author: these workloads are not
    ultra-critical. Hourly backups and a rehearsed restore within one working day are
    the chosen recovery approach.

### Alternative E: Keep the Training Fund consumer as a separate Deployment

*   **Pros**: Kubernetes would restart a crashed consumer, and changes would not need
    to be safe for workflow replay.
*   **Cons**: During a Temporal outage it keeps receiving messages that it cannot
    process, and they reach the dead-letter queue after about 10 minutes. It also
    leaves two intake patterns and one more workload to run.
*   **Reason for Rejection**: Rejected by author: Training Fund intake moves into the
    Temporal worker, matching activity notifications.

### Alternative F: A circuit breaker library in the worker

*   **Pros**: It offers explicit breaker states, thresholds and metrics.
*   **Cons**: Its state would live in worker memory and be lost on restart. Intake
    handles one message at a time, so Temporal's activity retries already stop
    intake while the ledger is down.
*   **Reason for Rejection**: Rejected by author: a retrying health check gives the
    same behaviour using Temporal's existing retries, with no added dependency.

### Alternative G: Run migrations in a literal Argo PreSync hook

*   **Pros**: It is a simple rule that migrations run before everything else.
*   **Cons**: On an empty namespace, the hook would run before the database and
    secrets exist. Fixing that needs a separate Argo CD Application for data
    resources.
*   **Reason for Rejection**: Rejected by author: ordered sync waves in one Application
    keep migrations ahead of new code and also work on a first install.

### Alternative H: One database owner role

*   **Pros**: It matches the sibling apps and needs no role setup.
*   **Cons**: A web or worker bug or compromise could alter audit history or drop
    tables.
*   **Reason for Rejection**: Rejected by author: separate migration and runtime roles
    enforce the documented audit protection.

### Alternative I: Create database roles in a first-boot script

*   **Pros**: It has few moving parts and needs no extra Job.
*   **Cons**: The script runs only on an empty volume, so later password or grant
    changes must be made by hand.
*   **Reason for Rejection**: Rejected by author: a repeatable sync-wave Job lets role
    and password changes flow through Git.

### Alternative J: Automated reconcile and repair after a restore

*   **Pros**: It would shorten recovery and reduce manual work after a restore.
*   **Cons**: It is complex code that would run only during rare, high-risk events.
*   **Reason for Rejection**: Rejected by author: affected cases are fixed or re-entered
    by hand, using a read-only comparison report.

### Alternative K: Keep personal data out of Temporal history

*   **Pros**: Passing only IDs or encrypting workflow payloads would keep personal data
    unreadable to anyone with access to Temporal's database or backups.
*   **Cons**: It requires redesigning the Training Fund workflow and its tests before
    go-live, and a payload codec adds a key to manage.
*   **Reason for Rejection**: Rejected by author: personal data is accepted in Temporal
    with encrypted backups, private network access and 30-day retention.

--------------------------------------------------------------------------------

## Non-Functional Requirements

*   **Security and privacy:** CloudFront is the only public route. Secrets stay in
    1Password and are split by consumer. This repository is public, so manifests and
    images must contain no secrets or real routing data. Personal data in Temporal
    is protected by network isolation, encrypted backups and 30-day retention.
*   **Availability:** the app depends on the home connection, the cluster and one
    database node. An outage is detected by a CloudWatch alarm and is accepted for
    these workloads.
*   **Recovery:** at most about one hour of data is lost, and service returns within
    one working day.
*   **Rollout:** production starts with intake paused. Intake is resumed after the
    smoke checks pass.
*   **Rollback:** revert the image digest change. Database changes must stay
    compatible with the previous application version.

--------------------------------------------------------------------------------

### Additional Resources

* `concepts_brief.md`: review findings and decisions for this design.
* `../../architecture.md` and `packages/persistence/README.md`: application and
  database boundaries.
*   `DistrictBadges/docs/deployment/kubernetes.md`: the sibling deployment pattern.
*   `Homelab/K8S/ArgoCD/README.md`: the Argo CD app-of-apps setup.
*   `DistrictInfrastructure/modules/workflow/README.md`: Cognito and SES contract.

### Future Improvements

*   **Automated promotion:** CI could commit test digests and open a production
    pull request.
*   **Recurring reconcile:** a CronJob could repair schedules and restart a stopped
    intake between syncs.
*   **Faster recovery:** WAL archiving or PostgreSQL replication could shorten the
    data-loss window and the recovery time.
*   **Short-lived AWS credentials:** IAM roles could replace static access keys.

--------------------------------------------------------------------------------

## Detailed Implementation Plan

Work happens in the order below. Paths in sections 1, 2 and 6 are relative to their
named repository. All other paths are relative to this repository.

### Fixed values

| Item | Value |
| --- | --- |
| Intake workflow IDs | `training-fund-intake-<env>` and `activity-notification-intake-<env>` |
| Intake signals and query | `pauseIntake`, `resumeIntake` and `intakeState` |
| Health check activity | 10-second attempt timeout. Retries without limit, from 5 seconds up to 60 seconds apart. |
| Receive activity | 40-second attempt timeout. Retries without limit, from 5 seconds up to 60 seconds apart. |
| Record and duplicate check activities | 90 seconds in total, from 2 seconds up to 20 seconds apart. |
| Acknowledge activity | 90 seconds in total. A failed acknowledge is safe, because redelivery is treated as a duplicate. |
| Start-paused setting | `INTAKE_START_PAUSED`: `true` for the first production sync, otherwise `false` |
| Email allow list setting | `NOTIFICATION_ALLOWED_RECIPIENTS`: comma-separated addresses, set only in test |
| Audit tables | `training_fund_transitions` and `task_submissions`: read and insert only |
| Tables needing delete | `user_emails` and `user_tag_memberships` |
| Web port | 3000 |
| Image tags | `sha-<short commit>` |

### 1. `DistrictInfrastructure`

| File | Action | What changes and why |
| --- | --- | --- |
| `modules/workflow/terraform.tf` | Modify | Add the Cloudflare provider and the `aws.us_east` alias needed by the new resources. |
| `modules/workflow/variables.tf` | Modify | Add the Cloudflare account ID, origin hostnames, alarm topic ARN, activity queue details and SES feedback queue URL. |
| `modules/workflow/queues.tf` | Create | Create the test and prod Training Fund queues with `modules/sqs-queue`, replacing the CloudFormation template. |
| `modules/workflow/iam.tf` | Create | Create web and worker IAM users and access keys per environment. Web can send to the Training Fund queue. Worker can receive and delete on both queues and send email from its own address. |
| `modules/workflow/public-route.tf` | Create | Create ACM certificates, CloudFront distributions and Route 53 aliases for test and prod. |
| `modules/workflow/tunnel.tf` | Create | Create tunnels, tunnel routes, origin DNS records, Access applications, Service Auth policies and one-year service tokens. |
| `modules/workflow/alarms.tf` | Create | Create the intake backlog, not-polling, dead-letter, CloudFront 5xx and SES feedback alarms. |
| `modules/workflow/outputs.tf` | Modify | Export queue URLs, IAM keys and tunnel tokens as sensitive values for each environment. |
| `modules/workflow/README.md` | Modify | Replace the statement that the module does not host the app, and document token and key rotation. |
| `modules/members-area/activity-notifications.tf` | Modify | Add the queue and dead-letter names and ARNs to the existing output, so the workflow module can use them. |
| `modules/public-website/outputs.tf` | Modify | Pass the activity queue details up to the root module. |
| `main.tf` | Modify | Pass the new providers and inputs to `module.workflow`. |
| `output.tf` | Modify | Add a sensitive output for the runtime values loaded into 1Password. |
| `workflow.auto.tfvars.json` | Commit | The module README says CI reads this file, but it is untracked. It contains no secrets. |

### 2. `Homelab`

| File | Action | What changes and why |
| --- | --- | --- |
| `K8S/Temporal/README.md` | Create | Document install, upgrade, port-forward access and the Temporal contract. |
| `K8S/Temporal/values/common.yaml` | Create | Set chart 1.8.0 options shared by both environments, including 128 history shards. |
| `K8S/Temporal/values/test.yaml` | Create | Set test database hosts, secret names and resource limits. |
| `K8S/Temporal/values/prod.yaml` | Create | Set production database hosts, secret names and resource limits. |
| `K8S/Temporal/base/kustomization.yaml` | Create | Group the Temporal Postgres resources and NetworkPolicies. |
| `K8S/Temporal/base/postgres-pvc.yaml` | Create | Declare the database volume with Argo CD's delete and prune protection. |
| `K8S/Temporal/base/postgres-stateful-set.yaml` | Create | Run Postgres 17 on `local-db-ssd-rwo`. |
| `K8S/Temporal/base/postgres-service.yaml` | Create | Give Temporal a stable internal database address. |
| `K8S/Temporal/base/one-password-item.yaml` | Create | Load the Temporal database credentials. |
| `K8S/Temporal/base/network-policies.yaml` | Create | Deny ingress by default and allow only the traffic listed in the Technical Plan. |
| `K8S/Temporal/overlays/test/kustomization.yaml` | Create | Set the `temporal-test` namespace, `node4` placement and test secret path. |
| `K8S/Temporal/overlays/prod/kustomization.yaml` | Create | Set the `temporal-prod` namespace, `node3` placement and production secret path. |
| `K8S/ArgoCD/apps/apps/temporal-test.yaml` | Create | Deploy the chart and test overlay. |
| `K8S/ArgoCD/apps/projects/project-infrastructure.yaml` | Modify | Allow the Temporal Helm chart source. |
| `K8S/ArgoCD/apps/projects/project-lbd-apps.yaml` | Modify | Allow this repository and both app namespaces. |
| `K8S/ArgoCD/apps/kustomization.yaml` | Modify | Register the test Temporal Application. |
| `ReadMe.md` | Modify | Add the Temporal README to the index. |

### 3. Application code

**Workflows and activities**

| File | Action | What changes and why |
| --- | --- | --- |
| `apps/worker/src/workflows/intake-control.ts` | Create | Hold the shared pause signals, state query and retrying health check used by both loops. |
| `apps/worker/src/workflows/training-fund/intake.ts` | Create | Add `trainingFundIntakeWorkflow`. It starts each application as an abandoned child workflow with `persistState` and treats an existing workflow as a duplicate. |
| `../../../apps/worker/src/workflows/activity-notification.ts` | Modify | Use the shared control, remove the catch-all error handling, apply the fixed retry rules and change the approval recheck from 30 seconds to 5 minutes. |
| `../../../apps/worker/src/workflows/index.ts` | Modify | Export the Training Fund intake workflow. |
| `apps/worker/src/activities/intake-health.ts` | Create | Add `checkLedgerHealth`. |
| `apps/worker/src/activities/training-fund-intake.ts` | Create | Add receive, already-recorded and acknowledge activities. Receive parses the message and reads the routing file. |
| `../../../apps/worker/src/activities/activity-notification.ts` | Modify | Let SQS failures reach Temporal's retry policy. Keep leaving malformed messages on the queue. |
| `../../../apps/worker/src/activities/index.ts` | Modify | Register the new activities. |
| `../../../packages/application/src/training-fund/intake.ts` | Modify | Replace `consumeApplication` with a parse function that activities can call. |
| `../../../apps/worker/src/intake/training-fund.ts` | Delete | The workflow replaces this process. |
| `../../../apps/worker/src/intake/activity-notification.ts` | Delete | The bootstrap command replaces this starter. |

**Commands and worker runtime**

| File | Action | What changes and why |
| --- | --- | --- |
| `apps/worker/src/commands/bootstrap.ts` | Create | Create or update all schedules, ensure both intakes are running, and wait for the first member sync. It is safe to run repeatedly. |
| `apps/worker/src/commands/db-roles.ts` | Create | Run the role setup for the `db-roles` Job. |
| `apps/worker/src/commands/migrate.ts` | Create | Run migrations, then reapply table-specific grants. |
| `apps/worker/src/commands/restore-report.ts` | Create | Print the read-only comparison of ledger cases and Temporal workflows. |
| `apps/worker/src/commands/check-heartbeat.ts` | Create | Give the liveness probe a compiled check of the heartbeat file's age. |
| `../../../apps/worker/src/commands/schedule-member-sync.ts` | Delete | Moved into `bootstrap.ts`, so schedule edits in Git are applied. |
| `../../../apps/worker/src/commands/schedule-task-digest.ts` | Delete | Moved into `bootstrap.ts`. |
| `../../../apps/worker/src/commands/schedule-response-reminders.ts` | Delete | Moved into `bootstrap.ts`. |
| `../../../apps/worker/src/commands/schedule-award-reminders.ts` | Delete | Moved into `bootstrap.ts`. |
| `apps/worker/src/heartbeat.ts` | Create | Update the heartbeat file while the worker is running. |
| `../../../apps/worker/src/worker.ts` | Modify | Start the heartbeat and load prebuilt workflow code in production. |
| `../../../apps/worker/scripts/build.mjs` | Modify | Build the workflow bundle into `dist/`. |
| `../../../apps/worker/package.json` | Modify | Replace the consumer and schedule scripts with `bootstrap`, `db:roles`, `migrate` and `restore:report`. |
| `../../../scripts/dev.mjs` | Modify | Run the bootstrap command once after the worker starts, replacing the local consumer process. |

**Shared packages and web app**

| File | Action | What changes and why |
| --- | --- | --- |
| `packages/persistence/src/migrate-runner.ts` | Create | Move migration logic into compiled code, log a sanitised error, and accept the migrations folder path. |
| `../../../packages/persistence/scripts/migrate.ts` | Modify | Call the shared runner so `db:migrate` keeps working locally. |
| `packages/persistence/src/database-roles.ts` | Create | Define the two roles, default privileges and table-specific grants. |
| `../../../packages/persistence/src/activity-notification-repository.ts` | Modify | Return the case's Temporal workflow ID from `approve`, so the web app can signal it. |
| `packages/integrations/src/activity-notification/gateway.ts` | Create | Send the `activityApprovalChanged` signal. A failure is logged and does not fail the saved approval. |
| `../../../apps/web/src/app/api/activity-notifications/route.ts` | Modify | Send the signal after the approval is saved. |
| `packages/persistence/src/restore-report-repository.ts` | Create | List open ledger cases for the comparison report. |
| `../../../packages/persistence/src/runtime.ts` | Modify | Add the ledger health query used by the worker and the web ready route. |
| `../../../packages/integrations/src/email/ses.ts` | Modify | Skip and log any recipient outside the allow list when the setting is present. |
| `../../../packages/integrations/src/training-fund/gateway.ts` | Modify | Skip and log a pending application with no workflow, so one missing workflow does not break an approver's list. |
| `../../../apps/web/next.config.ts` | Modify | Enable standalone output with the repository root as the tracing root. |
| `../../../apps/web/package.json` | Modify | Declare `@district/persistence`, which the app already imports, and add a script for the health route tests. |
| `../../../apps/web/src/proxy.ts` | Modify | Exclude the health routes from the sign-in proxy. |
| `apps/web/src/app/api/health/live/route.ts` | Create | Report that the process is running. |
| `apps/web/src/app/api/health/ready/route.ts` | Create | Report whether the ledger is reachable, with no error details. |
| `../../../apps/web/.env.example` | Modify | Set `eu-west-1` as the AWS region. |
| `../../../apps/worker/.env.example` | Modify | Set `eu-west-1` and document the new settings. |
| `packages/application/src/activity-notification/intake.ts` | Remove from index | The file is staged but missing from disk, and nothing imports it. |

**Tests**

| File | Action | What changes and why |
| --- | --- | --- |
| `apps/worker/tests/intake-loop.integration.ts` | Create | Test pause, resume, ledger outage, recovery and malformed messages for both loops. |
| `apps/worker/tests/training-fund-intake.integration.ts` | Create | Test that one message starts one workflow and redelivery creates no duplicate. |
| `apps/worker/tests/bootstrap.integration.ts` | Create | Test that repeated runs create no duplicates and that schedule edits are applied. |
| `apps/worker/tests/replay.test.ts` | Create | Replay captured workflow histories against the current code. |
| `apps/worker/tests/histories/README.md` | Create | Explain how to capture history fixtures from the test environment without personal data. |
| `apps/worker/tests/email-allow-list.test.ts` | Create | Test that disallowed recipients are skipped. |
| `../../../apps/worker/tests/activity-notification.integration.ts` | Modify | Test that a signal completes an approval at once, and that the 5-minute recheck completes it when the signal is lost. |
| `../../../apps/worker/tests/training-fund.test.ts` | Modify | Replace `consumeApplication` tests with parse and activity tests. |
| `../../../apps/worker/tests/training-fund.local-aws.ts` | Modify | Run intake through the new workflow against local SQS. |
| `../../../apps/worker/tests/training-fund-actions.test.ts` | Modify | Test that a missing workflow does not break the action list. |
| `packages/persistence/tests/database-roles.test.ts` | Create | Test that `district_app` cannot run DDL or change audit rows, and that grants survive migrations. |
| `apps/web/tests/health.test.mjs` | Create | Test both health routes, including sign-in proxy exclusion. |

### 4. Delivery files

| File | Action | What changes and why |
| --- | --- | --- |
| `.dockerignore` | Create | Exclude `.env*`, `.git`, `node_modules`, local data and build output. |
| `apps/web/Dockerfile` | Create | Build the standalone web app on a Debian Node 24 base, running as a non-root user. |
| `apps/worker/Dockerfile` | Create | Build the worker and commands on a Debian Node 24 base, include migrations, and run as a non-root user. |
| `.github/workflows/ci.yml` | Create | Run typecheck, tests, replay and manifest rendering. On `main`, build and push both arm64 images and report their digests. |
| `K8S/README.md` | Create | Document prerequisites, secret setup and the sync order. |
| `K8S/base/kustomization.yaml` | Create | Group the base resources and set labels. |
| `K8S/base/kustomize-config.yaml` | Create | Keep prefixed names correct for 1Password Secrets, including mounted Secret volumes. |
| `K8S/base/core/service-accounts.yaml` | Create | Create runtime accounts with no API token mounted. |
| `K8S/base/secrets/one-password-items.yaml` | Create | Declare the 1Password items listed in the Technical Plan. |
| `K8S/base/config/app-config-map.yaml` | Create | Hold non-secret settings. |
| `K8S/base/network/network-policies.yaml` | Create | Deny ingress by default. Allow `cloudflared` to web, and app pods and Databasus to Postgres. |
| `K8S/base/db/pvc.yaml` | Create | Declare the protected ledger volume. |
| `K8S/base/db/stateful-set.yaml` | Create | Run Postgres 17 on the database SSD. |
| `K8S/base/db/service.yaml` | Create | Give the app a stable internal database address. |
| `K8S/base/jobs/db-roles-job.yaml` | Create | Run role setup at sync wave -1. |
| `K8S/base/jobs/migrate-job.yaml` | Create | Run migrations at sync wave 0, with a five-minute deadline. |
| `K8S/base/jobs/bootstrap-job.yaml` | Create | Run bootstrap after each sync, with a 20-minute deadline. |
| `K8S/base/web/deployment.yaml` | Create | Run web with health probes at sync wave 1. |
| `K8S/base/web/service.yaml` | Create | Expose web inside the cluster as `ClusterIP` only. |
| `K8S/base/worker/deployment.yaml` | Create | Run the worker, mount the routing file, and allow 60 seconds for shutdown. |
| `K8S/base/tunnel/deployment.yaml` | Create | Run two `cloudflared` replicas at sync wave 2. |
| `K8S/overlays/test/kustomization.yaml` | Create | Set the test namespace, prefix, replica counts and image digests. |
| `K8S/overlays/test/config-map-patch.yaml` | Create | Set test hostnames, Temporal address and the email allow list. |
| `K8S/overlays/test/one-password-item-patch.yaml` | Create | Point to the test 1Password items. |
| `K8S/overlays/test/node-placement-patch.yaml` | Create | Place the ledger on `node4`. |
| `K8S/overlays/prod/kustomization.yaml` | Create | Set the production namespace, prefix, replica counts and image digests. |
| `K8S/overlays/prod/config-map-patch.yaml` | Create | Set production hostnames, Temporal address and `INTAKE_START_PAUSED`. |
| `K8S/overlays/prod/one-password-item-patch.yaml` | Create | Point to the production 1Password items. |
| `K8S/overlays/prod/node-placement-patch.yaml` | Create | Place the ledger on `node3`. |
| `K8S/scripts/generate-1password-items.sh` | Create | Create the expected 1Password items without printing secret values. |
| `../../../infrastructure/training-fund-sqs.yaml` | Delete | Terraform now owns this queue. |

### 5. Documentation

| File | Action | What changes and why |
| --- | --- | --- |
| `docs/deployment/kubernetes.md` | Create | Explain the deployment, release, rollback and secret rotation steps. |
| `docs/operations/runbook.md` | Create | Cover install, restore, manual case repair, dead-letter redrive, pausing intake and alarm response, including SES feedback. Name the digital team as alarm owner, and record that restore keys come from 1Password. |
| `../../../README.md` | Modify | Remove the separate consumer steps and link the deployment guide. |
| `../../../apps/worker/README.md` | Modify | Describe the new commands and remove the Temporal Cloud suggestion. |
| `../../architecture.md` | Modify | Describe intake inside the worker. |
| `../../training-fund.md` | Modify | Replace consumer and CloudFormation steps, and correct the IAM guidance. |
| `../../activity-notification.md` | Modify | Describe the shared loop and bootstrap command. |
| `../../awards.md` | Modify | Replace the schedule command with bootstrap. |
| `../../member-sync.md` | Modify | Replace the schedule command with bootstrap. |
| `../../reusable-activities.md` | Modify | Replace the schedule commands with bootstrap. |
| `../../../packages/persistence/README.md` | Modify | Document the two database roles, Databasus access and the migration flow. |

### 6. Rollout and manual setup

**Before the first test deployment:**

1.  Load the Terraform outputs and generated keys into 1Password.
2.  Turn on strict service token mode in Cloudflare if Terraform cannot set it.
3.  Confirm that SES has production access in `eu-west-1`.

**Test environment:**

| File | Action | What changes and why |
| --- | --- | --- |
| `Homelab/K8S/ArgoCD/apps/apps/district-workflow-test.yaml` | Create | Deploy `K8S/overlays/test` once its manifests and images exist. |
| `Homelab/K8S/ArgoCD/apps/kustomization.yaml` | Modify | Register the test app Application. |

After the test databases exist:

1.  Connect Databasus with each database's admin credentials, and configure hourly
    encrypted backups for the ledger, Temporal and Temporal visibility databases.
2.  Add the first users to the `workflow-test` Cognito group.
3.  Complete every test environment check in the Verification Plan.

**Production, only after all test checks pass:**

| File | Action | What changes and why |
| --- | --- | --- |
| `Homelab/K8S/ArgoCD/apps/apps/temporal-prod.yaml` | Create | Deploy the chart and production overlay first. |
| `Homelab/K8S/ArgoCD/apps/apps/district-workflow-prod.yaml` | Create | Deploy `K8S/overlays/prod` once production Temporal is healthy. |
| `Homelab/K8S/ArgoCD/apps/kustomization.yaml` | Modify | Register each production Application in its own merge. |

After the production databases exist:

1.  Configure Databasus backups in the same way as test.
2.  Add the first users to the `workflow-prod` Cognito group.
3.  Run the smoke checks, then send `resumeIntake` to both intake workflows.

### Verification Plan

*   **Compilation/Build**: `corepack yarn build`, then build both Docker images for
    `linux/arm64`.
*   **Unit Tests**: `corepack yarn test` and `corepack yarn workspace @district/web test:auth`.
*   **Static Analysis & Linting**: `corepack yarn typecheck`, `corepack yarn lint` and
    `corepack yarn lint:anti-slop`.
*   **Manifests**: `kubectl kustomize K8S/overlays/test` and
    `kubectl kustomize K8S/overlays/prod`.
*   **Infrastructure**: `terraform fmt -check -recursive`, `terraform validate` and a
    reviewed `terraform plan`.
*   **E2E/Integration**: `corepack yarn test:integration` and
    `corepack yarn test:aws:local`.
*   **Test environment checks, all required before production:**
    *   An empty namespace syncs from Git to healthy with no manual steps.
    *   Re-running every Job creates no duplicate schedules, workflows or migrations.
    *   One message per queue creates one case and one workflow, and redelivery creates
        no duplicate.
    *   With the ledger stopped, messages stay in SQS with no added receives, and intake
        resumes unaided.
    *   A malformed message does not stop valid messages.
    *   Revoking the worker's SQS access raises an alarm within 30 minutes.
    *   Pods in another namespace cannot reach Temporal, and only `cloudflared` can reach
        web.
    *   A direct request to the origin hostname without the service token is refused.
    *   Sign-in works from outside the private network, and a user in the wrong Cognito
        group is refused.
    *   A Training Fund approval completes within the CloudFront timeout.
    *   A worker restart during an approval loses no work.
    *   An approved activity notification moves on as soon as the signal arrives.
    *   Backups are confirmed encrypted, and Temporal retention is 30 days.
    *   A backup succeeds after a migration adds a new table.
    *   A message on the SES feedback queue raises the email feedback alarm.
    *   A timed paired restore finishes within one working day, and the comparison report
        is clean or fully explained.
    *   Measured memory replaces the estimates in the capacity budget.

--------------------------------------------------------------------------------

<!-- Provenance: Indicates initial structural drafting via EGM. -->

*Drafted with EGM*
