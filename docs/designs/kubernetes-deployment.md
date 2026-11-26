# DistrictWorkflow Kubernetes and Infrastructure Deployment

*   **Author:** Jacob Tyler
*   **Status:** Proposed
*   **Date:** 2026-11-19

--------------------------------------------------------------------------------

## Overview

DistrictWorkflow runs district processes such as Training Fund applications,
activity notifications and awards. It has a Next.js web app and a Temporal
worker, and it stores its records in PostgreSQL.

This design deploys it to the existing k3s cluster through Argo CD, as two
separate stacks:

1.  **Temporal stack:** a self-hosted Temporal server for each environment,
    defined in the Homelab repository and reachable only by that environment's
    workloads.
2.  **App stack:** the web app, the Temporal worker and one-off jobs, defined in
    this repository.

Public users reach the app through AWS CloudFront, which connects to the cluster
through a private Cloudflare Tunnel. No existing public route to this cluster
was found, so DistrictWorkflow is the first application to need one.

### Terms

| Term | Meaning |
| --- | --- |
| Ledger | The app's own PostgreSQL database. It is the authority for business state. |
| Case | One item of district work recorded in the ledger, such as a Training Fund application or an activity notification. Each open case has a case workflow in Temporal. |
| Intake | The worker loop that takes submissions from an SQS queue and starts their case workflows. There is one intake per queue. |
| Databasus | The backup service in `Homelab/K8S/Databasus`. It backs up cluster databases to a replicated TrueNAS dataset in a second building. |
| Training Fund routing file | The file that names the Training Fund treasurer, and the approvers that older workflows recorded. New workflows take their approvers from the `training-fund-approvers` directory role. |
| `persistState` | A Training Fund workflow option that writes the workflow's state to the ledger through the `persistTrainingFundState` activity. |
| Member sync | A daily 03:00 workflow that imports members from the District Team API. Sign-in needs the imported members. |
| Activity notification queue | The SQS queue filled by the members area website when a member submits an activity. One exists for each environment. |
| Training Fund gateway and action list | The web app's client for Training Fund workflows, and the list of applications waiting for an approver's decision. |
| Digital team | The district volunteers who run these systems. They are the operator in the CUJs and own the alarms. |
| Strict service token mode | A Cloudflare Access setting that refuses any request without a valid service token, even when another policy would allow it. |
| 1Password items | `OnePasswordItem` resources that the 1Password operator, already used by the sibling apps, turns into Kubernetes Secrets. |
| Public and origin domains | Public hostnames are on `lbdscouts.org.uk`, hosted on Route 53. Tunnel origin hostnames are on `lbd.org.uk`, hosted on Cloudflare. |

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
| Web traffic arrives on a private MetalLB address | Public DNS for the siblings returns private addresses, and no existing public route was found. |
| Images track the `latest` tag | A restarted pod could run new code before migrations finish, and new worker code can break running workflows when Temporal replays them. |
| One Secret for each application | The web app would receive database administration rights and email credentials that it does not need. |
| No application-level recovery plan | The ledger and Temporal history must agree after a restore. If they do not, Training Fund decisions can fail. |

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
*   **Protected intake:** when the ledger is down, messages stay in SQS with at
    most one added receive, and intake resumes without manual action when the
    ledger returns. A malformed message does not stop valid messages.
*   **Visible failures:** a stalled intake, an unreachable app or a failed backup
    raises an alert from outside the cluster.
*   **Tested recovery:** the ledger and Temporal databases are backed up every
    hour, so up to one hour of data, plus the few minutes between backup jobs,
    can be lost. A rehearsed restore finishes within one working day. Lost
    submissions are handled as described in
    [Backup and restore](#backup-and-restore).
*   **Protected personal data:** backups of all three databases are encrypted,
    and Temporal history is kept for 30 days.
*   **Safe test environment:** the test environment cannot send email to real
    people unless they are on an allow list, and only the digital team can sign
    in to it.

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
*   **Temporal chart support:** do Temporal Helm chart 1.8.0 and its arm64
    server image run on k3s v1.30.3? A test install must prove it.
*   **NetworkPolicy enforcement:** does this cluster enforce NetworkPolicy? A
    denial test must prove it before go-live.
*   **Approval deadline:** is the web app's 15-second Temporal deadline long
    enough for Training Fund approvals through the full route?
*   **Argo CD ordering:** do hook Jobs and sync waves run in the planned order on
    an empty namespace? A first sync in test must prove it.
*   **Strict service token mode:** can Terraform set this Cloudflare organisation
    setting? If it cannot, it stays a manual step in section 6 of the Detailed
    Implementation Plan.

Risks that remain once these are answered are listed in
[Risks and Mitigations](#risks-and-mitigations).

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

*   **Given**: The ledger is down and the intake workflow is running.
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
*   **When**: The operator merges a reviewed pull request from `main` into the
    `production` branch, carrying the new production image digests.
*   **Then**: Argo CD runs the database migration first, then rolls out the web app
    and worker. If the migration fails, the running version stays in place.

### CUJ 6: Operator recovers from a database node failure

*   **Given**: The database node has failed and the volumes are unavailable.
*   **When**: The operator follows the [restore runbook](#restore-runbook).
*   **Then**: A recovery change in Git pauses intake and stops web, worker and
    `cloudflared`. Both databases are restored to the other database node
    (`node4` for production) and compared. The operator starts the app with
    intake still paused, fixes or re-enters affected cases through the app, then
    unpauses intake. The service returns within one working day.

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
 Next.js web  --------------------> Ledger (Postgres)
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

Test deploys from `main`. Production deploys from the `production` branch, so base
and overlay changes reach production only through a reviewed merge from `main`.
Each overlay pins its own image digests and adds a `test-` or `prod-` prefix to
resource names.

`node3` and `node4` are the only nodes with local database SSDs, and both already
host sibling databases. A database volume cannot move between nodes, so a node
failure is a restore. If `node3` fails, production is restored onto `node4`, next to
the test databases. If `node4` fails, test is restored onto `node3` or rebuilt
empty.

### Temporal stack

The Temporal stack lives in `Homelab/K8S/Temporal` and has one Argo CD
Application per environment under the `infrastructure` project. Each Application
combines two sources, as Databasus does:

1.  **Temporal Helm chart 1.8.0**, which runs Temporal server 1.32.2.
2.  **A Kustomize bundle** with the Temporal Postgres server, its 1Password item
    and the NetworkPolicies.

Chart settings:

*   One replica each of the frontend, history, matching and worker services.
*   128 history shards. This value cannot change after the first install. The
    fixed count is recorded in [Risks and Mitigations](#risks-and-mitigations).
*   PostgreSQL storage for the workflow and visibility databases, with the chart
    creating the databases and managing their schemas.
*   The `district-workflow` namespace is created by the chart with 30-day
    retention. This is longer than the 14 days a message can stay in a dead-letter
    queue.
*   The web UI is internal. Operators reach it with `kubectl port-forward`.

NetworkPolicies are intended to deny all ingress to the Temporal namespace by
default, then allow only the traffic below. The denial test in Open Questions must
confirm that the cluster enforces them.

*   traffic between Temporal's own pods
*   port 7233 on the frontend from the `web`, `worker` and Job pods of the matching
    `district-workflow-<env>` namespace, selected by pod label
*   port 5432 on Temporal Postgres from Temporal pods and from Databasus

### App stack

The app stack lives in `K8S/` in this repository, with a Kustomize base and
`test` and `prod` overlays. Two Argo CD Applications sit under the `lbd-apps`
project.

| Workload | Kind | Purpose |
| --- | --- | --- |
| `web` | Deployment and `ClusterIP` Service | Next.js pages and APIs |
| `worker` | Deployment, 1 replica in test and 2 in production, with a PodDisruptionBudget of `minAvailable: 1` | Temporal workflows, activities and both intake loops |
| `cloudflared` | Deployment, 2 replicas | Connects the private tunnel to `web` |
| `postgres` | StatefulSet, 1 replica | Ledger |
| `db-roles` | Argo hook Job | Creates or updates database roles and grants |
| `migrate` | Argo hook Job | Applies committed database migrations |
| `bootstrap` | Argo PostSync Job | Applies the member sync, task digest, response reminder and award reminder schedules, and ensures both intakes are running |

CI builds two arm64 images from one commit with one shared tag:
`districtworkflow-web` and `districtworkflow-worker`. The worker image uses a
Debian base because the Temporal TypeScript SDK does not support Alpine. It also
runs the three Jobs.

Several workers can poll one Temporal task queue, and each intake is a single
workflow ID, so only one copy of each intake loop runs however many workers there
are.

#### Sync order

Argo CD is intended to apply each step only after the previous step is healthy. The
first sync in test must confirm this order (Open Questions).

| Wave | Resources | Reason |
| --- | --- | --- |
| -3 | ServiceAccounts, 1Password items, ConfigMaps, NetworkPolicies | Everything later depends on them |
| -2 | Postgres PersistentVolumeClaim, StatefulSet and Service | The database must exist before roles |
| -1 | `db-roles` Job | Roles must exist before migrations |
| 0 | `migrate` Job | The schema must be ready before new code |
| 1 | `web` and `worker` | New code starts on the migrated schema |
| 2 | `cloudflared` | Public traffic arrives only after web is ready |
| PostSync | `bootstrap` Job | A running worker is required |

If `db-roles` or `migrate` fails, the sync is intended to stop with the running
version still in place.

#### Database roles

The `db-roles` Job connects with the Postgres admin credentials and is safe to run
repeatedly. It maintains two roles:

| Role | Used by | Rights |
| --- | --- | --- |
| `district_migrate` | `migrate` Job | Owns the schema and runs DDL |
| `district_app` | `web`, `worker`, `bootstrap` | Reads and writes data, with no DDL |

Default privileges give `district_app` select, insert, update and delete on tables
that migrations create, so `db-roles` never needs a list of tables. Audit history
is protected by append-only triggers in the migrations instead of grants.
`task_submissions` already has one, and a new migration adds the same trigger to
`training_fund_transitions`. This gives `district_app` delete on every table. The
author accepts that, because the triggers protect the audit tables and the role
definitions then never have to follow the schema.

#### Backup access

Databasus connects with the Postgres admin credentials and creates its own read-only
user. `db-roles` grants that user `SELECT` by default on tables that
`district_migrate` creates, using the user name stored in the Postgres 1Password
item. Databasus creates the user on its first connection, so `db-roles` skips the
grant until the user exists and the next sync applies it. The test environment
proves that a backup succeeds after a migration adds a table.

#### Volume protection

The Postgres claims are declared in Git with Argo CD's `Delete=false,Prune=false`
annotation, following Databasus. The storage class deletes a volume when its claim is
deleted, so deleting an app namespace is never a rollback step.

#### Secrets

Each consumer gets only what it needs:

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

Terraform in `DistrictInfrastructure` generates the keys and passwords, and writes
every item above except the GHCR credentials into 1Password, together with the AWS
keys, queue URLs, Cognito secret and tunnel token it already creates. Only the
District Team credentials and the routing file are added by hand.

| Secret | Generator | Rotation |
| --- | --- | --- |
| Encryption key | `random_id`, 32 bytes, as hex | Not rotated at launch. The code supports one key with no fallback, so a new key would make every stored response unreadable. |
| Signing keys | `random_id`, as hex | Only when needed. Rotation invalidates task links already emailed, so the digital team is ready to resend them. |
| Role passwords | `random_password` with `special = false`, so they are safe in database URLs | Replace the resource and apply Terraform, then force an Argo CD sync so `db-roles` sets the new password. Connections fail briefly between the two steps. |
| Postgres admin password | `random_password` with `special = false` | Postgres reads it only on first start, so it is changed by hand with `ALTER ROLE` and then updated in Terraform. |

Each `OnePasswordItem` carries `operator.1password.io/auto-restart: "true"`, as the
sibling apps do, so pods restart when their Secret changes.

Generated secrets are also held in Terraform state in the `lbd-terraform-state` S3
bucket, so that bucket's access controls protect them too. The 1Password service
account needs write access to the vault that holds these items.

#### Health checks

*   `web` serves live and ready routes that are excluded from the sign-in proxy
    and return only a status. The readiness probe uses the live route, so a short
    ledger outage does not take every replica out of service. The ready route,
    which checks the ledger, is probed by the Route 53 health check.
*   `worker` updates a heartbeat file while it runs, and a liveness probe checks
    its age.

### Intake design

Both intakes run the same shared loop code inside the Temporal worker, with a
parse step for each queue. This is a shared helper for two known queues, not a
generic intake framework. Temporal's activity retries act as the circuit breaker,
so no breaker library or stored breaker state is added. The loop waits on one
long-running activity, `waitForMessage`, that returns only when it holds a
message, so workflow history grows with messages and not with idle time.

```text
 start
   |
   v
 waitForMessage  <---------------------------------------+
   |  paused or ledger down: throw, and Temporal retries  |
   |  otherwise long-poll SQS, heartbeating while idle    |
   |  returns only with a message                         |
   v                                                      |
 record or check for a duplicate --- fails ---------------+
   |
   v
 start the case workflow
   |
   v
 acknowledge the SQS message
   |
   v
 after 100 messages: continue as new
```

Rules for each step:

*   **Wait for message:** each attempt first checks the `INTAKE_PAUSED` setting
    and runs a short ledger query, and throws if intake is paused or the ledger is
    down. Otherwise it long-polls SQS and heartbeats until a message arrives. SQS
    and credential failures also throw, so the error shows on the pending activity
    instead of being hidden. Temporal retries the activity without limit, waiting
    up to one minute between attempts, and the first successful retry resumes
    intake. A message received just as the ledger fails gains one extra receive.
*   **Record:** retries for up to 90 seconds in total, 2 to 20 seconds apart, which
    fits inside the 120-second SQS visibility timeout. On failure, the loop returns
    to `waitForMessage`.
*   **Malformed messages:** `waitForMessage` logs them without their contents,
    leaves them on the queue and keeps polling. They reach the dead-letter queue
    after five receives and do not stop intake.
*   **Pause:** the `INTAKE_PAUSED` setting in the app ConfigMap pauses both
    intakes. It is changed by a merged Git change. The ConfigMap is built by a
    Kustomize `configMapGenerator`, so its name carries a hash of its contents and
    any change rolls out `web` and `worker`. Production goes live with it set to
    `true`, and the restore runbook uses the same setting. The not-polling alarm
    fires while intake is paused.

The Training Fund consumer process is removed. Its parse, duplicate check, start
and acknowledge steps become separate activities. The routing file is read in an
activity for each message, and each application workflow keeps the `persistState`
behaviour.

#### Activity approvals

After the web app saves an approval, it sends the `activityApprovalChanged` signal
to the case workflow. The workflow also rechecks the ledger every 5 minutes, in
place of the current 30-second poll. If the signal fails, the approval stays saved
and the next recheck picks it up.

### Public route

| Layer | Configuration |
| --- | --- |
| Route 53 | An alias record for each public hostname points to its CloudFront distribution. |
| CloudFront | One distribution per environment with an ACM certificate. Caching is off for app routes and on for `/_next/static/*`. Viewer headers, cookies and query strings are forwarded except `Host`. Allowed methods are GET, HEAD, OPTIONS, PUT, POST, PATCH and DELETE. The origin response timeout is 60 seconds. Standard access logs stay off, because email status links carry a token in the query string. |
| Cloudflare Access | A self-hosted application covers each origin hostname, with a Service Auth policy and strict service token mode. Bot and challenge features on the `lbd.org.uk` zone are off for the origin hostnames, so CloudFront requests are never challenged. |
| Cloudflare Tunnel | One tunnel per environment. The only route is the origin hostname, and every other hostname returns 404. |
| `cloudflared` | Requires a valid Access token and sets `httpHostHeader` to the public hostname, so Next.js sees the public address. |
| NetworkPolicy | Only `cloudflared` pods in the same namespace can reach `web`, and only `web`, `worker` and Job pods can reach the ledger. Policies select pods by label. This holds once the denial test passes. |

The service token lasts one year. It is rotated before it expires using the
procedure in `docs/operations/runbook.md`, and the digital team keeps a reminder 30
days before the expiry date.

### AWS resources

All AWS resources are in `eu-west-1`, except the CloudFront certificate, the Route 53
health checks and the CloudFront alarms, which must be in `us-east-1`.

| Resource | Design |
| --- | --- |
| Training Fund queue | Created per environment with `modules/sqs-queue`: 120-second visibility, 4-day retention, five receives before the dead-letter queue. It passes `digital-team-notifications` as `alarm_notification_topic_arn`, so the module creates the dead-letter alarm. |
| Web IAM user | Can send to the Training Fund queue. |
| Worker IAM user | Can receive and delete on both intake queues, and send email only from that environment's address. |
| Access keys | Created by Terraform and written to 1Password, one set per user and environment. The rotation procedure is written in `modules/workflow/README.md`. |

#### Alarms

CloudWatch runs outside the cluster and notifies the existing
`digital-team-notifications` topic, which emails the digital team mailbox. An alarm
can only notify a topic in its own region, so the `us-east-1` alarms notify a new
`us-east-1` topic that emails the same mailbox. The digital team owns the response
to these alarms. The alarms are created with their actions turned off and turned on
at go-live, so they do not fire during rollout.

| Alarm | Fires when |
| --- | --- |
| Intake backlog | The oldest message on an intake queue is older than 30 minutes |
| Intake not polling | A queue records no empty receives for 30 minutes |
| Dead-letter messages | Any message is visible on a dead-letter queue |
| App unreachable | A Route 53 health check of `/api/health/ready` on the public hostname fails for 5 minutes |
| App errors | CloudFront 5xx errors exceed 10% for 10 minutes, with at least 20 requests in that time, as a second signal |
| Email feedback | Any bounce or complaint is waiting on the shared SES feedback queue |

The SES feedback queue is shared with other district senders, so this alarm can fire
for another application. Bad addresses are not suppressed automatically. When it
fires, the digital team finds which application sent the message and removes or
corrects the address there.

Backup failures are reported by Databasus, as described in
[Backup and restore](#backup-and-restore).

### Backup and restore

Databasus backs up the ledger and both Temporal databases every hour at the same
minute, avoiding the 03:00 member sync. The jobs run separately, so the backups can
differ by a few minutes. The comparison report lists cases that changed in the gap
between backups.

Databasus emails the digital team mailbox when a backup fails. If Databasus cannot
send that email, a check alarms when the newest backup is more than 2 hours old.
The backup encryption key for each database is stored in a
`Databasus <Env> Backup Keys` 1Password item, so a restore does not depend on the
live Databasus state.

#### Restore runbook

The ledger is the authority for business state. Recovery uses a
`K8S/components/recovery` Kustomize component. It removes the `migrate` and
`bootstrap` Jobs, sets `INTAKE_PAUSED=true` and scales `web`, `worker` and
`cloudflared` to zero. `db-roles` still runs, because roles belong to the Postgres
server, are not in a database backup, and must exist before the restore.

1.  Merge a change that adds the recovery component to the affected overlay. If a
    node failed, the same change moves the ledger to the other database node
    (`node4` for production) with a new claim. A matching Homelab change stops the
    Temporal services and moves Temporal Postgres in the same way.
2.  Restore the ledger and Temporal databases from the same backup hour, into
    databases with no tables.
3.  Start the Temporal services with `worker` still at zero. Pause every schedule
    with the Temporal CLI through `kubectl port-forward`.
4.  Run a read-only comparison report in the worker image. It lists open ledger
    cases with no workflow, running workflows with no ledger case, and Training Fund
    cases whose ledger revision differs from the last revision passed to
    `persistTrainingFundState` in workflow history. It reads history through the
    Temporal client, so it needs no worker, and it prints only IDs and revisions.
    The visibility database is backed up separately, so a workflow missing from
    visibility is looked up by ID before it is treated as missing.
5.  Merge a change that removes the recovery component and keeps
    `INTAKE_PAUSED=true` in the overlay. `worker`, `web` and `cloudflared` start
    with intake still paused, and `migrate` and `bootstrap` run as usual. Bootstrap
    never changes a schedule's paused state.
6.  Fix or re-enter each listed case by hand through the running app.
7.  Unpause the schedules, then merge a change that sets `INTAKE_PAUSED=false`.

Every schedule has a 1-minute catch-up window, so runs missed during the outage are
skipped. Restored timers resume when the worker starts in step 5, so some task
emails and reminders may be sent twice. Approvers can reach the app during step 6,
so a case can change while it is being repaired. The not-polling alarm fires from
step 1 until step 7.

Submissions taken from a queue after the last backup are lost and do not appear in
the comparison report. After a restore, the digital team tells users the time
window, asks anyone who submitted during it to submit again, and warns that some
emails may arrive twice.

Encryption, signing and backup keys come from 1Password during a restore, and the
rehearsal recovers every key from 1Password.

One pending application with no workflow must not break an approver's action list,
so the Training Fund gateway will skip that item and log it.

### Releases and rollback

1.  CI builds both images, runs tests and replays captured workflow histories.
2.  One reviewed change updates the web and worker digests in the test overlay. Both
    digests must come from the same CI build.
3.  After testing, one reviewed change on `main` copies both digests to the
    production overlay, and a reviewed pull request merges `main` into the protected
    `production` branch.
4.  Argo CD runs the ordered sync.

A rollback is a forward pull request on `main` that restores the previous digests
and undoes any manifest change, merged into `production` in the usual way.
`production` only ever receives merges from `main`, so the two branches never
diverge. Migrations only move forward, so each schema change must keep working with
the previous application version.

A release that changes workflow code is roll-forward only once production workflows
have run on it, because the previous image may not replay their history. Fix forward
instead of reverting.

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

| Component | Pods (test / prod) | Request per pod | Limit per pod |
| --- | --- | --- | --- |
| Web | 1 / 2 | 256 MiB | 512 MiB |
| Worker | 1 / 2 | 256 MiB | 1 GiB |
| `cloudflared` | 2 / 2 | 64 MiB | 128 MiB |
| Ledger Postgres | 1 / 1 | 256 MiB | 1 GiB |
| Temporal frontend, matching and worker | 3 / 3 (one each) | 128 MiB | 512 MiB |
| Temporal history | 1 / 1 | 256 MiB | 1 GiB |
| Temporal web UI | 1 / 1 | 64 MiB | 128 MiB |
| Temporal Postgres | 1 / 1 | 256 MiB | 1 GiB |
| **Both environments, total** | | **About 4.1 GiB** | **About 14.3 GiB** |

The cluster had about 38 GiB of free memory on 2026-11-18. The budget covers
memory only. CPU requests, the hook Jobs and the chart's schema Jobs are added from
the test measurements.

### Ownership

| Repository or system | Owns |
| --- | --- |
| `DistrictWorkflow` | Application code, images, CI and the app stack manifests |
| `Homelab` | Argo CD projects and Applications, the Temporal stack and Databasus |
| `DistrictInfrastructure` | CloudFront, Route 53, Cloudflare Tunnels and Access, SQS, IAM and alarms |
| 1Password | All runtime secrets |

#### Merge order

1.  `DistrictInfrastructure`, with alarm actions turned off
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
*   **Reason for Rejection**: Rejected by author: the district already runs and
    deploys its apps on this cluster, and a second hosting model would add a monthly
    cost and a second set of deployment tools to maintain.

### Alternative B: Temporal Cloud

*   **Pros**: Temporal's vendor would handle upgrades, backups, capacity and server
    availability.
*   **Cons**: It adds a recurring cost. Workflow data, including personal data, would
    leave the district's infrastructure unless it was encrypted first.
*   **Reason for Rejection**: Rejected by author: workflow history holds personal
    data, which would leave the district's infrastructure, and the service adds a
    recurring cost. Self-hosting keeps the data in the district's own
    infrastructure. In return, the district takes on upgrades, backups, access
    control and capacity.

### Alternative C: One Temporal server shared by test and production

*   **Pros**: It uses less memory and leaves one server to upgrade and back up.
*   **Cons**: Self-hosted Temporal has no access control by default, so a test pod
    could signal production workflows. Upgrades could not be rehearsed separately.
*   **Reason for Rejection**: Rejected by author: self-hosted Temporal has no access
    control by default, so a shared server would let test pods signal production
    workflows. Separate installations cost about 1 GiB more memory requests and
    keep test upgrades apart from production.

### Alternative D: Multi-node PostgreSQL replication at launch

*   **Pros**: A database node failure could recover in minutes instead of through a
    restore.
*   **Cons**: It needs a PostgreSQL operator that the cluster does not run, and adds
    failover to operate for four database servers. Replication also copies bad
    writes and deletes straight away, so backups are still required.
*   **Reason for Rejection**: Rejected by author: these workloads tolerate up to one
    hour of data loss, recovery within one working day, and an outage when the home
    connection fails. Hourly backups and a rehearsed restore meet that tolerance.

### Alternative E: Keep the Training Fund consumer as a separate Deployment

*   **Pros**: Kubernetes would restart a crashed consumer, and changes would not need
    to be safe for workflow replay.
*   **Cons**: During a Temporal outage it keeps receiving messages that it cannot
    process, and they reach the dead-letter queue after about 10 minutes. It also
    leaves two intake patterns and one more workload to run.
*   **Reason for Rejection**: Rejected by author: during a Temporal outage, a
    separate consumer keeps taking messages it cannot process, and they reach the
    dead-letter queue in about 10 minutes. Intake inside the worker stops receiving
    while Temporal or the ledger is down.

### Alternative F: A circuit breaker library in the worker

*   **Pros**: It offers explicit breaker states, thresholds and metrics.
*   **Cons**: Its state would live in worker memory and be lost on restart. Intake
    handles one message at a time, so Temporal's activity retries already stop
    intake while the ledger is down.
*   **Reason for Rejection**: Rejected by author: a retrying `waitForMessage`
    activity gives the same behaviour using Temporal's existing retries, with no
    added dependency.

### Alternative G: Run migrations in a literal Argo PreSync hook

*   **Pros**: Migrations always run before every other resource.
*   **Cons**: On an empty namespace, the hook would run before the database and
    secrets exist. Fixing that needs a separate Argo CD Application for data
    resources.
*   **Reason for Rejection**: Rejected by author: ordered sync waves in one
    Application keep migrations ahead of new code and are intended to work on a
    first install, which the first test sync must prove.

### Alternative H: One database owner role

*   **Pros**: It matches the sibling apps and needs no role setup.
*   **Cons**: A web or worker bug or compromise could alter audit history or drop
    tables.
*   **Reason for Rejection**: Rejected by author: separate migration and runtime
    roles stop runtime code from changing the schema, and the append-only triggers
    protect audit history.

### Alternative I: Create database roles in a first-boot script

*   **Pros**: It has few moving parts and needs no extra Job.
*   **Cons**: The script runs only on an empty volume, so later password or grant
    changes must be made by hand.
*   **Reason for Rejection**: Rejected by author: a repeatable sync-wave Job lets
    role and password changes flow through Git.

### Alternative J: Automated reconcile and repair after a restore

*   **Pros**: It would shorten recovery and reduce manual work after a restore.
*   **Cons**: It is repair code that would run only during rare, high-risk events.
*   **Reason for Rejection**: Rejected by author: repair code that runs only during
    rare, high-risk restores would be hard to test and trust. A read-only report
    followed by manual repair is cheaper to build and safer to run.

### Alternative K: Keep personal data out of Temporal history

*   **Pros**: Passing only IDs or encrypting workflow payloads would keep personal
    data unreadable to anyone with access to Temporal's database or backups.
*   **Cons**: It requires redesigning the Training Fund workflow and its tests before
    go-live, and a payload codec adds a key to manage.
*   **Reason for Rejection**: Rejected by author: personal data is accepted in
    Temporal with encrypted backups, private network access and 30-day retention.

### Alternative L: Serve the public hostname from Cloudflare directly

*   **Pros**: One vendor sits on the public path, with no CloudFront distribution,
    service token or second origin hostname.
*   **Cons**: `lbdscouts.org.uk` is hosted only on Route 53, which also serves the
    public website's existing CloudFront distributions. A Cloudflare Tunnel needs a
    Cloudflare-hosted zone, so the zone would have to move. Cloudflare cannot alias
    CloudFront distributions the way Route 53 alias records do, so the existing
    public website would also be affected.
*   **Reason for Rejection**: Rejected by author: the district's public sites already
    use CloudFront with Route 53 aliases on `lbdscouts.org.uk`. This app follows the
    same pattern, and the tunnel uses a separate origin hostname on a Cloudflare zone.
    If the zone later moves to Cloudflare, this route can be revisited.

--------------------------------------------------------------------------------

## Non-Functional Requirements

*   **Security and privacy:** CloudFront is the only public route. Secrets stay in
    1Password and are split by consumer. This repository is public, so manifests
    and images must contain no secrets or real routing data. Personal data in
    Temporal is protected by encrypted backups, 30-day retention and network
    isolation, once the NetworkPolicy denial test passes.
*   **Availability:** the app depends on the home connection, the cluster and one
    database node. The author accepts an outage of up to one working day for these
    workloads. The Route 53 health check alarm detects it.
*   **Recovery:** up to one hour of data, plus the gap between backup jobs, can be
    lost, and service returns within one working day.
*   **Rollout:** production goes live with `INTAKE_PAUSED=true`. Intake is unpaused
    by a Git change after the production smoke checks in the
    [Verification Plan](#verification-plan) pass.
*   **Rollback:** as described in [Releases and rollback](#releases-and-rollback).

## Risks and Mitigations

| Risk | Impact | Mitigation | Accepted residual |
| --- | --- | --- | --- |
| The cluster does not enforce NetworkPolicy | Any pod could reach Temporal and the ledger | Denial test before go-live | None. Production waits until it passes. |
| Temporal chart 1.8.0 does not run on k3s v1.30.3 | No Temporal stack | Test install first | Pin an earlier chart, or upgrade k3s |
| Temporal uses more memory than budgeted | Cluster memory pressure | Measure in test and update the capacity budget | — |
| The 128 history shards cannot change after install | A rebuild if volume grows a lot | Sized for current volume | Accepted |
| Generated secrets are held in Terraform state | Anyone with state bucket access can read them | Restrict access to `lbd-terraform-state` | Accepted |
| The service token expires after a year | Total outage with 4xx responses only | 30-day reminder, and the Route 53 health check alarm | — |
| The encryption key cannot be rotated | A leaked key exposes stored responses until the code supports more than one key | Key held only in 1Password and the web and worker Secrets | Accepted until multi-key decryption is built |
| Workflow code releases cannot be rolled back | A bad release must be fixed forward | Replay tests in CI | Accepted |
| Submissions after the last backup are lost in a restore | Users must submit again | Users are told the time window | Accepted |
| Restored timers re-send some emails | Duplicate task emails and reminders after a restore | Users are warned in the restore message | Accepted |
| Personal data in Temporal history | Exposure through the Temporal database or backups | Encrypted backups, network isolation, 30-day retention | Accepted (Alternative K) |
| The test environment holds real member data | Personal data outside production | Only the digital team is in the `workflow-test` group, and email is limited to an allow list | Accepted |
| Both worker replicas share the database node pool and cluster | A cluster failure stops all workflows | Two replicas and a PodDisruptionBudget cover single-pod restarts and drains | Accepted with the availability NFR |

--------------------------------------------------------------------------------

### Additional Resources

Paths for sibling repositories are relative to the folder that holds this
repository.

*   `docs/architecture.md` and `packages/persistence/README.md`: application and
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
*   **Encryption key rotation:** decrypting with a list of keys, each with an ID,
    would let the response encryption key be rotated.
*   **Single edge provider:** if `lbdscouts.org.uk` moves to Cloudflare, revisit
    serving the app from Cloudflare directly and removing CloudFront and the service
    token.

--------------------------------------------------------------------------------

## Detailed Implementation Plan

Work happens in the order below. Paths in sections 1 and 2 are relative to their
named repository. Paths in section 6 start with their repository name. All other
paths are relative to this repository.

### Fixed values

| Item | Value |
| --- | --- |
| Intake workflow IDs | `training-fund-intake-<env>` and `activity-notification-intake-<env>` |
| `waitForMessage` activity | 10-minute attempt timeout and 60-second heartbeat timeout. Retries without limit, from 5 seconds up to 60 seconds apart. |
| Intake continue-as-new | After 100 messages |
| Record and duplicate check activities | 90 seconds in total, from 2 seconds up to 20 seconds apart. |
| Acknowledge activity | 90 seconds in total. A failed acknowledge is safe, because redelivery is treated as a duplicate. |
| Intake pause setting | `INTAKE_PAUSED` in the generated app ConfigMap: `false` in the base, `true` in production at go-live and during a restore |
| Worker replicas | 1 in test, 2 in production, PodDisruptionBudget `minAvailable: 1` |
| Schedule catch-up window | 1 minute |
| Email allow list setting | `NOTIFICATION_ALLOWED_RECIPIENTS`: comma-separated addresses, set only in test |
| Production branch | `production`, protected. The production Application uses `targetRevision: production`. |
| Web port | 3000 |
| Image tags | `sha-<short commit>` |

### 1. `DistrictInfrastructure`

| File | Action | What changes and why |
| --- | --- | --- |
| `modules/workflow/terraform.tf` | Modify | Add the Cloudflare and 1Password providers, and the `aws.us_east` alias for the CloudFront certificates, Route 53 health checks, CloudFront alarms and their topic. |
| `modules/workflow/variables.tf` | Modify | Add the Cloudflare account ID, origin hostnames, alarm topic ARN, activity queue details and SES feedback queue URL. |
| `modules/workflow/queues.tf` | Create | Create the test and prod Training Fund queues with `modules/sqs-queue`, replacing the CloudFormation template. Pass the alarm topic as `alarm_notification_topic_arn`, so the module creates their dead-letter alarms. |
| `modules/workflow/iam.tf` | Create | Create web and worker IAM users and access keys per environment. Web can send to the Training Fund queue. Worker can receive and delete on both queues and send email from its own address. |
| `modules/workflow/public-route.tf` | Create | Create ACM certificates, CloudFront distributions and Route 53 aliases for test and prod. |
| `modules/workflow/tunnel.tf` | Create | Create tunnels, tunnel routes, origin DNS records, Access applications, Service Auth policies and one-year service tokens. |
| `modules/workflow/alarms.tf` | Create | Create every alarm with actions turned off, controlled by one variable that is turned on at go-live. In `eu-west-1`, create the intake backlog and not-polling alarms, a dead-letter alarm for the activity queue only, and the SES feedback alarm. In `us-east-1`, create a topic that emails the digital team, a Route 53 health check of `/api/health/ready` on each public hostname, and the health check alarm, and the CloudFront 5xx alarm with a minimum of 20 requests. |
| `modules/workflow/secrets.tf` | Create | Generate the encryption and signing keys with `random_id` as hex, and the role and admin passwords with `random_password` and `special = false`. Write one `onepassword_item` per entry in the Technical Plan's Secrets table, for each environment, with titles that match the `OnePasswordItem` paths in the overlays. |
| `modules/workflow/outputs.tf` | Modify | Export the queue URLs and 1Password item titles for each environment. Secret values go to 1Password and are not exported. |
| `modules/workflow/README.md` | Modify | Replace the statement that the module does not host the app, document the rotation steps for each secret and access key, and record that generated secrets are held in Terraform state. |
| `modules/members-area/activity-notifications.tf` | Modify | Add the queue names and the dead-letter ARN to the existing output, so the workflow module can use them. |
| `modules/public-website/members.tf` | Modify | The existing `activity_notifications` output already passes the queue URL and ARN up. It carries the added fields once the members-area output has them. |
| `main.tf` | Modify | Pass the new providers, including the existing 1Password provider and `aws.us_east`, and the new inputs to `module.workflow`. |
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
| `apps/worker/src/workflows/intake-control.ts` | Create | Hold the shared loop used by both intakes: `waitForMessage`, record, start, acknowledge and continue-as-new after 100 messages. |
| `apps/worker/src/workflows/training-fund/intake.ts` | Create | Add `trainingFundIntakeWorkflow`. It starts each application as an abandoned child workflow with `persistState` and treats an existing workflow as a duplicate. |
| `apps/worker/src/workflows/activity-notification.ts` | Modify | Use the shared control, remove the catch-all error handling, apply the fixed retry rules and change the approval recheck from 30 seconds to 5 minutes. |
| `apps/worker/src/workflows/index.ts` | Modify | Export the Training Fund intake workflow. |
| `apps/worker/src/activities/intake-health.ts` | Create | Add the `INTAKE_PAUSED` and ledger health checks that start each `waitForMessage` attempt and throw when intake must wait. |
| `apps/worker/src/activities/training-fund-intake.ts` | Create | Add the Training Fund `waitForMessage`, already-recorded and acknowledge activities. `waitForMessage` heartbeats while it long-polls, parses the message and reads the routing file. |
| `apps/worker/src/activities/activity-notification.ts` | Modify | Replace the receive with a heartbeating `waitForMessage`. Let SQS failures reach Temporal's retry policy. Keep leaving malformed messages on the queue. |
| `apps/worker/src/activities/index.ts` | Modify | Register the new activities. |
| `packages/application/src/training-fund/intake.ts` | Modify | Replace `consumeApplication` with a parse function that activities can call. |
| `apps/worker/src/intake/training-fund.ts` | Delete | The workflow replaces this process. |
| `apps/worker/src/intake/activity-notification.ts` | Delete | The bootstrap command replaces this starter. |

**Commands and worker runtime**

| File | Action | What changes and why |
| --- | --- | --- |
| `apps/worker/src/commands/bootstrap.ts` | Create | Create or update the member sync, task digest, response reminder and award reminder schedules with a 1-minute catch-up window, without changing their paused state. Ensure both intakes are running, and trigger the first member sync without waiting for it. It is safe to run repeatedly. |
| `apps/worker/src/commands/db-roles.ts` | Create | Run the role setup for the `db-roles` Job. |
| `apps/worker/src/commands/migrate.ts` | Create | Run migrations. |
| `apps/worker/src/commands/restore-report.ts` | Create | Print the read-only comparison of ledger cases and Temporal workflows, including Training Fund cases whose ledger revision differs from the last revision passed to `persistTrainingFundState` in workflow history. Read history through the Temporal client, with no worker running, and look up visibility gaps by workflow ID. Print only IDs and revisions. |
| `apps/worker/src/commands/check-heartbeat.ts` | Create | Give the liveness probe a compiled check of the heartbeat file's age. |
| `apps/worker/src/commands/schedule-member-sync.ts` | Delete | Moved into `bootstrap.ts`, so schedule edits in Git are applied. |
| `apps/worker/src/commands/schedule-task-digest.ts` | Delete | Moved into `bootstrap.ts`. |
| `apps/worker/src/commands/schedule-response-reminders.ts` | Delete | Moved into `bootstrap.ts`. |
| `apps/worker/src/commands/schedule-award-reminders.ts` | Delete | Moved into `bootstrap.ts`. |
| `apps/worker/src/heartbeat.ts` | Create | Update the heartbeat file while the worker is running. |
| `apps/worker/src/worker.ts` | Modify | Start the heartbeat and load prebuilt workflow code in production. |
| `apps/worker/scripts/build.mjs` | Modify | Build the workflow bundle into `dist/`. |
| `apps/worker/package.json` | Modify | Replace the consumer and schedule scripts with `bootstrap`, `db:roles`, `migrate` and `restore:report`. |
| `scripts/dev.mjs` | Modify | Run the bootstrap command once after the worker starts, replacing the local consumer process. |

**Shared packages and web app**

| File | Action | What changes and why |
| --- | --- | --- |
| `packages/persistence/src/migrate-runner.ts` | Create | Move migration logic into compiled code, log a sanitised error, and accept the migrations folder path. |
| `packages/persistence/scripts/migrate.ts` | Modify | Call the shared runner so `db:migrate` keeps working locally. |
| `packages/persistence/src/database-roles.ts` | Create | Define the two roles and their default privileges, and grant the Databasus user `SELECT` by default on tables that `district_migrate` creates, once that user exists. |
| `packages/persistence/migrations/0017_*.sql` | Create | Add an append-only trigger to `training_fund_transitions`, matching the one on `task_submissions`. |
| `packages/persistence/src/activity-notification-repository.ts` | Modify | Return the case's Temporal workflow ID from `approve`, so the web app can signal it. |
| `packages/integrations/src/activity-notification/gateway.ts` | Create | Send the `activityApprovalChanged` signal. A failure is logged and does not fail the saved approval. |
| `apps/web/src/app/api/activity-notifications/route.ts` | Modify | Send the signal after the approval is saved. |
| `packages/persistence/src/restore-report-repository.ts` | Create | List open ledger cases and Training Fund ledger revisions for the comparison report. |
| `packages/persistence/src/runtime.ts` | Modify | Add the ledger health query used by the worker and the web ready route. |
| `packages/integrations/src/email/ses.ts` | Modify | Skip and log any recipient outside the allow list when the setting is present. |
| `packages/integrations/src/training-fund/gateway.ts` | Modify | Skip and log a pending application with no workflow, so one missing workflow does not break an approver's list. |
| `apps/web/next.config.ts` | Modify | Enable standalone output with the repository root as the tracing root. |
| `apps/web/package.json` | Modify | Declare `@district/persistence`, which the app already imports, and add a script for the health route tests. |
| `apps/web/src/proxy.ts` | Modify | Exclude the health routes from the sign-in proxy. |
| `apps/web/src/app/api/health/live/route.ts` | Create | Report that the process is running. |
| `apps/web/src/app/api/health/ready/route.ts` | Create | Report whether the ledger is reachable, with no error details. |
| `apps/web/.env.example` | Modify | Set `eu-west-1` as the AWS region. |
| `apps/worker/.env.example` | Modify | Set `eu-west-1` and document the new settings. |
| `packages/application/src/activity-notification/intake.ts` | Remove from index | The file is staged but missing from disk, and nothing imports it. |

**Tests**

| File | Action | What changes and why |
| --- | --- | --- |
| `apps/worker/tests/intake-loop.integration.ts` | Create | Test `INTAKE_PAUSED`, ledger outage, recovery and malformed messages for both loops, and that an idle loop adds no history events. |
| `apps/worker/tests/training-fund-intake.integration.ts` | Create | Test that one message starts one workflow and redelivery creates no duplicate. |
| `apps/worker/tests/bootstrap.integration.ts` | Create | Test that repeated runs create no duplicates, that schedule edits are applied, and that a paused schedule stays paused. |
| `apps/worker/tests/restore-report.integration.ts` | Create | Test against captured histories that a Training Fund revision mismatch is reported with no worker running, and that only IDs and revisions are printed. |
| `apps/worker/tests/replay.test.ts` | Create | Replay captured workflow histories against the current code. |
| `apps/worker/tests/histories/README.md` | Create | Explain how to capture history fixtures from the test environment without personal data. |
| `apps/worker/tests/email-allow-list.test.ts` | Create | Test that disallowed recipients are skipped. |
| `apps/worker/tests/activity-notification.integration.ts` | Modify | Test that a signal completes an approval at once, and that the 5-minute recheck completes it when the signal is lost. |
| `apps/worker/tests/training-fund.test.ts` | Modify | Replace `consumeApplication` tests with parse and activity tests. |
| `apps/worker/tests/training-fund.local-aws.ts` | Modify | Run intake through the new workflow against local SQS. |
| `apps/worker/tests/training-fund-actions.test.ts` | Modify | Test that a missing workflow does not break the action list. |
| `packages/persistence/tests/database-roles.test.ts` | Create | Test that `district_app` cannot run DDL, that both append-only triggers reject update and delete, and that a backup user can read a table created after the grant. |
| `apps/web/tests/health.test.mjs` | Create | Test both health routes, including sign-in proxy exclusion. |

### 4. Delivery files

| File | Action | What changes and why |
| --- | --- | --- |
| `.dockerignore` | Create | Exclude `.env*`, `.git`, `node_modules`, local data and build output. |
| `apps/web/Dockerfile` | Create | Build the standalone web app on a Debian Node 24 base, running as a non-root user. |
| `apps/worker/Dockerfile` | Create | Build the worker and commands on a Debian Node 24 base, include migrations, and run as a non-root user. |
| `.github/workflows/ci.yml` | Create | Start from the image build and push jobs in `district-team/.github/workflows/ci.yml`. Run typecheck, tests, replay and manifest rendering. On `main`, build and push both arm64 images and report their digests. |
| `K8S/README.md` | Create | Document prerequisites, secret setup and the sync order. |
| `K8S/base/kustomization.yaml` | Create | Group the base resources, set labels, and build the app ConfigMap with a `configMapGenerator` so a settings change rolls `web` and `worker`. |
| `K8S/base/kustomize-config.yaml` | Create | Keep prefixed names correct for 1Password Secrets, including mounted Secret volumes. |
| `K8S/base/core/service-accounts.yaml` | Create | Create runtime accounts with no API token mounted. |
| `K8S/base/secrets/one-password-items.yaml` | Create | Declare the 1Password items listed in the Technical Plan, each with `operator.1password.io/auto-restart: "true"`. |
| `K8S/base/config/app.env` | Create | Hold non-secret settings for the `configMapGenerator`, including `INTAKE_PAUSED=false`. |
| `K8S/base/network/network-policies.yaml` | Create | Deny ingress by default. Allow `cloudflared` to web, and `web`, `worker`, Job pods and Databasus to Postgres, selected by pod label. |
| `K8S/base/db/pvc.yaml` | Create | Declare the protected ledger volume. |
| `K8S/base/db/stateful-set.yaml` | Create | Run Postgres 17 on the database SSD. |
| `K8S/base/db/service.yaml` | Create | Give the app a stable internal database address. |
| `K8S/base/jobs/db-roles-job.yaml` | Create | Run role setup at sync wave -1. |
| `K8S/base/jobs/migrate-job.yaml` | Create | Run migrations at sync wave 0, with a five-minute deadline. |
| `K8S/base/jobs/bootstrap-job.yaml` | Create | Run bootstrap after each sync, with a 20-minute deadline. |
| `K8S/base/web/deployment.yaml` | Create | Run web at sync wave 1, with liveness and readiness probes on the live route. |
| `K8S/base/web/service.yaml` | Create | Expose web inside the cluster as `ClusterIP` only. |
| `K8S/base/worker/deployment.yaml` | Create | Run the worker, mount the routing file, and allow 60 seconds for shutdown. |
| `K8S/base/worker/pod-disruption-budget.yaml` | Create | Keep at least one worker running during drains. |
| `K8S/components/recovery/kustomization.yaml` | Create | Remove the `migrate` and `bootstrap` Jobs, set `INTAKE_PAUSED=true` and scale `web`, `worker` and `cloudflared` to zero, for the restore runbook. |
| `K8S/base/tunnel/deployment.yaml` | Create | Run two `cloudflared` replicas at sync wave 2. |
| `K8S/overlays/test/kustomization.yaml` | Create | Set the test namespace, prefix, replica counts and image digests. |
| `K8S/overlays/test/config-map-patch.yaml` | Create | Merge test hostnames, Temporal address and the email allow list into the generated ConfigMap. |
| `K8S/overlays/test/one-password-item-patch.yaml` | Create | Point to the test 1Password items. |
| `K8S/overlays/test/node-placement-patch.yaml` | Create | Place the ledger on `node4`. |
| `K8S/overlays/prod/kustomization.yaml` | Create | Set the production namespace, prefix, replica counts and image digests. |
| `K8S/overlays/prod/config-map-patch.yaml` | Create | Merge production hostnames, Temporal address and `INTAKE_PAUSED=true` for go-live into the generated ConfigMap. |
| `K8S/overlays/prod/one-password-item-patch.yaml` | Create | Point to the production 1Password items. |
| `K8S/overlays/prod/node-placement-patch.yaml` | Create | Place the ledger on `node3`. |
| `infrastructure/training-fund-sqs.yaml` | Delete | Terraform now owns this queue. |

### 5. Documentation

| File | Action | What changes and why |
| --- | --- | --- |
| `docs/deployment/kubernetes.md` | Create | Explain the deployment, release, rollback and secret rotation steps. |
| `docs/operations/runbook.md` | Create | Cover install, restore, manual case repair, dead-letter redrive, pausing intake and alarm response, including SES feedback. Name the digital team as alarm owner, and record that restore keys come from 1Password. |
| `README.md` | Modify | Remove the separate consumer steps and link the deployment guide. |
| `apps/worker/README.md` | Modify | Describe the new commands and remove the Temporal Cloud suggestion. |
| `docs/architecture.md` | Modify | Describe intake inside the worker. |
| `docs/training-fund.md` | Modify | Replace consumer and CloudFormation steps, and correct the IAM guidance. |
| `docs/activity-notification.md` | Modify | Describe the shared loop and bootstrap command. |
| `docs/awards.md` | Modify | Replace the schedule command with bootstrap. |
| `docs/member-sync.md` | Modify | Replace the schedule command with bootstrap. |
| `docs/reusable-activities.md` | Modify | Replace the schedule commands with bootstrap. |
| `packages/persistence/README.md` | Modify | Document the two database roles, Databasus access and the migration flow. |

### 6. Rollout and manual setup

**Before the first test deployment:**

1.  Run `terraform apply`, which creates the 1Password items. Add by hand only what
    Terraform cannot create: the District Team credentials and the Training Fund
    routing file.
2.  Turn on strict service token mode in Cloudflare if Terraform cannot set it.
3.  Confirm that SES has production access in `eu-west-1`.
4.  Confirm the email subscription to the new `us-east-1` alarm topic.

**Test environment:**

| File | Action | What changes and why |
| --- | --- | --- |
| `Homelab/K8S/ArgoCD/apps/apps/district-workflow-test.yaml` | Create | Deploy `K8S/overlays/test` once its manifests and images exist. |
| `Homelab/K8S/ArgoCD/apps/kustomization.yaml` | Modify | Register the test app Application. |

After the test databases exist:

1.  Connect Databasus with each database's admin credentials, and configure hourly
    encrypted backups for the ledger, Temporal and Temporal visibility databases.
    Record each backup encryption key in the `Databasus <Env> Backup Keys`
    1Password item, and turn on failure emails to the digital team mailbox. If
    Databasus cannot email, add the backup-age check instead.
2.  Add only the digital team to the `workflow-test` Cognito group.
3.  Complete every test environment check in the Verification Plan.

**Production, only after all test checks pass:**

| File | Action | What changes and why |
| --- | --- | --- |
| `Homelab/K8S/ArgoCD/apps/apps/temporal-prod.yaml` | Create | Deploy the chart and production overlay first. |
| `Homelab/K8S/ArgoCD/apps/apps/district-workflow-prod.yaml` | Create | Deploy `K8S/overlays/prod` with `targetRevision: production` once production Temporal is healthy. |
| `Homelab/K8S/ArgoCD/apps/kustomization.yaml` | Modify | Register each production Application in its own merge. |

Before the production app Application is merged, create the `production` branch in
this repository from `main` and protect it so it changes only through a reviewed pull
request.

After the production databases exist:

1.  Configure Databasus backups in the same way as test.
2.  Add the first users to the `workflow-prod` Cognito group.
3.  Run the production smoke checks in the Verification Plan, then merge a change
    that sets `INTAKE_PAUSED=false` and confirm the not-polling alarm clears.
4.  Turn on the alarm actions in `DistrictInfrastructure`.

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
    *   With the ledger stopped, messages stay in SQS with at most one added receive,
        and intake resumes unaided.
    *   Changing `INTAKE_PAUSED` in Git rolls the worker and pauses or unpauses
        intake.
    *   A malformed message does not stop valid messages.
    *   Revoking the worker's SQS access raises an alarm within 30 minutes.
    *   Pods in another namespace cannot reach Temporal, and only `cloudflared` can reach
        web.
    *   A direct request to the origin hostname without the service token is refused.
    *   Sign-in works from outside the private network, and a user in the wrong Cognito
        group is refused.
    *   The first member sync finishes after an empty-namespace install, and sign-in
        works afterwards.
    *   A Training Fund approval completes within the web app's 15-second deadline,
        including during a worker restart.
    *   A worker restart during an approval loses no work.
    *   An approved activity notification moves on as soon as the signal arrives.
    *   Backups are confirmed encrypted, and Temporal retention is 30 days.
    *   A backup succeeds after a migration adds a new table.
    *   A forced backup failure notifies the digital team.
    *   A message on the SES feedback queue raises the email feedback alarm.
    *   A timed paired restore finishes within one working day, confirms that `node4`
        has SSD space and memory for the production databases alongside test, and
        leaves a comparison report that is clean or fully explained. Both recovery
        syncs complete cleanly, and a backup from the TrueNAS replica is decrypted
        using only keys from 1Password, without the live Databasus state.
    *   Measured memory replaces the estimates in the capacity budget.
*   **Production smoke checks, all required before intake is unpaused:**
    1.  The ready route answers through the public hostname, and the Route 53 health
        check is healthy.
    2.  A `workflow-prod` user can sign in, and a user outside the group is refused.
    3.  The first member sync has finished.
    4.  Bootstrap has created every schedule.
    5.  Both intakes are running and paused by `INTAKE_PAUSED`.
    6.  Temporal retention is 30 days.
    7.  The first encrypted backup of each of the three databases has succeeded.
    8.  A direct request to the origin hostname without the service token is refused.

    Then merge `INTAKE_PAUSED=false` and confirm the not-polling alarm clears.

--------------------------------------------------------------------------------

<!-- Provenance: Indicates initial structural drafting via EGM. -->

*Drafted with EGM*
