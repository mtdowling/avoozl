---
category: Skills
---

# Slim cuts

Nine things leave the skills or get quieter: the session log,
destinations, the board, loose issue splitting, the retired label steps,
the growing fix path, `MODE`, the `CI-SPEED` tag and the review's posts
on a pass. Each PR body gains a short `## Run` section in place of the
log, and the README gains a guide to a private build in place of
destinations.

```markdown
## Run

- Session: loop-a
- Turns: 14
- Time: 2h 10m
- Review rounds: 2
- Tokens: 1.2M (in 2k, cache write 180k, cache read 1.0M, out 21k; claude-code)
```

## Requirements

- R1. A work-loop session SHALL keep no log file. The work-loop skill
  SHALL have no `LOG` name, no log section and no step that logs an
  event or counts API calls.
- R2. Every PR a work-loop session opens SHALL have a `## Run` section
  in its body with the session, its turns, the time since the claim and
  the review rounds, and the tokens used, or `unknown` when the
  harness's session log has no count.
- R3. A session SHALL be able to tell from GitHub alone that a review
  was already requested for a head, and when.
- R4. Destinations SHALL be gone: the `repo` and `share` front matter
  keys, the `<!-- repo: OWNER/NAME -->` marker, the
  `<!-- task-issue: OWNER/TRACKER#N -->` marker form and every rule that
  reads them.
- R5. The README SHALL say how to build in a private repository and
  land the result in a public one later, without one public PR per
  task.
- R6. The board SHALL be gone: the `BOARD` setting, both `board.md`
  files and every step that reads or moves a card.
- R7. No skill SHALL split a loose issue into parts. A session that
  finds a loose issue too big for one PR SHALL stop and leave the split
  to a person. The issue-writer skill stays as it is.
- R8. The repo-setup skill SHALL plan and apply no write for the
  retired labels `needs-human`, `stale` and `one-way-door`, or for the
  retired status contexts.
- R9. A no-issue fix SHALL never turn into a task in place. A task's PR
  SHALL always have the head branch `task/N`, or `task/N-K` on a rebase
  base.
- R10. The work loop SHALL have one pick rule and no `MODE` input.
- R11. The spec format SHALL have no `CI-SPEED` tag.
- R12. A passing review SHALL post only the `review` status. A failing
  review SHALL list at most five notes under **Minor**. No review SHALL
  add `hold` for a door finding.

## Design

### The Run section

The `## Run` section sits in the PR body after `## Plan` and before the
markers. The `claim` script writes it before the markers with
`Turns: 0` and `Review rounds: 0`, and the session adds the plan above
it and fills the rest.

- `Session` is the `SESSION` that holds the claim. A takeover changes it
  with the `claimed-by` marker and keeps the other lines.
- `Turns` is the number of turns any session has spent on this PR. A
  session adds the turns since its last write to the number already in
  the body.
- `Time` is the time from the lease commit's date to now, or to the
  merge once the PR has merged, such as `2h 10m`.
- `Review rounds` is the number of reviews requested on the PR. A
  session adds one for each request since its last write.
- `Tokens` is what the session spent on this PR since the lease commit,
  and `Subagent tokens` what its subagents spent, as the internal
  `tokens` script reads them from the harness's session log. When the
  log has no count, the line reads `- Tokens: unknown (HARNESS)`; it is
  never an estimate and never left out.

A session writes the section only when it edits the body for another
reason, such as a plan tick, and when it marks the PR ready, sees it
merged or posts the stop comment. A write made only to add a turn would
move the PR's `updatedAt` and keep a claim fresh that should go stale.

### The review request

Before it starts a review, a session posts a `pending` `review` status
on the head:

```sh
gh api repos/REPO/statuses/HEAD -f state=pending -f context=review \
  -f description='Requested by SESSION'
```

The status's `created_at` is the request time. Resume and the "no
`review` status 30 minutes after the request" rule read that status
instead of the log. The review's own `success` or `failure` status
replaces it. A `pending` status holds the merge as a missing one does.

### What goes with the log

The pick reason, the candidate list, claim collisions, sleep reasons and
the rate limit numbers are no longer recorded anywhere.

### Destinations

A spec's task PRs always open in the repository that holds the spec.
The spec-to-issues skill no longer reads `repo` or `share`, so a spec
that still has either key parses as one without it. No open issue in
`mtdowling/avoozl`, `nupp-lang/nupp` or `mtdowling/smithy-go-oneshot`
has a `repo` marker.

### A private build

The README's `## Private builds` section replaces `## Destinations`. It
describes this way of working, as guidance with no skill behind it:

1. Run Avoozl in a private working repository that mirrors the public
   one. Specs, issues, task PRs and reviews all stay there.
2. To publish, copy the working repository's base branch to a branch in
   the public repository, leaving out the paths only Avoozl needs, such
   as `specs/`, `.github/review.md` and the `Minimal` workflow, and open
   one ordinary PR there.
3. The public repository runs its own CI on that PR, and a person
   merges it. One publish may hold many tasks.
4. Merge a change that landed in the public repository from anyone else
   back into the working repository before the next publish.

It also names the costs: CI minutes in a private repository, an exclude
list to keep current, and a public history with no PR per task.

### The board

The `BOARD` key leaves the settings table, the repo-setup template and
this repository's `AGENTS.md`. A repository that still has the key
keeps working, since no skill reads it. A person who wants a board sets
one up with GitHub's own project workflows.

### A loose issue that is too big

A loose issue is one with `spec:none`. Today a session splits one that
won't fit a PR into sub-issues with `split-of` markers. No issue in any
repository has that marker. After this change the session adds `hold`
to the issue, posts the stop comment saying why it won't fit, closes
its draft PR and deletes its `task/N` ref. A person splits the issue or
writes a spec. An older issue may still carry a `split-of` marker: no
skill reads it.

### Retired labels and contexts

The repo-setup skill still moves a repository off the labels
`needs-human`, `stale` and `one-way-door` and the status contexts
`lens/design`, `lens/code`, `lens/doors` and `spec/graph`. Every
repository that runs these skills already made that move. The steps
go. A repository that still has an old label or context keeps it until
a person removes it.

### A fix that outgrows the bar

Today a no-issue fix that grows past the bar keeps its `fix/<slug>`
branch and gets an issue and a `task/N` ref beside it, so a task's PR
may have a head that is not its claim. After this change the session
files the issue with the issue-writer skill, closes the fix PR with one
marked comment that names the issue, deletes `fix/<slug>`, and claims
the issue like any other. It cherry-picks its commits onto `task/N`.

### One pick rule

`MODE` chose between a judged pick and a sorted one. The loop keeps the
sorted one: the ready issue that the most open issues wait on, directly
or through other issues, then the lowest issue number.

### The CI-SPEED tag

The tag changes nothing today. After this change the spec format has
two tags, `(**PARALLEL**)` and `(**MANUAL**)`. A spec that still has
`(**CI-SPEED**)` in a title keeps it as title text.

### A quieter review

- **A pass posts only the status.** The review posts no COMMENT review
  on a pass, and its `review` status has no `target_url`. A fail posts
  the review and the status as today. The work loop counts repair
  rounds from failing reviews alone, so nothing else changes.
- **Minor is capped.** A failing review lists at most five notes under
  **Minor**, the most useful first.
- **A door finding is a finding.** The review fails the head on a door
  failure and adds no label. The author removes the surface, or stops
  and asks as [Work the task](../../../skill/work-loop/SKILL.md) step 3
  says, and requests the review again. Specs still mark each one-way
  task with a `Door:` bullet, and the graph section still lists them.

## Tasks

- [x] `log-cut` Replace the session log with a Run section (R1) (R2) (R3)
  - Door: one-way: removes the `LOG` name and the log file a measuring
    session reads, and adds a `## Run` section to every PR body.
  - `skill/work-loop/SKILL.md` has no `LOG` name, no `## The log`
    section and no sentence that tells a session to log an event or to
    count its `gh` calls.
  - No file under `skill/` tells a session to log an event, the rare
    path files `no-issue-fixes.md`, `stacks.md` and `child-specs.md`
    included.
  - The example issue and fix titled `Log the sleep time`, in
    `skill/rules.md`, `skill/issue-writer/SKILL.md` and
    `skill/work-loop/no-issue-fixes.md`, is replaced by one example that
    names no log, the same in all three files.
  - `skill/work-loop/SKILL.md` has a `## Run` section that gives the
    template and the rules in [The Run section](#the-run-section), and
    its Claim, Work the task, Drive a PR and Resume steps say when to
    write it.
  - `sh skill/scripts/internal/claim --help` still exits 0, and the PR
    body the script writes has the `## Run` section before the markers.
  - The Review section of `skill/work-loop/SKILL.md` posts the `pending`
    `review` status before it starts a review, and Resume and the "no
    `review` status" rule read that status.
  - `skill/rules.md` no longer calls a session's log file a two-way
    door, and its stop comment rule says the comment's PR gets its
    `## Run` section written.
  - The README describes the `## Run` section in one short section.
- [x] `destinations-cut` Cut destinations, add a private build guide (R4) (R5)
  - Door: one-way: removes the `repo` and `share` front matter keys, the
    `<!-- repo: OWNER/NAME -->` marker and the
    `<!-- task-issue: OWNER/TRACKER#N -->` marker form.
  - `skill/work-loop/destinations.md` is gone, and no file links to it.
  - `git grep -niE 'destination|tracker' skill/ README.md AGENTS.md`
    prints nothing.
  - `skill/spec-to-issues/SKILL.md` has no `## Destinations` section and
    no `Repo:` line or `repo` marker in its issue body template.
  - `skill/lens-review/SKILL.md` has no `## Destination PRs` section.
  - The marker table in `skill/rules.md` has no `repo` row and no
    `OWNER/TRACKER#N` row.
  - The README has a `## Private builds` section with the four steps and
    the three costs in [A private build](#a-private-build), and no
    `## Destinations` section.
- [x] `board-cut` Remove the board (R6)
  - Door: one-way: removes the `BOARD` setting.
  - `skill/work-loop/board.md` and `skill/repo-setup/board.md` are gone,
    and no file links to either.
  - `git grep -niE 'board' skill/ README.md AGENTS.md` prints nothing.
  - The settings table in `skill/rules.md`, the template in
    `skill/repo-setup/SKILL.md`, the README's settings example and the
    `## Avoozl settings` section of `AGENTS.md` have no `BOARD` key.
  - The Plan and Apply steps of `skill/repo-setup/SKILL.md` are numbered
    in one order with no gap where the board step was.
- [x] `split-cut` Stop splitting loose issues (R7)
  - Door: one-way: removes the `<!-- split-of: N part:K -->` marker.
  - `git grep -n 'split-of' skill/ README.md` prints only the line of
    `skill/rules.md` that lists markers no skill reads.
  - `skill/rules.md`'s `## Split a big issue` section says a loose
    issue too big for one PR gets `hold`, the stop comment, a closed
    draft PR and a deleted `task/N` ref, and has no numbered split
    steps.
  - The Tidy step of `skill/work-loop/SKILL.md` has no step that closes
    a split parent.
  - `skill/issue-writer/SKILL.md` still files a loose issue, and no
    step of it changes.
- [x] `legacy-setup-cut` Drop the retired label and context steps (R8)
  - `git grep -nE 'needs-human|one-way-door([^-s]|$)' skill/ README.md`
    prints nothing.
  - `git grep -nE 'lens/(design|code|doors)|spec/graph' skill/ README.md`
    prints nothing.
  - The Labels step of `skill/repo-setup/SKILL.md` plans and creates
    only the loop label and `hold`.
- [x] `fix-grow-cut` Stop growing a fix into a task in place (R9)
  - `skill/work-loop/no-issue-fixes.md` has no `## Grow into a task`
    section, and says a fix past the bar is closed and refiled as
    [A fix that outgrows the bar](#a-fix-that-outgrows-the-bar) says.
  - `git grep -niE 'grown fix|fix-grew|whatever its branch' skill/`
    prints nothing.
  - `skill/rules.md` and the README link to no `#grow-into-a-task`
    anchor.
- [x] `mode-cut` Keep one pick rule (R10)
  - Door: one-way: removes the work loop's `MODE` input.
  - `git grep -nE 'MODE|deterministic' skill/work-loop/` prints nothing.
  - The Pick section of `skill/work-loop/SKILL.md` gives the one rule in
    [One pick rule](#one-pick-rule).
- [x] `ci-speed-cut` Remove the CI-SPEED tag (R11)
  - Door: one-way: removes a tag from the spec format.
  - `git grep -n 'CI-SPEED' skill/ README.md` prints nothing.
- [x] `quiet-review` Make the review quieter (R12)
  - Door: one-way: changes what the review posts on a PR.
  - `skill/lens-review/SKILL.md` posts no COMMENT review on a pass and
    posts the `review` status with no `target_url` on a pass.
  - `skill/lens-review/SKILL.md` and `skill/lens-review/brief.md` cap
    **Minor** at five notes.
  - `git grep -n 'add-label hold' skill/lens-review/` prints nothing.
  - `skill/rules.md`'s Door failures section says a door failure fails
    the review and names no label.
  - The Drive a PR section of `skill/work-loop/SKILL.md` has one "review
    failed" case, with no separate door case.
