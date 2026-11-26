**What this proposes**

The design moves DistrictWorkflow off a developer machine and onto the existing k3s cluster, managed by Argo CD, as two stacks:

*   **Temporal stack:** a separate self-hosted Temporal server per environment, defined in the Homelab repository and closed off by NetworkPolicies.
*   **App stack:** the web app, the Temporal worker, their own Postgres "ledger" and three Argo-run Jobs (db-roles, migrate, bootstrap), defined in this repository. They deploy in a fixed sync-wave order with pinned image digests.

Public traffic goes through AWS CloudFront, which adds a Cloudflare service token, then through Cloudflare Access and a Cloudflare Tunnel to the cluster. Direct requests to the origin hostname are refused.

Intake changes too. Both SQS queues are read by paused-or-running intake workflows inside the worker. A health-check activity that retries forever stands in for a circuit breaker. The separate Training Fund consumer process is removed.

The plan also adds split secrets and database roles, hourly Databasus backups with a manual restore-and-compare runbook, and CloudWatch alarms.

**How the existing system works, per this document**

Today the app runs only on a developer machine: a Next.js web app, a Temporal worker and PostgreSQL, with Temporal as a local dev server on SQLite. There are no images, manifests or release pipeline. The worker has no AWS identity, and the Training Fund queue exists only as an unmanaged CloudFormation template. The Training Fund consumer runs as its own process. The activity-notification intake catches every error and keeps looping, which hides credential failures. Activity approvals are picked up by a 30-second ledger poll. Sibling apps (DistrictBadges, District Team, District CMS) run on the same cluster behind private MetalLB addresses, with `latest` tags, one Secret per app and no application-level recovery plan.

---

# Stage 6: Comprehension Test Report

* **Target:** `../kubernetes-deployment.md`, FeatureRange lines 1-649 and DetailedRange lines 650-919
*   **Reviewer:** Comprehension Goldfish (`egm-comprehension`), reading the document alone with no background files
*   **Result:** 0 Blocker, 8 Major and 11 Nit findings

The reviewer could paraphrase every section, so no section is a Blocker. The overall flow is coherent. The gaps are mainly undefined project-specific components (Databasus, the routing file, `persistState`, member sync, smoke checks), plus two places where the mechanism is unclear or the text contradicts itself (C6 and C8).

**Check the paraphrase above against your intent.** A wrong paraphrase is a finding.

## Major

### C1. Databasus is never defined

*   **Scope:** lines 198, 222, 246, 297-300, 302-303, 430, 859

Databasus is never defined or linked. The reader is expected to know:

*   that it is the backup tool;
*   where it runs (which namespace), which matters for the NetworkPolicy rule at line 246;
*   how it "creates its own read-only user";
*   what "as Databasus does" and "following Databasus" mean as patterns to copy (two Argo sources, delete and prune protection on volumes).

Several design choices are justified only by pointing at it.

### C2. The Training Fund routing file's purpose is not stated

*   **Scope:** lines 312, 318-319, 379-380, 724, 813

The document says the file "names real people" and is mounted into the worker, but never says what it does. The reviewer guessed that it maps applications to approvers, but nothing confirms it. Without that, a reader cannot judge why it is read for each message, or what goes wrong if it is missing or stale.

### C3. `persistState` behaviour is not explained

*   **Scope:** lines 381, 720

This is a project-specific workflow option. It is cited as something each application workflow "keeps", but never explained. The reader cannot tell what the intake redesign must preserve.

### C4. Member sync and the District Team API are not explained

*   **Scope:** lines 194-196, 312, 431, 735

The "03:00 member sync" is used as a scheduling constraint for backups, and bootstrap is told to "wait for the first member sync". Neither the sync's purpose nor the reason for waiting is given. District Team appears both as a sibling application and as an API the worker calls. The link between those, and what the worker gets from it, is not explained.

### C5. "Smoke checks" are never defined

*   **Scope:** lines 622-623, 876

Resuming production intake depends on "the smoke checks passing", but no smoke checks are defined anywhere. The Verification Plan defines "test environment checks", which are a different and larger set. An operator cannot tell what must pass before running `resumeIntake` in production.

### C6. How `INTAKE_START_PAUSED` works is unclear

*   **Scope:** lines 262, 375-376, 665, 820

The setting is "true for the first production sync, otherwise false". Bootstrap runs after every sync and "ensures both intakes are running". The document does not say:

*   who changes the setting to false, and when;
*   whether a later sync with the setting still true would pause a running intake again, or whether it only applies when an intake workflow is first created;
*   how it interacts with the paused state carried across continue-as-new.

The rollout depends on this, so the mechanism needs to be stated.

### C7. "Database node" and the node move are undefined

*   **Scope:** lines 161-162, 211, 438, 818, 822

The term "database node" is never defined. The table puts test on `node4` and production on `node3`. The restore runbook then says to "point the overlay at the other database node". For production, that seems to mean moving onto the node that hosts test, but the document does not say whether that is intended, whether other database nodes exist, or whether there is enough capacity. CUJ 6 ("another database node") has the same gap.

### C8. The AWS region statement contradicts the plan

*   **Scope:** line 404 and line 676

The Technical Plan says every AWS resource is in `eu-west-1`. The Detailed Plan then adds an `aws.us_east` provider alias "needed by the new resources" without saying which resources need it (probably the CloudFront ACM certificate). As written, the two statements contradict each other.

## Nits

| ID | Scope | Gap |
| --- | --- | --- |
| C9 | "Training Fund gateway" and "approver's action list" (lines 447-448, 763, 786) | Neither component is introduced. The reader has to work out alone why a pending application could exist with no workflow (presumably after a restore). |
| C10 | Source of the activity-notification queue (lines 90, 410, 685-686) | The document says what sends to the Training Fund queue, but not what puts messages on the activity-notification queue. The `members-area` and `public-website` Terraform modules are never explained. |
| C11 | "Ledger", "case" and "case workflow" (lines 50, 137, 341, 350, 385, 434, 440) | "Ledger" is defined only by a diagram label and later as "the authority for business state". "Case" is never defined. The restore comparison report is built on these terms, so a one-line glossary entry for each would help. |
| C12 | "Digital team" (lines 148, 413-415, 831) | The digital team owns alarm response, but the document never says who they are or how they relate to the operator in the CUJs. |
| C13 | "Badges workers" heartbeat pattern (line 326) | This refers to a sibling implementation without describing it. The sentence explains the behaviour well enough, so the reference adds nothing for a new reader. |
| C14 | "Strict service token mode" (lines 114-115, 394, 847) | This Cloudflare setting is central to CUJ 2, but the document does not say what it enforces beyond the Service Auth policy. |
| C15 | 1Password items as Kubernetes resources (lines 226-227, 273, 307-316, 800-802) | The document assumes a 1Password operator on the cluster turns items into Secrets, but never says so. That is an unstated prerequisite for the repeatable install goal. |
| C16 | Two DNS domains, `lbdscouts.org.uk` and `lbd.org.uk` (lines 174-177, 209-210) | Public and origin hostnames use different domains with no explanation. Presumably the origin zone is managed in Cloudflare, but this is not stated. |
| C17 | Overlay "prefix" (lines 800, 815, 819) | The Detailed Plan sets a name prefix per overlay and adds a config file to keep prefixed names right. The Technical Plan never mentions prefixes. |
| C18 | Path convention (lines 652-653 and 854-870) | Section 6 is said to use paths relative to its named repository, but its tables start with `Homelab/`, while section 2 uses repository-relative `K8S/...` paths. |
| C19 | "Applies schedules" (lines 262, 735) | The Technical Plan never lists which schedules exist. They can only be inferred from the deleted command files (member sync, task digest, response reminders and award reminders). |

## Overlap with Stage 5

*   **C6** describes the same mechanism as Stage 5 findings Z1 and Z9. Whichever fix is chosen for Z1 should also answer C6.
*   **C8** is the documentation side of Stage 5 finding Z5, where the alarm itself also needs `us-east-1`.
*   **C4** connects to Stage 5 finding Z13: if bootstrap stops waiting for the member sync, the explanation can be shorter.
