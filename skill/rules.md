# Shared session rules

Every Avoozl skill follows these rules, for every kind of epic: a spec
in this repository, an SDK rewrite tracked in another repository, or a
language project with a merge queue and hour-long CI.

The session is the agent that runs a skill. The caller is whoever
started it: a person, or a session that runs a skill in a subagent.

## Fixed values

Avoozl has no settings. Every skill and script uses these values, and a
repository's `AGENTS.md` changes none of them:

- **Stale claim: 12 hours** without a push, a body edit or a comment, as
  the work loop's [Stale claims](work-loop/SKILL.md#stale-claims) says.
  A session pushes a checkpoint at least every 6 hours.
- **Small PR: 200 lines.** A [small PR](#small-prs) changes at most 200
  lines, and a PR over 200 gets a `high`
  [risk tier](lens-review/SKILL.md#risk-tier) review.
- **Review checks: the author's.** The author runs every required check
  it can run locally before each local round, so a reviewer reruns none.
- **Bot tag: `(from bot)`**, as [Tag every post](#tag-every-post) says.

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

## Internal scripts

`SCRIPTS` is the `scripts/internal` folder beside this file. Its POSIX
`sh` scripts need only `gh`, `git`, `jq` and a POSIX `awk`. Each does
one step and prints the answer. Run each with `sh`, such as
`sh SCRIPTS/state REPO BASE`, so it works with no execute bit.

| Script | Does |
|---|---|
| `claim REPO BASE PATH PHASE SESSION` | claims `phase/SPEC/PHASE` and opens its draft PR, as the work loop's [Claim](work-loop/SKILL.md#claim) says |
| `state REPO BASE` | prints one turn's state as JSON, from one GraphQL call |
| `ready STATE [REF]` | prints the phases to take over or claim and the finished specs, in pick order |
| `post REPO KIND TARGET FILE [FLAG...]` | posts a file with the tag and the marker, as [Post with gh subcommands](#post-with-gh-subcommands) says |
| `body PATH PHASE [REF]`, `body --spec FILE PATH...` | prints a phase PR's body, its checklist and the spec's Mermaid diagram, or a spec PR body with its task graph section drawn again |
| `lease REPO FROM REF MESSAGE` | makes a lease commit on `FROM` and creates branch `REF` at it, printing `created` or `taken` |
| `graph [--checklist PHASE \| --write] PATH [REF]` | lints a list form spec and prints its Mermaid diagram and slim JSON, a phase's checklist, or its refusals, or writes its [task graph block](spec-to-prs/SKILL.md#the-task-graph-block) |
| `checks REPO BASE SHA [SINCE]` | prints each required check on `SHA` as `pass`, `fail`, `pending` or `unstarted` |
| `land REPO BASE PR` | marks the PR ready and turns on its squash auto-merge, as the work loop's [Land the phase](work-loop/SKILL.md#land-the-phase) says |
| `pass REPO BASE PR SHA FILE [SINCE]` | posts a local pass and its `review` status, as lens-review's [Post a local pass](lens-review/SKILL.md#post-a-local-pass) says |
| `rounds REPO PR` | prints the count of the PR's reviews with a `review head:SHA verdict:fail` marker, then each one's head SHA and URL, oldest first |

Only the skills call them, so their names, flags and output may change
whenever the skill text that calls them changes in the same commit. They
are not one-way doors.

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
own. So every comment, PR body, review body and stop comment starts with
the line `(from bot)`, then a blank line. `post` writes it. Find a post
by its marker, never by its first line. Commits, commit messages and
commit statuses get no tag, and no attribution or co-author line.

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
Otherwise say who or what moves it on, such as another spec or a red
base.

## One-way doors

A one-way door needs a person's approval in the spec before any loop
builds it. A PR that opens none says nothing about doors.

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
reads. Deleting a public surface is a one-way door too.

Delete a workflow in two steps: disable it with
`gh workflow disable NAME --repo REPO`, then delete its file. Old
branches still carry the file, so it keeps running on their PR events
until it is disabled.

Lean toward fewer public surfaces. Default to not exported, not a flag
and not a config key, and build only the surface a task names, at its
smallest size.

### In a spec

Mark each one-way task with a `- Door: one-way: <why>` bullet under its
leaf:

```markdown
- [ ] `gate-delete` Delete the gate workflows (R3)
  - Door: one-way: other repositories call `avoozl-gate.yml` at `@v0`.
  - `.github/workflows/avoozl-gate.yml` is gone.
```

A task without the bullet opens no one-way door. When such a task adds
or removes a public surface, the spec is wrong and the review fails it.
`graph` copies each task's door into its JSON as `"door": "one-way"` or
`"two-way"`.

### One-way door failures

The review fails a PR on each of these, as its brief's
[One-way doors](lens-review/brief.md#one-way-doors) section says:

- A one-way door none of its tasks names. A PR with no spec task, such
  as one a person asked for, names each in a `## One-way doors` section
  of its body instead. A [small PR](#small-prs) may open none.
- A new export with no consumer outside its module.
- A parameter, option or field beyond what the task asks for.
- A public type that exposes an internal type.

## Sort a follow-up first

Work you find outside the phase's acceptance never goes into the phase's
PR. Sort it first:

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

## Small PRs

A session may open a PR that no spec task covers when it changes one
area (one skill folder, one top-level file, one workflow, or one spec),
opens no one-way door, does work no spec task names, and changes at most
[200](#fixed-values) lines, its `additions + deletions`. Its branch is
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
