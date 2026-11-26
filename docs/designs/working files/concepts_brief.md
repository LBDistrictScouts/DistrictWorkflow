# DistrictWorkflow Kubernetes and Infrastructure Deployment

* **Author:** Jacob Tyler
* **Date:** 2026-11-18

## Overview

This brief reviews the plan to deploy DistrictWorkflow to the existing k3s cluster through Argo CD as two stacks:

1. A self-hosted Temporal stack, defined in the Homelab repository and reachable only inside the cluster.
2. An app stack in `DistrictWorkflow/K8S`, holding the Next.js web app, the Temporal worker, and one-off jobs.

The two-stack shape fits the cluster and the sibling applications. The plan is not ready to go live. Seven lenses reviewed it and the findings merge into 7 Blockers, 17 Major findings and 11 Nits.

The most serious problem is recovery. The chosen recovery approach is backup and restore, but a restore can leave the app ledger and Temporal history out of step, and the code has no way to repair the affected cases.

The other Blockers are:

- The pre-sync migration cannot succeed on a first install.
- The public route is designed but not built.
- The AWS runtime identity and the Training Fund queue do not exist in Terraform.
- The planned intake alert would miss the most likely failure.
- Backup and recovery targets are set, but the backups are not configured or rehearsed.
- No images or image pipeline exist.

The review did not reopen any of the author's decisions. Where a finding affects how a decision is carried out, it is listed under Key Decisions & Staging for Next Steps.

## Analysis

### How to read this section

Paths are relative to `/Users/jacob/Development/`. Each finding names the lenses that raised it. Claims about Argo CD, Temporal and AWS behaviour that do not come from a file are marked **unverified**. The citations for B1, B3, B5, B6, M2, M9 and M10 were rechecked against the source during synthesis. Other citations are as the reviewers reported them.

### Blockers

#### B1. A restore can leave the ledger and Temporal permanently out of step

**Lenses:** design, codebase-details, zoom-out, comprehension, implementation-readiness, inventive-catalyst

The two databases are backed up separately, so they will restore to different points in time. Each direction of difference causes a failure:

| State after restore | Result | Evidence |
| --- | --- | --- |
| Training Fund ledger is behind Temporal | The next decision fails with "Projection revisions must be consecutive" | `DistrictWorkflow/packages/persistence/src/training-fund-repository.ts:79` |
| Training Fund ledger is ahead of Temporal | A repeated approval carries a new timestamp, so it is rejected as a different decision | `DistrictWorkflow/packages/persistence/src/training-fund-repository.ts:72`, `DistrictWorkflow/apps/worker/src/workflows/training-fund/workflow.ts:91` |
| Ledger row exists but the workflow is missing | A redelivered message counts as a duplicate, so no workflow starts | `DistrictWorkflow/packages/application/src/training-fund/intake.ts:18-19` |
| One pending application has no workflow | The query error stops the whole action list for that approver | `DistrictWorkflow/packages/integrations/src/training-fund/gateway.ts:46-50,62-63` |
| Activity case is missing from the ledger | The workflow keeps polling for a task that no longer exists | `DistrictWorkflow/apps/worker/src/workflows/activity-notification.ts:49-53` |
| Submission arrived after the last backup | The SQS message is already deleted, so it cannot be replayed | `DistrictWorkflow/apps/worker/src/workflows/activity-notification.ts:30-31`, `DistrictWorkflow/packages/application/src/training-fund/intake.ts:29-30` |

The code comment at `gateway.ts:50` says pending workflow recovery "remains an explicit operator action", but no such action exists.

**Recommendation:** Name the ledger as the authority for business state. Treat the two backups as one recovery unit. Write a restore runbook that stops web, worker and intake, restores both databases, compares open cases with Temporal, and only then resumes. Under decision D2, the runbook gives the manual steps for fixing or re-entering each affected case, and no automated repair tool is built for launch. One pending application with no workflow must not stop an approver's whole action list, because that would block the manual repair.

#### B2. Backup and recovery targets are not set and cannot be checked

**Lenses:** design, codebase-details, zoom-out, comprehension, implementation-readiness, structural, inventive-catalyst

- The Databasus files define the service and its storage, with no backup schedule, retention or restore procedure (`Homelab/K8S/Databasus/README.md`, `Homelab/K8S/ArgoCD/apps/apps/databasus.yaml:12-19`).
- A database volume is tied to its node. If the node fails, the volume cannot be mounted elsewhere (`Homelab/K8S/Storage/Local-DB-SSD/README.md:62-65`). A node failure is therefore a restore event.
- The same README advises pairing this storage with replication and backups (`:66-67`). Replication is out of scope, so the restore has to carry the whole recovery plan.

**Recommendation:** The author has set a one-hour data-loss window and a recovery time of one working day. Record the backup frequency for every database. The author confirms the TrueNAS replica is in a different building. Make a timed restore rehearsal in test a go-live gate.

#### B3. A pre-sync migration cannot succeed on a first install

**Lenses:** all seven

The sibling pattern keeps secrets, config and Postgres as ordinary resources in the same Kustomize base (`DistrictBadges/K8S/base/kustomization.yaml:6-18`). Argo CD runs PreSync hooks before ordinary resources are applied (**unverified** on this cluster), so on an empty namespace the migration Job has no database, Secret or ConfigMap. The same failure would occur when rebuilding after a disaster.

No sibling uses Argo hooks or sync waves, so there is no working example to copy. Sibling Jobs under `K8S/operations` are also outside the path Argo syncs (`DistrictBadges/K8S/overlays/prod/kustomization.yaml:8-9`).

First-install order matters beyond migrations. The schedule command triggers the first member sync at once (`DistrictWorkflow/apps/worker/src/commands/schedule-member-sync.ts:17`), so a worker must already be running. Sign-in depends on that import finishing (`DistrictWorkflow/docs/member-sync.md:24-25`).

**Recommendation:** Publish one ordered bootstrap sequence with a success check for each step, and prove it from an empty namespace. See decision D1.

#### B4. No public route to the app is defined

**Lenses:** design, codebase-details, zoom-out, comprehension, implementation-readiness, inventive-catalyst

- MetalLB only assigns `10.3.0.101-10.3.0.250` (`Homelab/K8S/metalLB/ipaddresspool-main.yaml:8`).
- Cognito callbacks use `https://workflow.lbdscouts.org.uk/auth/callback` and the test equivalent (`DistrictInfrastructure/modules/workflow/README.md:176-178`).
- The workflow module does not provide application DNS, TLS or hosting (`DistrictInfrastructure/modules/workflow/README.md:154-155`).
- Reviewers found no tunnel, port-forward or edge configuration in Homelab.

Sign-in and emailed task links will fail for users outside the private network. DNS-01 certificates issue without any inbound path (`Homelab/K8S/CertManager/route53-issuer.yaml:25-39`), so a valid certificate does not prove the app is reachable.

**Update:** `badge-system.lbdscouts.org.uk` resolves to a private address in public DNS, so the sibling pattern offers no public route to reuse. This is the first app on the cluster with public access.

**Resolution:** The author has chosen CloudFront in front of a private Cloudflare Tunnel. See the public route design under Key Decisions. An external sign-in test stays in the go-live checks.

#### B5. The AWS runtime identity and the Training Fund queue do not exist

**Lenses:** design, codebase-details, zoom-out, comprehension, implementation-readiness, structural, inventive-catalyst

- Terraform creates no runtime principal (`DistrictInfrastructure/modules/workflow/README.md:203-207`).
- The Training Fund queue exists only as a CloudFormation template in the app repository (`DistrictWorkflow/infrastructure/training-fund-sqs.yaml:1-25`). Reviewers found no Terraform for it.
- The activity queue policy only grants `sqs:SendMessage` to the members service (`DistrictInfrastructure/modules/members-area/activity-notifications.tf:94-98`).
- The Terraform output has no queue URLs (`DistrictInfrastructure/modules/workflow/README.md:118-129`).

The worker cannot receive messages or send email, and the web app cannot enqueue applications.

**Recommendation:**

- Add per-environment IAM users for web and worker, following `DistrictInfrastructure/modules/badges/iam.tf:1-37`, with keys held in 1Password.
- Move the Training Fund queue to `DistrictInfrastructure/modules/sqs-queue/main.tf`, which provides a queue, dead-letter queue and alarm.
- Write separate web and worker policies. The module's `queue_access` policy combines send and consume rights (`main.tf:54-72`), and the docs ask for those to be separate (`DistrictWorkflow/docs/training-fund.md:117-120`).

#### B6. The planned intake alert would miss the most likely failure

**Lenses:** design, codebase-details, zoom-out, comprehension, implementation-readiness, structural, inventive-catalyst

The intake loop catches every error, waits five seconds and continues (`DistrictWorkflow/apps/worker/src/workflows/activity-notification.ts:32-35`). With bad credentials or a wrong queue URL, the workflow stays Running while processing nothing. Messages are never received, so they never reach the dead-letter queue. On the Training Fund queue they expire after 4 days (`DistrictWorkflow/infrastructure/training-fund-sqs.yaml:12`).

Homelab has Grafana, Loki and Alloy, and reviewers found no Prometheus or Alertmanager (`Homelab/K8S/ArgoCD/apps/kustomization.yaml:11-15`). Grafana's only datasource is Loki (`Homelab/K8S/ArgoCD/apps/apps/grafana.yaml:33-39`). An alert inside the cluster would also fail along with the cluster.

**Recommendation:** Define "stopped" as measurable conditions and alert from CloudWatch:

- `ApproximateAgeOfOldestMessage` on each intake queue.
- Dead-letter queue depth on each queue. The activity queue has no alarm today (`DistrictInfrastructure/modules/members-area/activity-notifications.tf:61-74`).
- A no-polling alarm on `NumberOfEmptyReceives`, because queue age does not fire on a quiet queue.

Send alarms to the existing `digital-team-notifications` topic (`DistrictInfrastructure/monitoring.tf:1-10`). Log a structured error in the catch block, and prove the alert by revoking the worker's SQS access in test. How these metrics behave on FIFO queues and on idle queues is **unverified**.

#### B7. No deployable images or image pipeline exist

**Lenses:** implementation-readiness, codebase-details, zoom-out, structural

- The repository has no Dockerfile and no `K8S/` directory. The only workflow is `DistrictWorkflow/.github/workflows/anti-slop.yml`.
- `db:migrate` runs through `tsx`, a dev dependency (`DistrictWorkflow/packages/persistence/package.json:15,30`).
- Only `src` is compiled, so `scripts/migrate.ts` is not built (`DistrictWorkflow/packages/persistence/tsconfig.json:8-10`).
- The schedule and intake commands also call `tsx` (`DistrictWorkflow/apps/worker/package.json:23-28,48`).
- The web app has no standalone output configured (`DistrictWorkflow/apps/web/next.config.ts:3-5`).

**Recommendation:** Add Dockerfiles and a `.dockerignore` that excludes `.env*`. Compile the migration and bootstrap commands and ship the `migrations/` folder. Reuse the render and publish jobs from `district-team/.github/workflows/ci.yml:104-120,148-290`.

### Major findings

| ID | Finding | Evidence | Recommendation | Lenses |
| --- | --- | --- | --- | --- |
| M1 | **Moving Training Fund intake is more than a copy of the activity intake.** Parsing, the duplicate check, start and acknowledge are one call, which cannot run inside a workflow. Routing is read from a file for each message. | `DistrictWorkflow/packages/application/src/training-fund/intake.ts:14-33`, `DistrictWorkflow/apps/worker/src/intake/training-fund.ts:12,31-38`, `DistrictWorkflow/packages/integrations/src/training-fund/settings.ts:13-15` | Track it as separate work with its own tests. Split it into activities, keep the ledger duplicate check, keep `persistState`, and add a cutover rule so the old and new consumers never share a queue unplanned. | codebase-details, comprehension, zoom-out, implementation-readiness, structural |
| M2 | **A ledger outage moves valid messages to the dead-letter queue.** Intake keeps receiving while the record step fails. A 120-second visibility timeout and 5 receives give about 10 minutes, which is shorter than any restore. | `DistrictWorkflow/apps/worker/src/workflows/activity-notification.ts:15-18,32-35`, `DistrictInfrastructure/modules/members-area/activity-notifications.tf:72-73` | Addressed by the intake protection design under Key Decisions. The author accepts a manual dead-letter redrive for any message that still lands there. | design, inventive-catalyst |
| M3 | **"Inside the cluster" does not restrict who can call Temporal.** Any pod can reach prod Temporal, including test workloads and privileged CI runners. This undercuts the reason for separate installations. | No `NetworkPolicy` under `Homelab/K8S`; `Homelab/K8S/ArgoCD/apps/apps/github-actions-runners-lbdistrictscouts.yaml:29-33`; `DistrictWorkflow/docs/training-fund.md:137-138` | Add default-deny ingress policies per Temporal namespace, allowing only that environment's web, worker and job pods. Test the denial. | design, codebase-details, zoom-out, comprehension, implementation-readiness, structural, inventive-catalyst |
| M4 | **Personal data sits unencrypted in Temporal history and its backups.** Full applications are workflow arguments, and moving intake into a workflow adds message bodies to intake history. | `DistrictWorkflow/apps/worker/src/intake/training-fund.ts:34-35` | The author accepts this data in Temporal under D9. Encrypt the backups, restrict access with M3, and set a fixed retention period. | design |
| M5 | **Pinned images have no release path.** Siblings use `latest`, and Badges changes images with `kubectl set image`, which conflicts with Argo self-heal. | `DistrictBadges/K8S/overlays/prod/kustomization.yaml:11-13`, `DistrictBadges/K8S/scripts/rolling-update.sh:85-90`, `Homelab/K8S/ArgoCD/apps/apps/district-badges-prod.yaml:15-18` | Make Git the only release path. Define who updates the pin, how test promotes to prod, and how rollback works. See D6. | all seven |
| M6 | **Worker releases can break running workflows.** Approvals outlive deployments, and no versioning strategy or replay check exists. Migrations only move forward, so an image rollback does not undo them. | `DistrictWorkflow/apps/worker/README.md:40-41`, `DistrictWorkflow/apps/worker/src/worker.ts:14`, `DistrictWorkflow/packages/persistence/migrations/0006_funny_tarot.sql:20` | Add replay tests against captured histories to CI. Require expand-then-contract migrations. Set the pod termination grace period above the 40-second activity timeout. | design, codebase-details, comprehension, implementation-readiness |
| M7 | **Capacity is unknown and "separate databases" can be read several ways.** It could mean two, three or four Postgres servers. Only `node3` and `node4` have database SSDs, and they already serve sibling databases. | `Homelab/K8S/Storage/Local-DB-SSD/README.md:27-30` | Publish an inventory of each instance, its environment, owner, node, volume size and backup job. Set a memory budget before installing. See D3 and D7. | design, zoom-out, comprehension, structural, inventive-catalyst |
| M8 | **A prune or namespace deletion can destroy a database volume.** The storage class reclaims with `Delete`, and sibling Applications run with `prune: true`. | `Homelab/K8S/Storage/Local-DB-SSD/storageclass.yaml:6`, `Homelab/K8S/ArgoCD/apps/apps/district-badges-prod.yaml:16-18` | Copy the `Delete=false,Prune=false` protection used by Databasus (`Homelab/K8S/Databasus/README.md:22-26`). Never delete a namespace as a rollback step. | design, implementation-readiness, inventive-catalyst |
| M9 | **Activity approval polling will drive Temporal's size.** Each open case polls every 30 seconds, or 2,880 polls a day. The `activityApprovalChanged` signal has a handler, but only a test sends it. | `DistrictWorkflow/apps/worker/src/workflows/activity-notification.ts:44,51`, `DistrictWorkflow/apps/worker/tests/activity-notification.integration.ts:66` | Send the signal on approval and lengthen the fallback poll. Size memory and disk from a load test. | design |
| M10 | **The one-off jobs do not converge.** An existing schedule is left unchanged, so schedule edits in Git never apply. A stopped intake stays stopped until someone triggers a sync. | `DistrictWorkflow/apps/worker/src/commands/schedule-member-sync.ts:20-23`, `DistrictWorkflow/apps/worker/src/commands/schedule-task-digest.ts:19-22` | Replace them with one idempotent bootstrap command that creates or updates schedules and ensures both intakes run. See D5. | design, codebase-details, zoom-out, comprehension, implementation-readiness, structural, inventive-catalyst |
| M11 | **The contract between Temporal and the app is undefined.** Address and namespace default to `localhost:7233` and `default`. Retention must outlast queue and redrive windows, and the dead-letter queue keeps messages for 14 days. | `DistrictWorkflow/packages/integrations/src/temporal/config.ts:3-9`, `DistrictWorkflow/docs/training-fund.md:186-188`, `DistrictWorkflow/infrastructure/training-fund-sqs.yaml:7` | Write a short contract covering address, namespace, who registers it, retention above 14 days, server version and SDK range. Choose the history shard count before first install. | zoom-out, comprehension, implementation-readiness, structural |
| M12 | **Argo CD will refuse the new Applications, and the work spans four repositories.** `lbd-apps` does not list the repository or its namespaces. `infrastructure` does not list a Temporal chart source. | `Homelab/K8S/ArgoCD/apps/projects/project-lbd-apps.yaml:8-32`, `Homelab/K8S/ArgoCD/apps/projects/project-infrastructure.yaml:8-13`, `Homelab/K8S/ArgoCD/apps/kustomization.yaml:28-37` | Publish an ownership matrix and a merge order covering DistrictWorkflow, Homelab, DistrictInfrastructure and 1Password. | codebase-details, comprehension, implementation-readiness, structural, design, zoom-out, inventive-catalyst |
| M13 | **Web and worker have no health checks.** The auth proxy matcher covers any unexcluded probe path, and the worker has no listener. | `DistrictWorkflow/apps/web/src/proxy.ts:56`, `DistrictWorkflow/apps/worker/src/worker.ts:6-23` | Add liveness and readiness routes excluded from the proxy, plus a worker signal. No nginx layer is planned under the public route design. | codebase-details, comprehension, implementation-readiness |
| M14 | **The sibling single-secret pattern conflicts with this app's privilege boundaries.** One Secret would give the web tier DDL rights, SES access and the Postgres superuser password. The separate DDL role is documented, but `migrate.ts` reads only `DATABASE_URL`. | `DistrictBadges/docs/deployment/kubernetes.md:13-31`, `DistrictWorkflow/packages/persistence/README.md:103-105`, `DistrictWorkflow/packages/persistence/scripts/migrate.ts:8-9` | Use separate 1Password items for web, worker, migrate and postgres. Decide who creates database roles and how new tables get grants. | structural, implementation-readiness, comprehension |
| M15 | **The test environment could email real people.** Terraform asks the application to enforce safe recipients in dev and test, and the sender has no guard. | `DistrictInfrastructure/modules/workflow/README.md:207-208`, `DistrictWorkflow/packages/integrations/src/email/ses.ts:26-28` | Add a non-production recipient allowlist, or use fixture directory data in test. | implementation-readiness |
| M16 | **No single configuration inventory exists.** Terraform exports eight keys, but the code also needs values such as `TRAINING_FUND_PUBLIC_URL`. Shared keys must match across web and worker. | `DistrictInfrastructure/modules/workflow/README.md:118-129`, `DistrictWorkflow/packages/integrations/src/training-fund/settings.ts:25-26`, `DistrictWorkflow/docs/reusable-activities.md:161-162` | Publish a table of variable, consumer, secret or config, source and per-environment value. Validate required settings at startup. | comprehension, implementation-readiness |
| M17 | **The concept does not say whether go-live is a fresh start.** A legacy backfill is listed as remaining production work, and migration `0005` halts on legacy tasks. | `DistrictWorkflow/docs/architecture.md:103-104`, `DistrictWorkflow/packages/persistence/README.md:153-157` | Resolved: the author confirms a fresh start, so no import or legacy backfill is in scope. | comprehension, zoom-out, implementation-readiness |

### Nits

| ID | Finding | Evidence |
| --- | --- | --- |
| N1 | The region item is largely answered. Use `eu-west-1`, correct the app's example files, and create every queue in that region. | `DistrictInfrastructure/modules/workflow/README.md:128,189`, `DistrictInfrastructure/modules/workflow/outputs.tf:10` |
| N2 | The migration script hides the real error and can wait indefinitely on its lock. Log a sanitised error and set a Job deadline. | `DistrictWorkflow/packages/persistence/scripts/migrate.ts:16,25` |
| N3 | The worker bundles workflows at startup. Prebundle them in the image. | `DistrictWorkflow/apps/worker/src/worker.ts:14`, `DistrictWorkflow/apps/worker/README.md:40-41` |
| N4 | Several documents will be out of date after the intake move, and one still suggests Temporal Cloud. | `DistrictWorkflow/README.md:116-120`, `DistrictWorkflow/docs/architecture.md:43-46`, `DistrictWorkflow/docs/training-fund.md:107,114`, `DistrictWorkflow/apps/worker/README.md:14,40` |
| N5 | `../../../apps/web` imports `@district/persistence` without declaring it. Declare it before building a pruned image. | `DistrictWorkflow/apps/web/src/lib/current-user.ts:3`, `DistrictWorkflow/apps/web/package.json:18-29` |
| N6 | `packages/application/src/activity-notification/intake.ts` is staged but missing from disk, and nothing imports it. The working intake is in `../../../apps/worker`. Resolve this before the next commit. | `DistrictWorkflow/apps/worker/src/intake/activity-notification.ts` |
| N7 | State the required CPU architectures. `node5` is a Raspberry Pi 5, and the other nodes are unverified. | `Homelab/TuringPi/pi5-node5-control-plane.md:1-3`, `district-team/.github/workflows/ci.yml:156` |
| N8 | `RESPONSE_ENCRYPTION_KEY` and the signing keys must survive a restore. Include 1Password recovery in the rehearsal. | `DistrictWorkflow/packages/persistence/src/response-crypto.ts:4`, `DistrictWorkflow/docs/training-fund.md:155-157` |
| N9 | Define project terms on first use: platform service, app ledger, intake, Databasus, and the two NAS roles. | `Homelab/K8S/Storage/TrueNAS-NFS/README.md:21-24` |
| N10 | Two sibling details do not carry over. Hostnames are already fixed as `test-workflow` and `workflow`, and the Kustomize name references do not cover Secret volumes. | `DistrictInfrastructure/modules/workflow/README.md:176-178`, `DistrictBadges/K8S/base/kustomize-config.yaml:1-20` |
| N11 | SES production access is a regional prerequisite, and bounce and complaint events need a consumer. Neither is in the concept. This was found during synthesis. | `DistrictInfrastructure/modules/workflow/README.md:199-200,210-211` |

### Inventive contradictions

| Contradiction | Resolution | Principle |
| --- | --- | --- |
| Migrations must run first, but what they need must exist before them. | Order the steps with sync waves, or move data resources to a separate Application. | Segmentation |
| The two stores are independent, but recovery needs them to agree. | Treat them as one recovery unit, with the ledger as the authority. | Merging |
| Intake must survive errors, but hiding errors makes outages invisible. | Keep the loop running and measure progress from outside it, at the queue. | Intermediary |
| Intake must keep running, but must not take messages it cannot store. | Check ledger health before each receive, so messages wait in SQS. | Preliminary action |
| Alerts must report failures of the system they run on. | Alarm from CloudWatch, outside the cluster. | Extraction |
| Test and prod need isolation, but memory is limited. | Keep separate installations, size test to a minimum, and enforce isolation with NetworkPolicy. | Dynamics |
| Images must be exact, but releases should take little effort. | Use one reviewed change to one pinned value per environment. | Inversion |
| Jobs run once, but the state they create must persist. | Use one idempotent command that can safely run again. | Self-service |

### Suggested patterns

- **Ordered bootstrap:** secrets and config, Postgres, migration, web and worker, then schedules and intakes.
- **Paired backups:** back up the Temporal and ledger databases as a named pair, on a schedule away from the 03:00 member sync (`DistrictWorkflow/apps/worker/src/commands/schedule-member-sync.ts:14`).
- **Restore fence:** keep workers and intake stopped until the post-restore comparison passes.
- **Reuse of existing modules:** `DistrictInfrastructure/modules/sqs-queue`, `DistrictInfrastructure/modules/badges/iam.tf`, and the district-team CI build.
- **Post-deploy verification:** one Job that checks migrations, the Temporal namespace, schedules, running intakes and member sync, then reports pass or fail.
- **Single runbook:** one document covering install, release, rollback, restore and alert response.

### Secondary trade-offs

- **Two Temporal installations:** stronger separation, but twice the memory, upgrades and backups.
- **Single-instance Postgres:** simpler to run, but a node failure means a restore. Several databases share two SSD nodes.
- **Intake inside the worker:** one fewer Deployment, but a bad worker release now stops intake as well as workflow processing. SQS holds messages only within its retention period.
- **Sync waves:** they keep the migrate-first intent, but differ from the literal pre-sync decision and from every sibling.
- **Static AWS keys:** they match the sibling pattern and suit k3s, but need a rotation procedure.
- **Ledger as authority:** it simplifies recovery, but needs Training Fund changes. Launch is the cheapest time to make them, because prod has no running histories.
- **CloudWatch alarms:** they survive a cluster outage, but add a small cost, need threshold tuning, and fire during planned maintenance.
- **Separate secrets:** least privilege, at the cost of more 1Password items to maintain.

### Ideal Final Result

A single reviewed Git change takes an empty or existing environment to the correct state, in order, with no manual steps. Each environment's Temporal accepts traffic only from that environment's workloads. Submissions wait safely in SQS until the ledger can store them. A stalled intake alerts a named owner from outside the cluster. One rehearsed procedure restores the ledger and Temporal to a known, reconciled point within an agreed data-loss window.

### Reviewer status

| Lens | Status |
| --- | --- |
| `egm-design` | completed |
| `egm-codebase-details` | completed |
| `egm-zoom-out` | completed |
| `egm-comprehension` | completed |
| `egm-implementation-readiness` | completed |
| `egm-structural` | completed |
| `egm-inventive-catalyst` | completed |

### Unverified items

| Item | What would verify it |
| --- | --- |
| Backup frequency, retention and encryption | Databasus per-database settings |
| Public route to the sibling applications | Router, firewall and public DNS configuration |
| Memory used by two Temporal installations | A measured test install. Node capacity is recorded under Facts to confirm |
| Whether the cluster enforces NetworkPolicy | k3s server configuration and a denial test |
| Argo CD hook, wave and TTL behaviour | A first sync into an empty test namespace |
| Temporal chart defaults, schema jobs, shard count and namespace creation | Rendering the pinned chart |
| Whether the Training Fund CloudFormation stack was ever deployed | AWS account inventory |
| Whether the activity notification queue is per-environment | The `members-area` module instantiation and its `local.name` value |
| CloudWatch metric behaviour on FIFO and idle queues | A test alarm in the test environment |
| Temporal load for 50 open cases (the design lens estimated over 1 million history events a day) | A load test |

### Review limits

Reviewers ran no commands against any cluster or cloud account. Some reviewer searches and reads went beyond the stated read limits. No finding in this brief relies on what they returned, and no credential value appears here. The author has the details separately.

## Goals vs. Non-Goals

* **In-Scope Goals:**
  * Deploy a pinned, self-hosted Temporal stack from Homelab for test and prod, reachable only by that environment's workloads.
  * Deploy the web app, worker and jobs from `DistrictWorkflow/K8S` using a Kustomize base with test and prod overlays.
  * Install an empty environment from Git in a defined order, and release pinned images through Git.
  * Move Training Fund intake into the Temporal worker as a long-running workflow before go-live.
  * Alert a named owner when an intake stops making progress.
  * Provide AWS runtime identities, the Training Fund queues and correct region settings for each environment.
  * Define and document the public route to the app.
  * Back up the app and Temporal databases through Databasus, and rehearse a timed paired restore before go-live.
  * Publish an operator runbook covering install, release, rollback, restore and alert response.
* **Out-of-Scope Non-Goals:**
  * Multi-node Postgres replication at launch.
  * Temporal Cloud, ECS Fargate or any other non-Kubernetes host.
  * A separate Training Fund consumer Deployment.
  * Public access to the Temporal UI or API.
  * A deployed dev environment.
  * A cluster-wide metrics and alerting platform.
  * A generic intake framework for the two queues.
  * Automated reconcile or repair tooling after a restore.
  * Importing existing production data or Temporal history.
  * Automated image promotion to prod at launch.

## Alternatives Weighed

| Alternative | Status | Reason | Consequence to manage |
| --- | --- | --- | --- |
| ECS Fargate or another non-Kubernetes host | Rejected by author | An existing cluster and deployment paradigm are already in use. | The app depends on the cluster's power, network and public route (B4). |
| Temporal Cloud | Rejected by author | Temporal should be self-hosted on Kubernetes. | Upgrades, backups, access control and capacity become permanent operating duties (M3, M7, M11). |
| Multi-node Postgres replication at launch | Rejected during ideation | Backups and a rehearsed restore are the chosen recovery approach. | A node failure becomes a restore event, so B1 and B2 must close before go-live. |
| Keeping the Training Fund consumer as a separate Deployment | Rejected by author | Intake moves into the Temporal worker. | Intake needs its own tests, cutover rule and alert (M1, B6). |

## Key Decisions & Staging for Next Steps

### Decisions made after the review

**Criticality:** these workloads are not ultra-critical. If a Training Fund message reaches the dead-letter queue, the author will redrive it by hand. After a restore, the author will fix or re-enter affected cases by hand.

**Intake protection design:** both intake workflows use the same loop, and Temporal's activity retries act as the circuit breaker. No circuit breaker library or stored breaker state is added.

1. **Wait if paused.** A pause signal holds the loop before it takes any message. The paused state is carried through continue-as-new. This control also serves the go-live and restore steps.
2. **Check health.** A short activity runs `SELECT 1` against the ledger. It retries with backoff, up to one minute between attempts, for as long as the ledger is down. No messages are received during this time, and each message stays in SQS with its receive count unchanged.
3. **Receive one message.** Transient SQS and credential failures retry with backoff instead of being caught and hidden, so the failure shows on the pending activity.
4. **Record, start and acknowledge.** Recording has a retry limit that fits inside the 120-second SQS visibility timeout. If it fails, the loop returns to step 2.

| Breaker state | How the loop behaves |
| --- | --- |
| Closed | The health check passes and messages flow. |
| Open | The health check activity is retrying and no messages are received. |
| Half-open | The next retry tests the ledger. Success resumes intake without manual action. |

A malformed message is not a health failure, so it does not stop intake. It stays on the normal path to the dead-letter queue after five receives.

Activity retries are not written to workflow history one by one, so a long outage does not grow Temporal's database. Queue alarms from B6 are still needed, because a blocked intake workflow still shows as Running.

**Public route design:** AWS CloudFront is the only public entry point. It reaches the cluster through a private Cloudflare Tunnel, so no inbound port is opened on the home network.

| Step | Component | Configuration |
| --- | --- | --- |
| 1 | Route 53 and CloudFront | `workflow.lbdscouts.org.uk` and `test-workflow.lbdscouts.org.uk` point to one distribution per environment, with an ACM certificate. |
| 2 | CloudFront to origin | Caching is off for app routes. All viewer headers, cookies and query strings are forwarded except `Host`. CloudFront adds the service token headers. |
| 3 | Cloudflare Access | A private origin hostname on a Cloudflare-hosted zone, such as `workflow-origin.lbd.org.uk`, has a Service Auth policy. Strict service token mode is on, so requests without the token get 401 or 403 and no Access cookie reaches browsers. |
| 4 | `cloudflared` | Two replicas per environment, one tunnel per environment. It validates the Access token (`access.required: true`), sets `httpHostHeader` to the public hostname, and returns 404 for any other hostname. |
| 5 | Next.js | The web Service is `ClusterIP`. A NetworkPolicy allows traffic to web only from that environment's `cloudflared` pods. |

Consequences for the app stack:

- **No MetalLB address:** the web app gets no `LoadBalancer` Service, so the home network has no route around CloudFront.
- **No nginx or cert-manager for the public hostname:** ACM, Cloudflare and the tunnel provide TLS on the public path, and `cloudflared` connects to Next.js directly.
- **New secrets:** the tunnel token goes in 1Password. The service token is held in Terraform as a CloudFront origin header, and needs an expiry date and a rotation procedure.
- **Origin hostname zone:** `lbdscouts.org.uk` is hosted on Route 53, so the origin hostname must use a Cloudflare-hosted zone. `lbd.org.uk` and `lba-scouts.org.uk` are both on Cloudflare.
- **App compatibility:** the app has no Server Actions. Its origin checks and sign-in redirects use `PUBLIC_APP_ORIGIN`, and its session cookies are host-only, so no app code change is expected. This is **unverified** until tested through the full route.
- **Timeouts:** CloudFront's origin response timeout defaults to 30 seconds. Training Fund approvals wait for a Temporal Update, so set the timeout deliberately and test it.
- **Logs:** email status links carry a token in the query string, so CloudFront logs must exclude query strings or be access-restricted.
- **Outage alarm:** add a CloudWatch alarm on CloudFront 5xx errors, because a home connection failure takes the app offline.

### Decisions needed from the author

The author has decided all nine.

| ID | Decision | Options | Recommendation |
| --- | --- | --- | --- |
| D1 | How do migrations run before new code? | **A:** ordered sync waves in one Application, with the migration as a Sync-phase hook. **B:** keep literal PreSync and move Postgres and secrets to a separate data Application. | **Decided by author: A**, with volume protection from M8. This replaces the earlier pre-sync wording. |
| D2 | How much repair tooling does launch need? | **A:** paired restore and a read-only comparison report. **B:** an automated reconcile and resume command. | **Decided by author: A.** Affected cases are fixed or re-entered by hand, following the runbook. |
| D3 | Where do the prod databases sit? | **A:** both on one SSD node. **B:** one on each SSD node. | **Decided by author: A.** One node failure then leads to one paired restore, and the app needs both databases anyway. |
| D4 | How many images? | **A:** one image for everything. **B:** separate web and worker images, with the worker image also running jobs. | **Decided by author: B**, built from one commit with one shared tag. |
| D5 | How do schedules and intakes stay correct? | **A:** one PostSync bootstrap Job. **B:** a recurring reconcile CronJob. | **Decided by author: A** at launch. The queue alarms cover a stopped intake. Add B later if needed. |
| D6 | How are images promoted? | **A:** a reviewed one-line change to the overlay. **B:** CI commits the digest to the test overlay and a pull request promotes it to prod. | **Decided by author: A** at launch, using digests. Automate later. |
| D7 | Does test need separate Postgres servers? | **A:** two servers, matching prod. **B:** one server with two logical databases. | **Decided by author: A.** The cluster has about 38 GiB of memory free, and matching prod makes restore rehearsals realistic. |
| D8 | Which AWS credential mechanism? | **A:** static per-environment IAM users in 1Password. **B:** IAM roles, as the docs suggest. | **Decided by author: A**, and correct the docs. Add a rotation procedure. |
| D9 | How is personal data in Temporal protected? | **A:** pass IDs only. **B:** add a payload codec. **C:** accept it, with encrypted backups. | **Decided by author: C.** Temporal database backups are encrypted, Temporal stays private to each environment's workloads, and retention is fixed at a period above 14 days, such as 30 days. |

### Facts to confirm

Checked on 2026-11-18 with read-only cluster and DNS queries:

- **Capacity:** the cluster has four arm64 nodes, each with 8 CPUs and about 15 GiB of allocatable memory. Memory in use is 34% to 40% per node, which leaves about 38 GiB free in total. Temporal's own footprint has not been measured.
- **Architecture:** every node is arm64, so arm64 images are required.
- **Kubernetes version:** nodes run k3s v1.30.3. Check that the pinned Temporal chart supports this version.
- **Database nodes:** `node3` and `node4` hold the database SSDs and already host the sibling databases.
- **Existing deployment:** the cluster has no Workflow or Temporal namespace.
- **Public route:** public DNS returns private `10.3.0.x` addresses for `badge-system`, `badge-system-test` and `district-team`. No tunnel or public ingress workload is running in the cluster. Router port forwards could not be checked. No existing public route was found to reuse.

Confirmed by the author:

- **TrueNAS replica:** it is in a different building from the cluster.
- **Existing data:** go-live is a fresh start. No production data or Temporal history carries over.
- **Backup and recovery targets:** the app and Temporal databases are backed up together every hour, so at most one hour of data is lost. A restore must finish within one working day.

### Proposed staging

1. **Backups:** configure hourly paired backups in Databasus and confirm that they are encrypted.
2. **DistrictInfrastructure:** add IAM identities, Training Fund queues, CloudWatch alarms, the CloudFront distributions, the Cloudflare Tunnels and the Access policies.
3. **Homelab:** update the Argo projects, then deploy test Temporal with its Postgres, namespace and NetworkPolicy.
4. **DistrictWorkflow code:** move Training Fund intake, and add health routes, the compiled migration runner, the bootstrap command and the non-production email guard.
5. **DistrictWorkflow delivery:** add Dockerfiles, CI, and the `K8S/` base and overlays.
6. **Test environment:** install from an empty namespace, load test, and rehearse the restore.
7. **Prod:** deploy Temporal, then the app with intake paused. Enable intake after the smoke checks pass.

### Go-live gates

- An empty namespace syncs from Git to healthy with no manual steps.
- Re-running every job creates no duplicate schedules, workflows or migrations.
- One test message per queue creates exactly one case and workflow, and redelivery creates no duplicate.
- Revoking the worker's SQS access triggers the alert within the agreed time.
- A pod in another namespace cannot reach Temporal.
- A worker restart during an approval loses no work, and replay tests pass.
- With the ledger stopped, queued messages stay in SQS with no added receives. Intake resumes unaided when the ledger returns.
- A malformed message does not stop intake for valid messages.
- Temporal database backups are confirmed encrypted, and the retention period is set.
- Sign-in works from outside the private network, and a user in the wrong Cognito group is refused.
- A direct request to the origin hostname without the service token is refused, and the app has no address on the home network.
- A pod other than `cloudflared` cannot reach the web app.
- A timed paired restore meets the agreed targets, and the comparison report is clean or fully explained.

### Next step

Turn this brief into a design document. The design should include the ownership matrix, the Temporal contract, the bootstrap order, the secrets and IAM inventory, the capacity budget, and the restore runbook.
