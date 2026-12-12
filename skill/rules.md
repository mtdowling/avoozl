# Shared session rules

Every Avoozl skill follows these rules. They hold for every kind of
epic: a spec in this repository, an SDK rewrite tracked in another
repository, or a language project with a merge queue, CI that takes an
hour and tasks that outlive one session.

The session is the agent that runs a skill. The caller is whoever
started it: a person, or a session that runs a skill in a subagent, such
as a work-loop session that starts a review.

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
| `STALE_HOURS` | `6` | Hours without a push or a plan tick after which a claim is stale. The work loop computes staleness from these times; no label records it. | work-loop |
| `CHUNK_MAX` | `8` | The most issues a set holds. `SPEC_PR: auto` also lands a spec of at most this many issues as one PR. | work-loop, spec-to-issues, issue-writer |
| `LENS_CHECKS` | `run` | `run`: the reviewer runs the checks AGENTS.md names. `ci`: it runs none, and a pushed PR review starts without waiting for CI, reads the head's required checks last and posts no verdict while one is pending, except one that hasn't started 30 minutes in. With either value, a local pass is posted only once the pushed head's required checks pass, or one has not started 30 minutes after the push. | lens-review, work-loop |
| `SMALL_PR_LINES` | `200` | The one size number. A no-issue fix changes at most this many lines, a set's PR under this many changed lines takes in another ready sibling or chain member before it is marked ready, and a PR over this many changed lines gets a `high` [risk tier](lens-review/SKILL.md#risk-tier) review. | work-loop, issue-writer, lens-review |
| `SPEC_PR` | `auto` | Without a `PRs:` line in the spec, `auto` lands a spec of at most `CHUNK_MAX` issues as one PR and a larger one split. `off` always splits. | spec-to-issues, work-loop, repo-setup |
| `BOT_TAG` | `(from bot)` | The first line of every post a skill writes on GitHub, as [Tag every post](#tag-every-post) says. `off` means no tag line. | `post` |

## Labels

The skills use two labels:

- `LABEL`, such as `task`: an issue the work loop may take.
- `hold`: don't work this. No session claims an issue with `hold`, and
  no session pushes to a PR with `hold` or one that works an issue with
  it. The reason is in the stop comment next to it. A person removes
  `hold` to let the work go on. A `(**MANUAL**)` task's issue gets
  `hold` too, since a person does it and closes it.

## Markers

Sessions and the review tie issues, PRs and reviews together with HTML
comment markers. Copy each marker exactly, spaces included: some have a
space after the colon and some don't. A marked comment is a comment whose
body contains `<!-- minimal-agent -->`. A comment on a task issue without
that marker is a person steering the task. Comments on PRs never steer.

| Marker | Where | Meaning |
|---|---|---|
| `<!-- minimal-agent -->` | every comment, review and body a session writes | written by a session |
| `<!-- spec:PATH task:ID -->` | issue body | the task the issue holds; `spec:none` when no spec holds it |
| `<!-- group:SLUG -->` | issue body | the group the task belongs to, its parent item's slug |
| `<!-- spec-pr:one -->` | issue body | the task's spec lands as one PR |
| `<!-- writes-spec: PATH -->` | issue body | the task's PR adds the child spec `PATH` |
| `<!-- needs-spec: NAME -->` | issue body | the task waits on every task of spec `NAME` |
| `<!-- task-issue: N -->` | PR body | an issue the PR works; a set's PR has one per member |
| `<!-- claimed-by: SESSION -->` | PR body | the session holding the claim |
| `<!-- spec-to-issues graph -->` | spec PR comment | the reviewed issue graphs, one section per spec, edited in place on each push |
| `<!-- review head:SHA verdict:V -->` | review, or local pass comment | a review's result on head `SHA`, `fail` or `pass`; only a pushed PR review posts a `fail` |
| `<!-- steer-ack: ID -->` | issue comment | steering comment `ID` handled |
| `<!-- stopped: SESSION head:SHA -->` | issue or PR comment | the one comment a session posts when it stops |

A stacked PR's body also has a plain `Stacked on #N` line, which names its
lower PR. Older issues may still carry `<!-- order:N -->`,
`<!-- spec-parent:NAME -->`, `<!-- old-pr: N -->`,
`<!-- repo: OWNER/NAME -->` or `<!-- split-of: N part:K -->` markers,
and older specs a `projected: true`, `repo` or `share` front matter
key. No skill reads them: leave them.

## Internal scripts

`SCRIPTS` is the `scripts/internal` folder beside this file. Its POSIX
`sh` scripts need only `gh`, `git`, `jq` and a POSIX `awk`. Each does
one step and prints the answer; the session decides what to do next.
Run each with `sh`, such as `sh SCRIPTS/state REPO BASE LABEL`, so it
works with no execute bit.

| Script | Does |
|---|---|
| `claim REPO BASE N SESSION` | claims `task/N` and opens its draft PR, as the work loop's [Claim](work-loop/SKILL.md#claim) says |
| `state REPO BASE LABEL [AFTER]` | prints one turn's state as JSON, from one GraphQL call |
| `post REPO KIND TARGET FILE [FLAG...]` | posts or edits a file with the tag and the marker, as [Post with gh subcommands](#post-with-gh-subcommands) says |
| `lease REPO FROM REF MESSAGE` | makes a lease commit on `FROM` and creates branch `REF` at it, printing `created` or `taken`, as the work loop's [Other create-only refs](work-loop/SKILL.md#other-create-only-refs) says |
| `graph PATH [REF]` | parses a list form spec and prints its Mermaid diagram and slim JSON, or its refusals, as the spec-to-issues skill's [Check the graph](spec-to-issues/SKILL.md#check-the-graph) says |
| `graph-check REPO PR PATH REF` | compares `graph`'s output at `REF` with the spec's section in the PR's graph comments, and exits 1 unless it matches |
| `tokens SINCE` | prints the session's `## Run` token lines since `SINCE`, or `- Tokens: unknown (HARNESS)` with no count; the line is never left out, as the work loop's [Run](work-loop/SKILL.md#run) says |
| `rounds REPO PR` | prints the count of the PR's reviews with a `review head:SHA verdict:fail` marker, then each one's head SHA and URL, oldest first |
| `ready STATE...` | prints the ready issues in pick order from the pages `state` printed, as the work loop's [Find the ready issues](work-loop/SKILL.md#find-the-ready-issues) says |

Only the skills call them. Nothing outside `skill/` may call them, and
their names, flags and output may change whenever the skill text that
calls them changes in the same commit. So they are not one-way doors.

## Post with gh subcommands

Post every comment, review, issue and PR body with `post`. It adds the
[tag](#tag-every-post) and the `<!-- minimal-agent -->` marker when the
file lacks them, then runs the `gh` subcommand for `KIND` with
`--body-file`: `issue-comment`, `pr-comment`, `issue-create`,
`issue-edit`, `issue-close`, `pr-create`, `pr-edit` or `pr-close`.
`TARGET` is the issue or PR number, or `-` for a create. Flags after the
file go to `gh`. Three kinds have no `gh` subcommand, so `post` sends a
JSON file to the REST API with `gh api --input` and prints the URL:

- `comment-edit` replaces the body of the issue or PR comment whose ID
  is `TARGET`.
- `pr-review-lines` posts one COMMENT review on PR `TARGET`, pinned to
  the commit `HEAD`, with line comments from a JSON array file. It puts
  the tag first in each comment's `body`.
- `review-reply` replies on the review thread of comment `ID` on PR
  `PR`, with `TARGET` written `PR:ID`, then resolves the thread. It
  exits 1 and posts nothing when no thread starts with comment `ID`.

```sh
sh SCRIPTS/post REPO issue-create - /tmp/issue-SLUG.md --title 'Name the Codex sleep command' --label task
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

- a person's answer to a question the spec and the issue don't settle,
- credentials, a sign-in or a permission the session doesn't have,
- money or credits past the approved budget, or
- an action that can't be undone, such as a public release, a published
  package, a seed that other builds start from, or deleting someone
  else's work.

Every other step, the session does itself with the access it has: mark a
PR ready, update a branch by merging, resolve review threads its push
fixed, rerun a failed check once, tick a checklist box, dispatch a
workflow, set a PR's base. A heading or label such as "(owner)" doesn't
make a step manual. Only the list above does.

A check the session's sandbox refuses, such as `crontab -l` or `ps`, is
a permission the session doesn't have. Stop, and make the
[stop comment](#comment-before-you-stop) name the refused command and
what it would have checked, such as "`crontab -l` was refused, so I
couldn't check that no old scheduler still runs".

## Comment before you stop

A session that stops working a task, for any reason but a merge, posts
exactly one comment that says so. A silent stop is never allowed.

- Post it on the task's PR when one exists, else on its issue.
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
  task's PR or a red base.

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

The spec-to-issues skill copies each task's door into the graph JSON as
`"door": "one-way"` or `"door": "two-way"`. A graph section whose spec
has a one-way door lists each under `One-way doors:`, one line each:
what it is, why it is one-way, and the task that adds it. A one-way
task's issue has a `Door: one-way: <why>` line in its body, and no
other issue has a `Door:` line. No label marks a one-way door.

### One-way door failures

The review checks each spec's one-way doors, as its brief's [Spec
PR](lens-review/brief.md#spec-pr) section says, and each PR's net change in
public surface, as its [One-way doors](lens-review/brief.md#one-way-doors)
section says. The work loop builds only the public surface the issue names, as
its [Work the task](work-loop/SKILL.md#work-the-task) step 3 says. A PR fails
the review on each of these, and gets no label for it:

- A one-way door none of its task issues names. A PR with no task
  issue, such as a fix a person asked for, names each in a
  `## One-way doors` section of its body instead, and has no such
  section when it opens none. A no-issue fix may open no one-way door,
  so any one-way door in it is a failure.
- A new export with no consumer outside its module. Search the tree for
  importers.
- A parameter, option or field beyond what the issue asks for.
- A public type that exposes an internal type.

## Sort a follow-up first

Work you find outside the task's acceptance never goes into the task's
PR. Sort it before you write anything:

1. **It belongs to a spec.** The spec stays the source of truth, so the
   work becomes a proposed spec edit, never a new task issue of your own.
   Post one marked comment with the edit as a `diff` block on the spec's
   tracking issue when it has one, else on the task issue it came from.
2. **Only a person can check it**, such as a GUI, hardware, a real
   account or a visual judgment. Never file it as an issue a session
   would pick up. Post one marked comment that names the check, on the
   task's PR or issue, and add `hold`.
3. **It is a small bug that stands alone.** When it meets the
   [no-issue bar](#no-issue-fixes), open a no-issue fix PR for it. A
   work-loop session opens it as one of its
   [two PRs](work-loop/SKILL.md#two-prs). When that fix can't wait for
   one, file it as an issue with the [issue-writer](issue-writer/SKILL.md)
   skill. When it doesn't meet the bar, file it the same way.
4. **A script or skill step doesn't work as the skill says**, such as a
   wrong limit, a step that fails or gives wrong output, or a missing
   path, even when you could work around it. Don't work around it
   quietly. Search mtdowling/avoozl's open issues for the same problem
   and comment there when one exists. Else file one issue in
   mtdowling/avoozl as the [issue-writer](issue-writer/SKILL.md)
   skill's steps 3, 5, 6 and 8 say, never a fix PR or a spec. Give it
   no label at all, not even issue-writer's `LABEL`, so no session
   picks it up, and a title that starts `Harness:`. Name the skill file
   and line, what it says, what happened, and the Avoozl version, the
   tag or commit the skills came from. Add a `- Harness problems:` line
   with the issue link to the PR's [`## Run`](work-loop/SKILL.md#run)
   section. A review session edits no PR body, so it returns that line
   to its caller with its verdict. Then carry on with the task.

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

A small fix may go straight to a PR with no task issue. The ruleset gates it
with CI and the `review` status, and neither needs an issue. Every spec task
keeps its issue.

```sh
gh pr view 42 --repo mtdowling/avoozl --json additions,deletions
```

A fix needs no issue when all four parts of the bar hold. Check them
before its first push and again before you mark it ready:

- **One area.** Every changed file is in one skill folder, or is one
  top-level file, or is one workflow file. A spec fix PR on a
  `fix/spec-SPEC` branch, from the work loop's
  [Check the spec](work-loop/SKILL.md#check-the-spec) step, changes only
  that one spec file.
- **No one-way door**, by [One-way doors](#one-way-doors).
- **No spec task covers it.** No open task issue names the same work,
  and no spec's `## Tasks` names it.
- **At most [`SMALL_PR_LINES`](#settings) changed lines**, the PR's
  `additions + deletions`.

Anything else gets an issue. A fix that grows past the bar mid-work
is closed and refiled as an issue, as the work-loop skill's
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
[tag](#tag-every-post), and no `Closes #` line and no `task-issue`
marker:

1. One line, `No issue: <why it meets the bar>.`
2. The plan checklist, as a task PR's plan is.
3. The `## Run` section, as the work loop's
   [Run](work-loop/SKILL.md#run) says.
4. The markers `<!-- claimed-by: SESSION -->` and
   `<!-- minimal-agent -->`, each on its own line.

```markdown
No issue: one line in one skill, no one-way door, and no spec task covers it.

## Plan

- [ ] `spec:none` `codex-sleep` Name the Codex sleep command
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

The PR merges like a task PR, through the ruleset with its review.

## Split a big issue

An issue fits one PR when its work is one task that one review round
can cover. Up to [`CHUNK_MAX`](#settings) such issues may share a PR as a
set. When an issue won't fit:

- **It came from a spec**, so its body has a `spec:PATH` marker with a
  real path. Propose a spec edit that splits it, as
  [Sort a follow-up first](#sort-a-follow-up-first) case 1 says, and stop
  with one comment.
- **It is a loose issue**, with `spec:none`. Don't split it yourself.
  Add `hold` to it and post the
  [stop comment](#comment-before-you-stop) on your draft PR, saying why
  the issue won't fit one PR and how you would split it. Then close the
  draft PR and release the claim with
  `gh api -X DELETE repos/REPO/git/refs/heads/task/N`, so no session
  resumes a claim with no PR for it. A person splits the issue or
  writes a spec.
