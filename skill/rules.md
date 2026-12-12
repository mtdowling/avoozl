# Shared session rules

Every Avoozl skill follows these rules. They hold for every kind of
epic: a spec in this repository, an SDK rewrite tracked in another
repository, or a language project with a merge queue, CI that takes an
hour and phases that outlive one session.

The session is the agent that runs a skill. The caller is whoever
started it: a person, or a session that runs a skill in a subagent, such
as a work-loop session that starts a review or a helper.

## Settings

A repository's settings live in the `## Avoozl settings` section of its
`AGENTS.md` on the base branch. A missing key or section takes the
default. A value from the seed, the prompt that starts the session, wins
over the file.

```sh
git show origin/BASE:AGENTS.md | grep -E '^- `[A-Z_]+`:'
```

| Key | Default | Meaning | Read by |
|---|---|---|---|
| `STALE_HOURS` | `6` | Hours without a push, a body edit or a comment after which a claim is stale. The work loop computes staleness from these times; no label records it. | work-loop, `state`, `claim` |
| `LENS_CHECKS` | `run` | `run`: the reviewer runs the checks AGENTS.md names. `ci`: it runs none, and a pushed PR review starts without waiting for CI, reads the head's required checks last and posts no verdict while one is pending, except one that hasn't started 30 minutes in. With either value, a local pass is posted only once the pushed head's required checks pass, or one has not started 30 minutes after the push. | lens-review, work-loop |
| `SMALL_PR_LINES` | `200` | The one size number. A no-issue fix changes at most this many lines, and a PR over this many changed lines gets a `high` [risk tier](lens-review/SKILL.md#risk-tier) review. | work-loop, lens-review |
| `BOT_TAG` | `(from bot)` | The first line of every post a skill writes on GitHub, as [Tag every post](#tag-every-post) says. `off` means no tag line. | `post` |

## Labels

The skills use one label, `hold`: don't work this. No session claims a
phase whose PR has `hold`, and no session pushes to a PR with it. The
reason is in the stop comment next to it. A person removes `hold` to let
the work go on.

## Markers

Sessions and the review tie PRs, comments and reviews together with
HTML comment markers. Copy each marker exactly, spaces included: some
have a space after the colon and some don't. A marked comment is a
comment whose body contains `<!-- minimal-agent -->`. A comment on a
phase PR without that marker is a person steering the phase.

| Marker | Where | Meaning |
|---|---|---|
| `<!-- minimal-agent -->` | every comment, review and body a session writes | written by a session |
| `<!-- spec-phase:PATH phase:PHASE -->` | phase PR body | the spec and phase the PR builds; `PATH` is the spec's path under `specs/todo/` |
| `<!-- claimed-by: SESSION -->` | PR body | the session holding the claim; a phase PR opened with no claim has none |
| `<!-- spec-to-issues graph -->` | spec PR comment | the reviewed task graphs, one section per spec, edited in place on each push |
| `<!-- review head:SHA verdict:V -->` | review, or local pass comment | a review's result on head `SHA`, `fail` or `pass`; only a pushed PR review posts a `fail` |
| `<!-- steer-ack: ID -->` | PR comment | steering comment `ID` handled |
| `<!-- stopped: SESSION head:SHA -->` | PR comment | the one comment a session posts when it stops |
| `<!-- spec-review: PATH -->` | last phase PR comment | the spec-end review of the spec at `PATH` ran |

## Internal scripts

`SCRIPTS` is the `scripts/internal` folder beside this file. Its POSIX
`sh` scripts need only `gh`, `git`, `jq` and a POSIX `awk`. Each does
one step and prints the answer; the session decides what to do next.
Run each with `sh`, such as `sh SCRIPTS/state REPO BASE`, so it works
with no execute bit.

| Script | Does |
|---|---|
| `claim REPO BASE PATH PHASE SESSION` | claims `phase/SPEC/PHASE` and opens its draft PR, or with `-` opens it with no claim, as the work loop's [Claim](work-loop/SKILL.md#claim) says |
| `state REPO BASE` | prints one turn's state as JSON, from one GraphQL call |
| `ready STATE [REF]` | prints the phases to take over, claim or open and the finished specs, in pick order, as the work loop's [Find the work](work-loop/SKILL.md#find-the-work) says |
| `post REPO KIND TARGET FILE [FLAG...]` | posts or edits a file with the tag and the marker, as [Post with gh subcommands](#post-with-gh-subcommands) says |
| `lease REPO FROM REF MESSAGE` | makes a lease commit on `FROM` and creates branch `REF` at it, printing `created` or `taken`, as the work loop's [Other create-only refs](work-loop/SKILL.md#other-create-only-refs) says |
| `graph [--checklist PHASE] PATH [REF]` | lints a list form spec and prints its Mermaid diagram and slim JSON, or a phase's checklist, or its refusals, as the spec-to-prs skill's [Check the graph](spec-to-prs/SKILL.md#check-the-graph) says |
| `graph-check REPO PR PATH REF` | compares `graph`'s output at `REF` with the spec's section in the PR's graph comments, and exits 1 unless it matches |
| `tokens SINCE` | prints the session's `## Run` token lines since `SINCE`, or `- Tokens: unknown (HARNESS)` with no count; the line is never left out, as the work loop's [Run](work-loop/SKILL.md#run) says |
| `rounds REPO PR` | prints the count of the PR's reviews with a `review head:SHA verdict:fail` marker, then each one's head SHA and URL, oldest first |

Only the skills call them. Nothing outside `skill/` may call them, and
their names, flags and output may change whenever the skill text that
calls them changes in the same commit. So they are not one-way doors.

## Post with gh subcommands

Post every comment, review and PR body with `post`. It adds the
[tag](#tag-every-post) and the `<!-- minimal-agent -->` marker when the
file lacks them, then runs the `gh` subcommand for `KIND` with
`--body-file`: `pr-comment`, `pr-create`, `pr-edit`, `pr-close`, and
`issue-comment` and `issue-create` for a
[Harness](#sort-a-follow-up-first) issue. `TARGET` is the PR or issue
number, or `-` for a create. Flags after the file go to `gh`. Three
kinds have no `gh` subcommand, so `post` sends a JSON file to the REST
API with `gh api --input` and prints the URL:

- `comment-edit` replaces the body of the PR comment whose ID is
  `TARGET`.
- `pr-review-lines` posts one COMMENT review on PR `TARGET`, pinned to
  the commit `HEAD`, with line comments from a JSON array file. It puts
  the tag first in each comment's `body`.
- `review-reply` replies on the review thread of comment `ID` on PR
  `PR`, with `TARGET` written `PR:ID`, then resolves the thread. It
  exits 1 and posts nothing when no thread starts with comment `ID`.

```sh
sh SCRIPTS/post REPO pr-comment 42 /tmp/stop-42.md
sh SCRIPTS/post REPO pr-review-lines 42 /tmp/review-42.md HEAD \
  /tmp/review-42.json
sh SCRIPTS/post REPO review-reply 42:123456 /tmp/reply.md
```

Don't post with `gh api ... -F body=@FILE`: some harness safety policies
refuse that shape. Let `post` build the JSON from the file.

## Tag every post

Sessions post as whatever login `gh` is signed in as, often a person's
own. The tag tells a reader that a bot wrote the post. Every comment,
issue body, PR body, review body and stop comment a session writes on
GitHub starts with the [`BOT_TAG`](#settings) value as its own first
line, then a blank line, then the rest. `post` writes it from `BOT_TAG`
on the default branch of the repository it posts to. A session whose
seed sets `BOT_TAG` passes it as a `BOT_TAG` environment variable, which
wins. The value is written as it is, with no quote mark or bold. With
`BOT_TAG: off`, there is no tag line. With the default:

```markdown
(from bot)

Released: another session holds part of the spec.
<!-- minimal-agent -->
```

The examples in the skills leave the tag out, since `post` adds it.
Markers stay where each skill puts them. Find a post by the
marker its body contains, never by its first line. Commits, commit
messages and commit statuses get no tag, and no attribution or
co-author line.

## Blocked means a person

A session is blocked only when the next step needs one of these:

- a person's answer to a question the spec and the PR don't settle,
- credentials, a sign-in or a permission the session doesn't have,
- money or credits past the approved budget, or
- an action that can't be undone, such as a public release, a published
  package, a seed that other builds start from, or deleting someone
  else's work.

Every other step, the session does itself with the access it has: mark a
PR ready, update a branch by merging, resolve review threads its push
fixed, rerun a failed check once, tick a box, dispatch a workflow, set a
PR's base. A heading or label such as "(owner)" doesn't make a step
manual. Only the list above does.

A check the session's sandbox refuses, such as `crontab -l` or `ps`, is
a permission the session doesn't have. Stop, and make the
[stop comment](#comment-before-you-stop) name the refused command and
what it would have checked, such as "`crontab -l` was refused, so I
couldn't check that no old scheduler still runs".

## Comment before you stop

A session that stops working a PR, for any reason but a merge, posts
exactly one comment on it that says so. A silent stop is never allowed.

- Say what you tried (pushes, review rounds, commands), why you stopped
  and what would let the work go on.
- End it with `<!-- minimal-agent -->` and
  `<!-- stopped: SESSION head:SHA -->`. Before you post, look for that
  marker with your session and the same head. When it exists, you
  already said so: post nothing.
- When you post it on a PR a work-loop session holds, write that PR's
  [Run](work-loop/SKILL.md#run) section too.
- Add `hold` only when the reason is one in
  [Blocked means a person](#blocked-means-a-person), and say that reason
  in the comment. Otherwise say who or what moves it on, such as another
  spec's phase or a red base.

## One-way doors

A task or a PR that opens a one-way door says so, and one that opens
none says nothing about doors. A one-way door needs a person's approval
in the spec before any loop builds it.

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

Every other change is internal and can change again later with no one
outside noticing: a private function, a test, a refactor, docs that
describe the current behavior, or a file only this repository reads.

Deleting a public surface is a one-way door too. Someone may call it.

Delete a workflow in two steps: disable it first with
`gh workflow disable NAME --repo REPO`, then delete its file. Old
branches still carry the file, so the workflow keeps running on their PR
events and posting statuses until it is disabled.

### Keep the public surface small

Lean toward fewer public APIs. Keep a thing internal unless a task truly
needs it public, and never grow the public surface without saying so.

- Default to not exported, not a flag and not a config key. A helper used
  only inside its package stays unexported.
- Build only the public surface the task names, at its smallest size: no
  extra parameters, options or fields beyond what the spec asks for.
- A public type never exposes an internal type.
- A deletion that shrinks the surface is good, when the spec names it.

### In a spec

Mark each one-way task with a `- Door: one-way: <why>` bullet under its
leaf that says what the door is and why it is one-way:

```markdown
- [ ] `gate-delete` Delete the gate workflows (R3)
  - Door: one-way: other repositories call `avoozl-gate.yml` at `@v0`.
  - `.github/workflows/avoozl-gate.yml` is gone.
```

A task with no `Door:` bullet opens no one-way door. When a task
without the bullet adds or removes a public surface, the spec is wrong:
the review fails it.

The `graph` script copies each task's door into the graph JSON as
`"door": "one-way"` or `"door": "two-way"`. A graph section whose spec
has a one-way door lists each under `One-way doors:`, one line each:
what it is, why it is one-way, and the task that adds it. No label marks
a one-way door.

### One-way door failures

The review checks each spec's one-way doors, as its brief's [Spec
PR](lens-review/brief.md#spec-pr) section says, and each PR's net change in
public surface, as its [One-way doors](lens-review/brief.md#one-way-doors)
section says. The work loop builds only the public surface the spec
names, as its [Build the phase](work-loop/SKILL.md#build-the-phase) step
3 says. A PR fails the review on each of these, and gets no label for
it:

- A one-way door none of its tasks names. A PR with no spec task, such
  as a fix a person asked for, names each in a `## One-way doors`
  section of its body instead, and has no such section when it opens
  none. A no-issue fix may open no one-way door, so any one-way door in
  it is a failure.
- A new export with no consumer outside its module. Search the tree for
  importers.
- A parameter, option or field beyond what the task asks for.
- A public type that exposes an internal type.

## Sort a follow-up first

Work you find outside the phase's acceptance never goes into the phase's
PR. Sort it before you write anything:

1. **It belongs to a spec.** The spec stays the source of truth, so the
   work becomes a spec edit. When it keeps the spec's goal, open a spec
   fix PR, as the work loop's
   [Check the spec](work-loop/SKILL.md#check-the-spec) says. Otherwise
   post one marked comment with the edit as a `diff` block on the
   spec's open phase PR.
2. **Only a person can check it**, such as a GUI, hardware, a real
   account or a visual judgment. Write it as a `(**MANUAL**)` task in a
   spec edit, or post one marked comment that names the check on the
   phase PR and add `hold`.
3. **It is a small bug that stands alone.** When it meets the
   [no-issue bar](#no-issue-fixes), open a no-issue fix PR for it. A
   work-loop session opens it as one of its
   [two PRs](work-loop/SKILL.md#two-prs). When it doesn't meet the bar,
   write it as a task of a small spec and open the spec PR.
4. **A script or skill step doesn't work as the skill says**, such as a
   wrong limit, a step that fails or gives wrong output, or a missing
   path, even when you could work around it. Don't work around it
   quietly. Search mtdowling/avoozl's open issues for the same problem
   and comment there when one exists. Else file one issue in
   mtdowling/avoozl, never a fix PR or a spec, with
   `sh SCRIPTS/post mtdowling/avoozl issue-create - FILE --title 'Harness: ...'`
   and no label, so it is only a report for a person. Name the skill
   file and line, what it says, what happened, and the Avoozl version,
   the tag or commit the skills came from. Add a `- Harness problems:`
   line with the issue link to the PR's
   [`## Run`](work-loop/SKILL.md#run) section. A review session edits no
   PR body, so it returns that line to its caller with its verdict. Then
   carry on with the phase.

```sh
gh issue list --repo mtdowling/avoozl --state open --search "Harness: in:title"
```

   mtdowling/avoozl is public. The issue or comment names only Avoozl's
   own files, lines, versions and a generic description of what went
   wrong. It never names a repository, org, path, branch, PR or issue
   number, code, log line, command output, host name, user name,
   internal tool, team or project name from the repository you work in.
   When that repository is private, say nothing that shows it exists.
   Before you post, reread the title and body against this list. When
   the problem can't be described without such details, post nothing in
   mtdowling/avoozl. Put the note only in the `- Harness problems:`
   line, as `- Harness problems: <note>`, and post nothing more about
   it.

## No-issue fixes

A small fix may go straight to a PR that no spec task covers. The
ruleset gates it with CI and the `review` status, and neither needs a
spec.

```sh
gh pr view 42 --repo mtdowling/avoozl --json additions,deletions
```

A fix needs no spec when all four parts of the bar hold. Check them
before its first push and again before you mark it ready:

- **One area.** Every changed file is in one skill folder, or is one
  top-level file, or is one workflow file. A spec fix PR on a
  `fix/spec-SPEC` or `fix/done-SPEC` branch, from the work loop, changes
  only that one spec file.
- **No one-way door**, by [One-way doors](#one-way-doors).
- **No spec task covers it.** No spec's `## Tasks` names the same work.
- **At most [`SMALL_PR_LINES`](#settings) changed lines**, the PR's
  `additions + deletions`.

Anything else becomes a task in a spec. A fix that grows past the bar
mid-work is closed and its work goes into a small spec, as the work-loop
skill's
[A fix that outgrows the bar](work-loop/no-issue-fixes.md#a-fix-that-outgrows-the-bar)
says.

### No-issue PR body

The fix's branch is `fix/<slug>`, with `slug` a short kebab-case name.
A PR whose head branch starts with `fix/` is a no-issue fix, and no
other PR is. That holds for `fix/spec-SPEC`, `fix/done-SPEC` and a
person's own `fix/` branch alike, so the review holds a person's
`fix/` PR to the bar too. Name a branch otherwise, such as
`patch/<slug>`, when it isn't one. A session resumes or takes over only
a `fix/` PR whose body has a `claimed-by` marker.

A fix PR's body has these parts, in order after the
[tag](#tag-every-post):

1. One line, `No issue: <why it meets the bar>.`
2. The plan checklist: the fix, then one box per acceptance line.
3. The `## Run` section, as the work loop's
   [Run](work-loop/SKILL.md#run) says.
4. The markers `<!-- claimed-by: SESSION -->` and
   `<!-- minimal-agent -->`, each on its own line.

```markdown
No issue: one line in one skill, no one-way door, and no spec task covers it.

## Plan

- [ ] `codex-sleep` Name the Codex sleep command
  - [ ] `skill/work-loop/SKILL.md` names the sleep command for Codex.
  - [ ] Checks pass.

## Run

- Session: SESSION
- Turns: 1
- Time: 5m
- Review rounds: 0

<!-- claimed-by: SESSION -->
<!-- minimal-agent -->
```

The PR merges like a phase PR, through the ruleset with its review.

## Split a big phase

A phase fits one PR when one review can cover its whole diff. When a
phase won't fit, don't split it yourself. Add `hold` to the phase PR and
post the [stop comment](#comment-before-you-stop), saying why it won't
fit and how you would split it into phases, with the spec edit as a
`diff` block. A person approves the split through a spec PR, and the
held PR then follows the spec-to-prs skill's
[After a revision](spec-to-prs/SKILL.md#after-a-revision) steps.
