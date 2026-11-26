# Goldfish Annotated Review Report

**Target:** `../kubernetes-deployment.md` (full file, lines 1-919)
**Sources:** `zoom_out_report.md` (Z1-Z17) and `comprehension_report.md` (C1-C19)

## Summary

| Category | Count | Findings |
| --- | --- | --- |
| PROPOSE FIX | 32 | All except those below. Related findings are grouped into 18 walkthrough items. |
| CONTEST | 1 | Z12 |
| DECLINE | 1 | Z14 |
| Covered by another fix | 3 | Z9 and C6 (by item 1), C8 (by item 5) |
| ESCALATE | 0 | Item 8 needs the author's reason, but the finding itself is valid. |

Items 1, 2, 6 and 7 each contain a choice for the author.

## Prioritized Findings & AI Suggestions

### [Item 1] Z1 + Z9 + C6 [`egm-zoom-out`, `egm-inventive-catalyst`, `egm-comprehension`] - Severity: Blocker

*   **Affected Scope:** [Lines 434-442](../kubernetes-deployment.md#L434-L442) (Backup and restore), plus CUJ 6, the Pause rule (375-376), Fixed values (660, 665), Rollout (622-623) and section 6 (876)
*   **Discrepancy Description:** The pause flag lives in Temporal history, and the restore overwrites it. Argo CD self-heal can undo a manual scale-down. The node move comes after the restore. A Git change triggers `bootstrap`, which restarts intake before repair. Repair is planned while the app is stopped. `INTAKE_START_PAUSED` also needs an undocumented follow-up change (Z9, C6).
*   **Rationale:** CUJ 6 cannot be carried out as written.
*   ***AI Suggestion:*** PROPOSE FIX (Option A)
*   ***Justification:*** Checked: `selfHeal: true` is set at `Homelab/K8S/ArgoCD/apps/apps/district-badges-prod.yaml:18`. Option A (one Git-controlled setting) removes code, survives a restore because it lives in Git, works for go-live as well, and answers Z9 and C6. Option B keeps the signals and adds a second overlay to maintain. Both options need the runbook reordered. Neither reviewer noticed that the restored Temporal schedules (member sync, digest and reminders) also start running once the worker starts, so the runbook has to pause them too.
*   ***Proposed Edit:***
    *   **Fixed values:** delete the `pauseIntake`, `resumeIntake` and `intakeState` row. Replace the `INTAKE_START_PAUSED` row with `INTAKE_PAUSED`: "`true` holds both intakes. Set in the overlay's ConfigMap, so changing it is a reviewed Git change that restarts the worker. `true` in production until go-live smoke checks pass, and during a restore."
    *   **Intake design:** the diagram's first step becomes "`INTAKE_PAUSED` set? yes → the health check fails and retries". The Pause rule becomes: "**Pause:** the `INTAKE_PAUSED` setting holds both loops before they take a message. It is stored in Git, not Temporal, so a restore cannot clear it."
    *   **Backup and restore runbook** (replaces lines 436-442):
        1.  Merge a recovery change to the overlay: set `INTAKE_PAUSED=true` and scale `web`, `worker` and `cloudflared` to zero. If a node failed, move the ledger to the other database node with a new volume claim. Make the matching Homelab change to stop the Temporal services and move Temporal Postgres. Argo CD keeps everything stopped, because the change is in Git.
        2.  Restore the ledger and Temporal databases from the same backup hour.
        3.  Start the Temporal services and pause every schedule with the Temporal CLI. Then start `worker`, `web` and `cloudflared`, still with `INTAKE_PAUSED=true`.
        4.  Run the comparison report in the worker image.
        5.  Fix or re-enter each listed case by hand through the running app.
        6.  Unpause the schedules, then merge a change that sets `INTAKE_PAUSED=false`.
    *   **CUJ 6, the Rollout requirement, `intake-control.ts` (line 719), the prod config patch (line 820) and section 6 step 3:** replace "pause signal" and "send `resumeIntake`" with the setting change. `bootstrap` must not change a schedule's paused state when it updates schedules.
    *   **Trade-off to record:** pausing takes a Git merge and a worker restart instead of a signal. Approvers can reach the app during step 5. The not-polling alarm fires while intake is held.

### [Item 2] Z2 [`egm-inventive-catalyst`] - Severity: Major

*   **Affected Scope:** [Lines 74-76](../kubernetes-deployment.md#L74-L76) (Tested recovery goal), runbook, Alternative J
*   **Discrepancy Description:** A submission processed after the last backup is deleted from SQS and missing from both restored databases. The comparison report cannot list it, and the applicant has no reason to resubmit.
*   **Rationale:** "Fixed or re-entered by hand" cannot apply to work nobody can see.
*   ***AI Suggestion:*** PROPOSE FIX (Option A: record the gap)
* ***Justification:*** The finding is valid. The brief records that these workloads are not ultra-critical and that an hour of data loss is accepted (`concepts_brief.md`, "Decisions made after the review"). The design does not yet say that lost submissions are undetectable. Option A records that fact at no cost. Option B (a replay queue) recovers the submissions but holds personal data in a second queue and adds IAM rights and a command.
*   ***Proposed Edit:*** Add to the Tested recovery goal and the runbook: "Submissions taken from a queue after the last backup are lost and do not appear in the comparison report. After a restore, the digital team tells users the time window and asks anyone who submitted during it to submit again."

### [Item 3] Z3 [`egm-inventive-catalyst`] - Severity: Major

*   **Affected Scope:** [Line 738](../kubernetes-deployment.md#L738) (`restore-report`), runbook step 4, verification check (911-912)
*   **Discrepancy Description:** The report checks only that a case exists on both sides. A case at different revisions passes, and then fails at the approver's next decision.
*   **Rationale:** The few-minute gap between backups makes this likely after any restore.
*   ***AI Suggestion:*** PROPOSE FIX
*   ***Justification:*** Checked: `packages/persistence/src/training-fund-repository.ts:72,79` throws on both conditions. The workflow already exposes a `trainingFundState` query (`apps/worker/src/workflows/training-fund/workflow.ts:9`), and its revision is approvals plus payment (`workflow.ts:65`). Under item 1 the worker is running at runbook step 4, so a query is enough, and parsing history (the reviewer's suggestion) is not needed.
*   ***Proposed Edit:*** Runbook step 4 and the `restore-report.ts` row become: "lists open ledger cases with no workflow, running workflows with no ledger case, and Training Fund cases whose ledger revision differs from the revision that the workflow's `trainingFundState` query returns. It prints only IDs and revisions."

### [Item 4] Z4 [`egm-zoom-out`, `egm-inventive-catalyst`] - Severity: Major

*   **Affected Scope:** [Lines 334-357](../kubernetes-deployment.md#L334-L357) (Intake design), Fixed values (661-662), Capacity budget
*   **Discrepancy Description:** Each idle poll records two activities. That comes to about 100,000 history events a day per environment, or about 3 million over 30-day retention, with no submissions.
*   **Rationale:** Storage and backup growth driven by time, not by work, and nowhere sized.
*   ***AI Suggestion:*** PROPOSE FIX
*   ***Justification:*** Checked: the receive uses a 20-second long poll (`apps/worker/src/activities/activity-notification.ts:18`). The brief's note that retries do not add history is accurate, but it covers outages, not successful idle polls. A single heartbeating activity fixes this. With item 1, pause is a setting the activity reads itself, so the cancellation work the reviewer warned about is not needed.
*   ***Proposed Edit:*** Replace the health-check and receive steps with one `waitForMessage` activity. It checks `INTAKE_PAUSED` and ledger health, throws to Temporal's retry policy if either fails, long-polls SQS while both pass, heartbeats between polls, and returns only when it holds a message. Fixed values: a 10-minute attempt timeout, a 60-second heartbeat timeout, and retries without limit from 5 to 60 seconds apart. Continue-as-new after 100 messages, not 100 polls. History then grows only with messages.

### [Item 5] Z5 + C8 [`egm-zoom-out`, `egm-inventive-catalyst`, `egm-comprehension`] - Severity: Major

*   **Affected Scope:** [Line 404](../kubernetes-deployment.md#L404) and Alarms (413-423), `alarms.tf` (682), `terraform.tf` (676)
*   **Discrepancy Description:** CloudFront alarms must live in `us-east-1`, but the topic is in `eu-west-1`. A 5xx-rate alarm stays silent with no traffic or when Access returns 401 or 403. The text says all resources are in `eu-west-1` (C8).
*   **Rationale:** The visible-failures goal is not met.
*   ***AI Suggestion:*** PROPOSE FIX
*   ***Justification:*** Checked: the existing CloudFront alarm uses `provider = aws.us_east` (`DistrictInfrastructure/modules/cloudfront-distribution/members-monitoring.tf:2`), and the topic uses the default provider (`DistrictInfrastructure/monitoring.tf:1`). Probing the ready route tests the whole path, including the token and the ledger.
*   ***Proposed Edit:*** Line 404 becomes "All AWS resources are in `eu-west-1`, except the CloudFront certificate, health checks and CloudFront alarms, which AWS requires in `us-east-1`." Replace the App unreachable row with "a Route 53 health check of `/api/health/ready` on the public hostname fails for 5 minutes". Add a `us-east-1` topic that emails the digital team mailbox, and move the 5xx alarm onto it as a second signal.

### [Item 6] Z6 [`egm-zoom-out`] - Severity: Major

*   **Affected Scope:** [Lines 215-216](../kubernetes-deployment.md#L215-L216), Safe releases goal, Releases and rollback, CUJ 5
*   **Discrepancy Description:** `K8S/base` changes reach test and production in the same merge, so the test gate covers only image digests.
*   **Rationale:** The claim "a change reaches an environment only when its overlay changes" is false for base changes.
*   ***AI Suggestion:*** PROPOSE FIX (Option A: a `production` branch)
*   ***Justification:*** Option A: the production Application tracks a `production` branch, and a release is one reviewed merge from `main`. That carries base changes and digests together, keeping D6's "one reviewed change". Option B pins `targetRevision` to a commit in Homelab, which splits each release across two repositories. Option C keeps the current setup, corrects the claim and records the risk.
*   ***Proposed Edit (Option A):*** Lines 215-216 become: "Test deploys from `main`. Production deploys from the `production` branch, so base and overlay changes reach production only through a reviewed merge from `main`." Update CUJ 5, Releases step 3 and the Homelab `district-workflow-prod.yaml` row to match. Rollback reverts that merge.

### [Item 7] Z7 [`egm-zoom-out`] - Severity: Major

*   **Affected Scope:** [Lines 292-295](../kubernetes-deployment.md#L292-L295), Fixed values (667-668), `migrate.ts` (737), `database-roles.ts` (756)
*   **Discrepancy Description:** Hand-kept table lists and grants reapplied after each migration can drift from the schema. The repository already uses an append-only trigger.
*   **Rationale:** An existing pattern does the job with fewer parts.
*   ***AI Suggestion:*** PROPOSE FIX (Option A: triggers and DELETE by default)
*   ***Justification:*** Checked: `submission_immutable` is at `packages/persistence/migrations/0005_workflow_definitions_and_task_data.sql:203-204`. A trigger also blocks the migrate role, which grants cannot do. Option A gives `district_app` DELETE on non-audit tables. That adds little risk beyond the UPDATE right it already has, and it removes both table lists and the post-migration grant step. Option B keeps the current design.
*   ***Proposed Edit (Option A):*** Add an append-only trigger for `training_fund_transitions` in a new migration. `db-roles` sets default privileges of SELECT, INSERT, UPDATE and DELETE for `district_app`. Delete the "Audit tables" and "Tables needing delete" rows, the reapply-grants sentence and the `migrate.ts` grant step. Update the `database-roles.test.ts` row to test the triggers.

### [Item 8] Z8 [`egm-zoom-out`] - Severity: Major

*   **Affected Scope:** Alternatives Considered (509-607)
*   **Discrepancy Description:** The CloudFront, Cloudflare Access and Tunnel route has no recorded alternative.
*   **Rationale:** It is the largest new architecture choice in the design.
*   ***AI Suggestion:*** PROPOSE FIX (the author confirms the reason)
*   ***Justification:*** The finding is valid. The brief gives one fact: `lbdscouts.org.uk` is on Route 53 (`concepts_brief.md:314`). The full reason for rejecting the alternative is the author's to state.
*   ***Proposed Edit:*** Add "Alternative L: Serve the public hostname from Cloudflare directly". Pros: one vendor, no service token, no second hostname. Cons: `lbdscouts.org.uk` is on Route 53, so either the zone moves to Cloudflare or the app uses a different public domain, which changes the Cognito callback and the fixed hostnames. Reason for rejection: *[author to confirm]*.

### [Item 9] C5 [`egm-comprehension`] - Severity: Major

*   **Affected Scope:** [Lines 622-623](../kubernetes-deployment.md#L622-L623) and 876
*   **Discrepancy Description:** "Smoke checks" are never defined.
*   **Rationale:** An operator cannot tell when to release intake in production.
*   ***AI Suggestion:*** PROPOSE FIX
*   ***Proposed Edit:*** Add a "Production smoke checks" list under the Verification Plan: the ready route responds through the public hostname; a production user can sign in, and a user outside the group is refused; the first member sync finished; `bootstrap` created every schedule; both intake workflows are running and held; Temporal retention is 30 days; the first encrypted backup of each database succeeded.

### [Item 10] C7 [`egm-comprehension`] - Severity: Major

*   **Affected Scope:** [Lines 161-162](../kubernetes-deployment.md#L161-L162), 211, 438
*   **Discrepancy Description:** "Database node" is undefined, and "the other database node" has no stated target.
*   **Rationale:** The restore target for production is unclear.
*   ***AI Suggestion:*** PROPOSE FIX
*   ***Justification:*** The brief records that `node3` and `node4` are the only nodes with database SSDs, both already host sibling databases, and both production databases share one node (D3).
*   ***Proposed Edit:*** Add under Environments: "`node3` and `node4` are the only nodes with local database SSDs, and both already host sibling databases. If `node3` fails, production is restored onto `node4`, next to the test databases. The restore rehearsal confirms that `node4` has room for both."

### [Item 11] C1, C2, C3, C4, C9, C10, C11, C12, C14, C15, C16 [`egm-comprehension`] - Severity: Major and Nit

*   **Affected Scope:** Overview
*   **Discrepancy Description:** Project terms are used without definition.
*   **Rationale:** A new reader cannot follow the restore, intake or backup sections.
*   ***AI Suggestion:*** PROPOSE FIX
*   ***Proposed Edit:*** Add a "Terms" table after the Overview:
    *   **Ledger:** the app's own PostgreSQL database, and the authority for business state.
    *   **Case:** one Training Fund application or activity notification, with its ledger rows and its Temporal workflow.
    *   **Intake:** the worker loop that moves queue messages into cases.
    *   **Databasus:** the cluster's existing PostgreSQL backup service, defined in `Homelab/K8S/Databasus`. It connects to each database and writes backups to TrueNAS.
    *   **Training Fund routing file:** a JSON file naming the three approvers and the treasurer who receive Training Fund tasks.
    *   **`persistState`:** the Training Fund workflow option that writes each state change to the ledger through `persistTrainingFundState`.
    *   **Member sync:** a daily 03:00 workflow that imports district members from the District Team API. Sign-in needs it, because a user's email must match an imported member.
    *   **Activity notification queue:** filled by the members area website when someone submits an activity notification. It already exists for each environment.
    *   **Training Fund gateway and action list:** the web app's connection to Training Fund workflows, and the page that lists an approver's pending tasks.
    *   **Digital team:** the district volunteers who run these systems. They also act as the operator in the CUJs.
    *   **Strict service token mode:** a Cloudflare Access setting that refuses any request without a valid service token, instead of offering a sign-in page.
    *   **1Password items:** `OnePasswordItem` resources, which the 1Password operator already used by the sibling apps turns into Kubernetes Secrets.
    *   **Two domains:** public hostnames use `lbdscouts.org.uk`, which is on Route 53. Origin hostnames use `lbd.org.uk`, which is on Cloudflare, as a Cloudflare Tunnel needs.

### [Item 12] Z10 [`egm-inventive-catalyst`] - Severity: Nit

*   **Affected Scope:** [Lines 458-459](../kubernetes-deployment.md#L458-L459)
*   ***AI Suggestion:*** PROPOSE FIX
*   ***Justification:*** Rollback can stall workflows that progressed on new workflow code. One sentence records this without adding CI work.
*   ***Proposed Edit:*** Add: "A release that changes workflow code is roll-forward only once production workflows have run on it, because the previous image may not replay their history."

### [Item 13] Z11 [`egm-inventive-catalyst`] - Severity: Nit

*   **Affected Scope:** Open question (110-111), verification check (905)
*   ***AI Suggestion:*** PROPOSE FIX
*   ***Justification:*** Checked: the gateway sets a 15-second deadline (`packages/integrations/src/training-fund/gateway.ts:26`), so approvers hit that limit before CloudFront's 60 seconds.
*   ***Proposed Edit:*** The open question and the check test approvals against the web app's 15-second Temporal deadline, with the CloudFront timeout kept above it.

### [Item 14] Z12 [`egm-zoom-out`] - Severity: Nit

*   **Affected Scope:** [Lines 383-386](../kubernetes-deployment.md#L383-L386)
*   **Discrepancy Description:** The approval signal is an unproven optimisation.
*   ***AI Suggestion:*** CONTEST
*   ***Justification:*** The brief's M9 records the reason: each open case polls the ledger every 30 seconds, which drives Temporal's size, and the fix is to send the existing signal and lengthen the poll (`concepts_brief.md:149`). The workflow already handles `activityApprovalChanged` (`apps/worker/src/workflows/activity-notification.ts:44`), so the cost is a gateway call and a route change. Without the signal, every approval waits up to 5 minutes before the case moves on.
*   ***Proposed Edit:*** None.

### [Item 15] Z13 [`egm-zoom-out`] - Severity: Nit

*   **Affected Scope:** [Line 735](../kubernetes-deployment.md#L735), 810
*   ***AI Suggestion:*** PROPOSE FIX
*   ***Justification:*** Checked: the member sync allows `workflowExecutionTimeout: '2 hours'` (`apps/worker/src/commands/schedule-member-sync.ts:15`), but the Job deadline is 20 minutes.
*   ***Proposed Edit:*** `bootstrap.ts` triggers the first member sync and does not wait for it. The smoke checks confirm it finished (item 9).

### [Item 16] Z15 [`egm-zoom-out`] - Severity: Nit

*   **Affected Scope:** Lines 408, 423, 682
*   ***AI Suggestion:*** PROPOSE FIX
*   ***Justification:*** Checked: `modules/sqs-queue` already creates a dead-letter alarm when `alarm_notification_topic_arn` is set (`DistrictInfrastructure/modules/sqs-queue/main.tf:35-52`).
*   ***Proposed Edit:*** The Training Fund queue row passes the topic to `modules/sqs-queue`. `alarms.tf` adds a dead-letter alarm only for the activity queue.

### [Item 17] Z16 [`egm-zoom-out`] - Severity: Nit

*   **Affected Scope:** Lines 797, 823
*   ***AI Suggestion:*** PROPOSE FIX
*   ***Justification:*** Both sources exist: `district-team/.github/workflows/ci.yml` and `DistrictBadges/K8S/scripts/generate-1password-items.sh`. The 1Password Terraform provider idea was not checked and is left out.
*   ***Proposed Edit:*** The `ci.yml` row starts from the `district-team` CI image jobs. The script row starts from the DistrictBadges script.

### [Item 18] Z17, C13, C17, C18, C19 [`egm-zoom-out`, `egm-comprehension`] - Severity: Nit

*   **Affected Scope:** Lines 359-363, 326, 815/819, 652-653, 262
*   ***AI Suggestion:*** PROPOSE FIX
*   ***Proposed Edit:***
    *   Z17: replace the breaker table with "While the ledger is down, the activity keeps retrying, so no messages are received. The first successful retry resumes intake."
    *   C13: delete "as the Badges workers do".
    *   C17: add to the App stack section that each overlay adds a `test-` or `prod-` prefix to resource names.
    *   C18: section 6 paths include the repository name, so change the convention note to "sections 1 and 2".
    *   C19: list the schedules that `bootstrap` applies: member sync, task digest, response reminders and award reminders.

### [Not walked through] Z14 [`egm-zoom-out`] - Severity: Nit

*   **Discrepancy Description:** The worker heartbeat adds little, because fatal errors already end the process.
*   ***AI Suggestion:*** DECLINE
*   ***Justification:*** The heartbeat is small, and it catches a stuck event loop, which a process exit does not. Recorded with no change.

## Resolution

* Items 1-13 and 15-18 were accepted and applied to `../kubernetes-deployment.md`.
*   Item 17 was revised at the author's request: Terraform generates the secrets and writes them to 1Password through the existing `1Password/onepassword` provider, replacing the item script.
*   Item 14 (Z12): the contest was upheld, and the approval signal stays.
*   Z14: declined, with no change.

Status: resolved

---

# Stage 7 round 1: resolution plan

Findings are in `critic_report.md` (K1-K50).

## CONTEST

*   **K1, "Rejected by author:".** The EGM drafting template requires this wording (`skills/egm-draft/references/design_doc.md:100`). The author made each decision, so no maintainer is being quoted without a link. The fix for K2 still adds a real reason to each entry.
*   **K15, H3 sections under the NFRs.** The template places Additional Resources and Future Improvements here.
*   **K35, NFRs after the Alternatives.** This is the template's section order.

## PROPOSE FIX (Major)

*   **K2:** rewrite the Reason lines for A, B, C, E and J around the deciding trade-off from Cons.
*   **K3:** add `## Risks and Mitigations` after the NFRs, as a risk, impact, mitigation and residual table. Rows: unenforced NetworkPolicy, chart or k3s incompatibility, Temporal memory over budget, the fixed 128 shards, secrets in Terraform state, service token expiry, roll-forward-only workflow releases, lost submissions after a restore, personal data in Temporal, real member data in test, and the single worker if K9 is accepted.
*   **K4:** step 1 of the recovery change adds a `recovery` Kustomize component that removes the `db-roles`, `migrate` and `bootstrap` Jobs. Step 6 removes it. The rehearsal check adds "the recovery sync is clean".
*   **K5:** start the Temporal services with `worker` still at zero, and pause the schedules first. The report reads each Training Fund revision from workflow history through the client, so it needs no worker. This replaces the query from item 3. Record that restored timers resume once the worker starts, so some task emails and reminders may be sent twice, and include that in the message to users.
*   **K6:** build the app ConfigMap with a Kustomize `configMapGenerator`, so a change to `INTAKE_PAUSED` rolls the worker.
*   **K7:**
    *   Generate the encryption key with `random_id` as 32 bytes of hex, and the role passwords with `random_password` with `special = false`.
    *   The encryption key is not rotated at launch, because the code has one key and no fallback. Multi-key decryption goes to Future Improvements.
    *   Rotating a signing key invalidates task links already emailed.
    *   Role password rotation means apply Terraform, then force an Argo sync so `db-roles` runs.
    *   The `OnePasswordItem` resources carry `operator.1password.io/auto-restart: "true"`, as the sibling apps do.
*   **K8:** a rollback is a forward pull request on `main` that restores the previous digests, merged into `production`. Update CUJ 5 and the NFRs.
*   **K9:** **author decision.** Option A is two production worker replicas with a PodDisruptionBudget, adding 256 MiB. Option B is to keep one replica, record the risk, and change the restart check.
*   **K10:** Databasus sends failure notifications to the digital team mailbox (to be confirmed in Databasus). `db-roles` grants the Databasus user `SELECT` by default on tables that `district_migrate` creates.
*   **K11:** store the Databasus backup encryption key in 1Password. The rehearsal decrypts a backup from the TrueNAS replica without the live Databasus state.
*   **K12:** state the sync order and NetworkPolicy isolation as intended behaviour, each confirmed by its Open Question and test check.
*   **K13:** replace the sentence with "The comparison report lists cases that changed in the gap between backups."
*   **K14:** replace "not ultra-critical" with the tolerance from Goals: up to one hour of data loss, recovery within one working day, and an outage accepted when the home connection fails.
*   **K16:** make the App stack, Alarms and Merge order labels H4 headings.

## PROPOSE FIX (Nit)

Apply as the reviewers suggest:

*   K17 to K32, K34 and K36 to K48.
*   K38: add a count column.
*   K42: select pods by label.
*   K45: the readiness probe uses the live route, and Route 53 keeps the ready route.
*   K47: add a 30-day expiry reminder for the service token and the CloudFront allowed methods.
*   K48: create the alarms with actions disabled until go-live.

**Author input needed:**

*   **K33:** drop "being explored". Should the Cloudflare limitation say that Cloudflare reaches CloudFront only through CNAME flattening, not a native alias?
* **K37:** remove `concepts_brief.md` from Additional Resources, or commit it.
*   **K49:** accept real member data in test as a recorded risk, or restrict the `workflow-test` group.

## Round 1 decisions

*   Contests upheld: K1, K15 and K35.
*   K2 accepted. Alternative C says "about 1 GiB more memory requests". Alternative H's reason was also updated, because audit protection now comes from triggers.
*   K3 accepted, with K9 and K49 rows filled in.
*   K4 accepted in narrowed form: the recovery component removes only `migrate` and `bootstrap`, and `db-roles` still runs so the roles exist before the restore.
*   K5 Option A: the report reads revisions from history with no worker, the runbook gains a step that starts the app with intake still paused, and schedules get a 1-minute catch-up window. This replaces the `trainingFundState` query from Stage 5 item 3.
*   K6, K7, K8, K10 and K11 accepted.
*   K9 Option A: two production worker replicas with a PodDisruptionBudget.
*   K12, K13, K14 and K16 accepted.
* Nits K17-K50 accepted. Author answers: K33 drops "being explored" and keeps the author's aliasing statement, K37 removes `concepts_brief.md`, and K49 limits `workflow-test` to the digital team and records the residual risk.
*   K39 was applied only to lines this round touched, plus the two longest lines.

Status: resolved

---

# Stage 7 round 2: resolution plan

Findings are in `critic_report.md` round 2 (R1-R52).

## PROPOSE FIX (Major)

*   **R1:** "Rejected by author: keeping personal data out of history needs a Training Fund workflow and test redesign before go-live, plus a payload codec key to manage. The author accepts personal data in Temporal with encrypted backups, private network access and 30-day retention instead."
*   **R2:** "together with the AWS keys, queue URLs and tunnel token it also creates, and the Cognito secret it already creates".
*   **R3:** cite the procedures as written by the Detailed Plan section 5 rows (`docs/operations/runbook.md`) and section 1 (`modules/workflow/README.md`).
*   **R4:** an external heartbeat that is always present. After each successful backup, Databasus calls a webhook that publishes a CloudWatch metric, and a CloudWatch alarm with missing data treated as breaching fires when no backup has succeeded for 2 hours. The digital team owns it. Databasus failure emails stay as the fast signal. **Not verified:** that Databasus can call a success webhook. If it can't, a small CronJob in the Databasus namespace pushes the age of the newest file on the TrueNAS dataset.
*   **R5:** backups run at minute 30 of each hour, in the order ledger, Temporal, visibility. The gap is expected to be under 5 minutes and is measured in test. Use the same wording in the Goals, NFR and backup sections.
*   **R6:** the ledger allow list includes Databasus, by namespace and pod label.
*   **R7:** the Temporal Postgres bundle runs the same default `SELECT` grant for the Databasus user, and a check confirms a backup after a Temporal chart upgrade.
*   **R8:**
    *   Temporal Postgres goes in an earlier sync wave than the chart's schema Jobs.
    *   A Temporal recovery override disables the schema Jobs during a restore.
    *   The Argo ordering Open Question and the first-install check cover the Temporal Application too.
    *   This becomes a Blocker if the chart is confirmed to use Helm hooks.
*   **R9:** **author decision.**
    *   **Option A (recommended):** `waitForMessage` returns `null` with no error after about 9 minutes idle, and the loop calls it again. That adds about 7 history events an hour per idle intake, so any failure on the pending activity is a real problem.
    *   **Option B:** a 24-hour attempt timeout with liveness from the 60-second heartbeat only.
*   **R10:** an alarm table column for statistic, period and missing data. Not-polling is `breaching`; backlog and dead-letter are `notBreaching`. A check confirms the not-polling alarm stays in ALARM after 6 hours with intake stopped.
*   **R11:** add a `restore-report` Job to the recovery component only, with the Job pod label, the runtime database URL and the Temporal address. Step 4 runs it.
*   **R12:** **author decision** on the mitigation. Option A is a pre-merge `main..production` diff in the rollback procedure, with anything unreleased reverted on `main` first. Option B is that every merge to `main` is reviewed as a production change. Add a risk row either way.
*   **R13:** CI runs on GitHub-hosted runners (arm64 hosted runners for the images), as `district-team` does, never on the in-cluster scale set. Add a risk row: "privileged in-cluster workloads (the runner scale set) can bypass NetworkPolicy; residual accepted, as only trusted repositories use it." Change the NetworkPolicy row's residual from "None".
*   **R14:** the PodDisruptionBudget is in the prod overlay only.

## PROPOSE FIX (Nit)

Apply all the Nits (R15-R52) as the reviewers suggest. Specific choices:

*   **R16:** keep the two extra rules, because they separate the main parts.
*   **R46:** note that the Training Fund dead-letter alarms are live from creation, which is harmless before go-live.
*   **R47:** make the alarm-actions switch per environment, so test proves delivery.
*   **R48:** give `bootstrap` its own small 1Password item with only the Temporal settings.
*   **R50:** add a one-line monthly AWS cost estimate, marked as an estimate.

Status: open
