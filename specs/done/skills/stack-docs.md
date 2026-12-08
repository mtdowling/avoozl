---
category: Skills
---

# Stack docs

The README says how a stacked PR looks on GitHub, so a person reading a PR
in a native stack knows why its base is a `task/<n>` branch. The tasks
also test native stacks live: T2 stacks on T1's PR.

## Requirements

- R1. A README section says what a stacked PR is: its base, its
  `Stacked on #N` line, its link in a GitHub stack, when it gets
  auto-merge and how it is updated without a force push.
- R2. The README's work loop step and its markers list point to that
  section.

## Tasks

- [x] `readme-stacks` Add a stacked PR section to the README (R1)
  - `README.md` has a `## Stacked PRs` section with at most two
    introductory sentences.
  - It says a stacked PR's base is its lower PR's `task/<n>` branch, and
    that its body says `Stacked on #N`.
  - It says GitHub shows the two PRs in one native stack, linked with
    `gh stack link`, and retargets the upper PR to `exp/minimal` when the
    lower one merges.
  - It says the upper PR gets auto-merge only after its base is
    `exp/minimal`, and that it is updated by merging, never by a rebase or
    a force push.
  - It links to the `## Shallow stacks` and `## Native stacks` sections of
    `skill/work-loop/SKILL.md` for the full rules.
- [x] `stack-links` Point to the stacked PR section (R2)
  - The README's work loop step links to `#stacked-prs`.
  - The README's `## Labels and markers` section names the `Stacked on #N`
    PR body line, outside the HTML comment marker table, and links to
    `#stacked-prs`.
