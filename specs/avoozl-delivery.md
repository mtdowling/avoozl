---
repo: avoozl
category: Planning
---

# Readiness, verification and landing

## Requirements

### Introduction

How an approved task becomes landed work: readiness, lanes, checks and their
isolation, recovery, who merges, the coding loop, landing and base ticks.

#### Requirement 6: Readiness and bounded automatic local delivery

1. A leaf SHALL be ready only when its spec is approved, every task it waits
   on is ticked, it has no claim branch, and no stop or label filter holds it.
2. WHEN this machine's config sets `loop` and a lane is free THEN each tick
   SHALL claim and start ready leaves without a manual step.
3. `lanes.local` in the machine file (`~/.config/avoozl/config.json`) SHALL set
   this machine's concurrent worker sessions (default 3), and `lanes.reviewers`
   its reviewer sessions (default 1). `.avoozl.json`'s `lanes` SHALL count only
   when the machine file sets none, and a host `maxConcurrentRuns` never.
4. Each worker SHALL use its own worktree on its claim branch.
5. Before claiming, Avoozl SHALL check each repository's downstream capacity:
   the finished patches that wait on checks, review or landing. At
   `delivery.landingQueueLimit` of them (default 3; 0 turns it off) the
   repository takes no new claim. Its ready leaves SHALL stay ready and show why
   they wait, other repositories SHALL keep starting work with the ranking of
   workflow v1 §13 across them, and the tick SHALL reconsider a waiting leaf
   when a patch lands. `avoozl take` is a person's order and ignores the limit.
6. A repository's check slot SHALL go to the run nearest landing: a run on a
   head that landing merged the base into, then the patch with the most
   approvals on its commit, then the oldest run.
7. One runner per workspace SHALL serve every epic from shared worker and
   reviewer lanes, with no driver chat per epic. On every tick, each
   unfinished epic SHALL end with exactly one **Next** line, read from the
   evidence the tick acted on and never from a separate guess:
   - an **action**, which the tick took (a worker or reviewer started);
   - a **wait**, naming the awaited event and the time it is looked at again;
   - a **decision**, naming the person who owns it.
8. An epic with an integration branch SHALL keep its Next line until the
   owner merges the branch. While tasks remain, it SHALL name what the open
   task needs and start it when it can. When every task has landed and the
   branch head passes acceptance, it SHALL say what is ready for the owner's
   merge, with the head, and send one notice for that head. It SHALL NOT
   merge the branch (workflow rule 14.2). The line SHALL show in `avoozl
   status`, `epics.next`, and each epic's progress view.

#### Requirement 7: Verification, integration, and dependent release

1. WHEN a worker reports done THEN Avoozl SHALL run the repository's checks
   (named in its settings; a task declares none) on the exact commit and
   record the result; a check naming paths only when the diff against the
   base touches one. Avoozl SHALL run them itself, with no model call, in
   the task worktree at that commit or else a clean detached one: each as an
   argument list with no shell and its own time limit, recording the exit
   code and a short redacted output tail, queued off the tick one at a time
   per repository. A check not run, unable to start (exit 126 or 127), or
   timed out SHALL fail the checking, not the writer's attempt.
2. WHEN checks pass and every review approves THEN Avoozl SHALL land the
   commit by the repository's `landing` setting and record the landed commit.
3. WHEN a task lands THEN the next tick SHALL recompute readiness.
4. Spec approval, implementation, landing and whole-head acceptance SHALL
   stay distinct states.

#### Requirement 8: Failure and recovery

1. WHEN a worker fails THEN the task SHALL keep its ID and attempt history
   and move to a retryable failed state.
2. A disconnected worker SHALL NOT be replaced solely because its activity
   lease expired.
3. WHEN Avoozl or the gateway restarts THEN Avoozl SHALL reconcile each
   running task with its session state before starting anything new.
4. Retries SHALL be bounded by `delivery.retries` (default 2), then open a
   human decision.

#### Requirement 9: Stop only for real human decisions

1. Automation SHALL stop for failed required checks after retries, review
   rounds that run out, conflicts it cannot resolve, content rule blocks,
   stale claims, and `(**MANUAL**)` tasks.
2. Automation SHALL NOT stop for routine claims, starts or landing.
3. Every stop SHALL be one Needs you row with its cause and resume action.

#### Requirement 75: Investigate before coding

1. A task whose bullet names a findings file asks for findings first: the
   `avoozl-investigate` skill SHALL have its worker write that file in the
   worktree before changing code, with what it read, the believed cause or
   approach, the planned change, its check, and a low, medium or high
   confidence.
2. The skill SHALL tell the task's reviewer to read the findings first, look
   for evidence it is wrong, and report a refuted claim as a file defect.
3. Lint SHALL refuse a `$investigate` bullet with the fix: split it into an
   investigation task naming `findings/<id>.md`, then a task naming that file.

#### Requirement 77: Bring task branches up to date

3. Writers SHALL merge, never rebase a pushed branch, and NEVER force push;
   Avoozl SHALL refuse briefs and feedback asking so, saying why in Needs you.
5. In local delivery, a task branch whose worktree is behind the
   integration branch SHALL be merged forward before its checks run.
6. A queued pull request whose base moved SHALL merge the base into its branch
   and keep its place in the landing queue when the merge leaves its change as
   it was, and SHALL land only after its checks pass on the merged head.

#### Requirement 80: Who merges a pull request

1. `landing.pr` SHALL be the one setting for who merges a `pr` landing's
   pull requests: `draft` (default), `ready` or `auto`, at the top level of
   `.avoozl.json` or, winning, in a repository's landing block; any other
   value SHALL be refused on load.
2. Avoozl SHALL open a pull request as a draft exactly under `draft`.
3. A draft SHALL wait with reason `draft` and one Needs you row, never
   merged or batched; a required check failing on it SHALL still go back to
   the worker. A person SHALL release it with Ready for review on GitHub,
   seen on the next read, or **Approve** (`landing.ready`), which SHALL only
   call `markPullRequestReadyForReview`. A push SHALL NOT redraft it.
4. With `draft` or `ready`, once checks and reviews pass on the exact head
   it SHALL wait with reason `merge` and one Needs you row until a person
   merges on GitHub (recorded) or presses **Merge** (`landing.merge`, guarded
   by that head).
5. With `auto`, Avoozl SHALL merge from the tick once checks and reviews
   pass on the exact head. While it waits only for a review, Avoozl MAY arm
   GitHub auto-merge for that head once it holds the current base and passed
   checks, re-arming on each later base merge once the new head passes. It
   SHALL NOT arm it under `draft` or `ready`, or when closing a labeled issue.
6. **Approve** and **Merge** SHALL be in the page, the CLI (`avoozl landing
   ready|merge`) and `plans_control`, and never run from the tick.
7. WHEN a pull request closes unmerged THEN its task SHALL stay claimed with
   one Needs you row offering Delete claim branch to make it ready again.
8. `direct` landing and `off` SHALL have no merge setting (Requirement 87).

#### Requirement 86: Avoozl owns the coding loop

1. Avoozl SHALL have one coder, its own worker session on the harness its
   role names. There is no `coder` setting.
2. Avoozl SHALL run one loop per task, in this order, one owner per step:
   **Pick** (Avoozl ranks ready tasks by the open tasks waiting on each, then
   the longest open chain below it, then `tasks.md` order, and claims the top
   one with a claim branch), **Prepare** (Avoozl adds the worktree with the
   approved `scripts/worktree` helper or `git worktree add`), **Work** (the chat
   edits there and reports), **Verify** (Avoozl runs the checks there and checks
   the diff against protected paths), **Land** (Avoozl, per-base-branch queue,
   R87) and **Accept** (Stop the line, R64, watches every head Avoozl landed).
3. The worker SHALL edit and report; Avoozl SHALL commit a sandboxed child's
   changes, and a chat or person MAY commit locally (R96). The brief SHALL NOT
   say to push, open or edit a pull request, merge, turn on auto-merge, label or
   comment. Avoozl SHALL read the commit from the worktree, never the report.
4. GitHub SHALL hold spec and epic issues (R102), never per-task issues or
   Project task state; external labels or arbitrary comments grant nothing.
5. A spec SHALL run here only when its spec issue, and that of every parent
   spec linking it, is assigned to this runner's login alone (R116).
6. Verify SHALL send a diff touching a protected path (`verify.protectedPaths`
   plus `.github/workflows/**` and `scripts/worktree` by default) to the owner
   in Needs you before landing; `avoozl verify allow` passes that commit.
7. Checks SHALL stay warm (the worktree keeps dependencies and build output
   between attempts), time out per `verify.checkTimeouts` by name, and see
   only what a process needs to start plus `checksEnv` names, never push or
   GitHub credentials even if listed. A task's run SHALL add `AVOOZL_TASK`,
   `AVOOZL_SPEC` and `AVOOZL_START`; a taskless run none, even if listed.
8. Approval SHALL follow R114.

#### Requirement 87: Avoozl lands the work

1. Each repository SHALL have one landing block (its Landing tab),
   `github.repositories.<owner/name>.landing`: `mode` (`direct`, `pr` or
   `off`), `pr` (R80), `method` (`squash` default, or `merge`), `mergeBatch`
   and `commitPrefix`. No mode SHALL mean `off`, which pushes nothing. The
   block's mode wins over the repository row's `landing`.
2. `direct` SHALL stack an exact verified commit, or a merge batch of
   waiting members across specs up to `merge-batches` MB2's size limit, on
   the current base in a landing worktree, check that exact candidate, and
   fast-forward from the recorded base. A moved base SHALL need a new
   candidate and checks; a failed batch SHALL narrow to one culprit (MB4).
   Append-only `landing.unionPaths` SHALL merge only there, passing all checks.
3. `pr` SHALL open or reuse one pull request per exact verified commit,
   including a head on an authorized fork. Each head SHALL meet its own
   required checks and the repository's review rule. Only the per-base
   queue's head MAY be updated. Source push permission SHALL NOT imply
   target merge permission; without it Avoozl SHALL observe an authorized
   maintainer's merge. Pull requests SHALL land one at a time, never batched.
4. Avoozl SHALL land only after checks passed on the updated head, and SHALL
   never force push, use `--admin`, or bypass a required review or check.
5. Landing SHALL use one queue per base branch under the work lock
   (`withWorkLock`, `src/app/git/git.ts`), which Stop the line pauses in order.
   A merge GitHub makes for `pr` landing SHALL wait only for integration and
   another landing of that base, never for a check run.
6. WHEN merging the base into a task branch conflicts THEN Avoozl SHALL send the
   conflicted files to the same worker, which SHALL merge the base into the same
   branch so an open pull request stays the same. Each conflict SHALL get one
   try within `conflicts.maxAttempts` rounds (default 2); the same base head
   conflicting again, or any conflict under `conflicts.mode` `ask` (the default
   is `fix`), SHALL go to Needs you. A person's pull request SHALL keep its
   conflict for them, Stop the line holding the round until it clears. Before a
   fix is pushed, a lost-change check SHALL confirm each line the base added in
   a conflicted file is kept or quoted with a reason in the worker's report,
   else Avoozl SHALL push nothing and raise one Needs you row. After the push,
   one pull request comment SHALL name each conflicted file and its fix.
9. Every push and merge SHALL first pass the pre-push content rule (R40) on
   commit messages, branch name and added lines.
10. A tick's push or merge SHALL run in its own process, not a chat shell.

#### Requirement 112: A repository's checks run in its isolation

1. A repository SHALL have one `isolation` setting, `{run, network,
   readable, writable, prepare}`: `run` `sandbox` (default) or `unconfined`,
   `network` `off` (default) or `on`, absolute `readable` and `writable`
   paths, `prepare` arguments; set by `repository.configure` or its Landing.
2. With `sandbox`, every check (Avoozl's, and integration and landing
   candidate runs) SHALL run in the process sandbox, writing only its folder,
   its temp folder, a per-repository cache outside every secret path, and
   `writable`; reading no secret path; with the network as set and only the
   checks' environment allowlist (R7.1).
3. `unconfined` SHALL need the machine's opt-in; a machine with no sandbox
   SHALL run a `sandbox` check unconfined. Either way the record SHALL say
   `isolation: "unconfined"` and the Landing page and timeline "not sandboxed".
4. `prepare` SHALL run once per worktree and commit before its checks,
   outside isolation, with the environment allowlist; a failed one SHALL run
   no check and say why.
5. Every check record SHALL name the isolation it ran under.
6. Tests SHALL show that a sandboxed check cannot reach a public host over
   TCP with the network off, write outside the roots, or see `GH_TOKEN`.

#### Requirement 113: A tick on the base branch completes the task

1. A not-done task ticked `[x]` in an approved spec's `tasks.md` on the
   specs branch SHALL become done at once, with no approval or new revision,
   evidence naming the branch, line and ticking commit, that commit as its
   integration's landing commit, and one Activity line.
2. Only `[x]` on the specs branch SHALL count, not a working or worker
   branch or uncommitted edit; `[~]` and `[-]` are Kiro's queued and running.
3. A tick on a task a worker session runs SHALL also close that binding,
   with one Activity line saying so.
4. A tick taken out of a done task SHALL NOT reopen it; it SHALL show in
   Needs you with Reopen and Keep done and stay done until a person chooses.
5. A ticked item with no task ID SHALL be a lint error naming its line.
6. A ticked parent SHALL count as done with its open sub-tasks.
8. Specs-branch ticks SHALL be coworkers' shared task state (databases are
   private; no per-task issue). However a task lands, Avoozl's landing commit
   itself SHALL tick it, changing only its mark character in `tasks.md`.
9. A parent SHALL be ticked only when every child is, by a child's tick.
   When two children land on bases lacking each other's tick and leave the
   parent open with every child ticked, the runner next reading the base
   SHALL tick it in its own commit changing only that box. A spec group SHALL
   be ticked likewise with its linked spec's tasks, both on one specs branch.
10. A spec in a separate plans repository SHALL be ticked there in its own
    specs-branch commit after the code lands: built on a fresh fetch, pushed
    without force, and redone from a fresh fetch when the branch moved.
11. A machine reading Avoozl's own landing tick SHALL treat it as known: no
    second Activity line and no worker session released.
12. Ticks SHALL stay outside the revision hash (Requirement 111.6).
14. The `[x]` tick SHALL record done work. A task's landing commit SHALL be
    its **tick commit**, the specs-branch commit that last changed its line
    by first parents (`git blame --first-parent` on `tasks.md`), so a direct
    push, squash, merge commit and Avoozl's landing merge each own their
    tick. Avoozl SHALL keep it in SQLite, read once, and write no `Built:`
    line; a person's `Built: <commit>` note under the item SHALL win.

## Design

#### 4.21 Investigate before coding

```markdown
- [ ] `ec-2.0` Find where sessions read context
  - `findings/ec-2.0.md` lists every read path with file and line
- [ ] `ec-2.1` Gather a session's context
  - Sessions read only the paths `findings/ec-2.0.md` keeps
```

The skill is `prompts/skills/avoozl-investigate.md`. A `(**MANUAL**)` task
between the two lets a person pick from the findings before code starts.
Avoozl starts no investigation session.

#### 4.23 Bringing work up to date

When the base moves under a queued `pr` task, the next pass merges it into
the worktree, never rebasing (`keepQueuePlace`, `delivery.ts`). A merge that
leaves the change as it was (`sameChange`) keeps the entry's place on the same
pull request, its reviews standing (R36.9 in avoozl-review, R77.6). Otherwise,
or on a refused push or conflict, the entry is withdrawn as `base-moved` and
checked and reviewed again (R77.5), as is any `direct` task (`stillQueued`,
`pr-landing.ts`). `briefAllowed` (R77.3) also refuses a `+` refspec.

#### 4.25 Who merges a pull request

A review approval cannot be the release signal: GitHub refuses an approving
review of one's own pull request, and Avoozl opens them as the owner.
`landingSettings` (`landing-config.ts`) is the block's one reader. Beside
`landing`, a repository entry holds `conflicts` with `maxAttempts` 0-10,
which also bounds failed-check rounds. The tick and settings loader copy
`landing.mode` and `landing.commitPrefix` onto each registered checkout's
repository row, which the landing code reads. A draft waits before any
review read; `merge` waits unless the queue entry's `mergeApproved.commit` is
the head. **Merge** takes only the head the last check saw pass, and the next
tick merges it with `headGuardedMerge`.

#### 4.26 Avoozl owns the coding loop

Requirements 86-92: `claims.ts`, `verify.ts`, `check-runs.ts`, `landed-work.ts`.

- The claim branch `avoozl/<spec>/<task>` is created on origin; GitHub
  refuses a second create with 422, so two runners never hold one task.
- The worktree's base is the spec's integration branch (§4.32.3), else the
  repository's base branch. The helper needs a person-approved hash (R83.4).
- The brief holds the worktree path, task, done bullets and `avoozl runner
  report TASK done|blocked` (§4.28); the chat opens per R88 (avoozl-harness).
- A failed check goes back to the same session as one retry round. After a
  direct landing the worktree, local branch and Avoozl's claim branch are
  deleted. Merge batches follow §4.32.5. Pushes run in the tick's process,
  so Kiro Crew's push-to-main policy, which reads chat shells, misses them.
- Stop the line holds dispatch in its scope and puts a fix task first when
  a check that passed on the landing branch fails later and on one rerun.
- Only the executor's status says a session is `gone`. Avoozl then opens one
  new session in the same worktree with the same brief and the last report
  quoted as data; a second vanish opens a Needs you item.
- Lanes are 0-32 (`local`) and 0-8 (`reviewers`). A ready task past the
  free lanes waits, first in line. Ownership is §4.44, approval §4.42.

shortcut: each workspace counts only its own live sessions against the
lanes, so two workspaces on one machine can run up to twice the lanes;
count across the catalog once a machine serves several busy workspaces.

#### 4.41 A tick on the base branch completes the task

`applyBaseTicks` (`spec-ticks.ts`) reads `specs.branch`, else `baseBranch`
(§4.45), from `origin/<base>` fetched once per checkout and tick (a local
branch with no remote), only when the head or approved revision moved. An
untick sets `task.untick`; `conflicts.settle` `reopen` returns the task to
planned. Avoozl cannot close a chat; it stops using it. Direct landing ticks
in its `--no-commit` merge, `pr` landing in a commit on top. A failed
plans-repository tick keeps the claim for the next pass. One blame per read
lets a fresh database find the same tick commits.

### 5. Local workflow

A spec passing `avoozl spec lint` is approved by its pull request's merge or
**Approve** in the Specs view, never by MCP. The tick (with `loop`), `avoozl
next --claim` or `plans_next` claims; `plans_report` or `avoozl runner report`
reports; the tick, `avoozl land` or `plans_land` lands. A `blocked` report or a
silent session end fails the attempt, retried on the same worktree with the
cause quoted. A session quiet for `delivery.quietMinutes` (15) is nudged up to
`delivery.nudges` (3) times. A task lands on its base branch, its spec folder's
integration branch, or the repository's `integrationBranch`.

#### 5.1 Epic status

`epicControl` (`src/app/epics/epic-controller.ts`) runs last in the tick, after
the starts are planned. It reads the rows `avoozl next` shows, the planned
starts, the open stops, the sessions' states and each branch head, then picks
one line per epic: an action beats a decision, and a decision beats a wait.
A wait with several events keeps the earliest recheck. The rows go to the
`epicNext` meta; `epics.next`, `avoozl status` and `epic.get` read them. An
epic whose tasks are all done and which has no integration branch has no line.
A ready head's notice carries its `branch-landing` Needs you ID, so one notice
exists per head.

Once every task is done, `headStep` reads whether the owner merged the
branch: a merged pull request from the current head (or from the last head
read, when the branch was deleted), or a default branch that holds every commit
of the branch. A merged branch keeps that record while every task stays done,
opens no stop, takes no more syncs and has no Needs you row, so the epic
has no Next line.

## Tasks

Proofs P4-P6 each leave a receipt under docs/evidence/ with the setup, the
action, what was observed, and the verdict.

### Phase 2: Local delivery

- [x] `2.1` Extend the work model with `kind`, `authority`, `route`, `completion`, and edge completion conditions
  - Readiness per §4.3. A row linked to an issue reads as `github`; any other row reads as `local`.
- [x] `2.4` Extend deterministic validation (§5)
  - Leaf boundedness, cycles, unknown references and duplicate IDs; the spec-folder reader refuses a missing folder or task list, an item with no ID and a duplicate ID.
- [x] `2.3` Ship the `avoozl-spec` and `avoozl-spec-review` skills for goal capture (§5)
  - `avoozl-spec` drafts one Kiro spec folder with an ID on every item; `avoozl-spec-review` reviews it in a separate session.
- [x] `2.5` Build the Plans view: Kiro spec folders (feature and bugfix), diagnostics, approve the exact revision (hash of the folder's files).
  - The Plans view lists Kiro spec folders (feature and bugfix) with their diagnostics and approves the exact revision (hash of the folder's files).
- [x] `2.6` Add `plans_prepare_worktree` (branch `avoozl/<task-id>`, isolated worktree) and `plans_report` (`progress`, `done` with commit SHA, `blocked`, `question`). (§5)
  - Add `plans_prepare_worktree` (branch `avoozl/<task-id>`, isolated worktree) and `plans_report` (`progress`, `done` with commit SHA, `blocked`, `question`).
- [x] `2.7` Dispatch ready local leaves in the tick by priority and graph order within per-repository and per-workspace limits. [R6.1–6.3]
  - Dispatch ready local leaves in the tick by priority and graph order within per-repository and per-workspace limits.
- [x] `2.8` Verify each `done` report; accept only a matching SHA and passing declared checks. [R7.1] (§5)
  - Avoozl verifies each `done` report and accepts only a matching SHA and passing declared checks.
- [x] `2.9` Integrate verified commits with `integrateRun`; support an optional `integrationBranch`; record the integrated commit. [R7.2] (§5)
  - Integrate verified commits with `integrateRun`; support an optional `integrationBranch`; record the integrated commit.
- [x] `2.10` Release dependents in the same tick; complete packages and epics from children; keep whole-head acceptance a separate action. [R7.3, R7.4] (§5)
  - Release dependents in the same tick; complete packages and epics from children; keep whole-head acceptance a separate action.
- [x] `2.11` Failure handling: retry with a resume brief on the same worktree up to the bound, nudge quiet sessions, never replace on elapsed time alone, open a decision past the bound. [R8] (§5)
  - Failure handling: retry with a resume brief on the same worktree up to the bound, nudge quiet sessions, never replace on elapsed time alone, open a decision past the bound.
- [x] `2.12` Decisions and notifications through the app's channels with a link to the session. [R9]
  - Decisions and notifications through the app's channels with a link to the session.
- [x] `2.13` Build the Graph, Delivery, and Conflicts views for local tasks.
  - Build the Graph, Delivery, and Conflicts views for local tasks.
- [x] `2.15` Plans table grouped by category
  - One row per plan with status, a progress bar (done over total leaves; "no tasks" when there are none), ready, running and needs-you counts, epics, last change, and a Change spec button. Category comes only from `category:` in the spec's front-matter.
- [x] `avoozl-p4` P4 Proof: one local parent decomposes into dependent leaves
  - Setup: an empty workspace and a small sample repository with a test command.
  - Action: in Kiro Crew chat, ask Avoozl to plan "add a config file loader, a validator that uses it, and a CLI flag that uses both"; approve the reviewed graph; run the tick three times.
  - Expected: one Kiro spec folder that passes validation; one epic and at least three leaves with stable IDs, `requires` edges loader → validator → flag, a critique record from a separate session, validation passing; the second and third ticks write nothing until something changes.
  - Failure means: planning output is not bounded or the tick is not idempotent.
  - Next decision: tighten the planner brief and validator, or reconsider tick boundaries.
- [x] `avoozl-p5` P5 Proof: automatic Kiro Crew execution of ready leaves [R6, R7]
  - Setup: the approved graph from P4; concurrency 2.
  - Action: leave the tick running with no human input.
  - Expected: only the loader dispatches first; after its checks pass and it integrates, the validator dispatches, then the flag; every task links to its worker session and check run; the integration branch has three verified commits.
  - Failure means: readiness, verification, or release ordering is wrong.
  - Next decision: decide whether verification must move into the worker session to cut latency.
- [x] `avoozl-p6` P6 Proof: worker failure and recovery [R8]
  - Setup: a leaf whose first attempt is told to fail its checks; a second leaf running.
  - Action: let the first attempt fail; close the second leaf's session by hand; restart the gateway mid-run.
  - Expected: the first leaf retries once with a resume brief and then succeeds; the closed session marks its leaf failed and retryable; after restart the first tick observes every bound session before any new dispatch; no task loses its ID, edges, or evidence.
  - Failure means: task truth depends on process state.
  - Next decision: move any missing state into SQLite receipts or GitHub.

### Phase 34: Staying current and who merges

- [x] `34.3` Bring pull requests up to date [R77] (§4.23)
  - When the base branch moves, each conflicting or behind pull request's writer gets one `base-moved` message to merge it in.
- [x] `34.6` Who merges a pull request (`landing.pr`) [R80] (§4.25)
  - Tests cover each criterion of R80; every `createPullRequest` call site says whether it opens a draft.
- [x] `avoozl-p45` P45 Proof: staying current [R77] (§4.23)
  - Setup: an isolated temporary workspace in single-repo mode on a fake GitHub with leaf `a1` and a fake worker.
  - Action: dispatch `a1`, then move the base branch so `a1`'s pull request conflicts.
  - Expected: one `base-moved` message, a merge commit and no force push.
  - Failure means: a writer force pushes or is never told the base moved.
  - Next decision: merge the base in from the tick instead of the writer.

### Phase 65: A tick on the base branch completes the task

- [x] `65.1` A tick on the base branch marks the task done, no re-approval [R113.1, R113.2, R113.3, R113.4, R113.5, R113.6, R113.8] (§4.41)
  - Tests cover each criterion listed.
  - `spec-ticks.ts` and `applyBaseTicks` in `operations.ts`; `conflicts.settle` takes `reopen` and `keep`; the Conflicts page shows the `untick` item.
- [x] `65.2` Landing ticks its task in the landing commit, ticks are the shared state, after 65.1 [R113.8, R113.9, R113.10, R113.11, R113.12] (§4.41)
  - Tests cover each criterion listed, including a second machine reading origin marking the task done.
  - `tickEntry` in `stackMembers`, `tickPlansRepo` after the push, `baseTasks` reads `origin/<base>`.
- [x] `65.4` The tick commit is a task's landing commit, after 65.2 [R113.8, R113.14] (§4.41)
  - Tests cover a direct push, a squash merge and a rebuild from git; receipts look a task's CI up by its tick commit.
  - `tickCommits` in `spec-ticks.ts` blames `tasks.md`; `applyTicks` keeps `task.tickCommit`.

### Phase 66: Every epic has a next step

- [x] `en-1.1` The tick gives each unfinished epic one action, wait or decision [R6.7, R6.8] (§5.1)
  - Tests cover an epic that always ends a tick with one line, a review wait beside a ready task in another epic, and a three-of-four epic that ends ready for the owner's merge.
