# Stage 5: Initial Zoom Out Report

* **Target:** `../kubernetes-deployment.md` (lines 1 to 919)
*   **Reviewers:** Skeptical Architect (`egm-zoom-out`) and Inventive Catalyst (`egm-inventive-catalyst`)
*   **Result:** 1 Blocker, 7 Major and 9 Nit findings
*   **Verdict:** Not ready to approve. The restore runbook cannot do what CUJ 6 promises.

## What was and was not checked

Neither reviewer ran anything against a live cluster, Cloudflare or AWS account. Temporal chart behaviour, Cloudflare settings and AWS service rules come from product knowledge and need confirming in test. The history volume in Z4 is an estimate.

The code references behind Z1, Z3, Z4, Z5, Z7, Z11, Z13 and Z15 were read and match what the reviewers report. Other references were not rechecked.

The reviewers did not reopen decisions the author has already recorded, such as self-hosted Temporal, one Temporal per environment, single-node PostgreSQL, static AWS keys and personal data in Temporal.

## Decisions for the author

1.  **How should intake be held during a restore (Z1)?** The reviewers propose different fixes, described in that finding.
2.  **Is losing a submission silently acceptable (Z2)?** The design currently implies that lost work can be re-entered, but nobody can see what was lost.
3.  **Should shared manifests pass through test first (Z6)?** If not, the design's claim needs correcting and the risk needs recording.

## Blocker

### Z1. The restore runbook cannot keep intake stopped, and its steps are out of order

*   **Raised by:** both reviewers
*   **Scope:** Backup and restore (lines 434-442), CUJ 6 (lines 157-163), Pause rule (lines 375-376), Fixed values (lines 660, 665)

The pause flag is stored in Temporal history, and the runbook then overwrites that history.

| Runbook step | Problem |
| --- | --- |
| 1. Pause intake | Step 2 restores a Temporal backup from before the pause, so the pause is erased. After a node failure, the signal cannot be sent at all. |
| 1. Scale `web` and `worker` to zero | Sibling Applications use `selfHeal: true` (`Homelab/K8S/ArgoCD/apps/apps/district-badges-prod.yaml:18`). If this app does the same, Argo CD puts the replicas back. |
| 1 and 2. Restore the databases | Nothing stops the Temporal services while their database is replaced. |
| 3. Point the overlay at the other node | This happens after step 2 has already restored the data. A failed node's local volume also needs a new claim, in both this repository and Homelab. |
| 3. Change the overlay in Git | The change triggers a sync. That starts `web` and `worker`, then `bootstrap` ensures both intakes are running, before the comparison and repair in steps 4 and 5. |
| 5. Fix or re-enter cases | `web` and `worker` are still stopped, and the plan names no other way to re-enter a case. |

**Proposed fixes:**

*   **Option A, one Git setting (Skeptical Architect):** Replace the signals, the query, the carried-over paused state and `INTAKE_START_PAUSED` with one Git-controlled `INTAKE_PAUSED` setting. The health check keeps retrying while it is on. This removes code and also serves go-live. Pausing then needs a config change and a worker restart.
*   **Option B, a recovery overlay (Inventive Catalyst):** Keep the signals and add a Git-declared recovery overlay. It sets `cloudflared` and `web` to zero, removes the `bootstrap` Job and sets `INTAKE_HOLD=true` on the worker. The worker can run for the report and repairs without taking messages. This adds an overlay to maintain and rehearse.

Either option also needs the runbook reordered: stop everything including Temporal, move the node, restore, compare, start with intake held, repair, then resume. The not-polling alarm will fire throughout recovery under both options.

## Major

### Z2. Submissions lost in a restore are invisible

*   **Raised by:** Inventive Catalyst
*   **Scope:** Recovery goal (lines 74-76), restore report, Alternative J (lines 593-598)

A message processed after the last backup has already been deleted from SQS and is missing from both restored databases. The comparison report only lists mismatches between the ledger and Temporal, so it comes back clean while the application is gone. The applicant has no reason to resubmit, so "fixed or re-entered by hand" cannot apply.

**Proposed fix:** Before deleting a message, copy it to an encrypted replay queue with a short retention period. After a restore, replay that queue through normal intake, where duplicate checks skip anything the ledger already holds.

**Cost:** Personal data sits in a second queue for the retention period. Each intake needs another queue, more IAM rights and a small replay command. Retention must cover the time to notice a failure and restore, including weekends.

### Z3. The comparison report misses the failure that matters most

*   **Raised by:** Inventive Catalyst
*   **Scope:** `restore-report` command (line 738), runbook step 4, verification check (lines 911-912)

The report only checks whether a case exists on both sides. A case present on both sides at different revisions passes as clean. The next decision on that case then fails in front of an approver, with `Projection revisions must be consecutive` or `Revision already contains a different decision` (`packages/persistence/src/training-fund-repository.ts:72` and `:79`). The backups can differ by a few minutes, so this can happen after any restore.

**Proposed fix:** For each open Training Fund case, read the workflow history through the Temporal client, take the last revision passed to `persistTrainingFundState`, and compare it with the ledger revision. This does not need a running worker.

**Cost:** The report depends on the activity's input shape and needs a test against captured histories. Its output must print only IDs and revisions, because the history holds personal data.

### Z4. The idle intake loop writes millions of Temporal history events

*   **Raised by:** both reviewers
*   **Scope:** Intake design (lines 334-357), Fixed values (lines 661-662), Capacity budget (lines 471-487)

Each idle poll records a health check and a receive in workflow history. With the existing 20-second long poll, that is about 4,320 polls per queue per day. At an estimated 12 events per poll, two queues produce about 100,000 events a day per environment, or about 3 million over 30-day retention, with no submissions at all. Continue-as-new limits the size of each run, but closed runs are still retained. The capacity budget covers memory only, so this storage and backup growth is not sized.

**Proposed fix:** Use one long-running, heartbeating activity that checks the ledger, long-polls SQS and returns only when it holds a message. History then grows with messages rather than time, and failures still show on the pending activity.

**Cost:** The activity needs a heartbeat timeout and correct cancellation on pause. A message received just as pause arrives needs a defined outcome.

### Z5. The "app unreachable" alarm cannot be wired up and can miss a total outage

*   **Raised by:** both reviewers
*   **Scope:** AWS resources (line 404), Alarms (lines 413-423), `alarms.tf` (line 682), Visible failures goal (lines 72-73)

*   **Wrong region:** CloudFront metrics are in `us-east-1`, as the existing alarm shows (`DistrictInfrastructure/modules/cloudfront-distribution/members-monitoring.tf:2`). The `digital-team-notifications` topic uses the default provider (`DistrictInfrastructure/monitoring.tf:1`), and an alarm can only notify a topic in its own region. The statement that all AWS resources are in `eu-west-1` is also wrong for this alarm and the ACM certificate.
*   **Silent with low traffic:** an error-rate alarm needs real requests, so an overnight outage can go unnoticed.
*   **Silent on token failure:** an expired service token makes Cloudflare Access return 401 or 403. Those are 4xx responses, so the 5xx alarm stays quiet during a total outage.

**Proposed fix:** Add a Route 53 health check on the public hostname for each environment, and alarm on it through a small `us-east-1` topic. Probing the ready route also tests the ledger, while the live route puts no load on it. The reviewers differ on which to use. The ready route matches the goal of detecting an unusable app.

**Cost:** A small recurring AWS cost, a second topic with an email subscription to confirm, and alerts during planned maintenance unless silenced.

### Z6. Shared base manifests reach production without passing through test

*   **Raised by:** Skeptical Architect
*   **Scope:** Environments (lines 215-216), Safe releases goal (lines 67-68), Releases and rollback (lines 450-459)

The design says a change reaches an environment only when its overlay changes. That holds for image digests but not for `K8S/base`. Both environments deploy from `main`, so one merge to a base Deployment, Job or NetworkPolicy reaches test and production together.

**Proposed fix:** Pin the production Application's `targetRevision` to a reviewed commit or tag, promoted in the same way as digests. If the risk is accepted, correct the claim and record the decision.

### Z7. Audit protection is split across a role script and migrations

*   **Raised by:** Skeptical Architect
*   **Scope:** Database roles (lines 292-295), Fixed values (lines 667-668), `migrate.ts` (line 737), `database-roles.ts` (line 756)

The design keeps a hand-maintained table list, reapplies grants after each migration, and needs a role change for each new audit table. That list can drift from the schema. The repository already protects `task_submissions` with an append-only trigger (`packages/persistence/migrations/0005_workflow_definitions_and_task_data.sql:200-204`).

**Proposed fix:** Add the same trigger for `training_fund_transitions` in a normal migration, and let `db-roles` manage only roles and default privileges.

**Cost:** `district_app` would hold DELETE by default on non-audit tables, which is wider than the design's current rights. The author needs to accept that explicitly.

### Z8. The largest new architecture choice has no recorded alternative

*   **Raised by:** Skeptical Architect
*   **Scope:** Overview (lines 25-27), Public route (lines 388-400), Alternatives Considered (lines 509-607)

Public traffic passes through CloudFront, Cloudflare Access and Cloudflare Tunnel, which brings two vendors, a service token to rotate and a second hostname. Eleven alternatives are listed, but none covers this route. A new reader will ask why Cloudflare cannot serve the public hostname directly. The only clue is in `concepts_brief.md:314`: `lbdscouts.org.uk` is hosted on Route 53.

**Proposed fix:** Add an alternative for direct Cloudflare exposure, including the cost of moving the zone or changing the Cognito and public hostnames, and state why it was rejected.

## Nits

| ID | Finding | Scope | Proposed fix |
| --- | --- | --- | --- |
| Z9 | `INTAKE_START_PAUSED` needs a follow-up Git change, and a later rebuild from empty would start intake unpaused. | Lines 665, 622-623 | Keep it `true` in production permanently. It only applies when `bootstrap` creates a missing intake. Not needed if Z1 Option A is chosen. |
| Z10 | Replay tests prove new code can replay old histories, not that the previous image can replay workflows that progressed on new code. Rollback can stall those workflows. | Lines 452-459 | Replay candidate histories against the previous bundle in CI, and mark failures as roll-forward only. |
| Z11 | The web gateway gives up after 15 seconds (`packages/integrations/src/training-fund/gateway.ts:26`), well before the 60-second CloudFront timeout. An approval can be reported as failed and still complete. | Lines 110-111, 905 | Test against the 15-second limit. Use a stable Update ID and show a "still processing" result. |
| Z12 | The approval signal only shortens a wait that the 5-minute recheck already limits. | Lines 383-386, 757-759, 783, 907 | Consider dropping the signal, which removes a gateway, two code changes and tests. |
| Z13 | `bootstrap` waits for the first member sync with a 20-minute deadline, but that workflow may run for 2 hours (`apps/worker/src/commands/schedule-member-sync.ts:15`). A slow import could fail the sync. | Lines 735, 810 | Trigger the sync and confirm it finished in the smoke checks. |
| Z14 | The worker heartbeat adds little, because a fatal worker error already ends the process. | Lines 325-326, 739, 744 | Remove it, or use an inline probe like the Badges worker. |
| Z15 | `modules/sqs-queue` already creates a dead-letter alarm and accepts a topic ARN (`DistrictInfrastructure/modules/sqs-queue/main.tf:35-52`). | Lines 408, 682 | Pass the topic in, and write a new alarm only for the activity queue. |
| Z16 | Existing delivery assets are not named for reuse. | Lines 797, 823, 846 | Start from the `district-team` CI jobs and the Badges 1Password script. Consider the 1Password Terraform provider for generated keys. |
| Z17 | The breaker state table describes a component that the design does not have, and Alternative F rejects adding one. | Lines 359-363 | Replace the table with one sentence saying the health check retries until the ledger returns. |

## Checks that raised no finding

*   A malformed activity message does not block others, because each submission has its own FIFO message group (`DistrictInfrastructure/modules/members-area/bff/activity-services.js:96`).
* The only deletes in `../../../packages/persistence/src` are on `user_emails` and `user_tag_memberships`, matching line 668.
*   The activity queues already exist per environment (`DistrictInfrastructure/main.tf:106`).
