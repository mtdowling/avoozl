# Shared session rules

Every Avoozl skill follows these rules. They hold for every kind of
epic: a spec in this repository, an SDK rewrite tracked in another
repository, or a language project with a merge queue, CI that takes an
hour and tasks that outlive one session.

The session is the agent that runs a skill. The caller is whoever
started it: a person, or a session that runs a skill in a subagent, such
as a work-loop session that starts a lens.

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
| `STALE_HOURS` | `6` | Hours without a push or a plan tick after which a claim is stale. | work-loop |
| `CHUNK_MAX` | `8` | The most issues a set holds. `SPEC_PR: auto` also lands a spec of at most this many issues as one PR. | work-loop, spec-to-issues, issue-writer |
| `LENS_CHECKS` | `run` | `run`: a lens runs the checks AGENTS.md names. `ci`: it reads the head's CI results instead. | lens-review |
| `SMALL_PR_LINES` | `100` | The small-PR floor: a set's PR under this many changed lines takes in another ready sibling before it is marked ready. | work-loop |
| `SPEC_PR` | `auto` | Without a `PRs:` line in the spec, `auto` lands a spec of at most `CHUNK_MAX` issues as one PR and a larger one split. `off` always splits. | spec-to-issues, work-loop |
| `BOARD` | `off` | `off` or `new` means no board for the work loop. `new` makes repo-setup create one and write its `OWNER/NUMBER` here. `OWNER/NUMBER` names the board whose cards the work loop moves, as [repo-setup's board](repo-setup/board.md#the-board) says. | work-loop, repo-setup |

## Markers

Sessions and lenses tie issues, PRs and reviews together with HTML
comment markers. Copy each marker exactly, spaces included: some have a
space after the colon and some don't. A marked comment is a comment whose
body contains `<!-- minimal-agent -->`. A comment on a task issue without
that marker is a person steering the task. Comments on PRs never steer.

| Marker | Where | Meaning |
|---|---|---|
| `<!-- minimal-agent -->` | every comment, review and body a session or lens writes | written by a session or a lens |
| `<!-- spec:PATH task:ID -->` | issue body | the task the issue holds; `spec:none` when no spec holds it |
| `<!-- order:N -->` | issue body | its place in the spec's file order |
| `<!-- group:SLUG -->` | issue body | the group the task belongs to, its parent item's slug |
| `<!-- spec-pr:one -->` | issue body | the task's spec lands as one PR |
| `<!-- spec-parent:NAME -->` | issue body | the parent issue of spec `NAME`, whose sub-issues are its tasks |
| `<!-- old-pr: N -->` | issue body | an old PR `N` works the task; no session claims it while `N` is open |
| `<!-- repo: OWNER/NAME -->` | issue body | the task's PR opens in the destination `OWNER/NAME` |
| `<!-- writes-spec: PATH -->` | issue body | the task's PR adds the child spec `PATH` |
| `<!-- needs-spec: NAME -->` | issue body | the task waits on every task of spec `NAME` |
| `<!-- split-of: N part:K -->` | issue body | part `K` of a loose issue `N` too big for one PR |
| `<!-- task-issue: N -->` | PR body | an issue the PR works; a set's PR has one per member |
| `<!-- task-issue: OWNER/TRACKER#N -->` | destination PR body | a tracker issue the PR works |
| `<!-- claimed-by: SESSION -->` | PR body | the session holding the claim |
| `<!-- no-issue-fix -->` | PR body | a no-issue fix PR, claimed by its `fix/<slug>` branch |
| `<!-- spec-to-issues graph -->` | spec PR comment | the reviewed issue graph |
| `<!-- lens:NAME head:SHA verdict:V -->` | review | a lens result |
| `<!-- steer-ack: ID -->` | issue comment | steering comment `ID` handled |
| `<!-- stopped: SESSION head:SHA -->` | issue or PR comment | the one comment a session posts when it stops |

A stacked PR's body also has a plain `Stacked on #N` line, which names its
lower PR.

## Post with gh subcommands

Post every comment, review, issue and PR body through a `gh` subcommand,
such as `gh pr comment`, `gh issue comment`, `gh issue create`,
`gh pr review`, `gh pr create` or `gh pr edit`, with `--body` or
`--body-file`. Don't post with `gh api ... -F body=@FILE`: some harness
safety policies refuse that shape.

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
- Say what you tried (pushes, lens rounds, commands), why you stopped and
  what would let the work go on.
- End it with `<!-- minimal-agent -->` and
  `<!-- stopped: SESSION head:SHA -->`. Before you post, look for that
  marker with your session and the same head. When it exists, you
  already said so: post nothing.
- Add `needs-human` only when the reason is one in
  [Blocked means a person](#blocked-means-a-person). Otherwise say who or
  what moves it on, such as another task's PR or a red base.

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
   task's PR or issue, and add `needs-human`.
3. **It is a small bug that stands alone.** When it meets the
   [no-issue bar](#no-issue-fixes), open a no-issue fix PR for it. A
   work-loop session holds one PR's claims at a time, so it opens the fix
   once its current PR has merged. When that fix can't wait, file it as
   an issue with the [issue-writer](issue-writer/SKILL.md) skill. When it
   doesn't meet the bar, file it the same way.

## No-issue fixes

A small fix may go straight to a PR with no task issue. The ruleset
gates it with CI and the `lens/*` and `spec/graph` statuses, and none of
them needs an issue. Every spec task keeps its issue.

```sh
gh pr view 42 --repo mtdowling/avoozl --json additions,deletions
```

A fix needs no issue when all four parts of the bar hold. Check them
before its first push and again before you mark it ready:

- **One area.** Every changed file is in one skill folder, or is one
  top-level file, or is one workflow file.
- **Only two-way doors**, by [doors.md](doors.md).
- **No spec task covers it.** No open task issue names the same work,
  and no spec's `## Tasks` names it.
- **At most 200 changed lines**, the PR's `additions + deletions`.

Anything else gets an issue. A fix that grows past the bar mid-work
becomes a task, as the work-loop skill's
[Grow into a task](work-loop/no-issue-fixes.md#grow-into-a-task) says.

### No-issue PR body

The fix's branch is `fix/<slug>`, with `slug` a short kebab-case name.
Its PR body has these parts, in order, and no `Closes #` line and no
`task-issue` marker:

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

The PR merges like a task PR, through the ruleset with every required
lens.

## Split a big issue

An issue fits one PR when its work is one task that one lens round can
review. Up to [`CHUNK_MAX`](#settings) such issues may share a PR as a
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
     parts, so your claim no longer holds you. The parent waits on its
     parts and closes when the last one lands.
