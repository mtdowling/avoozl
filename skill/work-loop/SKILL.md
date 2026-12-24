---
name: work-loop
description: Run unattended as one of several agent sessions that work a
  repository's specs. Each turn reads live GitHub state, claims one spec
  phase with a create-only branch, builds its tasks in one draft PR with
  helpers, gets a review when required and turns on
  auto-merge. Use with /loop or a goal mode.
---

# Work phase PRs in a loop

Several sessions can run this loop on one repository at once. The spec
on `BASE` is the plan, and GitHub holds the rest of the state:
`phase/SPEC/PHASE` branches, phase PRs, reviews and statuses. A session
keeps nothing between turns except its own name and each PR's
[review log](#review-log).

Each spec under `specs/todo/` has at most one open phase PR, and its
phases land in list order.

```sh
gh api graphql -f query='{ viewer { login } }'
```

Set these before the first turn:

- `REPO`: the repository, such as `mtdowling/avoozl`.
- `BASE`: the branch every PR targets, such as `main`.
- `SESSION`: a short name unique to this session, such as `loop-a`.
- `CHECKOUT`: a clone of `REPO`. Make one worktree per PR beside it,
  under `WORKTREES`.
- `SCRIPTS`: the [internal scripts](../rules.md#internal-scripts) folder.

A seed that names one spec limits the turn's work to the lines `ready`
prints for that spec's path.

Read `BASE`'s rules once per session, before the first turn:

```sh
gh api repos/REPO/rules/branches/BASE
```

- **Required contexts.** The `context` of each entry in the
  `required_status_checks` rule. Only these make a [red base](#red-base).

Follow the repository's AGENTS.md for commits, checks and pushes. Commit
as the repository's normal Git identity with a short imperative message
and no attribution, since GitHub copies a `Co-Authored-By` trailer into
the squash commit. Name the remote and branch in every push, and run
each `git push` as its own command. Never force push, and never rebase a
pushed branch: take `BASE` in by merging `origin/BASE`. Follow
[rules.md](../rules.md) for the fixed values, markers, posts, what
counts as blocked, the stop comment and follow-ups. When `BASE` has a
`merge_queue` rule and the queue drops your PR, read
[merge-queue.md](merge-queue.md).

## Each turn

1. **Check the base first.** Fetch `origin/BASE` in `CHECKOUT`, then
   read `## Avoozl settings` from that revision's `AGENTS.md`. Ignore
   code fences. With no
   `INTEGRATION_MODE`, or with `github`, use the GitHub steps below.
   For `local`, follow [local integration](local-integration.md) for
   base checks, submission, recovery and landing. Stop on an unknown
   mode. Read [review mode](../rules.md#review-mode) before starting or
   resuming any PR. Read `PR_SCOPE` there too, as rules.md's
   [PR scope](../rules.md#pr-scope) says. Never take settings from the
   worker's branch.

   In GitHub mode read the required checks on the newest commit:

```sh
sh SCRIPTS/checks REPO BASE "$(git -C CHECKOUT rev-parse origin/BASE)"
```

   A `fail` line is a red base. It is the top line of every status or
   report you write this turn, and fixing it comes before every other
   step, as [Red base](#red-base) says.
2. **Read** the state and find the work, as
   [Find the work](#find-the-work) says.
3. **Continue your own work.** Each `claimed` line that names you, and
   each open PR on a `fix/SESSION/` branch, is yours:
   drive it, as [Drive a PR](#drive-a-pr) says, or resume it after a
   restart, as [Resume](#resume) says. A `claimed` line whose `SESSION`
   is `-` names a holder `state` couldn't read: run [claim](#claim) on
   it, and `resumed` means it is yours. You hold at most two PRs: one that waits on
   CI or its review, and one you build. Drive the older one first.
4. **Pick.** When you hold no PR, or one that waits, take the first
   `takeover`, `open` or `done` line `ready` printed, as
   [Find the work](#find-the-work) says. Then build it.
5. **Wait.** When there is nothing to do, sleep at most 10 minutes, then
   take the next turn.

Stop when `ready` prints no line to take and nothing is yours but PRs
with `hold`. Apart from your context limit or a message that tells you
to, this is the loop's only end, as rules.md's
[When a session ends](../rules.md#when-a-session-ends) says: a timer, a
turn count, a PR count, a size or a long wait never is. Before the stop,
handle each
[spec-end review](#spec-end-review) you started, then post the
[stop comment](../rules.md#comment-before-you-stop) on each PR still
yours.

## Find the work

```sh
sh SCRIPTS/state REPO BASE > /tmp/state-SESSION.json
cd CHECKOUT && sh SCRIPTS/ready /tmp/state-SESSION.json origin/BASE
```

`state` runs one GraphQL query and prints JSON: `base` with its
`contexts`, `prs` (open and merged, each with its last 30 comments) and
`claims`. Each PR and claim carries `idle_hours` and `stale`.

`ready` reads each spec under `specs/todo/` at `origin/BASE` with
`graph`. A spec's next phase is its first with an open task. It prints,
in pick order:

- `takeover PATH PHASE PR`: the next phase's claim is
  [stale](#stale-claims). `PR` is `-` when it has no open PR. Run
  [claim](#claim) on it.
- `open PATH PHASE`: the next phase has no claim yet. Run
  [claim](#claim) on it.
- `done PATH`: every task is ticked, but the spec is still under
  `specs/todo/`. Open a `done-SPEC` [small PR](../rules.md#small-prs)
  that only moves the spec to `specs/done/`, unless that rule says to
  leave another one: then take the next line.
- `claimed PATH PHASE PR SESSION`: a fresh claim of the next phase,
  held by `SESSION`, with `PR` `-` when it has no open PR. Only the
  holder works it.
- `waiting PATH PHASE SPEC...`: the next phase has no claim, and none
  of its open tasks can start: each waits on a `Depends on spec:` spec
  that is not under `specs/done/`, or on a task that does. `SPEC...`
  names those specs. Leave it: it prints `open` once they land.

A held claim prints nothing, and neither does a landed phase's branch,
since it is no spec's next phase. A spec that `graph` refuses
prints `refused PATH` on stderr: post its refusals on the newest PR that
changed it, unless a marked comment there already lists them, and leave
it.

Shortcut: `state` reads the 50 most recently updated PRs into `BASE`,
the first 100 `phase/` branches and each branch's last 50 commits for
its holder. Past that, read the rest with `gh`.

## Claim

A claim is the branch `phase/SPEC/PHASE`, created through the API, which
refuses to create a ref that exists. The holder is the session that the
branch's newest `Claim SPEC/PHASE for SESSION` commit names. Never claim
with `git push`, which accepts any fast-forward.

```sh
cd CHECKOUT && sh SCRIPTS/claim REPO BASE PATH PHASE SESSION
```

It makes the lease commit on `BASE`'s tree, so the PR has a commit,
creates the branch on it and opens a draft PR titled `Build SPEC`, or
`Build SPEC: TITLE` with the phase item's title. It prints one line:

- `claimed URL`: the phase is yours.
- `resumed URL`: the phase was already yours. It opens the PR when it
  was missing.
- `takeover URL`: the claim was stale, and one more `Claim` commit on
  its head, which GitHub takes only as a fast-forward, made it yours.
  Post a marked comment on the PR,
  `Taken over by SESSION from OLD after H hours.`, with `OLD` and `H`
  the claim's `session` and `idle_hours` in `state`, then resume it,
  with the phases its body's marker names.
- `taken`: another session holds the phase, or its PR has `hold`. Pick
  again, and push nothing to it.
- `done`: the phase has no open task on `BASE`. Pick again.

The body is what `sh SCRIPTS/body REPO BASE PATH PHASE REF` prints: the
`Spec:` line, which links the spec file on `BASE`, the phase's
checklist, then the spec's Mermaid diagram of its open tasks, which
nothing reads back, or a one-line note when it would be too large:

````markdown
Spec: [specs/todo/skills/release-notes.md](https://github.com/example/widget-sdk/blob/main/specs/todo/skills/release-notes.md), phase `notes`.

## Tasks

- [x] `changelog-parse` Parse the changelog
- [ ] `page-route` Add the releases page

## Graph

The spec is the source; this diagram of its open tasks is drawn from it.

```mermaid
graph TD
  page_route["page-route Add the releases page"]
```

<!-- spec-phase:specs/todo/skills/release-notes.md phase:notes -->
<!-- code-agent -->
````

`PATH` in the marker is the spec's path under `specs/todo/`, and stays
so after the last phase moves the spec. After each push that ticks a
task, and after you take in a spec revision, write the body again with
`sh SCRIPTS/body REPO BASE PATH PHASE HEAD > pr.md`, run in the phase
worktree, and post it with `sh SCRIPTS/post REPO pr-edit PR pr.md`.
The spec holds the truth; the body is the view a person reads. A PR
that builds several phases passes them as one comma-separated `PHASE`,
such as `shapes,bench`, and appends its `## Fixes` section, as
[PR scope](../rules.md#pr-scope) says.

### Check the spec

Right after you claim a phase, check that its spec still holds against
`origin/BASE` and the specs that landed since it changed:

```sh
since=$(git -C CHECKOUT log -1 --format=%cI origin/BASE -- PATH)
git -C CHECKOUT log --since="$since" --name-only --format= origin/BASE -- specs/ | sort -u
```

On the spec's first phase, read the whole spec; on a later one, only
the phase's tasks. Check that each task is still needed, fits what
landed, can still meet its acceptance and doesn't clash with another
open spec. When `AGENTS.md` at `origin/BASE` names a spec fix check,
run it too, as
[Check-printed spec fixes](../rules.md#check-printed-spec-fixes) says.

- **Nothing wrong.** Build the phase.
- **A fix the spec fix check prints that the phase PR may hold.**
  Commit it as that section says, and build the phase. A fix it rules
  out is a `spec-SPEC` small PR, as the next bullet says.
- **With `PR_SCOPE` `spec`, a fix that keeps the spec's goal.** Commit
  it in the phase PR as a [ride-along fix](../rules.md#ride-along-fixes),
  and build the phase.
- **Any other wording or task fix that keeps the spec's goal.** Open a
  `spec-SPEC` [small PR](../rules.md#small-prs) that changes only
  the spec, with its [task graph block](../spec-to-prs/SKILL.md#the-task-graph-block)
  and [PR body](../spec-to-prs/SKILL.md#the-spec-pr-body) written again, as one of your two PRs, and build no task it changes until
  it lands. Then merge `origin/BASE` into the phase branch and write the
  body again.
- **A task to delete or split, or a change to the goal or design.** A
  phase's size alone is none of these: it follows
  [Split a big phase](../rules.md#split-a-big-phase). Otherwise add
  `hold` to the phase PR, post the
  [stop comment](../rules.md#comment-before-you-stop) with the problem
  and the fix, and pick again.

## Build the phase

1. Make a worktree at the PR's head branch, `HEAD_BRANCH`:

```sh
git -C CHECKOUT fetch origin HEAD_BRANCH
git -C CHECKOUT worktree add WORKTREES/phase-SPEC-PHASE -b phase-SPEC-PHASE origin/HEAD_BRANCH
```

2. Read the spec at `origin/BASE`: each of the phase's tasks, its
   acceptance bullets, its `Door:` bullet and the design it needs. Read
   every steering comment on the PR. Build the phase whatever its size:
   don't stop or ask. Only hand-written non-test lines count toward the
   [split bar](../rules.md#fixed-values); tests, fixtures, test data,
   golden outputs, generated code, moves, vendored copies and deletions
   don't. Over the bar, you may propose a split in the PR body, and hold
   only when the reviewer can't cover the whole diff, as
   [Split a big phase](../rules.md#split-a-big-phase) says.
3. When the work needs a public surface no `Door:` bullet names, post
   a marked comment that proposes it, add `hold` and push nothing for
   it, as [One-way doors](../rules.md#one-way-doors) says.
4. Build the tasks in `depends_on` order, from
   `sh SCRIPTS/graph PATH origin/BASE`. A task is ready once each task
   it depends on is ticked on the phase branch. Each task lands as one
   commit that makes the change and ticks the task's own leaf line in
   the spec, and changes nothing else in the spec, since the review
   reads each task's acceptance at `BASE`. Tick a group once its last
   child is ticked. Before you commit a task that can change what the
   spec fix check prints, run it again and commit its fix first, as
   [Check-printed spec fixes](../rules.md#check-printed-spec-fixes)
   says. Sort anything else outside the acceptance as
   [rules.md](../rules.md#sort-a-follow-up-first) says.
5. Run the local checks, as [Review](#review) step 1 says, and push a
   draft checkpoint, `git push origin HEAD:HEAD_BRANCH`, as often as the
   [fixed values](../rules.md#fixed-values) say, so the claim stays
   fresh. A draft runs no code CI.
6. When every task is ticked, and in the spec's last phase once one more
   commit moves the spec to `specs/done/`, [land](#land-the-phase) it.
   With `PR_SCOPE` `spec`, first take the spec's next phase into the
   same PR, and build it from step 2, unless one of these holds:
   - it was the spec's last phase,
   - a task of the next phase waits on a spec that is not under
     `specs/done/` on `BASE`, such as a child this PR writes,
   - the phase just built writes a child spec with a one-way door, or
     has `hold`, or
   - the PR's hand-written non-test diff already passes the
     [split bar](../rules.md#fixed-values).

   Then land what the PR holds. To take a phase, add it to `PHASE`,
   write the body again, retitle the PR `Build SPEC` and
   [check the spec](#check-the-spec) for the phase's tasks. After the merge,
   `ready` names the spec's next open phase, which takes a new claim.

Between pushes, work may stay local. When the repository has a
commit hook that runs its checks, such as one set with
`git -C CHECKOUT config core.hooksPath HOOKS`, keep it on in every
worktree, and fix or revert a commit it fails before the next one.

### Helpers

You may hand ready work to fresh-context subagents, helpers, that run
side by side. Give each helper the spec path, the slug and acceptance of
each task it takes, and a worktree of its own from the phase branch's
head, with `TASK` the slug of its first task:

```sh
git -C WORKTREES/phase-SPEC-PHASE worktree add ../phase-SPEC-PHASE-TASK -b phase-SPEC-PHASE-TASK HEAD
```

- **A chain.** A helper may take up to 3 tasks in a row when they change
  the same package or file area and each depends on the one before it,
  in task order. The first task must be ready, and each later one waits
  only on tasks ticked on the phase branch or earlier in the chain.
  Tasks in different packages go to separate helpers. A big task, such
  as one you expect to change more than a
  [small PR](../rules.md#small-prs)'s lines, goes to a helper alone.
- **One commit per task.** The helper builds its tasks in order. For
  each, it runs the local checks, ticks that task's leaf line and leaves
  one commit, so a review finding or a CI failure traces to one task.
  A [check-printed spec fix](../rules.md#check-printed-spec-fixes) the
  task needs is one more commit, right before the task's.
  It never pushes.
- **A failed task.** When a task fails, the helper stops there and
  reports it. Merge the commits of the tasks before it, which count as
  built. The failed task and the rest of the chain go back to the
  phase's open tasks, to build yourself or hand to a new helper.

Merge each helper's branch into the phase branch and fix a conflict
yourself. Then remove its worktree and branch, so a new helper can
start from the same task. `--force` drops a failed task's uncommitted
edits, which count for nothing:

```sh
git -C WORKTREES/phase-SPEC-PHASE worktree remove --force ../phase-SPEC-PHASE-TASK
git -C WORKTREES/phase-SPEC-PHASE branch -D phase-SPEC-PHASE-TASK
```

Helpers are authors: the
[Review](#review) still runs in a context that saw none of the work,
never in a helper.

### Manual tasks and spec links

- **`(**MANUAL**)`.** When the task is ready, add `hold` and post the
  stop comment, naming what the person must do. Once the person removes
  `hold`, commit the task's tick to the spec.
- **`Writes spec:`.** The task adds the child spec at that path, in list
  form, with its
  [task graph block](../spec-to-prs/SKILL.md#the-task-graph-block). When the child has a one-way door, the phase gets `hold` in
  place of auto-merge, and a person merges it. Once the phase merges,
  `ready` finds the child's first phase.
- **`Depends on spec: NAME`.** The task is ready once spec `NAME` is
  under `specs/done/` on `BASE`. When no task of the phase can start
  before then, `ready` prints `waiting` for it in place of `open`, so
  nobody claims it early. Build the phase's other tasks first.
  While it waits, keep the PR a draft and post one marked comment,
  `Waiting on spec NAME.`, as often as a checkpoint, which keeps the
  claim fresh.
  Merge `origin/BASE` in once `NAME` lands.

## Review

With `REVIEW_MODE: waived`, run step 1 below. Verify the acceptance
criteria, record the full checked head as `PASS` and push that commit.
In GitHub mode [land the phase](#land-the-phase). In local mode
[submit the verified head](local-integration.md#submit-a-verified-head).
On a CI failure, fix it and repeat from step 1. Use this path for every
push, including repairs, base merges and resumed work. Skip steps 2-5,
the review log, the owner waiver procedure and the spec-end review.

With `REVIEW_MODE: required`, get one independent review per PR. The
author resolves and verifies findings. GitHub requires CI and `review`
on the commit it merges. It needs no GitHub approval, so never ask a
person to approve your PR on GitHub. The owner may waive the review in
chat, as [Owner waiver](#owner-waiver) says.

1. **Local checks.** Run every required check you can on this machine:
   the pre-push checks AGENTS.md names, or else the commands of each
   required check. A check that needs another system is left to CI. Fix
   each failure and commit before the review starts.
2. **Independent review.** Use an existing independent PR review on the
   work you are landing. If the PR has already had an independent
   review, apply [When to run a second review](#when-to-run-a-second-review)
   before starting another. When a review is needed, start the
   [lens-review](../lens-review/SKILL.md) skill in a fresh context.
   Pass `REPO`, the PR number, `HEAD` (the full
   `git rev-parse HEAD`), `CLONE` (your worktree) and `LOG` (the
   [review log](#review-log)). Leave the branch head in place while the
   review runs; build your other PR. Start it in the background:
   - **Claude Code:** the `Agent` tool with any agent type but `fork`,
     and `run_in_background: true`.
   - **Codex:** `spawn_agent` with `fork_turns` set to `none`.
   - **Kiro Crew:** `spawn_run` with `include_memory` and
     `include_lessons` set to `false`. Read the verdict from the
     completion event or with `spawn_status`.
   - **A separate session**, when the harness has no subagents:
     `claude -p`, `codex exec` or `kiro-cli chat --no-interactive`, with
     permission to run `gh` and `git` with no prompt.

   If the reviewer takes longer than 60 minutes, retry on the same
   commit. If the retry also times out, leave the PR in draft and
   record the timeout in the [stop comment](../rules.md#comment-before-you-stop).
   On a verdict, [save the review](#review-log) before starting repairs
   or waiting for CI.
3. **Resolve and verify.** Exercise each reported case on the reviewed
   commit and the repair. Fix other instances of the same problem. Use
   a focused test, command or direct
   inspection, and record the result. If the case already works on the
   reviewed commit, record the evidence that resolves the finding. Run
   the applicable local checks again after fixes. Use this author
   verification for ordinary repairs, CI fixes and integrations of
   `BASE` that preserve the reviewed behavior and design. A finding that
   the reviewer couldn't read the whole diff is no repair: hold the PR,
   as [Split a big phase](../rules.md#split-a-big-phase) says.
4. **Push.** Commit the fixes once the findings are resolved and local
   checks pass. Before recording or pushing the verified commit, apply
   [When to run a second review](#when-to-run-a-second-review) to any
   changes made since the last reviewed or verified commit. If the
   revision needs another review and the PR has only one verdict, return
   to step 2 with the recorded diff and then resolve and verify its
   findings in step 3. If the PR already has two verdicts, remove the
   unreviewed redesign from the candidate as that section says. Once
   the candidate is covered by review and verification, record its SHA,
   `PASS`, in the log. For a clean review with no edits, use its reviewed
   SHA. Confirm
   `git rev-parse HEAD` equals `PASS`, push `git push origin HEAD:HEAD_BRANCH`,
   and record `PUSHED` with `date -u +%Y-%m-%dT%H:%M:%SZ`.
5. **Post.** In local mode [submit the verified head](local-integration.md).
   In GitHub mode, on a draft, run [Land the phase](#land-the-phase) to start
   CI. Use [Post a local pass](../lens-review/SKILL.md#post-a-local-pass)
   to post the review and the author's evidence on `PASS` after CI
   passes. If CI fails, record the failing step and return to step 3.

Verify each new head before posting its status. If a concrete dependency
prevents a repair or its verification, leave the PR as a draft and name
the dependency and the affected acceptance criterion in the
[stop comment](../rules.md#comment-before-you-stop). Treat the draft as
waiting and continue other work.

### When to run a second review

Run a second independent review only when a revision introduces a
material change to the design, behavior or public contract that was
outside the first review, and the author can name a concrete failure
mode the first reviewer could not assess. Record that failure mode in
the review log alongside the SHA from before the revision and the SHA
of the candidate. Give the reviewer that diff. Record the candidate as
verified only after the second review and any resulting repairs.

For example, adding an idempotency guard after a duplicate-write finding
calls for author verification. Replacing the write path with a queue
calls for a second review if the new failure mode is a worker crashing
after the write and before acknowledging the message.

Allow at most two completed independent reviews per PR in the work loop,
counting a pushed PR review you adopt. A timeout without a verdict is a
retry of the same review. After the second review, the author verifies
repairs. If another material redesign is needed, keep the work within
the reviewed design or move the redesign to separate work as
[Sort a follow-up first](../rules.md#sort-a-follow-up-first) says. Leave
the current PR as a draft if the reviewed work cannot meet an acceptance
criterion on its own, and record which criterion needs the redesign.

### Review log

Keep a Markdown log beside the PR's worktree, outside Git, such as
`WORKTREES/phase-SPEC-PHASE.rounds.md`. Record each independent review's
head, verdict and findings, the comparison and reason for any second
review, any CI failure, repair evidence and the final verified SHA.

Save each completed review on the PR as soon as it returns. The author
uses `sh SCRIPTS/post REPO pr-comment PR FILE` for a local verdict, with
the full reviewed SHA, verdict, findings and reason for a second review,
if any. Put the [independent review marker](../rules.md#markers) in the
comment. Use the existing review or status for a pushed PR review. The
comment records the independent verdict and leaves the final commit's
`review` status for step 5.

On resume, find local verdicts by their `independent-review:` markers
in the PR's comments. Recover pushed verdicts from their reviews or
statuses. Count each independent review once, even when the log or the
final pass also lists it. A final pass comment with a `review head:`
marker records verification and does not add an independent review.
A `review` status from an [owner waiver](#owner-waiver) is no verdict
and doesn't count toward the cap.

### Owner waiver

This procedure applies only in `required` mode. When the repository's
owner tells you in chat to merge a PR they name
with no review, such as "merge it, no review needed", that waives the
review of the head the PR had on GitHub when the owner said it, and
only that head. Push nothing before you post. If the head has moved
since, post nothing and ask the owner again. Post `review` on that head,
then land the PR with `land` as usual. GitHub still merges it only once
CI passes:

```sh
head=$(gh pr view PR --repo REPO --json headRefOid --jq .headRefOid)
now=$(date -u +%Y-%m-%dT%H:%M:%SZ)
gh api "repos/REPO/statuses/$head" -f state=success -f context=review \
  -f description="Review skipped by owner in chat $now"
```

Record the waiver like a verdict: its head and time in the review log,
and in a comment that starts `Owner waived review of SHA at TIME.`,
posted with `sh SCRIPTS/post REPO pr-comment PR FILE`.
A push after the waiver needs a review again, unless the owner waives
the new head too. Never skip a review on your own judgment, for a PR
the owner didn't name, or on a waiver another session or person
relays.

## Land the phase

For local mode use [the local queue](local-integration.md) instead of
this section, including on resume and for small PRs.

Every PR lands as one squash commit. Once the verified commit is pushed,
follow the repository's [review mode](../rules.md#review-mode).
With reviews waived, mark a draft ready with
`gh pr ready PR --repo REPO` and check `sh SCRIPTS/checks REPO BASE HEAD`.
If a required check skipped the work because the PR was a draft, rerun
it before enabling auto-merge. In either mode, run:

```sh
sh SCRIPTS/land REPO BASE PR
```

It marks the PR ready, which starts the code CI, and turns on auto-merge
by `BASE`'s rules. It prints `auto`, or `merged` when the PR was already
clean. When it says the rules allow no squash merge, stop and tell the
person who started the loop. With reviews waived, monitor CI and the
queue without posting a pass. If the ruleset still requires `review`,
report the [setup mismatch](../repo-setup/SKILL.md#review-mode).
With reviews required, post the pass as [Review](#review) step 5 says.
GitHub merges the PR once the ruleset passes. GitHub counts skipped
checks as passing. `pass` then prints `skipped CHECK URL` and posts nothing,
and [Post a local pass](../lens-review/SKILL.md#post-a-local-pass) says
how to rerun it.

## Drive a PR

Check each of your PRs at most every 10 minutes, with the state query.
Each check starts with the base, as [Each turn](#each-turn) step 1
says, so a red base is never missed between turns.

- **Merged.** Remove your worktree and fetch `origin/BASE`. Claim the
  spec's next open phase at once, if the PR left one. When it was the last phase, run the
  [spec-end review](#spec-end-review).
- **A check failed.** Read its log. When it failed outside the change,
  such as a runner that died, rerun it once with
  `gh run rerun RUN_ID --repo REPO --failed`, only when it is the newest
  run on the head, as [Rerun a check](../rules.md#rerun-a-check) says.
  Otherwise fix it, as [Review](#review) step 5 says. A check that fails
  on the PR body is fixed by editing the body.
- **A check never started.** The pass's status names it. Cancel its run
  with `gh run cancel RUN_ID --repo REPO` and rerun that same run once
  at your next check. When it still hasn't started, add `hold` and post
  the stop comment naming it.
- **A pushed PR review failed.** A `failure` `review` status whose
  `target_url` holds `#issuecomment-` is a
  [red checks](../lens-review/SKILL.md#red-checks-only) note, which
  names the checks to fix. Otherwise read the review
  and its line comments, with `ID` the number after
  `#pullrequestreview-`:

```sh
gh api "repos/REPO/pulls/PR/reviews/ID/comments?per_page=100" \
  --jq '.[] | {id, path, line, body}'
```

  Resolve and verify every case as [Review](#review) step 3 says.
  After the push, reply on each line comment's thread, such as
  `Fixed in 0123abc: quote the path.`, which also resolves it:
  `sh SCRIPTS/post REPO review-reply PR:COMMENT_ID /tmp/reply-PR.md`.
- **The spec changed.** Check this first, before any merge of
  `origin/BASE`. When the spec at `PATH` on `origin/BASE` differs from
  the copy your branch last took,
  `git diff --quiet $(git merge-base HEAD origin/BASE) origin/BASE -- PATH`
  fails: follow the spec-to-prs skill's
  [After a revision](../spec-to-prs/SKILL.md#after-a-revision).
- **`BASE` moved.** Only when `mergeable` is `CONFLICTING`, or the phase
  needs a change that landed, merge `origin/BASE` in, resolve and verify
  the new diff as [Review](#review) says. The ruleset doesn't require an
  up-to-date branch.
- **Steering.** For each comment without the `<!-- code-agent -->`
  marker and with no `steer-ack` reply, do what it asks, then reply with
  a marked comment holding `<!-- steer-ack: COMMENT_ID -->` and what you
  did.
- **Hold.** Push nothing while the PR has `hold`. Keep the claim.
- **A small PR's slug is taken.** At each check of a
  `fix/SESSION/SLUG` PR, look for another open PR whose head is
  `fix/*/SLUG`. When one is older than yours, close yours with a comment
  that names it, as rules.md's [Small PRs](../rules.md#small-prs) says.
- **A push is refused.** Fetch the branch. When its newest `Claim`
  commit names another session, the phase was taken over: stop working
  it. Otherwise merge the remote branch into yours and verify the new
  diff as [Review](#review) says.

## Spec-end review

With reviews waived, skip this step. Otherwise, when you land a spec's
last phase, start one fresh reviewer, as
[Review](#review) step 2 starts one, on the lens-review skill's
[finished spec review](../lens-review/SKILL.md#review-a-finished-spec).
Pass `REPO`, `BASE`, `PATH` and the merge commits of the spec's phase
PRs, oldest first:

```sh
gh pr list --repo REPO --base BASE --state merged --limit 500 \
  --json headRefName,mergedAt,mergeCommit \
  --jq 'map(select(.headRefName | startswith("phase/SPEC/"))) | sort_by(.mergedAt)[] | .mergeCommit.oid'
```

Go on with other work while it runs. When it returns a body, post it as
one comment on the last phase PR, `No findings.` too. Turn each finding
into a [small PR](../rules.md#small-prs) when it meets the bar, and
otherwise into a task of one small fix spec,
`specs/todo/CATEGORY/SPEC-fixes.md`, opened as a spec PR. The review
never blocks a merge and posts no status.

## Resume

A restarted session keeps its `SESSION`, so its claims are still its
own. Never redo a ticked task or open a second PR. Make the worktree
from the PR's head branch, or fast-forward the one that exists. Push its
unpushed commits through [Review](#review), merge a helper's unmerged
commits, and redo uncommitted work. Read the review log when it survived.

Before every wait longer than a few minutes, push a draft checkpoint, or
on a ready PR a verified head, so a restart loses little.

## Stale claims

`state` computes a stale claim by the
[fixed value](../rules.md#fixed-values), and `claim` checks it again
before a takeover. A PR in a merge queue is never stale. Never delete a
phase branch.

## Red base

When a required context fails on the newest commit of `BASE`, the next
landing could build on a broken tree. Before other work, look for a fix
already under way at any SHA, since `BASE` may have moved past the red
commit with the same failure. List the `red/` claims and their PRs:

```sh
gh api repos/REPO/git/matching-refs/heads/red/ --jq '.[].ref'
gh pr list --repo REPO --base BASE --state all --limit 100 \
  --json number,state,headRefName \
  --jq '.[] | select(.headRefName | startswith("red/")) | [.number, .state, .headRefName] | @tsv'
```

- **An open PR on a `red/` branch.** Wait for it, whatever SHA it names.
- **A fresh `red/` branch with no PR.** Another session claimed it and
  is opening its PR: wait for it. It is fresh while its newest commit is
  younger than the [stale time](../rules.md#fixed-values).
- **Neither.** Claim the fix with
  `sh SCRIPTS/lease REPO BASE red/SHA7 'Claim red SHA7 for SESSION'`.
  On `taken`, list again. When `red/SHA7` now matches a bullet above,
  wait for it. Otherwise it is a dead claim, whose PR closed unmerged or
  that went stale with no PR, and `lease` never moves it: claim
  `red/SHA7-SESSION` the same way instead. Then open a PR titled
  `Fix BASE at SHA7`, fix it, run [Review](#review) and turn on
  auto-merge with `land`. When another
  session's fresh `red/` claim turns up beside yours, the one with the
  older lease commit stays, and the newer one's holder closes its own
  PR with a comment that names the other.
