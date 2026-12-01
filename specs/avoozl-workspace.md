---
repo: avoozl
category: Planning
---

# Workspaces and state

## Requirements

### Introduction

This spec covers where Avoozl's work and state live: local work without
GitHub, workspace and repository selection, one authority per kind of
state, and git and GitHub as the source of truth that SQLite caches. Its
design also holds the product thesis and non-goals. Delivery and landing
are in [avoozl-delivery](avoozl-delivery.md), and GitHub issues in
[avoozl-github](avoozl-github.md).

#### Requirement 2: Local work without GitHub

1. WHEN no GitHub repository is configured THEN spec reading, readiness,
   claims, checks and landing SHALL all work.
2. WHEN `gh` is absent or unauthenticated THEN only GitHub features SHALL report
   unavailable; local features SHALL keep working.

#### Requirement 3: Workspace and repository selection

1. WHEN the app opens THEN it SHALL list known Avoozl workspaces and load the
   selected workspace's data through the app backend.
2. WHEN a user adds a workspace THEN Avoozl SHALL accept an existing directory
   containing `.avoozl.json` or initialize an empty one.
3. WHEN a task names a repository THEN Avoozl SHALL resolve it to a
   registered local checkout and SHALL refuse to start the task if none
   exists.
4. WHEN Avoozl creates a worker session THEN the session SHALL work in that
   task's worktree, and the session binding SHALL be recorded.

#### Requirement 19: One authority per state

1. The design SHALL name exactly one authority for: specs, approvals, ticks,
   claims, sessions, worktrees and branches, pull requests, check results
   and activity.
2. Git and GitHub SHALL own specs, approvals, ticks, claims and pull
   requests. SQLite SHALL be a cache that `avoozl rebuild` makes again, and
   SHALL own only the sessions this machine runs and its local records.
3. No task SHALL be writable in two stores.

#### Requirement 114: Git is the source of truth; SQLite is a cache

Design §4.42.

1. An approval SHALL be a commit on the specs branch that changes the
   spec's files and carries evidence that an approver stands behind it:
   GitHub says an approver merged the pull request whose merge commit it
   is, or an approver's GitHub-verified signature signs it, or the
   repository declares (`trust: "branch-protection"`) that only approvers
   can push there, and then its author is an approver. A login is an
   approver when `allowedActors` names it, or, with a `minimumPermission`,
   when it holds that permission. In local mode, the checkout's own
   `user.email` approves.
2. The commit message SHALL carry nothing for the approval: no trailer, no
   spec name, no fingerprint. Avoozl SHALL compute the revision hash from
   the spec's files in that commit's tree.
3. The committer SHALL be no evidence, so a squash merge with GitHub as
   committer SHALL count through its merger.
4. Avoozl's own commits (worker results, ticks, landing and merge commits)
   and its agents' commits SHALL use the checkout's own git identity as both
   author and committer, and SHALL carry no `Co-authored-by` or other
   attribution. Worker prompts SHALL say so, and SHALL say never to push
   spec edits to main.
5. Spec drafts SHALL stay on a spec branch. `avoozl plan approve PLAN --yes`
   SHALL write one commit on the specs branch, authored by the person
   running it, that sets the spec's files to the reviewed revision, and
   push it without force. It SHALL refuse a person who is not an approver.
7. An item pushed over MCP SHALL become a GitHub issue in its source's
   repository at once, or be refused when the source names no GitHub
   repository.
8. `avoozl rebuild` (operation `workspace.rebuild`) SHALL, from
   an empty database, make every spec folder a plan, approve again each
   spec whose current text an approver committed, as that commit's author,
   and record each landing commit's tasks in Activity. A database that is
   not empty SHALL be refused.
12. The tick SHALL adopt an approval that reaches the specs branch with no
    command: a spec pull request an approver merged, or a push. When a
    checkout's base branch, as the tick already fetched it, has moved, or a
    spec's text has, the reader of criterion 1 SHALL run over the specs
    whose text on disk has no approval. Each one an approver committed with
    exactly that text SHALL be approved as that commit's author, and its
    tasks become ready. A commit with no approver evidence SHALL approve
    nothing. Each such approval SHALL get one Activity row naming the
    commit and the approver. This SHALL write nothing to git.

#### Requirement 118: Avoozl reads git and GitHub

Design §4.46.

1. An approval SHALL be only an approver's commit on the branch the specs
   live on (R114.1 to R114.3, R117), noticed on the tick (R114.12). One
   commit SHALL approve every spec folder it changes: an epic pull request
   MAY carry any number of specs and the epic.
2. A person SHALL approve in one of four ways, each the same commit:
   merging the spec's pull request on GitHub; the page's **Approve** button
   (its **Approve spec** dialog) or `avoozl plan approve --yes`, either of
   which commits the reviewed draft in a checkout here, authored as the
   person's own git identity (R114.5); or telling a chat to approve, which
   makes that commit in the person's checkout, authored as the person with
   no co-authors. `plan.approve` SHALL make that same commit whoever calls
   it, an agent over `plans_control` included, and Activity SHALL name the
   caller. Nothing else SHALL be stored.
3. A spec pull request SHALL be a pull request, reviewed like any other on
   GitHub, and merging it SHALL be the approval when an approver merged it.
4. The driver SHALL be the spec issue's single assignee (R116), set by a
   person on GitHub.
5. A landing SHALL be a guarded fast-forward or a head-guarded merge
   (R102.8). The landed task is complete once its tick reaches the specs
   branch (R113).
6. Work SHALL run on the driver's own machine. Spreading one person's work
   over machines is that person's own agent's job.

## Design

### 1. Product thesis

Kiro Crew and other agent harnesses run agents. Git and GitHub store the
work. Avoozl turns an approved spec into landed code between them:

1. **Plan.** A spec's `tasks.md` is an ordered checklist of tasks with
   backticked IDs whose order sets the waits (§4.3).
2. **Gate.** Avoozl decides which tasks are ready (§4.3).
3. **Dispatch.** A loop pass claims each ready task with a claim branch on
   origin and starts a worker in its own worktree, as a Kiro Crew chat or a
   process harness under the supervisor (§4.28).
4. **Prove.** Avoozl runs the repository's checks itself on the worker's
   exact commit, with no model involved, and runs review roles where policy
   asks.
5. **Land.** Work that passes lands by the repository's `landing` setting
   (§4.26), and the landing commit ticks the task in `tasks.md` (§4.41).
6. **Release.** The next pass recomputes readiness and starts what became
   ready.

### 2. Non-goals

- No chat, terminal, file browser, memory, or transcript store of its own.
- No webhook receiver or tunnel.
- No GitHub browser or CI view.
- No force push, admin merge, or skipped required check or review.
- No second writable copy of what git holds.
- No reading or writing another app's private data or routes.
- No private or company-internal integration in the public repository, named
  or implemented. Such integrations are separate packages loaded through the
  plugin seam (§4.8).
- No writes to GitHub milestones or Projects.

---

### 3. State ownership

#### 3.1 One authority per kind of state

| State | Authority | Avoozl SQLite role |
| --- | --- | --- |
| Spec text | Git: the spec folder under `specs.path` on the specs branch (§4.45, FS1) | Cache |
| Approval | Git: a commit with approver evidence for the exact spec text on the specs branch (§4.42) | Cache; `avoozl rebuild` reads it again |
| Repository policy | Git: `.avoozl.json` at an exact commit | Receipt of the commit applied |
| Task order | Git: the order of the checklist in `tasks.md` | Cache |
| Task done | Git: the `[x]` tick on the base branch, and its tick commit (§4.41) | Cache |
| Task claim | Git: the claim branch `avoozl/<spec>/<task>` on origin | Cache of the branches each read saw |
| Task running state | SQLite: attempts, worktrees, sessions, check runs | **Authoritative**; lost on rebuild except what git holds |
| Spec driver | GitHub: the spec issue's single assignee (§4.44); the local workspace for local-only specs | Cache |
| Spec issues and epic issues | GitHub, found by their issue marks (§3.4) | Cache |
| Kiro Crew sessions and transcripts | Kiro Crew | Binding: task ID to slot key |
| Process children | The supervisor (§4.28) | Binding: task ID to child record |
| Worktrees and branches | Git in the target repository | Receipt: path, branch, base |
| Pull requests and their checks | GitHub | Cache |
| Avoozl's own check runs | SQLite: command, exit code, output tail, commit | **Authoritative** |
| Landing record | Git: the tick commit (§4.42) | Cache |
| Activity | SQLite append-only log, pointing at real sources | **Authoritative** |
| Human decisions | SQLite | **Authoritative** |
| Plugin approvals | Machine-local settings: id, version, content hash | Receipt |

#### 3.3 The rebuild test

Delete the SQLite file, run `avoozl rebuild`, then `avoozl tick`. The result
must equal the previous state for every spec, approval, task, wait, tick,
claim and landing record. Running state such as session bindings may be
missing; the tick rediscovers them from session titles (`avoozl:<task-id>`).

#### 3.4 Issue marks

A spec issue's body holds one hidden line that names its spec, and an epic
issue's body holds one that names its epic
(`src/app/specs/spec-publication.ts`):

```html
<!-- avoozl-spec:reactor-timers -->
<!-- avoozl:epic runtime-flip -->
```

- A spec's issue is the oldest open issue, opened by a writer (owner,
  member, or collaborator), whose body holds the spec's mark. A newer open
  issue with the same mark is a duplicate.
- A spec issue is made as a sub-issue of its epic's issue when GitHub allows
  the link (F37).
- Publishing again writes nothing.
- `namespace` in the planning repository's `.avoozl.json` is an opaque ID
  for the workspace: `avz_` plus 16 lowercase letters or digits.
  `avoozl init` generates it once and it never changes. It salts the opaque
  name (`t-<hash>`) a private spec's task goes by on a public repository
  (`src/app/specs/spec-scheduler.ts` `publicTaskName`).
- A mark contains no local path, token, private name, or transcript text.

---

### 4. Canonical architecture

#### 4.3 Work model

A task is one checklist item in a spec's `tasks.md`: a backticked ID, a
title, and plain bullets under it (`src/app/specs/spec-facts.ts`). Tasks hold
no `$` fact bullets; spec lint reports one as `facts.removed-key`.

| Field | Values | Rule |
| --- | --- | --- |
| `id` | the backticked ID | Stable; the claim branch and the tick name it |
| `kind` | `package`, `leaf` | An item with sub-items, or one that links a spec, is a package. Only leaves dispatch |
| `repository` | registered repository ID | The front matter's `repo`, else the plan's repository |
| `manual` | `true` or absent | `(**MANUAL**)` at the end of the title. Never dispatched; a person marks it done (§4.16) |
| `status` | the workspace's statuses: `planned`, `partial`, `implemented`, `accepted`, `review`, `blocked`, `deferred`, `recorded` | Only `accepted` is complete |
| `decision` | open decision ID or null | Any open decision blocks readiness |

The waits come from the list (`waitsOf` in `src/app/specs/order.ts`).
Siblings run top to bottom, a task with children is a group, a group whose
title ends with `(**PARALLEL**)` runs its children side by side, and `##`
phases run in order. A leaf completes when it lands; a manual leaf completes
when a person marks it done. Every leaf runs its repository's checks (§5.2).

A leaf is **ready** when its spec is approved, every task it waits for is
ticked, no claim, open decision or stopped line holds it, its spec issue
passes the repository's label filters and assignee rule, its repository is
registered, and the workspace has free capacity
(`src/app/delivery/delivery.ts` `readyCandidates`, `readyLeaves`).

#### 4.42 Git is the source of truth

**Approvals.** `approvalCommits` (`git-approvals.ts`) reads `git log` for
the spec's paths on the specs branch and counts a commit when
`approverCheck` accepts its evidence (R114.1). `approvalTrust: "github"` is
the repository setting's default; under it the author email proves
nothing. Under `"branch-protection"` the author is matched by an email in
`allowedActors`, a GitHub address for an approver's login, or the login
GitHub reports for the commit. Each counted commit's spec files are read
with `git cat-file --batch` and hashed with `specHash`. `evidenceCache`
keeps what GitHub returned for each commit in a file, so a rebuild reads
it back instead of asking again.

**Approve.** `approveInGit` (`operations.ts`, used by `plan.approve`)
checks that the person git names here may approve, runs the database
approval on a scratch copy, then `commitApproval` builds the commit on the
approval base (`approvalBase`: `specs.branch`, else origin's default
branch, fetched), parented on the branch head. It moves the local branch
forward; a checked-out branch has only the spec paths of its index reset.
A spec whose text an approver already committed needs no new commit. The
receipt names the commit and the author email.

**Commit identity.** The R114.4 identity covers `commitWorkerChanges`,
ticks, landing commits, merge-forward commits and every supervised
child's commit. Drafts stay on `spec/` branches, and Approve squashes them
onto the specs branch as the person clicking, so a draft reaches it only
through an approval. A tick commit changes only marks, which `specHash`
ignores, so it approves nothing new.

**Rebuild.** `workspace.rebuild` runs `Operations.readFromGit` over every
spec folder, approving owners first (`adoptApprovals`), with ticked tasks
starting done at their tick commit. Then it reads the claim branches and
the spec issues. Start times, tries, models and Flow spans stay only in
the database that recorded them.

**Approvals on the tick.** `Operations.applyMainApprovals` runs on each
tick after `applyBaseTicks`. It groups the unapproved plans by checkout
(`approvalCheckout`) and reads each checkout's specs branch with
`baseHead` (`spec-ticks.ts`), using the fetch `applyBaseTicks` already
made. When the head, a plan's hash or the text on disk changed since the
last read, it runs `approvalCommits` over those specs. The approver check
is kept per checkout and approvers list, so each author is decided once.
`adoptCommitted` approves a plan whose disk text an approver committed;
when the plan still holds an older revision, the disk text is saved as the
next revision first. The Activity row is `plan.approved`, source `tick`,
the author as actor.

#### 4.46 Avoozl reads git and GitHub

**Approval.** `applyMainApprovals` reads the specs branch (§4.45,
`specsBranch`) with `git-approvals.ts`; `adoptCommitted(group, commits,
branch)` approves every spec a commit holds with its current text, in
`adoptApprovals` passes. Claim branches are read by `claims.ts`, the owner
is the spec issue's assignee (§4.44), and a task is done by its tick on
the specs branch (§4.41).

**Landing.** `merge-batch.ts` and `landing-pulls.ts` push or merge through
`guarded-push.ts`; `queueDirect` and `queuePullRequest` queue a verified
task.

**Machines.** In Local only mode this workspace runs every approved spec.

**Tests.** `src/app/git/test/git-approvals.test.ts`,
`src/app/landing/test/guarded-push.test.ts` and
`src/app/specs/test/spec-assignee.test.ts`.

## Tasks

Each phase cites its requirement and design section.

### Phase 66: Git is the source of truth

Requirement 114, design §4.42.

- [x] `66.1` Verify approval evidence on the specs branch, after 65.2 [R114.1, R114.2, R114.3, R114.4, R114.5] (§4.42)
  - A commit on the specs branch approves the exact spec text when the
    repository's trust mode accepts its approver evidence.
  - **Approve** writes and pushes the person's commit using the checkout's
    git identity. The commit supplies the approval record.
  - `git-approvals.ts`, `approveInGit` in `operations.ts`, `spec-approval.ts`.
- [x] `66.2` Recoverable intake and `avoozl rebuild`, after 66.1 [R114.7, R114.8] (§4.42)
  - Intake tasks name their item with `source:`; dismissed items carry `avoozl:dismissed`; a deleted database rebuilds to the same plans, approvals and tasks.
  - `submitItems` in `intake.ts`, `workspace.rebuild`, `src/app/git/test/git-approvals.test.ts`.
- [x] `66.4` Adopt approvals from the specs branch on each tick, after 66.2 [R114.12] (§4.42)
  - A later edit needs its own approval; a click adds no second Activity row.
  - `applyMainApprovals` and `adoptApprovals` in `operations.ts`, `src/app/git/test/git-approvals.test.ts`.

### Phase 70: Avoozl reads git and GitHub

Requirement 118, design §4.46.

- [x] `70.1` Read qualifying approvals on each tick [R118.1, R118.2] (§4.46)
  - Tests cover an epic commit approving three specs and the epic.
  - `adoptCommitted` and `applyMainApprovals` in `operations.ts`, `src/app/git/test/git-approvals.test.ts`.
- [x] `70.2` Adopt qualifying spec pull request merges [R118.3] (§4.46)
  - A qualifying merge by an approver approves the spec text on the specs branch.
  - `git-approvals.ts`.
- [x] `70.3` The driver is the spec issue's assignee, after 70.1 [R118.4] (§4.46)
  - The assignee rule reads the spec issue's assignee and never writes it.
  - `spec-assignee.ts`.
- [x] `70.4` Landing is a guarded push, after 70.3 [R118.5] (§4.46)
  - Tests cover a guarded fast-forward refusing a moved base and a head-guarded merge.
  - `guarded-push.ts`, `merge-batch.ts`, `landing-pulls.ts`, `direct-landing.ts`, `pr-landing.ts`.
- [x] `70.5` Work runs on the driver's own machine, after 70.4 [R118.6] (§4.46)
  - The tick dispatches only to this machine's own executors; process workers here run as before.
- [x] `70.6` Make the GitHub issues after approval, after 70.1 (§4.46)
  - The tick publishes an approved spec's issue and its epic's issue; `avoozl spec publish` is a person's retry, and publishing again writes nothing.
  - `src/app/specs/spec-publication.ts`, `spec.publish` in `src/app/api/command-dispatch.ts`.
