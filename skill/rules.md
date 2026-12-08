# Shared session rules

The work-loop and issue-writer skills follow these rules. They hold for
every kind of epic: a spec in this repository, an SDK rewrite tracked
in another repository, or a language project with a
merge queue, CI that takes an hour and tasks that outlive one session.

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
   once its current PR has merged, or files an issue when the fix can't
   wait. Otherwise file it with the [issue-writer](issue-writer/SKILL.md)
   skill.

## No-issue fixes

A small fix may go straight to a PR with no task issue. The ruleset's
gate, CI and the `lens/*` and `spec/graph` statuses, never needs one.
Every spec task keeps its issue.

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

Anything else gets an issue.

The fix's branch is `fix/<slug>`, with `slug` a short kebab-case name.
Its PR body has these parts, in order:

1. One line, `No issue: <why it meets the bar>.`
2. The plan checklist, as a task PR's plan is.
3. A `## Doors` section that says `All two-way.`
4. The markers `<!-- no-issue-fix -->`, `<!-- claimed-by: SESSION -->`
   and `<!-- minimal-agent -->`, each on its own line.

The body has no `Closes #` line and no `task-issue` marker. The PR merges
like a task PR, through the ruleset with every required lens.

A fix that grows past the bar mid-work becomes a task:

1. File issue `N` with the [issue-writer](issue-writer/SKILL.md) skill,
   with the `hold` label, so no other session picks it.
2. Create `task/N` at the PR's head through the API, then remove `hold`
   from the issue.
3. Edit the PR body: drop the `<!-- no-issue-fix -->` marker and the
   `No issue:` line, and add `<!-- task-issue: N -->` and `Closes #N`.
   The PR keeps its `fix/<slug>` branch, since a task's PR is the open PR
   whose body names its issue, whatever its branch.

## Split a big issue

An issue fits one PR when its work is one task a reviewer can read in
one PR. Up to `CHUNK_MAX` such issues may share a PR as a set, the cap on
a set. `CHUNK_MAX` comes from the `## Avoozl settings` section of
AGENTS.md, and is 8 when the key is missing. When an issue won't fit:

- **It came from a spec**, so its body has a `spec:PATH` marker with a
  real path. Propose a spec edit that splits it, as
  [Sort a follow-up first](#sort-a-follow-up-first) case 1 says, and stop
  with one comment.
- **It is a loose issue**, with `spec:none`. Split it into sub-issues of
  at most one PR each with the issue-writer skill. Give each sub-issue
  body `<!-- split-of: N part:K -->`, make each a sub-issue of `N` and
  add a blocked-by link from `N` to each part, and from each part to the
  part before it when they must run in order. Before you create a part,
  read the open and closed issues for its `split-of` marker and create
  only the missing ones, so a second run writes nothing. Then close
  your draft PR for `N` with one marked comment that names the parts, so
  your claim no longer holds you: the parent waits on its parts and
  closes when the last one lands.
