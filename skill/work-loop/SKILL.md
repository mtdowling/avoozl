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

Each spec under `specs/todo/` has one open phase PR at a time, and its
phases land in list order. Start one session per spec with work, up to
what the machine and CI can carry. No session is the single writer: the
create-only phase branch keeps sessions apart. Inside a phase, the
session that holds the claim is the integrator, and its helpers build
the phase's tasks side by side, as [Build the phase](#build-the-phase)
says.

```sh
gh api graphql -f query='{ viewer { login } }'
```

Set these before the first turn:

- `REPO`: the repository, such as `mtdowling/avoozl`.
- `BASE`: the branch every PR targets, such as `main`.
- `SESSION`: a short name unique to this session, such as `loop-a`.
- `CHECKOUT`: a clone of `REPO`. Make one worktree per PR beside it,
  under `WORKTREES`.
- `SCRIPTS`: the [internal scripts](../rules.md#internal-scripts) folder,
  `scripts/internal` beside the skills.
- `ROUNDS`: failing review rounds after which a phase goes to a person,
  as [Round limit](#round-limit) counts them. Default 3.

A seed that names one spec, such as "only the `release-notes` spec",
limits the turn's work to the lines `ready` prints for that spec's path.

Read `STALE_HOURS`, `SMALL_PR_LINES` and `LENS_CHECKS` from the
[settings](../rules.md#settings) on `BASE`:

```sh
git -C CHECKOUT show origin/BASE:AGENTS.md | grep -E '^- `(STALE_HOURS|SMALL_PR_LINES|LENS_CHECKS)`:'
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

Follow the repository's AGENTS.md for commits, checks and pushes. Commit
as the repository's normal Git identity with a short imperative message
and no attribution. Name the remote and branch in every push. Never
force push, and never rebase a pushed branch: take `BASE` into a branch
by merging `origin/BASE`. Follow [rules.md](../rules.md): the settings,
the markers, what counts as blocked, the one comment before you stop,
sorting follow-ups and splitting a big phase.

## Rare paths

Most turns need only this file. Read a reference file beside it when its
trigger holds:

- [no-issue-fixes.md](no-issue-fixes.md): an open PR's head branch
  starts with `fix/`, or the session finds a small bug.
- [merge-queue.md](merge-queue.md): `BASE` has a `merge_queue` rule
  and the queue dropped your PR.

## Markers

Write and read every marker as the
[marker table](../rules.md#markers) says: every comment, review and body
this loop writes is a marked one. Each also starts with the bot tag, as
[rules.md](../rules.md#tag-every-post) says.

A phase PR is the open PR whose head is `phase/SPEC/PHASE`. Its body has
`<!-- spec-phase:PATH phase:PHASE -->`, with `PATH` the spec's path
under `specs/todo/`, which never changes for the spec's phase PRs even
after the spec moves to `specs/done/`.

## Each turn

1. **Read.** Fetch `origin/BASE` in `CHECKOUT`, run the state query
   below once, and pass its output to `ready`, as
   [Find the work](#find-the-work) says.
2. **Fix a red base first.** When a required context fails on the newest
   commit of `BASE`, follow [Red base](#red-base) before anything else.
   Other failing checks don't stop work.
3. **Tidy.** For each `open` line `ready` printed, open that phase's
   PR with no claim, `sh SCRIPTS/claim REPO BASE PATH PHASE -`, which
   holds none of your [two PRs](#two-prs), so no spec under
   `specs/todo/` waits without a phase PR. For each merged PR in `prs`
   whose head starts with `phase/` and whose spec is under `specs/done/`
   on `origin/BASE`, run the [spec-end review](#spec-end-review) unless
   its comments already hold the spec's `spec-review` marker.
4. **Continue your own work.** When an open PR's body says
   `claimed-by: SESSION`, a phase PR or a
   [no-issue fix](no-issue-fixes.md) PR, resume it, as [Resume](#resume)
   says. A claim whose `session` is yours and whose `pr` is `null` is
   yours too: resume it the same way. You hold at most
   [two PRs](#two-prs). Before you pick new work, start the review of
   each PR whose review is [stalled](#stalled-reviews), yours first.
5. **Pick and claim.** When you hold no PR, or [Two PRs](#two-prs) lets
   you open a second, take over a stale fix PR first, as
   [No-issue fixes](no-issue-fixes.md) says. With none, find the work,
   pick a line, claim it and check its spec, as below. Then build it.
6. **Wait.** When there is nothing to do, sleep, as [Sleep](#sleep) says.

Stop when `ready` prints nothing, no open PR says `claimed-by: SESSION`,
and every open phase PR is fresh or has `hold`, since another session or
a person moves each of them. Before the stop, wait for each
[spec-end review](#spec-end-review) you started that has not returned,
and handle it as that section says. Then post the
[stop comment](../rules.md#comment-before-you-stop) on each PR still
yours.

## Read the state

One call returns everything a turn needs, as JSON:

```sh
sh SCRIPTS/state REPO BASE
```

The script runs one GraphQL query, `state.graphql` beside it, and prints:

| Key | Holds |
|---|---|
| `stale_hours` | `STALE_HOURS` from `AGENTS.md` on `BASE`, or from a `STALE_HOURS` environment variable, which wins |
| `base` | the newest commit of `BASE`, `oid`, and its `contexts`, each a `name` and a `state` |
| `prs` | the PRs into `BASE`, open and merged, each with `labels`, `reviews`, its last 30 `comments`, its head's `checks`, `review` (the `review` status's state), `idle_hours` and `stale` |
| `claims` | each `phase/SPEC/PHASE` ref, with its `spec`, `phase`, the `session` its lease names, its open `pr` or `null`, that PR's `labels`, `idle_hours` and `stale` |

A claim's `pr` is the open PR whose head is its branch. Look in `prs`
for your own `claimed-by` before you pick.

Shortcut: the script reads the 50 most recently updated open and merged
PRs into `BASE` and the first 100 `phase/` refs. When a repository has
more than that, read the rest with `gh`, such as
`gh pr list --base BASE --state all`.

## Find the work

Save what `state` printed and pass it to `ready` from the top of
`CHECKOUT`, with `origin/BASE`:

```sh
sh SCRIPTS/state REPO BASE > /tmp/state-SESSION.json
cd CHECKOUT && sh SCRIPTS/ready /tmp/state-SESSION.json origin/BASE
```

It reads each spec under `specs/todo/` at `origin/BASE` with `graph`.
A spec's next phase is its first with an open task. It prints one line
per piece of work, in pick order:

- `takeover PATH PHASE PR`: the next phase's claim is stale, as
  [Stale claims](#stale-claims) says. `PR` is `-` when the claim has no
  open PR.
- `claim PATH PHASE PR`: the next phase's PR is open, and no session
  holds it.
- `open PATH PHASE`: the next phase has no PR yet.
- `done PATH`: every task is ticked, but the spec is still under
  `specs/todo/`.

A claim whose PR has `hold` prints nothing, and neither does a fresh
claim. A spec that `graph` refuses prints `refused PATH` on stderr:
post its refusals on the newest PR that changed it, and leave it.

## Pick

A stale [no-issue fix](no-issue-fixes.md) PR, an open PR on a `fix/`
branch whose body has a `claimed-by` marker, comes before every line:
take over the one with the oldest freshness time.

Then take the first line `ready` printed. Takeovers come first, since
their work has started, then `claim` lines, then `open` lines, each in
path order. Claim a `claim` or `open` line the same way, as
[Claim](#claim) says. A seed's spec
filter still applies on top of the list. For a `done` line, open a
[no-issue fix](no-issue-fixes.md) on `fix/done-SPEC` that moves the spec
to the same place under `specs/done/`, every box ticked, and nothing
else.

## Claim

A claim is the branch `phase/SPEC/PHASE`, created through the API, which
refuses to create a ref that exists. Never claim with `git push`: a push
accepts any fast-forward, so two sessions could both succeed.

1. Claim the phase and open its draft PR with one call, from the top of
   `CHECKOUT` after the fetch:

```sh
cd CHECKOUT && sh SCRIPTS/claim REPO BASE PATH PHASE SESSION
```

   The script makes a lease commit, `Claim SPEC/PHASE for SESSION`, on
   `BASE`'s tree, so the PR has a commit, and creates the branch on it.
   Then it opens a draft PR titled `Build SPEC`, or `Build SPEC: TITLE`
   with the phase item's title, whose body is the phase's checklist. It
   prints one line:
   - `claimed URL`: the claim is yours. For a phase whose PR is open
     with no claim, the script adds a `Claim` lease commit on top of the
     `Open SPEC/PHASE` one, which GitHub takes only as a fast-forward,
     so one session wins, and writes `claimed-by` into the body.
   - `opened URL`: with `-` in place of `SESSION`, the PR is open with
     no claim and no `claimed-by` marker, and its `## Run` says
     `Session: none`.
   - `taken`: another session holds the branch. Don't retry the same
     phase and don't push to its branch. Pick again.
   - `done`: the phase has no open task on `BASE` any more. Pick again.
   - `resumed URL` or `takeover URL`: the branch existed with no PR, as
     [Stale claims](#stale-claims) says, and the new PR is now yours.
     A takeover also follows
     [Take over a stale claim](#take-over-a-stale-claim) steps 3 and 4.

   The body it writes:

```markdown
Spec: `specs/todo/skills/release-notes.md`, phase `notes`.

## Tasks

- [ ] `changelog` Read the changelog
  - [ ] `changelog-parse` Parse the changelog
  - [ ] `changelog-test` Test the parser
- [ ] `page-route` Add the releases page

## Run

- Session: loop-a
- Turns: 0
- Time: 0m
- Review rounds: 0

<!-- spec-phase:specs/todo/skills/release-notes.md phase:notes -->
<!-- claimed-by: loop-a -->
<!-- minimal-agent -->
```

2. Keep the checklist equal to the spec's ticks on the phase branch.
   After each push that ticks a task, write the checklist again from
   `sh SCRIPTS/graph --checklist PHASE PATH HEAD` and post the body
   with `sh SCRIPTS/post REPO pr-edit PR pr.md`, keeping the `## Run`
   section, as [Run](#run) says. [Resume](#resume) reads the ticks from
   the spec, so the body is only the view a person reads.

### Check the spec

Right after you claim a phase, check that its spec still holds. Read the
spec at `origin/BASE`, and list the specs that landed since it was last
changed:

```sh
since=$(git -C CHECKOUT log -1 --format=%cI origin/BASE -- PATH)
git -C CHECKOUT log --since="$since" --name-only --format= origin/BASE -- specs/ | sort -u
```

1. **First phase of a spec.** No task of the spec is ticked yet. Make a
   consistency and coherence pass over the whole spec. Read it against
   `origin/BASE` and every spec the command above lists, and check that
   each task:
   - is still needed, and no other work already did it,
   - still fits the designs that landed since,
   - has acceptance that can still be met, and
   - doesn't clash with another open spec under `specs/todo/`.
2. **Any later phase.** Check only this phase's tasks and acceptance.

Then act on what you found:

- **Nothing wrong.** Build the phase.
- **A wording or task fix that keeps the spec's goal.** Fix the spec in
  a spec fix PR, one of your [two PRs](#two-prs), and build no task it
  changes until it lands:
  1. Claim `fix/spec-SPEC` and open the PR as a
     [no-issue fix](no-issue-fixes.md) does, with its body, markers,
     resume and takeover rules. Its one area is the spec file, as
     [rules.md](../rules.md#no-issue-fixes) says. Title it
     `Fix spec SPEC`, with one plan line per fix.
  2. Before each review round, post or edit the graph comments, as the
     spec-to-prs skill's
     [Post the graph](../spec-to-prs/SKILL.md#post-the-graph-on-the-spec-pr)
     step says.
  3. Once it merges, update the phase PR, as the spec-to-prs skill's
     [After a revision](../spec-to-prs/SKILL.md#after-a-revision) says.
- **A task to delete or split, or a change to the spec's goal or
  design.** Don't edit the spec. Add `hold` to the phase PR, post the
  [stop comment](../rules.md#comment-before-you-stop) on it naming the
  problem and the proposed fix (delete, change or split), tell the
  caller, and pick again. Nobody pushes to the phase until a person
  removes `hold`.

The list command also prints the spec itself and paths since deleted;
read only the specs that exist at `origin/BASE`.

### Other create-only refs

A `fix/<slug>`, a `red/SHA7` and a spec-end `review/SPEC` are
create-only refs too. Make each with
`sh SCRIPTS/lease REPO FROM REF MESSAGE`: it makes a lease commit with
`MESSAGE` on `FROM`, a branch or a full SHA, and creates branch `REF` at
it. It prints `created`, or `taken` when another session created `REF`
first: then don't retry it and don't push to its branch. A red base
fix:

```sh
sh SCRIPTS/lease REPO BASE red/SHA7 'Claim red SHA7 for SESSION'
```

## Build the phase

1. Make a worktree at the PR's head branch, `HEAD_BRANCH`, its
   `headRefName`. A no-issue fix, new or resumed, uses `fix-<slug>` in
   place of `phase-SPEC-PHASE`:

```sh
git -C CHECKOUT fetch origin HEAD_BRANCH
git -C CHECKOUT worktree add WORKTREES/phase-SPEC-PHASE -b phase-SPEC-PHASE origin/HEAD_BRANCH
```

2. Read the spec at `origin/BASE`: each of the phase's tasks, its
   acceptance bullets, its `Door:` bullet when it has one, and the
   design sections it needs. Read every steering comment on the PR. When
   the phase won't fit one PR, stop, as
   [rules.md](../rules.md#split-a-big-phase) says.
3. Apply [One-way doors](../rules.md#one-way-doors). Build only the
   public surface a task's `Door:` bullet names, at its smallest size:
   no new export, flag or config key unless the spec names it. When the
   work needs a surface the spec doesn't name, stop: post a marked
   comment on the PR that proposes the surface, its smallest shape and
   why the task needs it. Add `hold` and push nothing for it. A person
   revises the spec or answers the comment.
4. Build the tasks in `depends_on` order, from the JSON
   `sh SCRIPTS/graph PATH origin/BASE` prints. A task is ready once each
   task it depends on is ticked on the phase branch. Build each ready
   task yourself, or hand it to a [helper](#helpers). Each task lands on
   the phase branch as one commit that makes the change and ticks the
   task's own leaf line in the spec, `- [ ]` to `- [x]`, and nothing
   else in the spec. Tick a group yourself once its last child is
   ticked. Sort anything you find outside the acceptance as
   [rules.md](../rules.md#sort-a-follow-up-first) says, and keep it out
   of this PR.
5. After each task's commit lands, run the local checks, as
   [Review](#review) step 1 says, and push a draft checkpoint:
   `git push origin HEAD:HEAD_BRANCH`. Run each `git push` as its own
   command, since some harness safety policies refuse a push chained
   with other commands. A draft runs no code CI. Push at least every
   `STALE_HOURS / 2` hours while working, so the claim stays fresh, and
   write the checklist, as [Claim](#claim) step 2 says.
6. When every task of the phase is ticked, and for the spec's last
   phase once you have moved the spec to `specs/done/` in one more
   commit, land the phase, as [Land the phase](#land-the-phase) says.

A phase PR changes its spec only by ticks, plus the last phase's move.
Any other spec change goes through a spec fix PR, as
[Check the spec](#check-the-spec) says, since the review reads each
task's acceptance at `BASE`.

### Helpers

When two or more tasks are ready at once, you may hand each to a
fresh-context subagent, a helper, at the same time. Give each helper the
spec path, its task's slug, its acceptance and a worktree of its own on
a local branch from the phase branch's head:

```sh
git -C WORKTREES/phase-SPEC-PHASE worktree add ../phase-SPEC-PHASE-TASK -b phase-SPEC-PHASE-TASK HEAD
```

The helper builds that one task, runs the local checks, ticks its leaf
line and leaves one commit. It never pushes. You are the integrator:
merge each helper's branch into the phase branch with `git merge`, fix
a conflict yourself, run the local checks and push the checkpoint. Leaf
lines in a spec are always apart by at least one acceptance bullet, so
two helpers' ticks never conflict. Remove each helper's worktree once
its commit is merged. A small task doesn't need a helper, and a harness
with no subagents builds the tasks one after another. Helpers are
authors: the [Review](#review) still runs in a context that saw none of
the work.

### Manual tasks and spec links

- **`(**MANUAL**)`.** A person does the task. When it is ready, add
  `hold` to the PR and post the stop comment, naming the task and what
  the person must do. The person does it, ticks the task's box in the
  PR body and removes `hold`. Then commit the tick to the spec.
- **`Writes spec:`.** The task adds the child spec at that path, as a
  list form spec. Before each review round, post or edit the child's
  graph section on the PR, as the spec-to-prs skill's
  [Post the graph](../spec-to-prs/SKILL.md#post-the-graph-on-the-spec-pr)
  step says. When the child's graph lists a one-way door, the phase gets
  `hold` instead of auto-merge, and a person merges it. Once the phase
  merges, the child is a spec on `BASE`, and `ready` opens its first
  phase.
- **`Depends on spec: NAME`.** The task is ready only once spec `NAME`
  is under `specs/done/` on `BASE`. Build the phase's other tasks first.
  While it waits, keep the PR a draft, and every `STALE_HOURS / 2` hours
  post one marked comment on it, `Waiting on spec NAME.`, which moves
  its `updatedAt` and so keeps the claim fresh. Merge `origin/BASE` in
  once `NAME` lands.

### Gate PRs only

GitHub needs only three things from a phase: the claim, a checkpoint
push at least every `STALE_HOURS / 2` hours, and the landing. All other
work may stay local: helpers in local worktrees, and checks on every
commit. When the repository has a commit hook that runs its checks, such
as a `pre-commit` script set with
`git -C CHECKOUT config core.hooksPath HOOKS`, keep it on in every
worktree. A commit the hook or the local checks fail is fixed or
reverted before the next task's commit, so the phase branch stays green
between gates.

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
   0, a fail sends the phase to a person. Pass no
   [risk tier](../lens-review/SKILL.md#risk-tier): the reviewer picks
   it, and a phase PR over `SMALL_PR_LINES` changed lines is `high`.
   Run it in the background when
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
   Fix a one-way door finding by removing the surface the spec doesn't
   name, or stop and ask for it, as [Build the phase](#build-the-phase)
   step 3 says. Commit, write the fix commit and what you searched under
   the round in the log, and go back to step 1, unless the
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
fix, a merge of `BASE` or a steering change, needs its own rounds from
step 1 and its own post.

A head that no local round passed, such as one a crash left pushed, or
one whose round log is gone, gets a new local round on that head before
you post. Of the PRs this loop reviews, only another session's
[stalled](#stalled-reviews) PR gets a pushed PR review, which posts on
GitHub, since its author runs no local rounds for you to hand a verdict
to. lens-review names the other PRs that take that path.

Act on each review as it lands. Never wait for one PR's review before
you fix or merge another PR. Never review your own work, and don't add
review checks to your own prompt as a self-check: the author would grade
its own work.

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
add `hold` to the PR and post the stop comment.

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

The round log is a Markdown file beside the PR's worktree, outside
Git, such as `WORKTREES/phase-SPEC-PHASE.rounds.md`, with `fix-<slug>`
for a no-issue fix. It holds one section per round, oldest first, which
the next reviewer rechecks and the approval comment lists:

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
merge, then add `hold` to the PR. Post the stop comment on the PR with
the open findings and each failing local check, and stop working the
phase. Keep the claim.

Shortcut: the log lives on one machine, so a takeover starts a new log
and counts its failing rounds from the `Review rounds` line in the PR's
[Run](#run) section. That line counts passes too, so the phase reaches a
person no later than the lost log would. Move the log into GitHub state
if takeovers become common.

## Land the phase

1. Run the review rounds on the last head, as [Review](#review) says,
   and push the commit the last round passed. Write the [Run](#run)
   section and the checklist.
2. Mark the PR ready and turn on auto-merge with the merge command from
   `BASE`'s rules. Marking it ready starts the code CI on every
   required system. With no merge queue, it is:

```sh
gh pr ready PR --repo REPO
gh pr merge PR --repo REPO --squash --auto --subject 'TITLE (#PR)' --body ''
```

3. Once every required check on the pushed head passes, post the
   review's result on that exact head, as [Review](#review) step 5 says.
   GitHub merges the PR once the ruleset passes.

When `--auto` errors because the PR is already in clean status, every
required check has passed: merge it at once with the same command
without `--auto`. The ruleset guards every one of these merges.

## Drive a PR

Check your PR at most every 10 minutes, with the state query. Do every
step you can with your own access, as
[rules.md](../rules.md#blocked-means-a-person) says. Each case below that
stops the work posts the one comment that
[rules.md](../rules.md#comment-before-you-stop) asks for.

- **Merged.** Write the [Run](#run) section one last time and remove
  your worktree. Fetch `origin/BASE`. When the spec is still under
  `specs/todo/`, claim its next open phase at once, as
  [Claim](#claim) says: `ready` names it. When the phase was the spec's
  last, run the [spec-end review](#spec-end-review). For a
  `fix/spec-SPEC` PR, update the spec's open phase PR, as the
  spec-to-prs skill's
  [After a revision](../spec-to-prs/SKILL.md#after-a-revision) says.
  Then pick again.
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
  that fails on the PR body, such as one that flags a local path, is
  fixed by editing the body, which needs no new head. A rerun may read
  the event's old copy of the body, so when it fails the same way, push
  to run the check again, through the rounds like any push.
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
  that, add `hold` to the PR and post the stop comment naming it. A
  pass stays valid: the merge waits only on that check.
- **The merge queue dropped it.** Read [merge-queue.md](merge-queue.md).
- **`BASE` moved.** Only when `mergeable` is `CONFLICTING`, or the phase
  needs a change that landed: merge `origin/BASE` into the branch,
  resolve, and run the local checks, then the rounds from
  [Review](#review) step 1 on a ready PR. A PR that is only behind
  `BASE` needs nothing: the ruleset doesn't require an up-to-date
  branch.
- **Steering.** For each comment on the PR without the
  `<!-- minimal-agent -->` marker and with no `steer-ack` reply, do what
  it asks, then reply with a marked comment that contains
  `<!-- steer-ack: COMMENT_ID -->` and what you did.
- **Hold.** While the PR has `hold`, push nothing. Keep the claim and
  check again later.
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
  stop working the phase and pick again. When it names yours, merge the
  remote branch into yours and run the rounds again before the push.
- **Waiting** for checks or the review: build your second PR, as
  [Two PRs](#two-prs) says, or sleep.

## Spec-end review

When a spec's last phase merges, the session whose turn sees it first,
in the Merged step or in Tidy, starts one fresh reviewer over the whole
spec's work. It never blocks a merge and posts no status.

1. Find the spec's merged phase PRs by their `phase/SPEC/` head, oldest
   first, and look for an earlier wave on the newest, `LAST`:

```sh
gh pr list --repo REPO --base BASE --state merged --limit 500 \
  --json number,headRefName,mergedAt,mergeCommit \
  --jq 'map(select(.headRefName | startswith("phase/SPEC/"))) | sort_by(.mergedAt)[]
    | [.number, .mergeCommit.oid] | @tsv'
gh api --paginate "repos/REPO/issues/LAST/comments?per_page=100" \
  --jq '.[] | select(.body | contains("<!-- spec-review: PATH -->")) | .id'
```

   When the second command prints an ID, the wave ran: stop. Otherwise
   claim the wave with
   `sh SCRIPTS/lease REPO BASE review/SPEC 'Claim review SPEC for SESSION'`;
   `taken` means another session runs it: stop.
2. Start the reviewer in the background, as [Review](#review) step 2
   starts one, running the lens-review skill's
   [finished spec review](../lens-review/SKILL.md#review-a-finished-spec)
   with `REPO`, `BASE`, `PATH` and the merge commits. Go on without it.
   One that has returned nothing 60 minutes after its start is dead:
   post a one-line note on `LAST` that it died, and handle no more of
   it. Post nothing for a `skipped:` answer.
3. When it returns, post the body it wrote as one comment on `LAST`,
   with `<!-- spec-review: PATH -->` added, a `No findings.` body too,
   so the PR shows the review ran.
4. Turn each finding into work: a no-issue fix when it meets the
   [bar](../rules.md#no-issue-fixes), and otherwise a task in one small
   fix spec, `specs/todo/CATEGORY/SPEC-fixes.md`, opened as a spec PR.
   A wave with no finding needs nothing more.

## Two PRs

A session holds the claims of at most two open PRs, fix PRs included:
one that waits on CI or its review, and one it builds. While its only PR
waits on a local review round, or is ready and waits on CI, it may open
one more PR, as [Each turn](#each-turn) step 5 says: a stale fix PR it
takes over, a phase it claims, a no-issue fix or a spec fix PR. Build it
in its own worktree. Never open a third. A spec fix PR that
[Check the spec](#check-the-spec) opens may be your second while the
phase builds, since the phase's changed tasks wait on it, and a phase
PR you open with no claim, `-`, is no PR of yours.

Each turn, drive the older PR first, as [Drive a PR](#drive-a-pr) says:
a failed review, a failed check or a conflict on it comes before work on
the newer one. A PR with `hold` still counts as one of the two.

## Resume

A session finds work already started in two cases: its own claim after a
restart, since a restarted session keeps its `SESSION` name, or a stale
claim it takes over. A claim of your own with no PR, from a session
that stopped between the claim and the PR, comes first: run
`sh SCRIPTS/claim REPO BASE PATH PHASE SESSION`, which opens the PR from
the branch and prints `resumed URL`. Either way, adopt the phase's PR and
its head branch, its `headRefName`. Never redo a ticked task, never open
a second PR and never force push.

1. Make the worktree from the PR's head branch, as
   [Build the phase](#build-the-phase) step 1 says. When a worktree for
   the phase already exists, fetch and fast-forward it to that branch.
   Commits there that were never pushed survived the restart: push them
   first, as [Review](#review) says for every push. A helper's commit
   that was never merged survived in its worktree: merge it. A change
   that was never committed is gone: redo it.
2. Read the spec's ticks on the phase branch, the PR's comments, the
   head's checks and `review` status from the state query, and the
   [round log](#round-log) when it survived. A `pending` `review`
   status described `Passed locally; waits for CI` means a local round
   passed the head and it waits for CI: post the pass once CI is done,
   as [Review](#review) step 5 says, with a new local round first when
   the log has no pass for it. A `Review running` status means a
   review of the head runs, ended or died, as
   [Review a pushed head](#review-a-pushed-head) and
   [Dead reviews](#dead-reviews) say.
3. Go on from the first unticked task. A check still running on the head
   is not a reason to push again: wait for it. A failed check or review
   goes to [Drive a PR](#drive-a-pr).

A phase with long checks, such as an hour of CI or a merge queue, must
survive a restart of the session or the machine it runs on. Before
every wait longer than a few minutes, push a draft checkpoint, or on a
ready PR a head a round passed, so a restart loses at most the work
since the last push. While a ready PR's repair round runs, its fix stays
local until the round passes.

### Take over a stale claim

A `takeover` line names a stale claim. When it has no PR, run
`sh SCRIPTS/claim REPO BASE PATH PHASE SESSION`: it opens the PR from
the branch and prints `takeover URL`, or `taken` when the claim is fresh
or another session opened the PR first. Then go on from step 3.
Otherwise the claim has a phase PR:

1. Resume the PR as above, on top of its head, keeping its commits.
2. Before your first push, edit the PR body to `claimed-by: SESSION`,
   and its [Run](#run) section to `Session: SESSION`.
3. Post a marked comment on the PR:
   `Taken over by SESSION from OLD after H hours without a push or a body edit.`
4. Push to the PR's head branch as a fast-forward, as
   [Review](#review) says for every push:
   `git push origin HEAD:HEAD_BRANCH`. When the push is refused,
   another session took over first: pick again.

## Stale claims

A claim is fresh from the newer of two times on its PR: its head
commit's `committedDate` and its `updatedAt`, which a push, a body edit
or a comment moves. It is stale when that time is older than `STALE_HOURS` and
the PR hasn't merged. A PR with a `mergeQueueEntry` is never stale. A
claim with no open PR is fresh from its head commit's date alone, its
lease commit's when nothing was pushed. No label records it: the state
query's `stale` field computes it for each PR and claim. Never delete a
claim branch: it stays until its holder or a person releases it.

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
  post its pass, as [Review](#review) says, and turn on auto-merge if
  it is off, as [Land the phase](#land-the-phase) says.
- **Another session's.** A PR whose `claimed-by` names another session
  gets a pushed PR review from you, recorded first as
  [Review a pushed head](#review-a-pushed-head) says, and run by the
  [lens-review](../lens-review/SKILL.md) skill in a fresh context
  started by one of the harness ways [Review](#review) step 2 lists,
  with `REPO` and the PR number as its only inputs, since its author
  runs no local round on that head. Don't take its claim, push to it or
  merge it: its holder fixes what the review finds, and the claim goes
  stale only as [Stale claims](#stale-claims) says.

## Red base

When a context that `BASE`'s rules require fails on the newest commit of
`BASE`, read from the base commit's contexts in the state query, the next
landing could build on a broken tree. Other failing checks don't stop
work. Before any other work:

1. When an open PR titled `Fix BASE at SHA7` exists, wait for it.
2. Otherwise claim the fix with a create-only ref `red/SHA7`, as in
   [Other create-only refs](#other-create-only-refs), and open a PR with
   that title. `taken` means another session took it. Fix the failure,
   run the rounds as [Review](#review) says and turn on auto-merge.

## Squash message

A squash commit on `BASE` holds one subject line and no body:

```text
Build release-notes: Ship the releases page (#42)
```

- The subject is `TITLE (#PR)`. `TITLE` is the PR's title without
  trailing requirement references such as `(R1)`. Write a `'` in it as
  `'\''`.
- The body is empty. It never holds the branch's commit list, a lease
  commit's `Claim` line, a marker, the bot tag or any attribution, such
  as a `Co-Authored-By` trailer.

Pass `--subject 'TITLE (#PR)' --body ''` with the merge command. A
merge queue takes no message from the command: it uses the repository's
squash defaults, which the repo-setup skill sets to the PR title and a
blank body. Commit without attribution on the branch too, as `AGENTS.md`
says, since GitHub copies a `Co-Authored-By` trailer from a branch
commit into the squash commit.

## Sleep

Sleep at most 10 minutes between turns while you wait on checks, the
review or another session's claim. In Claude Code, run `sleep 600` as a
background Bash command with `run_in_background: true`. Take the next
turn when the command ends. If you use a poll loop, wait at least 10
minutes between checks.

## Run

Every PR body has a `## Run` section after its checklist or plan and
before its markers. It records what the work on the PR cost:

```markdown
## Run

- Session: loop-a
- Turns: 14
- Time: 2h 10m
- Review rounds: 2
- Tokens: 1.2M (in 2k, cache write 180k, cache read 1.0M, out 21k; claude-code)
- Subagent tokens: 340k (in 1k, cache write 60k, cache read 270k, out 9k; 5 subagents)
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
  and `Subagent tokens` what its subagents, such as each helper and
  review, spent. Print both lines with the `tokens` script, passing the
  lease commit's date, and copy them in as printed:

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
you edit the body for another reason, such as the checklist, mark the PR
ready, see it merged or post the
[stop comment](../rules.md#comment-before-you-stop). Never edit the body
only to add a turn: the edit moves the PR's `updatedAt`, which would
keep a claim fresh that should go stale.
