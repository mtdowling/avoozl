---
name: work-loop
description: Run unattended as one of several agent sessions that work a
  repository's specs. Each turn reads live GitHub state, claims one spec
  phase with a create-only branch, builds its tasks in one draft PR with
  helpers, passes fresh local reviews before the push and turns on
  auto-merge. Use with /loop or a goal mode.
---

# Work phase PRs in a loop

Several sessions can run this loop on one repository at once. The spec
on `BASE` is the plan, and GitHub holds the rest of the state:
`phase/SPEC/PHASE` branches, phase PRs, reviews and statuses. A session
keeps nothing between turns except its own name and each PR's
[round log](#round-log).

Each spec under `specs/todo/` has at most one open phase PR, and its
phases land in list order. The create-only phase branch keeps sessions
apart. The session that holds a phase is its integrator, and its helpers
build the phase's tasks side by side.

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
- `ROUNDS`: failing review rounds after which a phase goes to a person.
  Default 3.

A seed that names one spec limits the turn's work to the lines `ready`
prints for that spec's path.

Read `BASE`'s rules once per session, before the first turn:

```sh
gh api repos/REPO/rules/branches/BASE
```

- **Required contexts.** The `context` of each entry in the
  `required_status_checks` rule. Only these make a [red base](#red-base).
- **Merge command.** Every PR lands as one squash commit. With a
  `merge_queue` rule it is `gh pr merge PR --repo REPO --auto`, and the
  queue squashes. Otherwise it is
  `gh pr merge PR --repo REPO --squash --auto --subject 'TITLE (#PR)' --body ''`,
  with `TITLE` the PR's title and a `'` in it written `'\''`. When the
  rules allow no squash merge, stop and tell the person who started the
  loop: the repo-setup skill sets the ruleset.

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

1. **Read.** Fetch `origin/BASE` in `CHECKOUT`, then read the state and
   find the work, as [Find the work](#find-the-work) says.
2. **Fix a red base first**, as [Red base](#red-base) says.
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
with `hold`. Before the stop, handle each
[spec-end review](#spec-end-review) you started, then post the
[stop comment](../rules.md#comment-before-you-stop) on each PR still
yours.

## Find the work

```sh
sh SCRIPTS/state REPO BASE > /tmp/state-SESSION.json
cd CHECKOUT && sh SCRIPTS/ready /tmp/state-SESSION.json origin/BASE
```

`state` runs one GraphQL query and prints JSON:

| Key | Holds |
|---|---|
| `base` | the newest commit of `BASE`, `oid`, and its `contexts`, each a `name` and a `state` |
| `prs` | the PRs into `BASE`, open and merged, each with `labels`, `reviews`, its last 30 `comments`, its head's `checks`, `review` (the `review` status's state), `idle_hours` and `stale` |
| `claims` | each `phase/SPEC/PHASE` branch, with its `spec`, `phase`, `session` (the holder), its open `pr` or `null`, that PR's `labels`, `idle_hours` and `stale` |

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
  `Taken over by SESSION from OLD after H hours.`, then resume it.
- `taken`: another session holds the phase, or its PR has `hold`. Pick
  again, and push nothing to it.
- `done`: the phase has no open task on `BASE`. Pick again.

The body is what `sh SCRIPTS/body PATH PHASE REF` prints: the phase's
checklist, then the spec's Mermaid diagram of its open tasks, which
nothing reads back, or a one-line note when it would be too large:

````markdown
Spec: `specs/todo/skills/release-notes.md`, phase `notes`.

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
<!-- minimal-agent -->
````

`PATH` in the marker is the spec's path under `specs/todo/`, and stays
so after the last phase moves the spec. After each push that ticks a
task, and after you take in a spec revision, write the body again with
`sh SCRIPTS/body PATH PHASE HEAD > pr.md` and post it with
`sh SCRIPTS/post REPO pr-edit PR pr.md`. The spec holds the truth; the
body is the view a person reads.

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
open spec.

- **Nothing wrong.** Build the phase.
- **A wording or task fix that keeps the spec's goal.** Open a
  `spec-SPEC` [small PR](../rules.md#small-prs) that changes only
  the spec, with its [task graph block](../spec-to-prs/SKILL.md#the-task-graph-block)
  and [PR body](../spec-to-prs/SKILL.md#the-spec-pr-body) written again, as one of your two PRs, and build no task it changes until
  it lands. Then merge `origin/BASE` into the phase branch and write the
  body again.
- **A task to delete or split, or a change to the goal or design.**
  Add `hold` to the phase PR, post the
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
   every steering comment on the PR. When the phase won't fit one PR,
   stop, as [rules.md](../rules.md#split-a-big-phase) says.
3. Build only the public surface a task's `Door:` bullet names, at its
   smallest size, as [One-way doors](../rules.md#one-way-doors) says.
   When the work needs a surface the spec doesn't name, post a marked
   comment that proposes it, add `hold` and push nothing for it.
4. Build the tasks in `depends_on` order, from
   `sh SCRIPTS/graph PATH origin/BASE`. A task is ready once each task
   it depends on is ticked on the phase branch. Each task lands as one
   commit that makes the change and ticks the task's own leaf line in
   the spec, and changes nothing else in the spec. Tick a group once its
   last child is ticked. Sort anything outside the acceptance as
   [rules.md](../rules.md#sort-a-follow-up-first) says.
5. Run the local checks, as [Review](#review) step 1 says, and push a
   draft checkpoint, `git push origin HEAD:HEAD_BRANCH`, at least every
   6 hours, so the claim stays fresh. A draft runs no code CI.
6. When every task is ticked, and in the spec's last phase once one more
   commit moves the spec to `specs/done/`, [land](#land-the-phase) it.

A phase PR changes its spec only by ticks, plus the last phase's move.
Any other spec change goes through a `spec-SPEC` small PR, since the
review reads each task's acceptance at `BASE`.

Between those gates, work may stay local. When the repository has a
commit hook that runs its checks, such as one set with
`git -C CHECKOUT config core.hooksPath HOOKS`, keep it on in every
worktree, and fix or revert a commit it fails before the next one.

### Helpers

When two or more tasks are ready at once, you may hand each to a
fresh-context subagent, a helper, with the spec path, its task's slug
and acceptance, and a worktree of its own from the phase branch's head:

```sh
git -C WORKTREES/phase-SPEC-PHASE worktree add ../phase-SPEC-PHASE-TASK -b phase-SPEC-PHASE-TASK HEAD
```

The helper builds that one task, runs the local checks, ticks its leaf
line and leaves one commit. It never pushes. Merge each helper's branch
into the phase branch, fix a conflict yourself, then remove its
worktree. Leaf lines are always apart by an acceptance bullet, so two
ticks never conflict. Helpers are authors: the [Review](#review) still
runs in a context that saw none of the work.

### Manual tasks and spec links

- **`(**MANUAL**)`.** When the task is ready, add `hold` and post the
  stop comment, naming what the person must do. Once the person removes
  `hold`, commit the task's tick to the spec.
- **`Writes spec:`.** The task adds the child spec at that path, in list
  form. When the child has a one-way door, the phase gets `hold` in
  place of auto-merge, and a person merges it. Once the phase merges,
  `ready` finds the child's first phase.
- **`Depends on spec: NAME`.** The task is ready once spec `NAME` is
  under `specs/done/` on `BASE`. Build the phase's other tasks first.
  While it waits, keep the PR a draft and post one marked comment,
  `Waiting on spec NAME.`, every 6 hours, which keeps the claim fresh.
  Merge `origin/BASE` in once `NAME` lands.

## Review

Review rounds run locally, before the push. CI still runs on GitHub, and
the ruleset still requires the `review` status on the head it merges.
Each round:

1. **Local checks.** Run every required check you can on this machine:
   the pre-push checks AGENTS.md names, or else the commands of each
   required check. A check that needs another system is left to CI. Fix
   each failure and commit before the review starts.
2. **A fresh reviewer.** Start a new reviewer for each round, in a fresh
   context, that runs the [lens-review](../lens-review/SKILL.md) skill's
   local round on your commit. Never reuse an earlier round's reviewer
   and never review your own work. Pass `REPO`, the PR number, `HEAD`
   (the full `git rev-parse HEAD`), `CLONE` (your worktree), `LOG` (the
   [round log](#round-log)) and `remaining automatic repair rounds: N`,
   with `N` being `ROUNDS` minus the failing rounds so far, minus one,
   never below 0. Commit nothing to the branch while it runs; build
   your other PR. Start it in the background:
   - **Claude Code:** the `Agent` tool with any agent type but `fork`,
     and `run_in_background: true`.
   - **Codex:** `spawn_agent` with `fork_turns` set to `none`.
   - **Kiro Crew:** `spawn_run` with `include_memory` and
     `include_lessons` set to `false`. Read the verdict from the
     completion event or with `spawn_status`.
   - **A separate session**, when the harness has no subagents:
     `claude -p`, `codex exec` or `kiro-cli chat --no-interactive`, with
     permission to run `gh` and `git` with no prompt.

   A reviewer that returns nothing in 60 minutes is dead: start a new
   one on the same commit. After a second dead one, add `hold` and post
   the stop comment.
3. **A fail.** Add the printed body to the round log. Fix every case of
   each finding: name the kind of bug, search the whole diff against
   `BASE` for every other case of it, and fix them all. Commit, write
   the fix commit and what you searched under the round, and go back to
   step 1, unless the [round limit](#round-limit) stops the work.
4. **A pass.** Add the printed body to the round log. Check that
   `git rev-parse HEAD` is the SHA in its `review head:` marker, then
   push that commit: `git push origin HEAD:HEAD_BRANCH`.
5. **Post.** Once every required check on that head has passed, or one
   never started 30 minutes after the push, run lens-review's
   [Post a local pass](../lens-review/SKILL.md#post-a-local-pass).
6. **CI failed after the pass.** Add a `CI failed` round to the log that
   names the check and step, fix it, and go back to step 1.

The status belongs to one commit. Any push after the pass, a merge of
`BASE` included, needs its own rounds and its own post. A pushed head
that no local round passed, such as one a crash left, gets a local round
on that head before you post.

### Round log

The round log is a Markdown file beside the PR's worktree, outside Git,
such as `WORKTREES/phase-SPEC-PHASE.rounds.md`. It holds one section per
round, oldest first, such as `## Round 2 at 4567def: CI failed`, with
the reviewer's printed body, or the failing check and step, and the fix
commit. The failing rounds are its `fail` and `CI failed` rounds plus
the first line of `sh SCRIPTS/rounds REPO PR`, which counts failing
pushed PR reviews.

### Round limit

When the failing rounds reach `ROUNDS`, stop: mark the PR a draft with
`gh pr ready PR --repo REPO --undo`, push the branch as a draft
checkpoint, add `hold` and post the stop comment with the open findings.
Keep the claim.

Shortcut: the log lives on one machine, so a takeover counts only the
rounds `rounds` prints. Move the log into GitHub if takeovers become
common.

## Land the phase

1. Run the review rounds on the last head and push the commit the last
   round passed, as [Review](#review) says.
2. Mark the PR ready and turn on auto-merge with the merge command.
   Marking it ready starts the code CI:

```sh
gh pr ready PR --repo REPO
gh pr merge PR --repo REPO --squash --auto --subject 'TITLE (#PR)' --body ''
```

3. Once CI passes on that head, post the review's result, as
   [Review](#review) step 5 says. GitHub merges the PR once the ruleset
   passes. When `--auto` errors because the PR is already clean, merge
   it with the same command without `--auto`.

## Drive a PR

Check each of your PRs at most every 10 minutes, with the state query.
Do every step you can with your own access, as
[rules.md](../rules.md#blocked-means-a-person) says.

- **Merged.** Remove your worktree and fetch `origin/BASE`. Claim the
  spec's next open phase at once. When it was the last phase, run the
  [spec-end review](#spec-end-review).
- **A check failed.** Read its log. When it failed outside the change,
  such as a runner that died, rerun it once with
  `gh run rerun RUN_ID --repo REPO --failed`. Otherwise fix it, as
  [Review](#review) step 6 says. A check that fails on the PR body is
  fixed by editing the body.
- **A check never started** 30 minutes after the push: post the pass
  anyway, then cancel its run with `gh run cancel RUN_ID --repo REPO`
  and rerun it once at your next check. When it still hasn't started,
  add `hold` and post the stop comment naming it.
- **A pushed PR review failed.** A `failure` `review` status whose
  `target_url` holds `#issuecomment-` is a
  [red checks](../lens-review/SKILL.md#red-checks-only) note, which
  counts no round: fix the checks it names. Otherwise read the review
  and its line comments, with `ID` the number after
  `#pullrequestreview-`:

```sh
gh api "repos/REPO/pulls/PR/reviews/ID/comments?per_page=100" \
  --jq '.[] | {id, path, line, body}'
```

  Fix every case as [Review](#review) step 3 says and run the rounds.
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
  needs a change that landed, merge `origin/BASE` in, resolve and run
  the rounds. The ruleset doesn't require an up-to-date branch.
- **Steering.** For each comment without the `<!-- minimal-agent -->`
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
  it. Otherwise merge the remote branch into yours and run the rounds.

## Spec-end review

When you land a spec's last phase, start one fresh reviewer, as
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

A restarted session keeps its `SESSION`, so `ready` still names its
claims. For a claim with no PR, `claim` opens one and prints
`resumed URL`. Never redo a ticked task, open a second PR or force push.

1. Make the worktree from the PR's head branch, or fetch and
   fast-forward the one that exists. Push its unpushed commits through
   the rounds, merge a helper's unmerged commit, and redo uncommitted
   work.
2. Read the spec's ticks on the phase branch, the PR's comments, the
   head's checks and `review` status, and the round log when it
   survived.
3. Go on from the first unticked task, or drive the PR.

Before every wait longer than a few minutes, push a draft checkpoint, or
on a ready PR a head a round passed, so a restart loses little.

## Stale claims

A claim is fresh from the newer of its head commit's date and its PR's
`updatedAt`, which a push, a body edit or a comment moves. It is stale
when that time is older than 12 hours and the PR hasn't merged. A PR in
a merge queue is never stale. `state` computes it, and `claim` checks it
again before a takeover. Never delete a phase branch.

## Red base

When a required context fails on the newest commit of `BASE`, the next
landing could build on a broken tree. Before other work: when an open PR
titled `Fix BASE at SHA7` exists, wait for it. Otherwise claim the fix
with `sh SCRIPTS/lease REPO BASE red/SHA7 'Claim red SHA7 for SESSION'`,
open a PR with that title, fix it, run the rounds and turn on
auto-merge. `taken` means another session has it.
