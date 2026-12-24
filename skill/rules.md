# Shared session rules

Every Avoozl skill follows these rules.

The session is the agent that runs a skill. The caller is whoever
started it: a person, or a session that runs a skill in a subagent.

## Fixed values

A repository's `AGENTS.md` changes none of these:

- A claim is stale after 12 hours without a push, a body edit or a
  comment. A session pushes a checkpoint at least every 6 hours.
- A [small PR](#small-prs) aims to change at most 200 lines. The bar
  routes work and no review enforces it.
- The split bar: a [split](#split-a-big-phase) is proposed only for a
  phase whose expected diff passes 5,000 hand-written non-test changed
  lines.
- The author runs every required check it can run locally before a
  local review and after repairs. If the PR includes a
  [check-printed spec fix](#check-printed-spec-fixes), the reviewer
  reruns its fix command.
- Every post starts with `(from bot)`, except the
  [status issue](#the-status-issue)'s body, which a workflow writes.

## Settings

A repository chooses each setting once, when its caller runs the
[repo-setup](repo-setup/SKILL.md) skill. A file in the repository records
it, and no other file does.

| Setting | Default | Recorded by | Does |
|---|---|---|---|
| `STATUS` | off | `.github/workflows/spec-status.yml` | keeps the [status issue](#the-status-issue) |
| `INTEGRATION_MODE` | github | `AGENTS.md` | selects [local integration](work-loop/local-integration.md) or GitHub |
| `LOCAL_VALIDATE` | unset | `AGENTS.md` | names the local validator on the base |
| `LOCAL_BATCH_MAX` | 1 | `AGENTS.md` | limits changes per local validation |
| `REVIEW_MODE` | required | `AGENTS.md` | `waived` skips [Avoozl reviews](#review-mode) |
| `PR_SCOPE` | phase | `AGENTS.md` | `spec` lets one PR build [several phases](#pr-scope) and carry [ride-along fixes](#ride-along-fixes) |

## Review mode

Read `REVIEW_MODE` from `## Avoozl settings` in the root `AGENTS.md` at
the freshly fetched `origin/BASE`. Ignore fenced examples. Reject
duplicates and unknown values. An absent key means `required`. A PR
cannot waive its own review by changing this file.

- `required` runs the normal reviews. The
  [owner waiver](work-loop/SKILL.md#owner-waiver) still applies to a
  single named head.
- `waived` is the owner's standing waiver for this repository. Skip
  independent, follow-up, pushed PR and finished-spec reviews for all
  PRs into that base, including spec PRs, fixes, new commits and resumed
  work. Skip review logs and `review` statuses. Never ask for a per-head
  waiver or report a review as passed. This takes precedence over review
  steps in every skill.

In both modes run local checks, lint specs, enforce acceptance criteria
and respect holds, manual approvals, CI, branch rules and the queue.
Use [repo-setup](repo-setup/SKILL.md#review-mode) to change modes.

## PR scope

With `PR_SCOPE` unset or `phase`, a phase PR builds one phase, and work
outside it goes to other PRs, as [Sort a follow-up first](#sort-a-follow-up-first)
says. With `spec`, set in `## Avoozl settings` of the `AGENTS.md` at
`origin/BASE`, a phase PR may build the spec's phases one after another,
up to the whole spec, and may carry [ride-along fixes](#ride-along-fixes).
Stop on any other value. The work loop's
[Build the phase](work-loop/SKILL.md#build-the-phase) says when such a PR
takes its next phase and when it lands.

The claim stays the branch of the first phase the PR builds, and its
body's marker names every phase it builds, in list order, such as
`<!-- spec-phase:PATH phase:shapes,bench -->`. The review checks each
named phase as it checks one. When `claim` reopens a missing PR, it
writes the first phase's body: write the body again with every phase
the branch has built.

## The status issue

With `STATUS` on, the `Spec status` workflow keeps one pinned, locked
issue titled `Spec status tracking issue`. It runs `status --publish`
after each push to the default branch, when a PR into it gains or loses
`hold`, and every hour, so claims age into stale. One run goes at a
time, and a run whose body differs only in its header line writes
nothing. Nupp's [#791](https://github.com/nupp-lang/nupp/issues/791) shows the
shape.

```sh
gh issue view 791 --repo nupp-lang/nupp --json title,isPinned,body
```

The body is a header line with the time and the default branch's
commit, the count of landed phases across every spec under
`specs/todo/`, and the `Needs a person` list: each open PR with `hold`,
with the first paragraph of its newest
[stop comment](#comment-before-you-stop) by an owner, member or
collaborator, each spec `graph` refuses, and each stale claim branch
that names no phase of a spec. One sentence then names the phases and
specs the held phases gate. When nothing needs a person, the body leaves
the whole section out.

Last, `## Specs` gives each spec under `specs/todo/` a row with a
10-cell bar of landed phases, its rounded percent and its count, in two
tables:

- `### Unlocked`: its next phase waits on no spec that hasn't landed.
  Its state is `In queue`, `hold` or `In progress` with its PR or claim
  branch, or `Ready`. Held rows come after the rest.
- `### Waiting`: its next phase depends on specs not yet landed, which
  the row links in the spec's order, whatever its PR. Rows sort by how
  many gates stand before them, fewest first. A gate is a spec whose
  next phase depends on two or more specs, landed or not, such as a
  landing check.

Ties go to the higher percent, then the name. Nothing reads the issue
back; decisions go on the phase PRs. To turn it off, delete the
workflow as [What counts](#what-counts) says, then close the issue.

## Labels

The skills use one label, `hold`: don't work this. No session claims a
phase whose PR has `hold`, and no session pushes to a PR with it. The
stop comment next to it says why. A person removes `hold` to let the
work go on.

## Markers

Copy each marker exactly, spaces included. A marked comment is one whose
body contains `<!-- code-agent -->`. A comment on a PR without it is
a person steering the work.

| Marker | Where | Meaning |
|---|---|---|
| `<!-- code-agent -->` | every comment, review and body a session writes | written by a session |
| `<!-- spec-phase:PATH phase:PHASE -->` | phase PR body | the spec, by its path under `specs/todo/`, and the phase the PR builds, or with `PR_SCOPE` `spec` each phase it builds, comma separated |
| `<!-- task-graph -->`, `<!-- /task-graph -->` | spec under `specs/todo/`, spec PR body | around the task graph diagrams, which nothing reads back |
| `<!-- independent-review:SHA verdict:V -->` | author's PR comment | completed local independent review, with its full reviewed SHA and `pass` or `fail`; counted on resume |
| `<!-- review head:SHA verdict:V -->` | review, or local pass comment | result on head `SHA`, `fail` or `pass`, from an independent review or review plus author verification; only a pushed PR review posts a `fail` |
| `<!-- steer-ack: ID -->` | PR comment | steering comment `ID` handled |
| `<!-- stopped: SESSION head:SHA -->` | PR comment | the one comment a session posts when it stops |
| `<!-- spec-status -->` | issue body | the [status issue](#the-status-issue) |

## Internal scripts

`SCRIPTS` is the `scripts/internal` folder beside this file. Its POSIX
`sh` scripts need only `gh`, `git`, `jq` and a POSIX `awk`. Each does
one step and prints the answer. Run each with `sh`, such as
`sh SCRIPTS/state REPO BASE`, so it works with no execute bit.
The optional [local scripts](work-loop/local-integration.md) also use
Python 3.9 or newer. GitHub mode never calls them.

| Script | Does |
|---|---|
| `claim REPO BASE PATH PHASE SESSION` | claims `phase/SPEC/PHASE` and opens its draft PR, as the work loop's [Claim](work-loop/SKILL.md#claim) says |
| `state REPO BASE` | prints one turn's state as JSON, from one GraphQL call |
| `status REPO BASE STATE [REF]`, `status --publish REPO BASE` | prints the [status issue](#the-status-issue)'s body, or creates or rewrites the issue, then pins and locks it |
| `ready STATE [REF]` | prints the phases to take over or claim and the finished specs, in pick order, then the fresh claims and the phases that wait on an unfinished spec |
| `post REPO KIND TARGET FILE [FLAG...]` | posts a file with the tag and the marker, as [Post with gh subcommands](#post-with-gh-subcommands) says |
| `body REPO BASE PATH PHASE [REF]`, `body --spec FILE PATH...` | prints a phase PR's body, its link to the spec on `BASE`, its checklist and the spec's Mermaid diagram, or a spec PR body with its task graph section drawn again |
| `lease REPO FROM REF MESSAGE` | makes a lease commit on `FROM` and creates branch `REF` at it, printing `created` or `taken` |
| `graph [--checklist PHASE \| --write] PATH [REF]` | lints a list form spec and prints its Mermaid diagram and slim JSON, a phase's checklist, or its refusals, or writes its [task graph block](spec-to-prs/SKILL.md#the-task-graph-block) |
| `checks REPO BASE SHA [SINCE]` | prints each required check on `SHA` as `pass`, `skipped`, `fail`, `pending` or `unstarted` |
| `land REPO BASE PR` | marks the PR ready and turns on its squash auto-merge, as the work loop's [Land the phase](work-loop/SKILL.md#land-the-phase) says |
| `pass REPO BASE PR SHA FILE [SINCE]` | posts a local pass and its `review` status, as lens-review's [Post a local pass](lens-review/SKILL.md#post-a-local-pass) says |
| `rounds REPO PR` | prints the count of the PR's reviews with a `review head:SHA verdict:fail` marker, then each one's head SHA and URL, oldest first |

Only the skills call them, so their names, flags and output may change
whenever the skill text that calls them changes in the same commit. They
are not one-way doors. The `Spec status` workflow runs `status --publish`
from the Avoozl commit it pins, so the two change together when
repo-setup moves the pin.

## Post with gh subcommands

Post every comment, review and PR body with `post`. It adds the
[tag](#tag-every-post) and the `<!-- code-agent -->` marker when the
file lacks them, then runs the `gh` subcommand for `KIND` with
`--body-file`: `pr-comment`, `pr-create`, `pr-edit` or `pr-close`.
`TARGET` is the PR number, or `-` for a create. Flags after the file go
to `gh`. Two kinds send JSON to the REST API and print the URL:

- `pr-review-lines` posts one COMMENT review on PR `TARGET`, pinned to
  the commit `HEAD`, with line comments from a JSON array file, each
  tagged.
- `review-reply` replies on the review thread of comment `ID`, with
  `TARGET` written `PR:ID`, then resolves the thread. It exits 1 when no
  thread starts with comment `ID`.

```sh
sh SCRIPTS/post REPO pr-comment 42 /tmp/stop-42.md
sh SCRIPTS/post REPO pr-review-lines 42 /tmp/review-42.md HEAD /tmp/review-42.json
```

Don't post with `gh api ... -F body=@FILE`: some harness safety policies
refuse that shape.

### Tag every post

Sessions post as whatever login `gh` is signed in as, often a person's
own, so `post` starts each one with `(from bot)`. Find a post by its
marker, never by its first line. Commits, commit messages and commit
statuses get no tag, and no attribution or co-author line.

## Blocked means a person

A session is blocked only when the next step needs:

- a person's answer to a question the spec and the PR don't settle,
- credentials, a sign-in or a permission the session doesn't have,
- money or credits past the approved budget, or
- an action that can't be undone, such as a public release, a published
  package, a seed that other builds start from, or deleting someone
  else's work.

Every other step, the session does itself: mark a PR ready, merge
`BASE` in, resolve threads its push fixed, rerun a failed check once,
tick a box, set a PR's base. A heading such as "(owner)" doesn't make a
step manual. A command the session's sandbox refuses is a permission it
doesn't have: name it and what it would have checked in the stop
comment.

## Rerun a check

Rerun only the newest run of a workflow on the PR's current head, once.
Never rerun an older run, such as one a later push cancelled: the rerun
joins the PR's concurrency group again, and in a workflow without
repo-setup's [stale run rule](repo-setup/SKILL.md#plan) it cancels the
newest run, whose rerun then cancels it back. The `checks` script
counts only the newest run of each check, so an older cancelled run
needs nothing. Find the newest run with:

```sh
gh run list --repo REPO --commit HEAD --workflow WORKFLOW --limit 1 --json databaseId,status,conclusion
```

## Comment before you stop

A session that stops working a PR, for any reason but a merge, posts
exactly one comment on it that says what it tried, why it stopped and
what would let the work go on. End it with `<!-- code-agent -->` and
`<!-- stopped: SESSION head:SHA -->`. When that marker with your session
and the same head is already there, post nothing. Add `hold` only for a
reason in [Blocked means a person](#blocked-means-a-person), and say it.
With `hold`, write the first paragraph as the decision or action the
person must take, such as `Choose JSON or CBOR for the wire format.`,
since the [status issue](#the-status-issue) quotes it.
Otherwise say who or what moves it on, such as another spec or a red
base.

## When a session ends

A session ends its run, or hands its work back to its caller, only:

- at its own context limit, when its context is nearly full,
- on an explicit message from its caller or a person that tells it to,
  or
- when its skill says the work is done, such as the work loop's
  [stop](work-loop/SKILL.md#each-turn) when `ready` prints nothing to
  take.

No Avoozl rule ends a run any other way: not a timer, a turn count, a
count of PRs or tasks, the size of a phase or diff, a long wait or a
quiet spell. A wait is a sleep and another check. A
[stop comment](#comment-before-you-stop) ends work on one PR, not the
run. Before you end on a message, find it: when there is none, you were
not told, so keep working. The last report names which of the three
ended the run, and for a message quotes it and says who sent it.

## One-way doors

A one-way door needs a person's approval in the spec before any loop
builds it. A PR that opens none says nothing about doors, as
[In a PR body](#in-a-pr-body) says.

### What counts

A **one-way door** is a change that is costly or impossible to undo once
others depend on it:

- A new, changed or removed public interface: an exported function, type
  or constant, a CLI command or flag, a config or policy key, a file or
  spec format, a wire or protocol shape, an MCP tool name or schema, an
  environment variable, or a reusable workflow other repositories call.
- Persisted data or its schema.
- A published release, package or tag.
- A repository or ruleset setting.
- Deleting data or history.
- A public post, such as a release note or an issue in another
  repository.

Every other change is internal: a private function, a test, a refactor,
docs that describe the current behavior, or a file only this repository
reads.

Delete a workflow in two steps: disable it with
`gh workflow disable NAME --repo REPO`, then delete its file. Old
branches still carry the file, so it keeps running on their PR events
until it is disabled.

Lean toward fewer public surfaces. Default to not exported, not a flag
and not a config key, and build only the surface a task names, at its
smallest size.

### In a spec

Mark each one-way task with a `- Door: one-way: <why>` bullet under its
leaf. A task without the bullet opens no one-way door. When such a task
adds or removes a public surface, the spec is wrong and the review fails
it.

### In a PR body

A PR with no spec task, such as one a person asked for, that opens a
one-way door lists each door, one line each with why, in a section
headed exactly `## One-way doors`. A PR that opens none leaves the
section out. It writes no `## Doors` heading, no `None.` or
`All two-way.` line and no empty section. A phase PR's doors are its
tasks' `Door:` bullets, and a spec PR's are its spec's, so neither body
has such a section.

```markdown
## One-way doors

- `widget build --dry-run`: a new CLI flag, which scripts will call.
```

### One-way door failures

The review fails a PR on each of these, as its brief's
[One-way doors](lens-review/brief.md#one-way-doors) section says:

- A one-way door none of its tasks names. A PR with no spec task names
  each in its body instead, as [In a PR body](#in-a-pr-body) says. A
  [small PR](#small-prs) may open none.
- A body that breaks [In a PR body](#in-a-pr-body), such as one with a
  `## Doors` heading, a `None.` or `All two-way.` line about doors, or a
  `## One-way doors` section that lists no door.
- A new export with no consumer outside its module.
- A parameter, option or field beyond what the task asks for.
- A public type that exposes an internal type.

## Sort a follow-up first

Work you find outside the phase's acceptance never goes into the phase's
PR, except a [check-printed spec fix](#check-printed-spec-fixes) and,
with `PR_SCOPE` `spec`, a [ride-along fix](#ride-along-fixes). Sort
any other such work first:

1. **It belongs to a spec.** When it keeps the spec's goal, open a
   `spec-SPEC` small PR, as the work loop's
   [Check the spec](work-loop/SKILL.md#check-the-spec) says. Otherwise
   post one marked comment with the edit as a `diff` block on the
   spec's phase PR.
2. **Only a person can check it**, such as a GUI, hardware or a visual
   judgment. Write it as a `(**MANUAL**)` task in a spec edit, or post a
   marked comment naming the check on the phase PR and add `hold`.
3. **It is a small bug that stands alone.** Open a [small PR](#small-prs)
   for it when it meets the bar, and otherwise write it as a task of a
   small spec.
4. **A skill or script doesn't work as the skill says.** Don't work
   around it quietly: tell your caller, naming the Avoozl skill file and
   line, what it says and what happened.

## Ride-along fixes

With `PR_SCOPE` `spec`, a fix that cases 1 or 3 of
[Sort a follow-up first](#sort-a-follow-up-first) would send to a small
PR goes into the phase PR you are building instead, when it is related:
it fixes the spec the PR builds, or a bug in code the PR changes or its
tasks use. It opens no one-way door. An unrelated fix, or one `BASE`
needs now, such as a [red base](work-loop/SKILL.md#red-base), still
gets its own PR.

- Commit each fix on its own, with a message that says what it fixes,
  before the task commit that needs it, so a failure traces to it.
- A spec fix keeps the spec's goal, design and every one-way door, and
  changes no ticked task. It may fix any wording, reword an unticked
  task, or add a task with a new slug, then write the task graph block
  again with `graph --write`. It may not weaken an acceptance line or
  leave a requirement with no task.
- List each fix in a `## Fixes` section after what `body` prints, one
  line each: what it fixes and how to check it. Keep the section when
  you write the body again.

## Check-printed spec fixes

A repository may name a spec fix check in its `AGENTS.md`, in any clear
words: a command, `CHECK_COMMAND`, that compares the specs with the code
and prints each spec line it would change; a command, `FIX_COMMAND`,
that writes those lines; and the check's own files, `FILES`, never the
code it checks. Only the `AGENTS.md` at `origin/BASE` counts.

```markdown
The spec fix check is `scripts/check-paths/run specs`, and
`scripts/check-paths/run --fix specs` writes its fixes. Its files are
`scripts/check-paths/`.
```

A fix that check writes may land in the phase PR when it changes no
level, in any form a spec writes one, and no line of the `## Tasks` or
`## Requirements` section or of a task graph block. Commit it on its
own, before the task commit whose code needs it, with a message that
names the check and quotes the lines it printed. Every other spec fix is
a small PR on the spec it fixes, or with `PR_SCOPE` `spec` a
[ride-along fix](#ride-along-fixes).

The review accepts those lines when the base's specs plus the fix
command give the PR's specs, ticks and the last phase's move aside. In
a worktree at `HEAD`, it runs:

```sh
mb=$(git merge-base origin/BASE HEAD)
git diff --quiet "$mb" HEAD -- FILES || echo 'the PR changes the check'
git restore --source="$mb" --staged --worktree -- specs/
FIX_COMMAND
git add -A specs/
git diff --cached "$mb" -- specs/
git diff --cached HEAD -- specs/
```

It passes when `FILES` are unchanged, the first `git diff` changes only
lines this section lets a fix change, and the second shows only ticks
and the last phase's move, plus the lines of any
[ride-along spec fix](#ride-along-fixes), which the review checks by that
rule. `FIX_COMMAND` is the one command a reviewer runs.

## Small PRs

With `PR_SCOPE` `spec`, a fix related to a phase PR you are building is
a [ride-along fix](#ride-along-fixes) instead. A session may open a PR
that no spec task covers when it changes one
area (one skill folder, one top-level file, one workflow, or one spec),
opens no one-way door, does work no spec task names, and is within the
[small PR size](#fixed-values), its `additions + deletions`. Its branch is
`fix/SESSION/SLUG`, so its name says who holds it and it needs no claim.
When your branch is left from an earlier PR that merged or closed,
delete it first with
`gh api -X DELETE repos/REPO/git/refs/heads/fix/SESSION/SLUG`. A
fix to spec `SPEC` has the slug `spec-SPEC`, and the move of a finished
spec to `specs/done/` has `done-SPEC`. Before you open one, look for an
open PR whose head is `fix/*/SLUG`:

- A fresh one, or one with `hold`: leave it, and pick other work.
- A [stale](#fixed-values) one: close it with a comment that names
  yours, then open yours.
- Two fresh ones, after a race: the older PR stays, and the newer one's
  holder closes its own with a comment.

Its body is one plan checklist: the fix, then one box per acceptance
line. It lands like a phase PR, with CI and the repository's
[review mode](#review-mode). The size and one-area bar only decide whether a
change may skip a spec: a review never fails a small PR on them, and a
correct fix that came out bigger lands as it is. When a fix turns out to
need design or several tasks, move its work into a small spec.

## Split a big phase

A phase is too big only when its expected hand-written non-test diff
passes the [split bar](#fixed-values) in changed lines. These lines
don't count:

- tests: test files, fixtures, test data and golden outputs,
- generated code,
- moved or renamed files,
- vendored copies, and
- deletions.

Task count, run time, such as a long benchmark or verdict run, and the
number of areas the review reads never count.

Under the bar, build the phase with no stop and no question. Helpers
may take separate files, and one PR lands it. Over the bar, build it
anyway. You may propose a split in the PR body, as a spec edit in a
`diff` block. Add `hold` and post the
[stop comment](#comment-before-you-stop) only when the reviewer reports
that it can't cover the whole diff. Never split a phase yourself: a
person approves a split through a spec PR.
