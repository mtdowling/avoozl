---
name: work-loop
description: Run unattended as one of several agent sessions that work a
  repository's task issues. Each turn reads live GitHub state, claims one
  ready issue with a create-only branch ref, implements it, passes fresh
  local reviews before the push and turns on auto-merge. Use with /loop
  or a goal mode.
---

# Work task issues in a loop

Several sessions can run this loop on one repository at once. GitHub holds
all the state: issues, blocked-by links, `task/<n>` branches, PRs, reviews
and statuses. A session keeps nothing between turns except its own name
and each PR's [round log](#round-log).

Start one session per [ready issue](#find-the-ready-issues), up to what
the machine and CI can carry. No session is the single writer: the
create-only `task/<n>` claim keeps sessions apart, and the issue graph
decides which tasks run side by side. When ready issues outnumber
sessions, a session claims the next one while its PR waits, as
[Two PRs](#two-prs) says, or once it lands, so the count only needs to
cover the ready set.

```sh
gh api graphql -f query='{ viewer { login } }'
```

Set these before the first turn:

- `REPO`: the repository, such as `mtdowling/avoozl`.
- `BASE`: the branch every PR targets, such as `main`.
- `LABEL`: the label of the issues to work, such as `task`.
- `SESSION`: a short name unique to this session, such as `loop-a`.
- `CHECKOUT`: a clone of `REPO`. Make one worktree per task beside it,
  under `WORKTREES`.
- `SCRIPTS`: the [internal scripts](../rules.md#internal-scripts) folder,
  `scripts/internal` beside the skills.
- `ROUNDS`: failing review rounds after which a task goes to a person,
  as [Round limit](#round-limit) counts them.
  Default 3.

A seed that names one spec, such as "only the `release-notes` spec",
limits the turn's issues to that spec's: the ones whose title starts with
`[release-notes]`, which are the sub-issues of its
[parent issue](../spec-to-issues/SKILL.md#parent-issue).

Read `STALE_HOURS`, `CHUNK_MAX`, `SMALL_PR_LINES` and `LENS_CHECKS` from
the [settings](../rules.md#settings) on `BASE`:

```sh
git -C CHECKOUT show origin/BASE:AGENTS.md | grep -E '^- `(STALE_HOURS|CHUNK_MAX|SMALL_PR_LINES|LENS_CHECKS)`:'
```

Read `BASE`'s rules once per session, before the first turn:

```sh
gh api repos/REPO/rules/branches/BASE
```

- **Required contexts.** The `context` of each entry in the
  `required_status_checks` rule's `required_status_checks` list. Only
  these make a [red base](#red-base).
- **Merge command.** Every PR lands as one squash commit. With a
  `merge_queue` rule, the command is
  `gh pr merge PR --repo REPO --auto`, with no method flag, and the
  queue squashes. Otherwise it is
  `gh pr merge PR --repo REPO --squash --auto` with the
  [squash message](#squash-message). When the rules allow no squash
  merge, stop and tell the person who started the loop: the repo-setup
  skill sets the ruleset.

Follow the repository's AGENTS.md for commits, checks and pushes. Commit as
the repository's normal Git identity with a short imperative message and no
attribution. Name the remote and branch in every push. Never force push,
and never rebase a pushed branch. Follow [rules.md](../rules.md): the
settings, the markers, what counts as blocked, the one comment before you
stop, sorting follow-ups and splitting a big issue.

## Rare paths

Most turns need only this file. Read a reference file beside it when its
trigger holds:

- [stacks.md](stacks.md): an issue that is ready but for its one open
  blocker has a blocker with an open PR, or a PR body says
  `Stacked on #N`.
- [no-issue-fixes.md](no-issue-fixes.md): an open PR's head branch
  starts with `fix/`, or the session finds a small bug.
- [child-specs.md](child-specs.md): an issue has a
  `<!-- writes-spec: PATH -->` marker.
- [one-pr-per-spec.md](one-pr-per-spec.md): an issue has a
  `<!-- spec-pr:one -->` marker.
- [merge-queue.md](merge-queue.md): `BASE` has a `merge_queue` rule
  and the queue dropped your PR.

## Markers

Write and read every marker as the
[marker table](../rules.md#markers) says: every comment, review and body
this loop writes is a marked one. Each also starts with the bot tag, as
[rules.md](../rules.md#tag-every-post) says.

The task's PR is the open PR whose body has `task-issue: N`. Its head is
`task/N`. Tidy, Resume, stale claims and takeover all use it.

## Each turn

1. **Read.** Run the state query below, once, with every page it needs.
2. **Fix a red base first.** When a required context fails on the newest
   commit of `BASE`, follow [Red base](#red-base) before anything else.
   Other failing checks don't stop work.
3. **Tidy.** Close each open issue for which a PR whose body has
   `task-issue: <its number>` has merged, with a marked comment naming
   the PR, then close its spec's parent issue when it was the last open
   task, as the [Merged](#drive-a-pr) step says. For an issue with a
   `writes-spec` marker, make the child spec's issues first, as
   [Child specs](child-specs.md) says.
4. **Continue your own work.** When an open PR's body says
   `claimed-by: SESSION`, a task's PR or a [no-issue fix](no-issue-fixes.md) PR,
   resume it, as [Resume](#resume) says. A claim whose `session` is yours,
   whose `pr` is `null` and whose `issue` is in `issues` is yours too: resume
   it the same way. You hold at most [two PRs](#two-prs). Before you pick
   new work, start the review of each PR whose review is
   [stalled](#stalled-reviews), yours first.
5. **Pick and claim.** When you hold no PR, or [Two PRs](#two-prs) lets
   you open a second, take over a stale fix PR first, as
   [No-issue fixes](no-issue-fixes.md) says. With none, find the ready issues,
   pick one, check its spec and claim it, as below. Take in its siblings, as
   [Sets](#sets) says, or its whole spec, as
   [One PR per spec](one-pr-per-spec.md) says. Then work it.
6. **Wait.** When there is nothing to do, sleep, as [Sleep](#sleep) says.

Stop when the state query returns no open issue with `LABEL`. Also stop
when every open issue with `LABEL` has the `hold` label, or its spec's
parent issue has it, since only a person can move any of them, and no
open PR whose body says `claimed-by: SESSION` is a no-issue fix or a red
base fix. Before either stop, wait for each
[finished spec review](#drive-a-pr) you started that has not returned,
and handle it as the Merged step says. Then post the
[stop comment](../rules.md#comment-before-you-stop) on each open PR whose
body says `claimed-by: SESSION`.

## Read the state

One call returns everything a turn needs, as JSON:

```sh
sh SCRIPTS/state REPO BASE LABEL
```

The script runs one GraphQL query, `state.graphql` beside it, and prints:

| Key | Holds |
|---|---|
| `stale_hours` | `STALE_HOURS` from `AGENTS.md` on `BASE`, or from a `STALE_HOURS` environment variable, which wins |
| `base` | the newest commit of `BASE`, `oid`, and its `contexts`, each a `name` and a `state` |
| `issues` | the open issues with `LABEL`, each with `labels`, `parent`, `blockedBy` and its last 30 `comments` |
| `issues_page` | `hasNextPage` and `endCursor` |
| `prs` | the PRs into `BASE`, open and merged, and the open PRs stacked on a `task/` branch, each with `labels`, `reviews`, its head's `checks`, `review` (the `review` status's state), `idle_hours` and `stale` |
| `claims` | each `task/<digits>` ref, with its `issue`, the `session` its lease names, its open `pr` or `null`, `idle_hours` and `stale` |

Issues are read by label, not through search, so a new issue shows at
once. Only open issues are read: the ready rule, Tidy and the stop rule
work from open issues and their `blockedBy` states alone. While
`issues_page.hasNextPage` is true, run it again with the page's
`endCursor` as a fourth argument and add its issues to the turn's list.

Only refs named `task/<digits>` are claims. A claim's `pr` is the open PR whose head is `task/N` or whose
body has `task-issue: N`. Look in `prs` for your own `claimed-by` before
you pick. A ref's `associatedPullRequests` returns nothing for `task/`
branches, so don't read PRs that way.

Shortcut: the script reads the 50 most recently updated open and merged
PRs into `BASE`, the 100 most recently updated open PRs for stacks, the
first 100 `task/` refs and up to 50 blockers per issue, and pages only
issues. When a repository has more than that, read the rest with `gh`,
such as `gh pr list --base BASE --state all`.

## Find the ready issues

Save each page that `state` prints to its own file, and pass them all to
`ready`. It lists the ready issues in [pick](#pick) order:

```sh
sh SCRIPTS/state REPO BASE LABEL > /tmp/state-SESSION-1.json
sh SCRIPTS/ready /tmp/state-SESSION-1.json
```

It prints one line per ready issue, `N UNBLOCKS`, with ` takeover` added
when its claim is stale. An issue is ready when all of these hold:

- It is open and has `LABEL`.
- It has no `hold` label, and its spec's parent issue, its `parent`,
  has none either.
- Every issue in `blockedBy` is closed. Tidy closes an issue whose PR
  merged, so a landed blocker counts at once.
- No ref `task/<its number>` exists, or its claim is stale, as
  [Stale claims](#stale-claims) says. A stale claim is a takeover.

For an issue with `<!-- spec-pr:one -->`, only blockers outside its spec
count, as [One PR per spec](one-pr-per-spec.md) says.

An issue with exactly one open blocker may start stacked on that
blocker's open PR, as [stacks.md](stacks.md) says. An issue whose open
blockers are all members of your set may join it, as [Sets](#sets)
says.

## Pick

A stale [no-issue fix](no-issue-fixes.md) PR, an open PR on a `fix/`
branch whose body has a `claimed-by` marker, comes before every issue:
take over the one with the oldest freshness time.

Pick the ready issue that unblocks the most others: the first line
`ready` prints. `UNBLOCKS` counts the open issues that wait on it,
directly or through other issues. The lines are sorted by that count,
highest first, then by issue number. The spec-to-issues skill creates a
spec's issues in its file order, so the number keeps that order. A
seed's spec filter, stacking and sets still apply on top of the list.

### Check the spec

Before you claim an issue whose `spec:PATH` marker names a real spec,
check that the spec still holds. A loose issue, with `spec:none`, skips
this step. Read the spec at `origin/BASE`, and list the specs that landed
since it was last changed:

```sh
since=$(git -C CHECKOUT log -1 --format=%cI origin/BASE -- PATH)
git -C CHECKOUT log --since="$since" --name-only --format= origin/BASE -- specs/ | sort -u
```

1. **First task of a spec.** No task of the spec has landed or is
   claimed yet: every sub-issue of its parent is open, and no
   `task/<n>` ref exists for any of them. Make a consistency and
   coherence pass over the whole spec. Read it against `origin/BASE`
   and every spec the command above lists, and check that each task:
   - is still needed, and no other work already did it,
   - still fits the designs that landed since,
   - has acceptance that can still be met, and
   - doesn't clash with another open spec under `specs/todo/`.
2. **Any later task.** Check only that this task and its acceptance
   still hold after what landed since.

Then act on what you found:

- **Nothing wrong.** Claim the issue, as [Claim](#claim) says.
- **A wording or task fix that keeps the spec's goal.** Don't claim the
  issue. Fix the spec in a spec fix PR, one of your [two PRs](#two-prs):
  1. Claim `fix/spec-SPEC` and open the PR as a
     [no-issue fix](no-issue-fixes.md) does, with its body, markers, resume and
     takeover rules. Its one area is the spec file, as
     [rules.md](../rules.md#no-issue-fixes) says. Title it `Fix spec SPEC`, with
     one plan line per fix.
  2. Before each review round, post or edit the graph comments, as the
     spec-to-issues skill's
     [Post the graph](../spec-to-issues/SKILL.md#post-the-graph-on-the-spec-pr)
     step says.
  3. Once it merges, re-sync the spec's issues with the
     [spec-to-issues](../spec-to-issues/SKILL.md#re-sync-after-a-revision)
     skill before you pick again, as the [Merged](#drive-a-pr) step
     says.
- **A task to delete or split, or a change to the spec's goal or
  design.** Don't claim the issue and don't edit the spec. Add `hold`
  to the spec's parent issue, post the
  [stop comment](../rules.md#comment-before-you-stop) on it naming the
  problem and the proposed fix (delete, change or split), tell the
  caller, and pick again. No
  session claims a task of that spec until a person removes `hold`.

Check every issue you would take into a [set](#sets) or a
[one-PR spec](one-pr-per-spec.md) the same way, before you take it in. A
member whose check fails stays out of the set. A fix or a `hold` stops
the whole claim.

The list command also prints the spec itself and paths since deleted;
read only the specs that exist at `origin/BASE`.

## Claim

A claim is the branch `task/<n>`, created through the API, which refuses to
create a ref that exists. Never claim with `git push`: a push accepts any
fast-forward, so two sessions could both succeed.

A stacked claim uses the lower PR's branch in place of `BASE`, as
[Shallow stacks](stacks.md#shallow-stacks) says.

1. Claim the issue and open its draft PR with one call:

```sh
sh SCRIPTS/claim REPO BASE N SESSION
```

   `SCRIPTS` is the [internal scripts](../rules.md#internal-scripts)
   folder. The script makes a lease commit, `Claim #N for SESSION`, on
   `BASE`'s tree, so the PR has a commit, and creates `task/N` on it.
   Then it opens a draft PR titled with the issue's title, whose body
   has a `Closes #N` line and the `task-issue` and `claimed-by` markers.
   An issue with a `writes-spec` marker gets no `Closes #N` line, as
   [Child specs](child-specs.md) says. It prints one line:
   - `claimed URL`: the claim is yours.
   - `taken`: another session holds `task/N`. Don't retry the same issue
     and don't push to its branch. Drop the issue from this turn's
     list and pick again.
   - `closed`: the issue closed since the state query. Pick again.
   - `resumed URL` or `takeover URL`: `task/N` existed with no PR, as
     [Stale claims](#stale-claims) says, and the new PR is now yours.
     A takeover also follows
     [Take over a stale claim](#take-over-a-stale-claim) steps 3 and 4.

2. Write the plan into the body at once, with
   `sh SCRIPTS/post REPO pr-edit PR pr.md`:

```markdown
Task #N.

Closes #N

## Plan

- [ ] `specs/todo/skills/minimal-cut.md` `projects-sync` Delete the Projects sync
  - [ ] `src/projects.ts` is gone.
  - [ ] Checks pass.

## Run

- Session: SESSION
- Turns: 1
- Time: 5m
- Review rounds: 0

<!-- task-issue: N -->
<!-- claimed-by: SESSION -->
<!-- minimal-agent -->
```

   The plan lists the issue's task, then each set member's task, by the
   spec path and task ID from its marker (`spec:none` and the task's
   name for a loose issue). Under each task, list its steps: one per
   acceptance line, plus any step the work needs, such as a long CI run.
   Tick a step in the same turn as the push that meets it, with the same
   `post` call. Tick a step about checks when they pass on the head, and
   tick the task when every step under it is ticked. A step that only
   the merge made true, such as checks that passed while auto-merge
   landed the PR, needs no tick after the merge. Steps are nested, so
   edit the body as text, not with a pattern that matches only top-level
   boxes. [Resume](#resume) reads the plan. Keep the `## Run` section
   the script wrote, after the plan, as [Run](#run) says.

### Other create-only refs

A set or one-PR spec member's `task/<m>`, a `fix/<slug>` and a
`task/red-SHA7` are create-only refs too. Make each with
`sh SCRIPTS/lease REPO FROM REF MESSAGE`: it makes a lease commit with
`MESSAGE` on `FROM`, a branch or a full SHA, and creates branch `REF` at
it. It prints `created`, or `taken` when another session created `REF`
first: then don't retry it and don't push to its branch. A red base
fix:

```sh
sh SCRIPTS/lease REPO BASE task/red-SHA7 'Claim red SHA7 for SESSION'
```

## Work the task

1. Make a worktree at the PR's head branch, `HEAD_BRANCH`, its
   `headRefName`, which is `task/N`. A no-issue fix, new or resumed, uses
   `fix-<slug>` in place of `task-N`:

```sh
git -C CHECKOUT fetch origin HEAD_BRANCH
git -C CHECKOUT worktree add WORKTREES/task-N -b task-N origin/HEAD_BRANCH
```

2. Read the issue's acceptance list, its `Door:` line when it has one and
   every steering comment. Read the spec file named in the marker for context;
   `spec:none` names none. When the issue won't fit one PR, stop, as
   [rules.md](../rules.md#split-a-big-issue) says.
3. Apply [One-way doors](../rules.md#one-way-doors). Build only the public surface the
   issue names, at its smallest size: no new export, flag or config key
   unless the issue names it. When the work needs a surface the issue
   doesn't name, stop: post a marked comment on the issue that proposes
   the surface, its smallest shape and why the task needs it. Add
   `hold` and push nothing for it. A person revises
   the spec or answers the comment.
4. Make the smallest change that meets every acceptance line. Sort
   anything you find outside the acceptance as
   [rules.md](../rules.md#sort-a-follow-up-first) says, and keep it out
   of this PR. A small bug that rules.md would open as a no-issue fix
   waits until you may open another of your [two PRs](#two-prs), or
   goes to the issue writer as an issue when it can't wait. A large
   change may go to [helpers](#helpers).
5. Commit. While the PR is a draft, you may push a checkpoint to its
   head branch after the local checks, as [Review](#review) says:
   `git push origin HEAD:HEAD_BRANCH`. Run each `git push`
   as its own command, since some harness safety policies refuse a push
   chained with other commands. Push a draft checkpoint or tick the
   plan at least every `STALE_HOURS / 2` hours while working, so the
   claim stays fresh.
6. Apply the [small-PR floor](#sets). Run the review rounds, as
   [Review](#review) says, and push the commit the last round passed.
   Write the [Run](#run) section.
   Keep the PR a draft until it has the change: work that measures
   first pushes its measurements to the draft. Then mark the PR ready and turn on auto-merge with the merge command
   from `BASE`'s rules. With no merge queue, it is:

```sh
gh pr ready PR --repo REPO
gh pr merge PR --repo REPO --squash --auto --subject 'TITLE (#PR)' --body ''
```

   When `--auto` errors because the PR is already in clean status, every
   required check has passed: merge it at once with the same command without
   `--auto`. The ruleset guards every one of these merges. No ruleset
   guards a `task/<n>` base, so a stacked PR whose base is not `BASE`
   gets no auto-merge and no merge, as
   [Shallow stacks](stacks.md#shallow-stacks) says. A writing task
   whose child spec has a one-way door gets `hold` instead of
   auto-merge, as [Child specs](child-specs.md) says.

7. Once every required check on the pushed head passes, post the
   review's result, as [Review](#review) step 5 says. For a writing
   task, post or edit the child's graph section before each review
   round, as [Child specs](child-specs.md) says.

## Helpers

When a task's work splits into parts that write disjoint files, such as
one part per package's stubs or one per independent spec section, you
may hand each part to a fresh-context subagent at once. Each helper gets the
issue, the spec and the list of files it owns, and writes only those
files. You stay the author: join the parts, run the checks and push the
one PR. A small task doesn't split. A harness with no subagents writes
the parts one after another. Helpers are authors: the
[Review](#review) still runs in a context that saw none of the work.

## Review

Review rounds run locally, before the push, and GitHub sees only the
final result. CI still runs on GitHub, and the ruleset still requires
the `review` status on the head it merges. Run the local checks of
step 1 before every push, a draft checkpoint's too. A push to a PR
that is ready, or that you mark ready, goes through the rounds, so the
head it pushes is one a round passed. Each round:

1. **Local checks.** Run every required check you can run on this
   machine: the pre-push checks AGENTS.md names, such as the Bash steps
   of a CI job, or else the commands of each required check, cheap ones
   such as whitespace and hygiene checks included. A check that needs
   another system, such as a Windows leg on a Mac, is left to CI. Fix
   each failure and commit before the review starts.
2. **A fresh reviewer.** Start a new reviewer for each round, as a
   subagent with a fresh context, that runs the
   [lens-review](../lens-review/SKILL.md) skill's local round on your
   commit. Never reuse the reviewer of an earlier round and never review
   your own work. Pass `REPO`, the PR number, `HEAD` (the full
   `git rev-parse HEAD`), `CLONE` (your worktree), `LOG` (the
   [round log](#round-log)) and `remaining automatic repair rounds: N`.
   `N` is `ROUNDS` minus the failing rounds the round log counts, minus
   one, and never below 0: the fix rounds left if this round fails. At
   0, a fail sends the task to a person. Pass no
   [risk tier](../lens-review/SKILL.md#risk-tier): the reviewer picks
   it. Run it in the background when
   the harness allows, and build your second PR meanwhile, as
   [Two PRs](#two-prs) says. Commit nothing to this branch while it
   runs. Start it with a fresh context:
   - **Claude Code:** the `Agent` tool with any agent type but `fork`,
     since a fork copies the session's history, and
     `run_in_background: true`.
   - **Codex:** `spawn_agent` with `fork_turns` set to `none`, since a
     forked subagent would see the author's work.
   - **Kiro Crew:** `spawn_run` with `include_memory` and
     `include_lessons` set to `false`, which returns at once and runs
     the review in the background. Read its verdict from the completion
     event or with `spawn_status`. Never start a review with
     `spawn_sub_agents`, which blocks until every subagent in the batch
     ends, and never batch one PR's review with another PR's work.
   - **A separate session:** when the harness has no subagents or
     refuses them, run the review as its own non-interactive session
     with only that context: `claude -p`, `codex exec` or
     `kiro-cli chat --no-interactive`, with the permission to run `gh`
     and `git` with no prompt, through the harness's own flag.
3. **A fail.** Add the printed body to the round log. Fix every case of
   each finding: name the kind of bug it is, search the whole diff
   against `BASE` for every other case of that kind, and fix them all.
   Fix a one-way door finding by removing the surface the issue doesn't
   name, or stop and ask for it, as [Work the task](#work-the-task) step
   3 says. Commit, write the fix commit and what you searched under the
   round in the log, and go back to step 1, unless the
   [round limit](#round-limit) stops the work.
4. **A pass.** Add the printed body to the round log. Check that
   `git rev-parse HEAD` is the SHA in its `review head:` marker, then
   push that commit: `git push origin HEAD:HEAD_BRANCH`. Record the
   push on the head with a `pending` `review` status, whose
   `created_at` is the push time. It holds the merge as a missing
   status does:

```sh
gh api repos/REPO/statuses/HEAD -f state=pending -f context=review \
  -f description='Passed locally; waits for CI'
```

5. **Post.** When every required check on that head has passed, run
   lens-review's [Post a local pass](../lens-review/SKILL.md#post-a-local-pass).
   It posts one PR comment that approves and lists each round, and the
   `review` status `success` on that SHA.
6. **CI failed after the pass.** Fix it as "A check failed" in
   [Drive a PR](#drive-a-pr) says, add a round to the log that names the
   failing check and step, and go back to step 1. It counts as a failing
   round, so the [round limit](#round-limit) may stop the work first.

The status belongs to one commit. Any push after the pass, such as a
fix, a conflict merge or a steering change, needs its own rounds from
step 1 and its own post.

A head that no local round passed, such as one a crash left pushed, or
one whose round log is gone, gets a new local round on that head before
you post. Of the PRs this loop reviews, only another session's
[stalled](#stalled-reviews) PR gets a pushed PR review, which posts on
GitHub, since its author runs no local rounds for you to hand a verdict
to. lens-review names the other PRs that take that path.

Act on each review as it lands. Never wait for one PR's review before
you fix or merge another PR.

Never review your own work. Don't add review checks to your own prompt
as a self-check: the author would grade its own work.

Post every comment, review and PR body as
[rules.md](../rules.md#post-with-gh-subcommands) says.

### Review a pushed head

Before any review of a head that is already pushed, a local round on
your own head or a pushed PR review of another session's, record it on
that head with a `pending` `review` status. It keeps the PR out of
[Stalled reviews](#stalled-reviews) while the review runs, so no other
session starts a second one:

```sh
gh api repos/REPO/statuses/HEAD -f state=pending -f context=review \
  -f description='Review running for SESSION'
```

Only the `Passed locally; waits for CI` description of step 4 means a
round passed the head. A `Review running for S` status ends when its
review returns a verdict: in S's round log for a local round, or as the
review's own status on GitHub for a pushed PR review. Then it is no
longer running, and the next push or post replaces it.

### Dead reviews

A review is dead when it has returned no verdict 30 minutes after the
later of its start and the end of the checks it runs or waits on: the
local checks with `LENS_CHECKS: run`, or the head's required checks for
a pushed PR review with `LENS_CHECKS: ci`. Read a status's start, its
`created_at`, with:

```sh
gh api "repos/REPO/commits/HEAD/statuses?per_page=100" \
  --jq '[.[] | select(.context == "review")][0]'
```

Session `S` judges its own reviews. For a dead local round, post the
`Review running` status again when the head is pushed and start a new
fresh reviewer on the same commit. After a second retry with no result,
add `hold` to the issue and post the stop comment.

The PR's holder judges another session's pushed PR review of its PR
from GitHub alone. It can't see that reviewer's own checks, so it times
the 30 minutes from the later of the status's `created_at` and the end
of the head's required checks. When that review is dead, the holder
runs no pushed PR review of its own PR: it runs a local round on the
head, as [Review a pushed head](#review-a-pushed-head) says. Shortcut:
a pushed PR review whose `LENS_CHECKS: run` checks outlast CI by 30
minutes is taken for dead and gets a local round beside it; time it by
the reviewer's own checks if that happens often.

### Round log

The round log is a Markdown file beside the task's worktree, outside
Git, such as `WORKTREES/task-N.rounds.md`, with `fix-<slug>` for a
no-issue fix. It holds one section per round, oldest first, which the
next reviewer rechecks and the approval comment lists:

```markdown
## Round 1 at 89abcde: fail

<the reviewer's printed body>

- Fixed in 4567def: quote the path. Searched every `post` kind for an
  unquoted path; found and fixed two.

## Round 2 at 4567def: CI failed

- `test (windows-latest)`, step Smoke-check the internal scripts.
- Fixed in 0123456: use a POSIX path test.

## Round 3 at 0123456: pass

<the reviewer's printed body>
```

The failing rounds are the log's `fail` and `CI failed` rounds plus the
first line `rounds` prints, which counts the PR's failing pushed PR
reviews:

```sh
sh SCRIPTS/rounds REPO PR | head -n 1
```

### Round limit

After every failing round, a local fail, a CI failure after a local
pass or a failing pushed PR review, count the failing rounds again.
When the count reaches `ROUNDS`, stop: mark the PR a draft with
`gh pr ready PR --repo REPO --undo`, run the local checks and push the
branch as a draft checkpoint even when one fails, since a draft can't
merge, then add `hold` to the issue. Post the stop comment on the PR
with the open findings and each failing local check, and stop working
the issue. Keep the claim.

Shortcut: the log lives on one machine, so a takeover starts a new log
and counts its failing rounds from the `Review rounds` line in the PR's
[Run](#run) section. That line counts passes too, so the task reaches a
person no later than the lost log would. Move the log into GitHub state
if takeovers become common.

## Drive a PR

Check your PR at most every 10 minutes, with the state query. Do every
step you can with your own access, as
[rules.md](../rules.md#blocked-means-a-person) says. Each case below that
stops the work posts the one comment that
[rules.md](../rules.md#comment-before-you-stop) asks for.

- **Merged.** The body's `Closes #N` and the `Minimal` workflow close the
  issue. Close it yourself if it is still open, except a writing task,
  which stays open for Tidy, as [Child specs](child-specs.md) says.
  Write the [Run](#run) section one last time.
  The merge released every claim the PR held: delete each `task/M` ref
  of a set member or a one-PR spec member, which GitHub leaves behind,
  with `gh api -X DELETE repos/REPO/git/refs/heads/task/M`. Then read the
  [parent issue](../spec-to-issues/SKILL.md#parent-issue) of each spec
  the PR's markers name, through one of the PR's issues of that spec:

```sh
gh api graphql -F owner=OWNER -F name=NAME -F number=N -f query='
query($owner: String!, $name: String!, $number: Int!) {
  repository(owner: $owner, name: $name) { issue(number: $number) {
    parent { number state subIssuesSummary { total completed } } } }
}'
```

  When `completed` equals `total`, the spec has no open task left. Close
  the parent if it is open, with
  `sh SCRIPTS/post REPO issue-close P close.md --reason completed`, with a
  comment that names the PR.
  When that spec is under `specs/todo/`, move it to the same place under
  `specs/done/` with every box ticked, through a
  [no-issue fix](no-issue-fixes.md) on `fix/done-SPEC`. When two sessions
  both see the spec finished, the claim's `taken` keeps it to one PR.
  The session whose `lease` printed `created` for `fix/done-SPEC` also
  starts lens-review's
  [finished spec review](../lens-review/SKILL.md#review-a-finished-spec)
  with `REPO`, `BASE`, `SPEC` and `P`, in a fresh context in the
  background, as [Review](#review) step 2 starts a reviewer. Go on
  without it: it blocks no merge, the done move's included, and the
  loop waits for it only before it stops, as [Each turn](#each-turn)
  says. One that has returned nothing 60 minutes after its start is
  dead: post a one-line note on `P` that it died, and handle no more
  of it. Shortcut: only the session knows its review runs, so a
  restart loses it and `P` gets no comment; record it in GitHub state
  if that happens often. When it
  returns, at your next turn's step 4 at the latest, hand each finding
  to the [issue-writer](../issue-writer/SKILL.md) skill, whose step 1
  makes it a no-issue fix, an issue or a spec. Then add one line per
  finding to the review's body that names the PR, issue or spec edit
  comment it became, or says `needs a spec` with issue-writer's reply. Post the body on
  `P`, a `No findings.` body too, so the parent shows the review ran.
  Post nothing for a `skipped:` answer. Delete the body after the post:

```sh
sh SCRIPTS/post REPO issue-comment P /tmp/review-spec-P.md
```

  For a `fix/spec-SPEC` PR, run the spec-to-issues re-sync for `SPEC`
  first. Remove your worktree. Then pick again.
- **A pushed PR review failed.** A `failure` `review` status comes only
  from a pushed PR review, such as another session's review of your
  stalled PR. When its `target_url` holds `#issuecomment-`, it links a
  [red checks](../lens-review/SKILL.md#red-checks-only) note, which
  counts no round: fix each check it names, as "A check failed" says.
  Otherwise read the review the status links to:
  its body, and its line comments by the review's ID, the number after
  `#pullrequestreview-` in the status's `target_url`:

```sh
gh api "repos/REPO/pulls/PR/reviews/ID/comments?per_page=100" \
  --jq '.[] | {id, path, line, body}'
```

  Fix every case of each finding as [Review](#review) step 3 says, then
  run the rounds from step 1, which push the fix. After the push, reply
  on each line comment's thread in one line that says what changed,
  such as `Fixed in 0123abc: quote the path.`, and resolve the thread,
  both with one `post` call:

```sh
sh SCRIPTS/post REPO review-reply PR:COMMENT_ID /tmp/reply-PR.md
```

  A line comment from an earlier review that a push made outdated needs
  nothing beyond the next review. The review counts as a failing round,
  as the [round log](#round-log) says, so the
  [round limit](#round-limit) may stop the work first.
- **No checks yet.** CI runs can show a few minutes after a push. A head
  with no check runs is waiting, not failed: push nothing and look again
  at your next check.
- **A check failed.** Read the log. When it failed for a reason outside
  the change, such as a runner that died, rerun it once with
  `gh run rerun RUN_ID --repo REPO --failed`; a rerun on the same head
  is no round. Otherwise fix it and run the rounds again, as
  [Review](#review) step 6 says, which applies the round limit. A check
  that fails on the PR body, such
  as one that flags a local path, is fixed by editing the body, which
  needs no new head. A rerun may read the event's old copy of the body,
  so when it fails the same way, push to run the check again, through
  the rounds like any push.
- **A check never started.** A required check in the state query still
  has no row or a `QUEUED`, `WAITING`, `REQUESTED` or `EXPECTED` state,
  30 minutes after the push of a locally passed head. Post the pass
  anyway, as [Review](#review) step 5 says. Don't sleep on it. Find its
  run with
  `gh pr checks PR --repo REPO --required --json name,state,link`, whose
  `link` holds `/runs/RUN_ID/`. GitHub reruns only a finished run, so
  cancel it with `gh run cancel RUN_ID --repo REPO`, and at your next
  check rerun it once with `gh run rerun RUN_ID --repo REPO`. When it has
  no row or no run, or the rerun still hasn't started at the check after
  that, add `hold` to the issue and post the stop comment naming it. A
  pass stays valid: the merge waits only on that check.
- **The merge queue dropped it.** Read [merge-queue.md](merge-queue.md).
- **Conflict.** Only when `mergeable` is `CONFLICTING`: merge `origin/BASE`
  into the branch, resolve, and run the rounds from [Review](#review)
  step 1, which push the merge. A PR that is only behind `BASE` needs nothing:
  the ruleset doesn't require an up-to-date branch.
- **Steering.** For each unmarked comment on the issue with no
  `steer-ack` reply, do what it asks, then reply with a marked comment
  that contains `<!-- steer-ack: COMMENT_ID -->` and what you did.
- **Hold.** While the issue or the PR has `hold`, push nothing. Keep the
  claim and check again later.
- **The `review` status is still `pending` once CI is done.** Every
  other required check finished, or never started 30 minutes after the
  push, and the head still has only the `pending` status from
  [Review](#review) step 4. Post the pass now, as step 5 says. When the
  round log has no pass for this head, run a local round on it first,
  as [Review a pushed head](#review-a-pushed-head) says.
- **A review returns nothing.** Follow [Dead reviews](#dead-reviews).
- **A push is refused.** Never force push. Fetch the PR's head branch.
  When the remote head has commits you don't have, another session
  pushed, so read the PR body: when `claimed-by` names another session,
  stop working the issue and pick again. When it names yours, merge the
  remote branch into yours and run the rounds again before the push.
- **Waiting** for checks or the review: build your second PR, as
  [Two PRs](#two-prs) says, or sleep.

## Two PRs

A session holds the claims of at most two open PRs, fix PRs included:
one that waits on CI or its review, and one it builds. While its only PR
waits on a local review round, or is ready and waits on CI, it may open
one more PR, as
[Each turn](#each-turn) step 5 says: a stale fix PR it takes over, a
ready issue it claims, a no-issue fix or a spec fix PR. Build it in its
own worktree. Never open a third.

Each turn, drive the older PR first, as [Drive a PR](#drive-a-pr) says:
a failed review, a failed check or a conflict on it comes before work on
the newer one. A PR with `hold` still counts as one of the two.

## Sets

A set is one PR that builds several issues of one group, so siblings
and the tasks that follow them share one CI run and one review round. A
`(**PARALLEL**)` mark, or no `Depends on:` path between two tasks,
allows side-by-side work. It never forces separate PRs.

- **Group.** An issue's group is the slug in its `<!-- group:SLUG -->`
  marker, and an issue with no such marker belongs to the spec's top
  level. Issues with `spec:none` form no group.
- **Take in.** After you claim your pick, take in each other ready issue
  whose `spec:PATH` marker names the same spec and whose group is the
  same, while the set holds at most `CHUNK_MAX` issues. Take them in the
  order [Pick](#pick) gives. Then take in its [chains](#chains).
  A one-PR spec takes the whole spec
  instead, as [One PR per spec](one-pr-per-spec.md) says. Take one in by
  making its ref with `lease` on your pick's lease commit, the PR's
  first commit, which a later turn reads again:

```sh
lease=$(gh api repos/REPO/pulls/PR/commits --jq '.[0].sha')
sh SCRIPTS/lease REPO "$lease" task/M 'Claim #M for SESSION'
```

  When it prints `taken`, leave the issue out, as
  [Other create-only refs](#other-create-only-refs) says.
- **Chains.** <a id="chains"></a>With room left under `CHUNK_MAX`,
  also take in each chain member: an issue of the same spec and group
  that would be ready but for its open blockers, when every one of
  those blockers is already a member of the set. Take them in issue
  number order, and repeat until none is left or the set is full. Build
  the members in dependency order, a blocker before the task it blocks.
  A chain member doesn't [stack](stacks.md): it lands with its blocker
  in one PR. An issue with `hold`, an issue with a `writes-spec` marker
  and an issue blocked by one with that marker are never chain members.
- **Body.** Add a `Closes #M` line, a plan entry and a
  `<!-- task-issue: M -->` marker for each member, with no `Closes #M`
  line for a member with a `writes-spec` marker, then
  `sh SCRIPTS/post REPO pr-edit PR pr.md`:

```markdown
Task #N.

Closes #N
Closes #M

## Plan

- [ ] `specs/todo/skills/minimal-cut.md` `projects-sync` Delete the Projects sync
  - [ ] `src/projects.ts` is gone.
- [ ] `specs/todo/skills/minimal-cut.md` `projects-badge` Delete the Projects badge
  - [ ] `docs/badge.svg` is gone.

## Run

- Session: SESSION
- Turns: 1
- Time: 5m
- Review rounds: 0

<!-- task-issue: N -->
<!-- task-issue: M -->
<!-- claimed-by: SESSION -->
<!-- minimal-agent -->
```

- **Claims.** Each member's ref is a claim like any other, so no other
  session takes the issue. A member's freshness and takeover follow the
  PR whose body names it: a stale PR makes every member's claim stale,
  and a takeover adopts the whole PR.
- **Release.** To drop a member before your first push, delete its ref
  and remove its `Closes` line, plan entry and marker from the body.
  Drop each chain member that it blocks the same way:

```sh
gh api -X DELETE repos/REPO/git/refs/heads/task/M
sh SCRIPTS/post REPO pr-edit PR pr.md
```

- **Small-PR floor.** Before you mark the PR ready, read its size:

```sh
gh pr view PR --repo REPO --json additions,deletions
```

  When `additions + deletions` is under `SMALL_PR_LINES` and an issue of
  the same spec and group has become ready, or is a chain member as
  **Chains** says, take it in as above, build it and read the size
  again. With no ready sibling, go on: the floor
  never waits on a blocked one.

## One PR per spec

An issue with `<!-- spec-pr:one -->` lands with its whole spec in one
PR, as [one-pr-per-spec.md](one-pr-per-spec.md) says.

## Resume

A session finds work already started in two cases: its own claim after a
restart, since a restarted session keeps its `SESSION` name, or a stale
claim it takes over. A claim of your own with no PR, from a session
that stopped between the claim and the PR, comes first: run
`sh SCRIPTS/claim REPO BASE N SESSION`, which opens the PR from
`task/N` and prints `resumed URL`, then write the plan, as
[Claim](#claim) step 2 says. Either way, adopt the task's PR and its head
branch, its `headRefName`. Never redo a ticked step, never open a
second PR and never force push.

1. Make the worktree from the PR's head branch, as
   [Work the task](#work-the-task) step 1 says. When a worktree for the
   task already exists, fetch and fast-forward it to that branch.
   Commits there that were never pushed survived the restart: push them
   first, as [Review](#review) says for every push. A change that was
   never committed is gone: redo it.
2. Read the PR's plan, its comments, every comment on the issue, the
   head's checks and `review` status from the state query, and the
   [round log](#round-log) when it survived. A `pending` `review`
   status described `Passed locally; waits for CI` means a local round
   passed the head and it waits for CI: post the pass once CI is done,
   as [Review](#review) step 5 says, with a new local round first when
   the log has no pass for it. A `Review running` status means a
   review of the head runs, ended or died, as
   [Review a pushed head](#review-a-pushed-head) and
   [Dead reviews](#dead-reviews) say.
3. Go on from the first unticked step. A check still running on the head
   is not a reason to push again: wait for it. A failed check or review
   goes to [Drive a PR](#drive-a-pr).

A task with long checks, such as an hour of CI or a merge queue, must
survive a restart of the session or the machine it runs on. Before
every wait longer than a few minutes, push a draft checkpoint, or on a
ready PR a head a round passed, and tick the plan before you sleep, so a
restart loses at most the work since the last push. While a ready PR's
repair round runs, its fix stays local until the round passes.

### Take over a stale claim

A ready issue whose claim is stale already has `task/<n>`. When the
claim has no PR, run `sh SCRIPTS/claim REPO BASE N SESSION`: it opens the
PR from `task/N` and prints `takeover URL`, or `taken` when the claim is
fresh or another session opened the PR first. Then go on from step 3.
Otherwise the claim has a task's PR:

1. Resume the task's PR as above, on top of its head, keeping its
   commits.
2. Before your first push, edit the PR body to `claimed-by: SESSION`,
   and its [Run](#run) section to `Session: SESSION`.
   That one PR holds every issue its `task-issue` markers name, so a
   [set](#sets) is taken over whole.
3. Post a marked comment on each of those issues:
   `Taken over by SESSION from OLD after H hours without a push or a plan tick.`
4. Push to the PR's head branch as a fast-forward, as
   [Review](#review) says for every push:
   `git push origin HEAD:HEAD_BRANCH`. When the push is refused,
   another session took over first: pick again.

## Stale claims

A claim is fresh from the newer of two times on the task's PR: its head
commit's `committedDate` and its `updatedAt`, which a push or a plan tick
moves. It is stale when that time is older than `STALE_HOURS` and the PR
hasn't merged. A PR with a `mergeQueueEntry` is never stale. A claim
with no PR, a `task/N` whose PR was never opened, is fresh from its head
commit's date alone, its lease commit's when nothing was pushed. No
label records it: the state query's `stale` field computes it for each
PR and claim. Never delete a claim branch: it stays until its holder or
a person releases it.

## Stalled reviews

A PR's review is stalled when the PR is not a draft, every required
check on its head passed at least 60 minutes ago, and its head has no
`review` status. In the state query that is a PR with `isDraft` false
and `review` null; read when its checks finished with:

```sh
gh pr checks PR --repo REPO --required --json name,state,completedAt
```

Every row but `review` is `SUCCESS`, and the newest `completedAt` is
when they all passed.

- **Yours.** At [Each turn](#each-turn) step 4, run a local round on
  the head, as [Review a pushed head](#review-a-pushed-head) says, and
  post its pass, as [Review](#review) says, and turn on
  auto-merge if it is off, as
  [Work the task](#work-the-task) step 6 says.
- **Another session's.** A PR whose `claimed-by` names another session
  gets a pushed PR review from you, recorded first as
  [Review a pushed head](#review-a-pushed-head) says, and run by the
  [lens-review](../lens-review/SKILL.md) skill in a fresh context
  started by one of the harness ways [Review](#review) step 2 lists,
  with `REPO` and the PR number as its only inputs, since its author runs no
  local round on that head. Don't take its claim, push to it or merge
  it: its holder fixes what the review finds, and the claim goes stale only as
  [Stale claims](#stale-claims) says.

## Red base

When a context that `BASE`'s rules require fails on the newest commit of
`BASE`, read from the base commit's contexts in the state query, the next
landing could build on a broken tree. Other failing checks don't stop
work. Before any other work:

1. When an open PR titled `Fix BASE at SHA7` exists, wait for it.
2. Otherwise claim the fix with a create-only ref `task/red-SHA7`, as in
   [Other create-only refs](#other-create-only-refs), and open a PR with that
   title. `taken` means another session took it. Fix the failure, run
   the rounds as [Review](#review) says and turn on auto-merge.

## Squash message

A squash commit on `BASE` holds one subject line and no body:

```text
Name the Codex sleep command (#42)
```

- The subject is `TITLE (#PR)`. `TITLE` is the PR's title without a
  leading `[SPEC]` and without trailing requirement references such as
  `(R1)`: for the PR title `[release-notes] Add the releases page (R1)`
  it is `Add the releases page`. Write a `'` in it as `'\''`.
- The body is empty. It never holds the branch's commit list, a lease
  commit's `Claim #N` line, a marker, the bot tag or any attribution,
  such as a `Co-Authored-By` trailer.

Pass `--subject 'TITLE (#PR)' --body ''` with the merge command. A
merge queue takes no message from the command: it uses the repository's
squash defaults, which the repo-setup skill sets to the PR title and a
blank body. Commit without attribution on the branch too, as `AGENTS.md`
says, since GitHub copies a `Co-Authored-By` trailer from a branch
commit into the squash commit.

## Sleep

Sleep at most 10 minutes between turns while you wait on checks, the review or
another session's claim. In Claude Code, run `sleep 600` as a background Bash
command with `run_in_background: true`. Take the next turn when the command
ends. If you use a poll loop, wait at least 10 minutes between checks.

## Run

Every PR body has a `## Run` section after its plan and before its
markers. It records what the work on the PR cost:

```markdown
## Run

- Session: loop-a
- Turns: 14
- Time: 2h 10m
- Review rounds: 2
- Tokens: 1.2M (in 2k, cache write 180k, cache read 1.0M, out 21k; claude-code)
- Subagent tokens: 340k (in 1k, cache write 60k, cache read 270k, out 9k; 2 subagents)
```

- `Session` is the `SESSION` that holds the claim.
- `Turns` is the number of turns any session has spent on this PR. Add
  the turns since your last write to the number already in the body.
- `Time` is the time from the lease commit's date, the PR's first
  commit, to now, or to the merge once the PR has merged.
- `Review rounds` is the number of review rounds on the PR: local
  rounds, CI failures after a local pass and pushed PR reviews. Add
  one for each round since your last write.
- `Harness problems`, only when there is one, links the issue or holds
  the note that rules.md's
  [Sort a follow-up first](../rules.md#sort-a-follow-up-first) case 4
  names, yours or one a review returned. Copy a review's line in when
  you read its verdict.
- `Tokens` is what your session spent on this PR since the lease commit,
  and `Subagent tokens` what its subagents, such as each review, spent.
  Print both lines with the `tokens` script, passing the lease commit's
  date, and copy them in as printed:

```sh
since=$(gh pr view PR --repo REPO --json commits --jq '.commits[0].committedDate')
sh SCRIPTS/tokens "$since"
```

  The script reads your harness's own session log. When the log has no
  count, it prints `- Tokens: unknown (HARNESS)`: write that, never an
  estimate, and never leave the line out. It counts only your session,
  so a takeover's count starts at the takeover, and a review run as a
  separate session isn't in it.

The `claim` script writes the section with `Turns: 0` and
`Review rounds: 0`. A no-issue fix's body has it too. Write it again
after each review round, so a takeover can count the rounds, and when
you edit the body for another reason, such as a plan tick, mark the PR
ready, see it merged or post the
[stop comment](../rules.md#comment-before-you-stop). Never edit the body
only to add a turn: the edit moves the PR's `updatedAt`, which would
keep a claim fresh that should go stale.
