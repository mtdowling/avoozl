---
category: Skills
---

# Slim cuts

Three features leave the skills: the session log, destinations and the
board. Each PR body gains a short `## Run` section in place of the log,
and the README gains a guide to a private build in place of destinations.

```markdown
## Run

- Session: loop-a
- Turns: 14
- Time: 2h 10m
- Review rounds: 2
- Tokens: 1.2M
```

## Requirements

- R1. A work-loop session SHALL keep no log file. The work-loop skill
  SHALL have no `LOG` name, no log section and no step that logs an
  event or counts API calls.
- R2. Every PR a work-loop session opens SHALL have a `## Run` section
  in its body with the session, its turns, the time since the claim and
  the review rounds, and the tokens used when the harness reports them.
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

## Design

### The Run section

The `## Run` section sits in the PR body after `## Plan` and before the
markers. The `claim` script writes it with `Turns: 0` and
`Review rounds: 0`, and the session fills the rest.

- `Session` is the `SESSION` that holds the claim. A takeover changes it
  with the `claimed-by` marker and keeps the other lines.
- `Turns` is the number of turns any session has spent on this PR. A
  session adds the turns since its last write to the number already in
  the body.
- `Time` is the time from the lease commit's date to now, or to the
  merge once the PR has merged, such as `2h 10m`.
- `Review rounds` is the number of reviews on the PR, counted from their
  verdict markers.
- `Tokens` is the total the harness reports for the work on this PR. A
  session whose harness reports none leaves the line out.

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
the rate limit numbers are no longer recorded anywhere. The `MODE` name
stays.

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

## Tasks

- [ ] `log-cut` Replace the session log with a Run section (R1) (R2) (R3)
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
    body the script writes has the `## Run` section between `## Plan`
    and the markers.
  - The Review section of `skill/work-loop/SKILL.md` posts the `pending`
    `review` status before it starts a review, and Resume and the "no
    `review` status" rule read that status.
  - `skill/rules.md` no longer calls a session's log file a two-way
    door, and its stop comment rule says the comment's PR gets its
    `## Run` section written.
  - The README describes the `## Run` section in one short section.
- [ ] `destinations-cut` Cut destinations, add a private build guide (R4) (R5)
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
- [ ] `board-cut` Remove the board (R6)
  - Door: one-way: removes the `BOARD` setting.
  - `skill/work-loop/board.md` and `skill/repo-setup/board.md` are gone,
    and no file links to either.
  - `git grep -niE 'board' skill/ README.md AGENTS.md` prints nothing.
  - The settings table in `skill/rules.md`, the template in
    `skill/repo-setup/SKILL.md`, the README's settings example and the
    `## Avoozl settings` section of `AGENTS.md` have no `BOARD` key.
  - The Plan and Apply steps of `skill/repo-setup/SKILL.md` are numbered
    in one order with no gap where the board step was.
- [ ] `split-cut` Stop splitting loose issues (R7)
  - `git grep -n 'split-of' skill/ README.md` prints only the line of
    `skill/rules.md` that lists markers no skill reads.
  - `skill/rules.md`'s `## Split a big issue` section says a loose
    issue too big for one PR gets `hold`, the stop comment, a closed
    draft PR and a deleted `task/N` ref, and has no numbered split
    steps.
  - The Tidy step of `skill/work-loop/SKILL.md` has no step that closes
    a split parent.
  - `skill/issue-writer/SKILL.md` is unchanged.
