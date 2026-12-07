# Stack docs

The docs say how a stacked PR looks on GitHub, so a person reading a PR
in a native stack knows why its base is a `task/<n>` branch. The tasks
also test native stacks live: T2 stacks on T1's PR.

## Requirements

- R1. A docs page says what a stacked PR is: its base, its
  `Stacked on #N` line, its link in a GitHub stack, when it gets
  auto-merge and how it is updated without a force push.
- R2. The docs index, the README and the markers page point to that page.

## Tasks

### T1 Add a stacked PR page to the docs (R1)

Depends on: none

- `docs/stacks.md` exists, with one sentence-case heading and at most two
  introductory sentences.
- It says a stacked PR's base is its lower PR's `task/<n>` branch, and
  that its body says `Stacked on #N`.
- It says GitHub shows the two PRs in one native stack, linked with
  `gh stack link`, and retargets the upper PR to `exp/minimal` when the
  lower one merges.
- It says the upper PR gets auto-merge only after its base is
  `exp/minimal`, and that it is updated by merging, never by a rebase or
  a force push.
- It links to the `## Shallow stacks` section of
  `skill/work-loop/SKILL.md` for the full rules.

### T2 Point to the stacked PR page (R2)

Depends on: T1

- `docs/README.md` lists `docs/stacks.md` with a one-line summary.
- `README.md` links to `docs/stacks.md` in its work loop step.
- `docs/labels-and-markers.md` lists the `Stacked on #N` body line and
  links to `docs/stacks.md`.
