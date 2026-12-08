---
category: Skills
---

# Shallow stacks

A task whose only open blocker has a green, lens-passing PR may start on
top of that PR, one level deep. The work-loop and lens-review skills say
how. The tasks also test the rule: T1 and T2 land one after the other, and
T4 stacks on T3.

## Requirements

- R1. The work-loop skill keeps "all blockers closed" as the default ready
  rule, and lets a task start stacked, one level only, when its only open
  blocker has an open PR that is not a draft, not stacked, not labeled
  `needs-human`, passes CI and passes every required `lens/*` status on
  its head.
- R2. The work-loop skill says how a stacked PR lives: its claim, its
  base, its body, when auto-merge may turn on, what to do when the lower
  PR gets a push, and what to do when the lower PR merges.
- R3. The lens-review skill and its briefs review a stacked PR's own diff
  against its base branch.
- R4. The work-loop log names the stack events, so a measuring session
  can count stacks, merge-downs and retargets.

## Tasks

- [x] `stack-ready` Add the shallow stack ready rule to the work loop (R1)
  - `skill/work-loop/SKILL.md` lists the stacked exception under
    "Find the ready issues", with every condition in R1.
  - It says a task never stacks on a PR that is itself stacked, red,
    lens-failing, a draft or labeled `needs-human`.
- [x] `stack-lifecycle` Add the stacked PR lifecycle to the work loop (R2) (R4)
  - `skill/work-loop/SKILL.md` has a `## Shallow stacks` section. A stacked
    claim branches from the lower PR's head, opens its PR with the lower
    branch as base, and says `Stacked on #N` in the body.
  - The section says to turn on auto-merge only after the PR's base is
    `BASE`, since an auto-merge into the lower branch would land without
    the ruleset's checks.
  - On a new push to the lower PR, the section says to merge the lower
    branch into the upper one, with no rebase and no force push, and to
    rerun the upper PR's lenses.
  - After the lower PR merges, the section says to check that the upper PR's
    base is `BASE` (or set it with `gh pr edit PR --base BASE`), merge
    `origin/BASE` into the upper branch, rerun the lenses, turn on
    auto-merge and check that the issue closes.
  - The log section names `stack`, `merge-down` and `retarget` events.
- [x] `stack-review` Review a stacked PR against its own base (R3)
  - `skill/lens-review/SKILL.md` says that a stacked PR's `BASE` is the
    lower PR's branch, so its diff holds only its own change.
- [x] `stack-briefs` Name the stacked base in the code and doors briefs (R3)
  - `skill/lens-review/briefs/code.md` and
    `skill/lens-review/briefs/doors.md` each say to diff a stacked PR
    against its base branch, not against `exp/minimal`.
