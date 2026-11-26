# Stage 7: Critic Review Report, round 1

* **Target:** `../kubernetes-deployment.md`, FeatureRange lines 1-739 (up to `## Detailed Implementation Plan`)
*   **Reviewers:** Design Critic (`egm-design`, feature-spec-standard), Structural (`egm-structural`, feature-spec-standard), Style (`egm-style`). All three completed.
*   **Result after deduplication:** 1 Blocker, 15 Major and 34 Nit findings
* **Round status:** not clean. Several Majors were open. All were resolved in this round; see `goldfish_review_report.md`.

## What was checked

The Design Critic read the worker, persistence, integration, DistrictInfrastructure and Databasus code. I rechecked these claims myself:

*   `RESPONSE_ENCRYPTION_KEY` must be 64 hex characters and there is only one key (`packages/persistence/src/response-crypto.ts:6`).
*   New Training Fund workflows take approvers from the `training-fund-approvers` directory role (`apps/worker/src/workflows/training-fund/workflow.ts:21-25`).
*   `modules/public-website/members.tf:32-34` already exports `activity_notifications`.
*   Sibling `OnePasswordItem` resources use the `operator.1password.io/auto-restart: "true"` annotation, for example in `DistrictBadges/K8S/base/secrets/one-password-item.yaml:7`.

These remain **unverified**: chart 1.8.0 on k3s, how Databasus restores into a database that already has objects, and whether Cloudflare Access sets a cookie in strict mode.

The EGM drafting template (`skills/egm-draft/references/design_doc.md`) is the source of two disputed structural points. It requires the `Rejected by author:` wording, and it places Additional Resources and Future Improvements as H3s after the NFRs.

## Blocker

| ID | Raised by | Scope | Finding |
| --- | --- | --- | --- |
| K1 | Structural, Design | Every Reason for Rejection (589-690) | "Rejected by author:" with no linked issue, discussion or PR breaks the standard's attribution rule. |

## Major

| ID | Raised by | Scope | Finding |
| --- | --- | --- | --- |
| K2 | Style, Structural, Design | Alternatives A, B, C, E, J | The Reason line repeats the decision. The deciding trade-off is only in Cons. |
| K3 | Structural, Design | Whole FeatureRange | There is no Risks & Mitigations section. Risks are scattered, and several have no mitigation: the single worker, secrets in Terraform state, unproven NetworkPolicy, the chart pin, real member data in test. |
| K4 | Design | Restore steps 1-2, sync waves | The recovery change triggers a sync. That sync runs `db-roles` and `migrate`, which build a schema on the new empty claim before the restore. It also runs `bootstrap`, which fails because Temporal is stopped, so the recovery sync ends as Failed. |
| K5 | Design | Restore steps 3-4 | The `trainingFundState` query needs a running worker. Once the worker starts, restored timers and activities run before the report: emails are re-sent, reminders fire, and `persistTrainingFundState` can hit ProjectionConflict. Schedules can also fire catch-up runs before the CLI pause. |
| K6 | Design | Pause rule, go-live, restore step 6 | `INTAKE_PAUSED` is read when the worker starts, but a plain ConfigMap change does not restart the worker. Merging the change does nothing until the pod restarts for some other reason. |
| K7 | Design, Style | Secrets, rotation (356-366) | `random_password` cannot produce the 64-hex encryption key. Role passwords inside database URLs need URL-safe characters. Rotating the encryption key breaks all existing ledger ciphertext, and nothing keeps the previous value. Rotating a signing key invalidates links already emailed. Role password rotation needs a `db-roles` sync. The design does not name what restarts pods. |
| K8 | Design | Releases and rollback, NFR Rollback, CUJ 5 | Reverting the merge on `production` makes Git treat the reverted commits as already merged, which damages the next merge from `main`. |
| K9 | Design | `worker` replicas (290) | One worker pod is a single point of failure for every workflow, both intakes and approvals. The design's own restart check expects approvals to survive a restart. |
| K10 | Design | Visible failures, Backup access | Backup failures raise no alert. The Databasus user's read access to tables added later is tested but never granted. |
| K11 | Design | Backup and restore | The design does not say where the Databasus backup encryption key is kept. If it exists only in Databasus state on the cluster, the replicated backups cannot be decrypted after a cluster loss. |
| K12 | Style | Sync order (302, 314-315), CUJ 5, Alt G; NetworkPolicy (274-279, 444, 702), Alt C | Behaviour listed as unproven in Open Questions is stated as fact elsewhere. |
| K13 | Style | Line 483 | "The restore process must allow for that gap" names no action. |
| K14 | Style | Alternative D | "Not ultra-critical" is subjective. The measurable tolerance is already in Goals. |
| K15 | Structural | 714-737 | Additional Resources and Future Improvements are H3s nested under the NFRs. |
| K16 | Structural | App stack labels (302-373, 461, 570) | Run-in bold labels act as headings, with inconsistent punctuation. |

## Nits

| ID | Raised by | Scope | Finding |
| --- | --- | --- | --- |
| K17 | Style, Structural | 94-97 and 504-507; 525-531 and 710-712 | The lost-submissions text and the rollback rule each appear twice. |
| K18 | Style | 26-27, 65 | "First application with public access" overstates the evidence. The brief says only that no public route was found. |
| K19 | Style | 92-93, 706 | "At most about one hour" uses two hedges. |
| K20 | Style | 99 | "Longer than 14 days" should state 30 days. |
| K21 | Style | 265-266 | "Low-volume" is unmeasured. |
| K22 | Style | 257-258 | The arm64 server image claim has no source. |
| K23 | Style | 415-416 | The record retry limit is a fragment with no numbers. |
| K24 | Style | 404-405 | Repeats the diagram and the wait rule. |
| K25 | Style | 377 vs Non-Goal 111 | "Same loop" sounds like the rejected generic framework. |
| K26 | Style | Throughout | Mixed terms: held/released versus paused for intake, and four names for the ledger. |
| K27 | Style | 446-447, 459, 136-137 | "Documented procedure" refers to documents that don't exist yet. |
| K28 | Style | 476-477 | The SES caveat gives no response. |
| K29 | Style | 509-510 | Defensive wording about the rehearsal not testing the keys. |
| K30 | Style | 559 | "38 GiB free" has no date or basis. |
| K31 | Style | 703-705, 329-330 | Passive "is accepted" hides who accepts. |
| K32 | Style | Alternatives A, G, J | "Paradigm", "simple rule", "complex code". |
| K33 | Style | Alternative L | "Being explored" repeats Future Improvements. The CloudFront aliasing claim is unqualified, given Cloudflare's CNAME flattening. |
| K34 | Style | 13-14, 49-50 | "Runs only on a developer machine" appears twice. |
| K35 | Structural | 581-712 | The NFRs come after the Alternatives. |
| K36 | Structural | 709, 183 | "Verification Plan" and "restore runbook" are not linked. |
| K37 | Structural | 718-723 | Additional Resources mixes path bases, and `concepts_brief.md` is untracked in a public repository. |
| K38 | Structural | 547-557 | Capacity rows use mixed bases (per replica, both replicas, each). |
| K39 | Structural | Various | Some prose wraps at 85-90 columns. |
| K40 | Structural | 131-133 | The approval-deadline question includes a partial answer. |
| K41 | Design | CUJ 3, Protected intake goal | "No added receives" is slightly overstated. A message received as the ledger fails gains one receive. |
| K42 | Design | NetworkPolicy | The policies select whole namespaces, so `cloudflared` can reach Temporal and the ledger. |
| K43 | Design | Terms, routing file | New workflows take approvers from the `training-fund-approvers` directory role. The file mainly supplies the treasurer. |
| K44 | Design | Goal, protected personal data | The goal names only Temporal backups, but all three databases are encrypted. |
| K45 | Design | Web health checks | The ready probe depends on the ledger, so a short ledger outage marks every web replica unready. |
| K46 | Design | Restore report | "Workflows with no ledger case" relies on the visibility database, which may drift after a restore. |
| K47 | Design | Various | Operational gaps: how the Temporal CLI is reached, the CloudFront allowed methods, a noisy 5xx alarm at low traffic, no reminder before the service token expires, Cloudflare bot features on CloudFront egress. |
| K48 | Design | Merge order | Alarms fire from the `DistrictInfrastructure` merge until go-live. |
| K49 | Design | Test environment | Member sync puts real member data into test. |
| K50 | Design | Capacity budget | Covers memory only: no CPU, and no hook or schema Jobs. |

---

# Stage 7: Critic Review Report, round 2

*   **Target:** FeatureRange lines 1-842
*   **Reviewers:** Design Critic, Structural and Style all completed.
*   **Result after deduplication:** 0 Blocker, 14 Major and 38 Nit findings. Three re-raised settled points were dropped.
*   **Round status:** not clean.

I checked these claims myself:

*   The in-cluster runner scale set runs privileged `dind` pods (`Homelab/K8S/ArgoCD/apps/apps/github-actions-runners-lbdistrictscouts.yaml:29-33`). The `district-team` CI uses GitHub-hosted `ubuntu-24.04` runners.
*   `modules/sqs-queue` sets `treat_missing_data = "notBreaching"` and has no `actions_enabled` input (`main.tf:45-47`).
*   The workflow module README says no runtime principal is created (`README.md:206`).
*   `docs/operations/` does not exist.

These remain **unverified**: whether chart 1.8.0 runs its schema Jobs as Helm hooks, and how long AWS keeps publishing SQS metrics for an idle queue.

## Major

| ID | Raised by | Scope | Finding |
| --- | --- | --- | --- |
| R1 | Structural, Style, Design | Alternative K reason | The reason only restates what is accepted. The trade-off is only in Cons. |
| R2 | Style | Secrets, Terraform | "it already creates" is wrong. Only the Cognito secret exists today. The AWS keys, queue and tunnel are all new. |
| R3 | Style | Public route, Access keys | Rotation procedures are cited in `docs/operations/runbook.md` and `modules/workflow/README.md`. Neither exists yet. |
| R4 | Style, Design | Visible failures goal, backup alerts | Databasus runs inside the cluster and emails only when a backup fails. A stopped Databasus sends nothing. The age check is optional and has no owner or location. |
| R5 | Style | Backup timing | The gap between backup jobs is unbounded and described three ways. The backup minute is not given. |
| R6 | Design | Ledger NetworkPolicy (public route table) | The ledger allow list leaves out Databasus, which would break ledger backups. |
| R7 | Design | Temporal databases | Temporal upgrades can add tables, but there is no default grant for the Databasus user on Temporal Postgres. |
| R8 | Design | Temporal stack | No sync order is given for the chart's schema Jobs against Temporal Postgres. A restore has no recovery override for them, unlike the ledger's `migrate`. The Open Question covers only the app. |
| R9 | Design | `waitForMessage` timeouts | With a 10-minute attempt timeout on an idle queue, every attempt fails. A healthy intake always shows a failure, so CUJ 4's signal is lost. Backoff adds up to a minute, and a message received at the timeout gains an extra receive. |
| R10 | Design | Alarms | Statistic, period and missing-data handling are not given. With `notBreaching`, a dead intake's not-polling alarm can return to OK once SQS stops publishing metrics. |
| R11 | Design | Restore step 4 | No manifest runs the report. An ad hoc pod lacks the labels the NetworkPolicies need and the secrets the report uses. |
| R12 | Design | Rollback | A rollback merge also carries every unreleased change on `main` into production. This is not listed as a risk. |
| R13 | Design | CI and Security NFR | The CI runner is unstated. The cluster's privileged in-cluster runners would let a fork PR on this public repository bypass NetworkPolicy. "Residual: None" overstates the isolation. |
| R14 | Design | Worker PodDisruptionBudget | `minAvailable: 1` with one test replica blocks node drains. |

## Nits

| ID | Raised by | Finding |
| --- | --- | --- |
| R15 | Structural | Alternative G's reason doesn't name the PreSync option's cost (a separate data Application). |
| R16 | Structural | Extra horizontal rules at lines 192 and 649, compared with the template. |
| R17 | Structural, Style, Design | Risks table: inconsistent residual values ("—", a fallback in the residual column), "grows a lot" has no figure, and "share the database node pool" is unclear. |
| R18 | Structural | Bold labels put the colon inside the bold, unlike the template. |
| R19 | Structural | `modules/sqs-queue` and `modules/workflow/README.md` have no `DistrictInfrastructure/` prefix. |
| R20 | Structural | The Environments table has no worker replicas row. |
| R21 | Structural | The NFRs have no performance entry. |
| R22 | Style | "first application to need one" still overreaches. |
| R23 | Style | "exists only as an unmanaged CloudFormation template". |
| R24 | Style, Design | "Both databases" in CUJ 6, but three are backed up. |
| R25 | Style | NetworkPolicy and Argo ordering caveats are repeated 4-5 times. |
| R26 | Style | "The fixed count is recorded in Risks" is a meta-sentence. |
| R27 | Style | The 30-day versus 14-day retention comparison doesn't say why it matters. |
| R28 | Style | Live and ready route names are crossed. Name both paths. |
| R29 | Style | "Shared helper ... not a generic intake framework" repeats a Non-Goal. |
| R30 | Style | The not-polling caveat is repeated. Move it to the go-live and restore steps. |
| R31 | Style | "Viewer headers ... except `Host`" is ambiguous. |
| R32 | Style | "never challenged" is absolute and untested. |
| R33 | Style | The `us-east-1` list should name the health check alarms, not the health checks. |
| R34 | Style | "as a second signal" doesn't say second to what. |
| R35 | Style | Signing key rotation trigger and action are vague. |
| R36 | Style | "Connections fail briefly" should be an instruction. |
| R37 | Style | "access controls protect them too" is vague. |
| R38 | Style | Backup access uses present tense for future work, and the trigger for the next sync is unstated. |
| R39 | Style | "never a rollback step" should be a rule. |
| R40 | Style | The approver caveat in the restore section has no action. |
| R41 | Style | "will skip" mixes tenses. |
| R42 | Style | "restored onto `node3` or rebuilt empty" gives no criterion. |
| R43 | Style | "approvers that older workflows recorded" is unclear when go-live is a fresh start. |
| R44 | Style | Alternative J: "hard to test and trust" is a judgement. |
| R45 | Style | Alternative L: "would also be affected" doesn't say how. |
| R46 | Design | The Training Fund dead-letter alarms cannot start with actions off through `modules/sqs-queue`. |
| R47 | Design | One switch for all alarm actions means test never proves delivery. |
| R48 | Design | `bootstrap` mounts the whole Worker item. |
| R49 | Design | A schedule can fire between starting Temporal and pausing it in restore step 3. |
| R50 | Design | The chosen design's recurring AWS cost isn't estimated, although Alternative A is rejected partly on cost. |
| R51 | Design | The activity queue is FIFO and the Training Fund queue is standard. The shared loop doesn't say so. |
| R52 | Style | "Only when needed" for signing keys (merged with R35). |

**Re-raised settled points, dropped:** Additional Resources and Future Improvements as H3 (K15), the Alternatives reasons repeating Cons (K2, already rewritten), and leaving `concepts_brief.md` out of Additional Resources (K37).
