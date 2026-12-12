---
category: Skills
---

# PR-tracked specs

Avoozl drops task issues. The spec on the default branch is the plan,
its task list and the `graph` script's task graph give the order, and a
draft PR per phase tracks the work. A claim is the phase branch and its
lease commit. GitHub sees only the gates: one PR per phase, its CI and
its `review` status. Between gates a repository may work fully locally,
which is what an SDK rewrite needs.

## Requirements

- R1. No skill SHALL create, read, edit or close a task issue. The
  `task` label, the issue markers, the issue body template, sub-issue and
  blocked-by handling, and issue reads in `state` and `ready` SHALL be
  gone, with no compat path and no migration code.
- R2. A spec SHALL name its phases as top-level `(**PHASE**)` items, or
  name none and be one phase. `graph` SHALL lint the spec, refuse a bad
  phase shape, and print each phase with its count of open tasks.
- R3. When a spec PR merges, the session that merged it SHALL claim the
  spec's first open phase and open its draft PR at once, when it has room
  for another PR. The PR's body SHALL be the phase's task checklist.
  `ready` SHALL list every phase with no claim, so the next session with
  room claims it.
- R4. The claim SHALL be the create-only branch `phase/SPEC/PHASE`, and
  its holder the session its newest `Claim SPEC/PHASE for SESSION`
  commit names. `hold` SHALL go on the phase PR, with a stop comment,
  and steering SHALL be an unmarked comment on the phase PR.
- R5. Inside a phase, helpers SHALL build tasks in their own worktrees
  and one integrator SHALL merge them into the phase branch and push
  often. Each task SHALL land as one commit that ticks its own leaf line
  in the spec. Drafts SHALL skip code CI.
- R6. A phase SHALL land by local review rounds, then ready, then CI on
  every required system, then the `review` status on the exact head,
  then a squash merge. The next phase's PR SHALL open right after the
  merge. A branch SHALL take `BASE` by a merge, never a rebase or a
  force push.
- R7. When a spec's last phase lands, one fresh reviewer SHALL read the
  spec's whole merged diff. Its findings SHALL become a small fix spec or
  small PRs, and it SHALL never block a merge.
- R8. The docs SHALL say how a repository works fully locally between
  phase PRs, with a commit hook and local worktrees.
- R9. The issue-writer skill, stacks, sets, one PR per spec, the
  `CHUNK_MAX` and `SPEC_PR` settings, the `PRs:` line and the `Minimal`
  workflow SHALL be gone, and spec-to-issues SHALL be renamed
  spec-to-prs.
- R10. Avoozl SHALL have no settings. The `## Avoozl settings` section
  and its readers SHALL be gone, with no reader for old keys, and
  rules.md SHALL state the fixed values once: a claim is stale after 12
  hours, a small PR is at most 200 lines, the author runs every
  required check before each local round so a reviewer reruns none,
  and every post starts with `(from bot)`.
- R11. The skills and README SHALL keep only what a session needs to
  land a phase: no posted graph comment and no `graph-check`, no
  no-issue fix class beyond the small PR bar, no `## Run` section and no
  `tokens` script, no `Harness:` issues, no migration note, and one home
  per rule. Together they SHALL be at least 30% shorter than before this
  spec.
- R12. Each phase PR body SHALL carry the spec's Mermaid diagram under
  its checklist, redrawn whenever the body is written again. Nothing SHALL
  read it back, and a diagram that would pass GitHub's body limit SHALL be
  left out with a one-line note.
- R13. A spec under `specs/todo/` SHALL hold a structure-only Mermaid
  task graph block between marker lines, which `graph --write` writes
  and `graph` refuses when it is missing or stale. The session that
  opens or pushes to a spec PR SHALL draw the same diagrams into the PR
  body between the same markers. Nothing SHALL read either back.

## Design

### The plan is the spec

A spec under `specs/todo/` on `BASE` is live work. Its `## Tasks` list
is the plan, and a tick is the record that a task landed. Nothing else
holds task state: no issue, no label, no project.

```markdown
## Tasks

- [ ] `l0` Port the shapes (**PHASE**)
  - [ ] `l0-types` Generate the shape types
    - The generated types compile.
  - [ ] `l0-docs` Document the shapes
    - `docs/shapes.md` names each shape.
- [ ] `l1` Port the protocols (**PHASE**)
  - [ ] `l1-json` Add the JSON protocol
    - The protocol tests pass.
```

- A phase is a top-level item that ends in `(**PHASE**)`. Every
  top-level item is a phase, or none is. A spec with none is one phase
  with the ID `all`, so no slug may be `all`.
- Phases run in list order. A phase's tasks run as its nesting says, as
  today's list form rules do.
- The JSON drops `prs`, renames `issues` to `tasks`, adds a `phase`
  field to each task and a top-level `phases` list of `id`, `title` and
  `open`, the count of the phase's unticked leaves.
- `graph --checklist PHASE PATH [REF]` prints the phase's checklist: one
  box per item under it, ticks and nesting as in the spec, no bullets.
- `graph` refuses `(**PHASE**)` below the top level, a top level that
  mixes phases with other items, a slug `all`, and a leaf whose
  `Depends on spec:` names a child that a leaf of the same phase writes,
  since that child lands only with the phase.

### The phase PR

| Part | Value |
|---|---|
| Branch | `phase/SPEC/PHASE`, created create-only by `lease` |
| Lease commit | `Claim SPEC/PHASE for SESSION` |
| Title | `Build SPEC` for `all`, else `Build SPEC: TITLE` |
| Body | `Spec:` line, `## Tasks` checklist, the spec's Mermaid diagram, marker |
| Marker | `<!-- spec-phase:PATH phase:PHASE -->` |

`claim REPO BASE PATH PHASE SESSION` makes the branch and opens the
draft. It prints `claimed URL`, `resumed URL`, `takeover URL`, `taken`
or `done` when the phase has no open task on `BASE`. A spec name is part
of the branch, so `graph` refuses two specs with one name and a phase
slug that is no branch name part. The session that merges a spec PR, or
lands a phase, runs it for the next open phase at once. A stale claim is
taken over with one more `Claim` commit on its head, which GitHub takes
only as a fast-forward, so one session wins.

`state REPO BASE` reads the PRs into `BASE`, the `phase/` refs with
their holders and the base's checks in one GraphQL call.
`ready STATE [REF]` reads the specs under `specs/todo/` at `REF` and
prints, in pick order, `takeover` lines for stale claims, `open` lines
for phases with no claim, `done` lines for finished specs still under
`specs/todo/`, and then `claimed` lines for fresh claims, so each session
finds its own, with the holder `-` when `state` can't read it.

A phase PR's spec diff only ticks boxes, plus the last phase's move of
the spec to `specs/done/`. Any other spec change goes through a
`spec-SPEC` small PR. After it merges, the phase PR merges `BASE` in
and rewrites its checklist.

### Building a phase

The integrator holds the claim. For each task whose `depends_on` have
landed on the phase branch, it may start a helper in a fresh worktree
on the phase branch's head. The helper builds that one task, ticks its
own leaf line and makes one commit. The integrator merges each helper's
branch, ticks a group once its last child lands, runs the local checks
and pushes a draft checkpoint. Leaf lines are always apart by at least
one acceptance line, so two ticks never touch and never conflict.

Code CI skips drafts, as repo-setup's CI rules say. A checkpoint push at
least every 6 hours keeps the 12-hour claim fresh.

### Landing

1. Local review rounds pass on the last head, as today. The reviewer
   picks the risk tier from main's rules: a phase PR whose task has a
   one-way door, or whose diff is over 200 lines, is `high`.
2. The integrator pushes that head and marks the PR ready.
3. CI runs on every required system.
4. The integrator posts the `review` status on that exact head.
5. Auto-merge squashes the PR with the subject `TITLE (#PR)`.
6. The integrator claims the next open phase at once.

A `(**MANUAL**)` task puts `hold` on the phase PR with a stop comment
that names it. A person does it, ticks its box in the PR body and
removes `hold`. The integrator then commits the tick to the spec.

### Spec-end review wave

The last phase moves the spec to `specs/done/`. Once it merges, the
landing session starts one fresh reviewer with lens-review's spec-end
mode. It reads every merged phase PR of the spec, found by their
`phase/SPEC/` heads, as one diff, and prints findings. The session
posts them as one comment on the last phase PR. Only the session that
landed the last phase runs it. Each finding becomes a task of a small
fix spec, opened as a spec PR, or a small PR. The wave never sets a
status and never blocks a merge.

### Gate PRs only

GitHub needs only the claim, a checkpoint push every 6 hours
and the landing. A repository may run the rest locally: helpers in local
worktrees, and a commit hook, `core.hooksPath`, that runs the checks on
each commit. A red commit is fixed or reverted before the next one.

### One-way doors

| Door | Change |
|---|---|
| `spec-to-issues` skill | renamed `spec-to-prs` |
| `issue-writer` skill | deleted |
| `task` label | deleted |
| `Minimal` workflow and its caller | deleted; run `gh workflow disable Minimal` before this merges |
| `CHUNK_MAX`, `SPEC_PR` settings | deleted |
| `STALE_HOURS`, `LENS_CHECKS`, `SMALL_PR_LINES`, `BOT_TAG` settings and the `## Avoozl settings` section | deleted; fixed at 12 hours, author-run checks, 200 lines and `(from bot)` |
| `PRs: one` and `PRs: split` spec lines | deleted |
| `(**PHASE**)` spec tag | added |
| `phase/SPEC/PHASE` branch | added |
| `<!-- spec-phase:PATH phase:PHASE -->` | added |
| `<!-- spec-to-issues graph -->` marker and the graph comment | deleted; the review runs `graph` on the spec |
| `<!-- spec:PATH task:ID -->`, `group`, `spec-pr:one`, `writes-spec`, `needs-spec`, `task-issue`, `claimed-by` markers | deleted |
| `## Run` PR body section | deleted |
| `<!-- minimal-agent -->` marker | renamed `<!-- code-agent -->`, with no reader for the old name |
| task graph block, `<!-- task-graph -->` and `<!-- /task-graph -->` | added to specs under `specs/todo/` and spec PR bodies |
| no-issue fixes, their body template and `fix/<slug>` claims | replaced by small PRs on `fix/SESSION/SLUG` branches |
| `Harness:` issues in mtdowling/avoozl | no longer filed |
| `task/N`, `task/red-SHA7` branches | replaced by `phase/` and `red/SHA7` |
| graph JSON | `issues` renamed `tasks`, `prs` dropped, `phase` and `phases` added |
| `Stacked on #N` PR body line | deleted |
| steering | moves from issue comments to phase PR comments |

## Tasks

- [x] `pr-graph` Teach `graph` phases and the checklist (R2)
  - Door: one-way: specs gain the `(**PHASE**)` tag and the graph JSON
    changes shape.
  - `graph` prints `phases` and `tasks`, and `--checklist` prints a
    phase's boxes.
  - `test/graph` fixtures cover phases and each new refusal.
- [x] `pr-scripts` Rewrite `claim`, `state` and `ready` for phase PRs (R1, R3, R4)
  - Door: one-way: the `phase/` branch and the `spec-phase` marker are
    new, and the `task/` claim goes.
  - `state` reads no issue, and `ready` passes the fixtures in
    `test/ready/`.
  - `claim` opens a draft phase PR whose body is the checklist.
- [x] `pr-skills` Rewrite the skills, rules and README for phase PRs (R1, R3, R4, R5, R6, R7, R8, R9)
  - Door: one-way: the `issue-writer` skill, the `task` label, the
    `CHUNK_MAX` and `SPEC_PR` settings and the issue markers go, and
    spec-to-issues becomes spec-to-prs.
  - No skill names a task issue, `Closes #`, a sub-issue or a
    blocked-by link.
  - The README has the gate-only section.
- [x] `pr-settings` Replace every setting with a fixed value (R10)
  - Door: one-way: the `STALE_HOURS`, `LENS_CHECKS`, `SMALL_PR_LINES`
    and `BOT_TAG` settings and the `## Avoozl settings` section go, and
    the stale time moves from 6 to 12 hours.
  - No skill, script or workflow reads `AGENTS.md` for a setting, and
    `post` ignores a `BOT_TAG` environment variable.
  - rules.md's `## Fixed values` section states each value once.
- [x] `pr-workflow` Delete the `Minimal` workflow and its checks (R9)
  - Door: one-way: other repositories call the workflow at a tag.
  - `.github/workflows/minimal.yml` and `skill/repo-setup/minimal.yml`
    are gone, and `test.yml` checks neither.
- [x] `pr-cuts` Cut the skills and README to what a phase needs (R11)
  - Door: one-way: the graph comment and its marker, the no-issue fix
    class, the `claimed-by` marker, the `## Run` section and the
    `Harness:` issues go.
  - Skills and README together are at least 30% shorter than before
    this spec.
  - `test/claim/` checks `claim`'s claimed, resumed, takeover and taken
    lines with a stand-in `gh`.
- [x] `pr-diagram` Draw the spec's diagram in each phase PR body (R12)
  - `body` prints the checklist, the diagram and the marker, and `claim`
    opens the PR with it.
  - `test/claim/` checks the body `claim` posts, and `test/graph/body.out`
    the body written again.
- [x] `pr-graph-block` Keep a task graph block in each spec (R13)
  - Door: one-way: specs under `specs/todo/` must hold the block, and
    its marker lines are new.
  - `graph --write` writes the block, and `graph` refuses a missing or
    stale one, as `test/graph/refuse-stale.txt` and `refuse-block.txt`
    show.
  - `body --spec` draws the spec PR body section, as
    `test/graph/pr-body.out` shows.
