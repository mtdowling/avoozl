# Shared session rules

Every Avoozl skill follows these rules.

The session is the agent that runs a skill. The caller is whoever
started it: a person, or a session that runs a skill in a subagent.

## Fixed values

A repository's `AGENTS.md` changes none of these:

- A claim is stale after 12 hours without a push, a body edit or a
  comment. A session pushes a checkpoint at least every 6 hours.
- A [small PR](#small-prs) changes at most 200 lines.
- The author runs every required check it can run locally before each
  local round, so a reviewer reruns none but the fix command of a
  [check-printed spec fix](#check-printed-spec-fixes).
- Every post starts with `(from bot)`, except the
  [status issue](#the-status-issue)'s body, which a workflow writes.

## Settings

A repository chooses each setting once, when its caller runs the
[repo-setup](repo-setup/SKILL.md) skill. A file in the repository records
it, and no other file does.

| Setting | Default | Recorded by | Does |
|---|---|---|---|
| `STATUS` | off | `.github/workflows/spec-status.yml` | keeps the [status issue](#the-status-issue) |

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
specs the held phases gate.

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
| `<!-- spec-phase:PATH phase:PHASE -->` | phase PR body | the spec, by its path under `specs/todo/`, and the phase the PR builds |
| `<!-- task-graph -->`, `<!-- /task-graph -->` | spec under `specs/todo/`, spec PR body | around the task graph diagrams, which nothing reads back |
| `<!-- review head:SHA verdict:V -->` | review, or local pass comment | a review's result on head `SHA`, `fail` or `pass`; only a pushed PR review posts a `fail` |
| `<!-- steer-ack: ID -->` | PR comment | steering comment `ID` handled |
| `<!-- stopped: SESSION head:SHA -->` | PR comment | the one comment a session posts when it stops |
| `<!-- spec-status -->` | issue body | the [status issue](#the-status-issue) |

## Internal scripts

`SCRIPTS` is the `scripts/internal` folder beside this file. Its POSIX
`sh` scripts need only `gh`, `git`, `jq` and a POSIX `awk`. Each does
one step and prints the answer. Run each with `sh`, such as
`sh SCRIPTS/state REPO BASE`, so it works with no execute bit.

| Script | Does |
|---|---|
| `claim REPO BASE PATH PHASE SESSION` | claims `phase/SPEC/PHASE` and opens its draft PR, as the work loop's [Claim](work-loop/SKILL.md#claim) says |
| `state REPO BASE` | prints one turn's state as JSON, from one GraphQL call |
| `status REPO BASE STATE [REF]`, `status --publish REPO BASE` | prints the [status issue](#the-status-issue)'s body, or creates or rewrites the issue, then pins and locks it |
| `ready STATE [REF]` | prints the phases to take over or claim and the finished specs, in pick order |
| `post REPO KIND TARGET FILE [FLAG...]` | posts a file with the tag and the marker, as [Post with gh subcommands](#post-with-gh-subcommands) says |
| `body REPO BASE PATH PHASE [REF]`, `body --spec FILE PATH...` | prints a phase PR's body, its link to the spec on `BASE`, its checklist and the spec's Mermaid diagram, or a spec PR body with its task graph section drawn again |
| `lease REPO FROM REF MESSAGE` | makes a lease commit on `FROM` and creates branch `REF` at it, printing `created` or `taken` |
| `graph [--checklist PHASE \| --write] PATH [REF]` | lints a list form spec and prints its Mermaid diagram and slim JSON, a phase's checklist, or its refusals, or writes its [task graph block](spec-to-prs/SKILL.md#the-task-graph-block) |
| `checks REPO BASE SHA [SINCE]` | prints each required check on `SHA` as `pass`, `fail`, `pending` or `unstarted` |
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
PR, except a [check-printed spec fix](#check-printed-spec-fixes). Sort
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

## Check-printed spec fixes

A repository may name a spec fix check in its `AGENTS.md`, in any clear
words: the check command, `CHECK_COMMAND`, which compares the specs with
the code and prints each spec line it would change; the fix command,
`FIX_COMMAND`, which writes those lines; and the check's own files,
`FILES`: the folder that holds its program and every config file it
reads, never the code it checks. The check reads the code and never
builds or runs it, since a reviewer runs it on a PR's code. Only the
`AGENTS.md` at `origin/BASE` counts, for the session and the review, so
a PR can't name its own check.

```markdown
The spec fix check is `scripts/check-paths/run specs`, and
`scripts/check-paths/run --fix specs` writes its fixes. Its files are
`scripts/check-paths/`.
```

shortcut: the check still runs with the PR's interpreter and build tool
files, such as `go.mod`; a check that must not lists them in `FILES`.

A fix the check prints lands in the phase PR as one commit, `FIX`, when
`git diff FIX^ FIX`:

- changes only files under `specs/`, and adds, deletes or renames none,
- adds, changes or removes no line of the `## Tasks` or
  `## Requirements` section, its heading included, and no line of a task
  graph block, and
- leaves every level as it was, in any form a spec writes one, such as
  a level cell in a table row: each row or line that holds a level
  still holds it with the same value, and none is added or removed.

When the fix breaks the list, all of it is a small PR on the spec it
fixes, which may be another spec than the phase's own, like every other
spec fix. A phase PR whose commits change `FILES` lands no such fix.

`FIX` is never a merge, and its one child on the branch, `N`, is the
commit whose code needs it, never a merge.
`git rev-list --children origin/BASE..HEAD | grep "^FIX"` prints `FIX`
and its children. With `N`'s work written but not yet ticked, and
before any other edit under `specs/`, the session or
helper that builds `N` runs `CHECK_COMMAND` and `FIX_COMMAND` in its
worktree. It commits only the `specs/` files the fix command wrote as
`FIX`, with a message that names the check and quotes the lines it
printed, then ticks the task and commits `N`. It does this after
[Check the spec](work-loop/SKILL.md#check-the-spec), with the first
task's work, and before each task commit that can change what the check
prints, so a commit hook that runs the check on the working tree
passes on both. shortcut: a hook that checks the index sees `FIX` with
`N`'s code missing, so it passes only fixes that widen what the specs
allow.

The review finds each `FIX` in `git log origin/BASE..HEAD` by its
message. It fails every `FIX` when
`git log --full-history origin/BASE..HEAD -- FILES` prints a commit,
and a `FIX` that is a merge, has no child or more than one, or whose
child is a merge. Otherwise it runs `FIX_COMMAND`,
the one command a reviewer runs, on `N`'s code with `FIX^`'s specs, in
a worktree it removes after:

```sh
git worktree add --detach /tmp/spec-fix-N N
cd /tmp/spec-fix-N
git restore --source=FIX^ --staged --worktree -- specs/
FIX_COMMAND
git add -A specs/
git diff --cached --quiet FIX -- specs/; echo "match: $?"
cd - && git worktree remove --force /tmp/spec-fix-N
```

It passes `FIX` when `FIX` meets the list above and the script prints
`match: 0`, whatever `FIX_COMMAND` exits with, and fails it otherwise.

## Small PRs

A session may open a PR that no spec task covers when it changes one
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
line. It lands like a phase PR, through local rounds, CI
and the `review` status. A fix that grows past the bar is closed, and
its work goes into a small spec.

## Split a big phase

A phase fits one PR when one review can cover its whole diff. When it
won't fit, don't split it yourself: add `hold` and post the
[stop comment](#comment-before-you-stop), with the split as a spec edit
in a `diff` block. A person approves the split through a spec PR.
