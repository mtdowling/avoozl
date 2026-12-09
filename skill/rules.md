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
| `LENS_CHECKS` | `run` | `run`: the review runs the checks AGENTS.md names. `ci`: it reads the head's CI results instead. | lens-review |
| `SMALL_PR_LINES` | `200` | The one size number. A no-issue fix changes at most this many lines, and a set's PR under this many changed lines takes in another ready sibling before it is marked ready. | work-loop, lens-review, issue-writer |
| `SPEC_PR` | `auto` | Without a `PRs:` line in the spec, `auto` lands a spec of at most `CHUNK_MAX` issues as one PR and a larger one split. `off` always splits. | spec-to-issues, work-loop, repo-setup |
| `BOARD` | `off` | `off` or `new` means no board for the work loop. `new` makes repo-setup create one and write its `OWNER/NUMBER` here. `OWNER/NUMBER` names the board whose cards the work loop moves, as [repo-setup's board](repo-setup/board.md#the-board) says. | work-loop, repo-setup |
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
| `<!-- repo: OWNER/NAME -->` | issue body | the task's PR opens in the destination `OWNER/NAME` |
| `<!-- writes-spec: PATH -->` | issue body | the task's PR adds the child spec `PATH` |
| `<!-- needs-spec: NAME -->` | issue body | the task waits on every task of spec `NAME` |
| `<!-- split-of: N part:K -->` | issue body | part `K` of a loose issue `N` too big for one PR |
| `<!-- task-issue: N -->` | PR body | an issue the PR works; a set's PR has one per member |
| `<!-- task-issue: OWNER/TRACKER#N -->` | destination PR body | a tracker issue the PR works |
| `<!-- claimed-by: SESSION -->` | PR body | the session holding the claim |
| `<!-- no-issue-fix -->` | PR body | a no-issue fix PR, claimed by its `fix/<slug>` branch |
| `<!-- spec-to-issues graph -->` | spec PR comment | the reviewed issue graphs, one section per spec, edited in place on each push |
| `<!-- review head:SHA verdict:V -->` | review | the review's result on head `SHA` |
| `<!-- steer-ack: ID -->` | issue comment | steering comment `ID` handled |
| `<!-- stopped: SESSION head:SHA -->` | issue or PR comment | the one comment a session posts when it stops |

A stacked PR's body also has a plain `Stacked on #N` line, which names its
lower PR. Older issues may still carry `<!-- order:N -->`,
`<!-- spec-parent:NAME -->` or `<!-- old-pr: N -->` markers, and older
specs a `projected: true` front matter key. No skill reads them: leave
them.

## Internal scripts

`SCRIPTS` is the `scripts/internal` folder beside this file. Its POSIX
`sh` scripts need only `gh`, and each does one step and prints the answer;
the session decides what to do next. Run each with `sh`, such as
`sh SCRIPTS/state REPO BASE LABEL`, so it works with no execute bit.

| Script | Does |
|---|---|
| `claim REPO BASE N SESSION` | claims `task/N` and opens its draft PR, as the work loop's [Claim](work-loop/SKILL.md#claim) says |
| `state REPO BASE LABEL [AFTER]` | prints one turn's state as JSON, from one GraphQL call |
| `post REPO KIND TARGET FILE [FLAG...]` | posts or edits a file with the tag and the marker, as [Post with gh subcommands](#post-with-gh-subcommands) says |
| `graph-hash REPO PR PATH` | compares a spec's blob at the PR head with the blob in its JSON, in whichever graph comment holds it |

Only the skills call them. Nothing outside `skill/` may call them, and
their names, flags and output may change whenever the skill text that
calls them changes in the same commit. So they are two-way doors.

## Post with gh subcommands

Post every comment, review, issue and PR body with `post`. It adds the
[tag](#tag-every-post) and the `<!-- minimal-agent -->` marker when the
file lacks them, then runs the `gh` subcommand for `KIND` with
`--body-file`: `issue-comment`, `pr-comment`, `issue-create`,
`issue-edit`, `issue-close`, `pr-create`, `pr-edit`, `pr-close` or
`pr-review`. `comment-edit` replaces the body of the issue or PR comment
whose ID is `TARGET`. Otherwise `TARGET` is the issue or PR number, or
`-` for a create. Flags after the file go to `gh`:

```sh
sh SCRIPTS/post REPO issue-create - /tmp/issue-SLUG.md --title 'Log the sleep time' --label task
sh SCRIPTS/post REPO pr-review 42 /tmp/review-42.md
```

Don't post with `gh api ... -F body=@FILE`: some harness safety policies
refuse that shape.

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
- Add `hold` only when the reason is one in
  [Blocked means a person](#blocked-means-a-person), and say that reason
  in the comment. Otherwise say who or what moves it on, such as another
  task's PR or a red base.

## Doors

Every task and every PR says which kind of change it makes. A one-way door
needs a person's approval in the spec before any loop builds it.

### Tell them apart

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

A **two-way door** is an internal change that can change again later with
no one outside noticing: a private function, a test, a refactor, docs
that describe the current behavior, or a file only this repository reads.
A work-loop session's own log file is two-way: only a measuring session
reads it.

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

A task with no `Door:` bullet is two-way. When a task without the bullet
adds or removes a public surface, the spec is wrong: the review fails it.

The spec-to-issues skill copies each task's door into the graph JSON as
`"door": "one-way"` or `"door": "two-way"`. The graph section lists every
one-way door, one line each:
what it is, why it is one-way, and the task that adds it. Each issue has
a `Door:` line in its body. No label marks a door: read the `Door:` line.

### Door failures

The review checks each spec's doors, as its brief's
[Spec PR](lens-review/brief.md#spec-pr) section says, and each PR's net
change in public surface, as its [Doors](lens-review/brief.md#doors)
section says. The work loop builds only the public surface the issue
names, as its [Work the task](work-loop/SKILL.md#work-the-task) step 3
says. A PR fails the review, and gets `hold`, on each of these:

- A one-way door none of its task issues names. A PR with no task
  issue, such as a fix a person asked for, names its doors in its
  `## Doors` section instead. A no-issue fix may have only two-way doors,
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
   work-loop session holds one PR's claims at a time, so it opens the fix
   once its current PR has merged. When that fix can't wait, file it as
   an issue with the [issue-writer](issue-writer/SKILL.md) skill. When it
   doesn't meet the bar, file it the same way.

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
- **Only two-way doors**, by [Doors](#doors).
- **No spec task covers it.** No open task issue names the same work,
  and no spec's `## Tasks` names it.
- **At most [`SMALL_PR_LINES`](#settings) changed lines**, the PR's
  `additions + deletions`.

Anything else gets an issue. A fix that grows past the bar mid-work
becomes a task, as the work-loop skill's
[Grow into a task](work-loop/no-issue-fixes.md#grow-into-a-task) says.

### No-issue PR body

The fix's branch is `fix/<slug>`, with `slug` a short kebab-case name.
Its PR body has these parts, in order after the
[tag](#tag-every-post), and no `Closes #` line and no `task-issue`
marker:

1. One line, `No issue: <why it meets the bar>.`
2. The plan checklist, as a task PR's plan is.
3. A `## Doors` section that says `All two-way.`
4. The markers `<!-- no-issue-fix -->`, `<!-- claimed-by: SESSION -->`
   and `<!-- minimal-agent -->`, each on its own line.

```markdown
No issue: one line in one skill, two-way, and no spec task covers it.

## Plan

- [ ] `spec:none` `sleep-seconds` Log the sleep time
  - [ ] `skill/work-loop/SKILL.md` gives the sleep log line a `seconds` field.
  - [ ] Checks pass.

## Doors

All two-way.

<!-- no-issue-fix -->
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
- **It is a loose issue**, with `spec:none`. Split it into parts of at
  most one PR each:
  1. Read the open and closed issues for each part's
     `<!-- split-of: N part:K -->` marker. Create only the missing parts,
     so a second run writes nothing.
  2. Create each missing part with the issue-writer skill, with that
     marker in its body, as a sub-issue of `N`.
  3. Add a blocked-by link from `N` to each part, and from each part to
     the part before it when they must run in order.
  4. Close your draft PR for `N` with one marked comment that names the
     parts, then release the claim with
     `gh api -X DELETE repos/REPO/git/refs/heads/task/N`, so no session
     resumes a claim with no PR for it. The parent waits on its parts
     through their blocked-by links and closes when the last one lands.
