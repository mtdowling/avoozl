---
repo: self
category: Delivery
coverage: required
---

# Scope task dispatch to selected tasks

A driver can advance selected tasks within an epic and leave the rest
alone.

```sh
avoozl advance release-tools --session local-drive \
  --only linux-package --land linux-package
```

An epic can have several ready tasks when a developer is following just one
change. The landing option authorizes merges, and the same pass can still
claim unrelated ready tasks.

## Requirements

### Requirement DR1: Select which tasks a pass can advance

1. `advance SPEC` SHALL accept repeatable `--only TASK` options for
   approved leaf task IDs in the epic, in the qualified form `validate`
   reports. An unknown ID, a group ID, or `--only` without a spec name or
   with `--runner` SHALL fail before the pass makes any persistent changes.
2. With a selection, the pass SHALL read prerequisite and existing claim
   state for the full epic. It SHALL start claims, dispatch and repair
   assignments, return lens review entries, request base updates, turn
   auto-merge on and merge only for the selected leaves. A selection that
   isn't ready, and can't start early under the early-start rules, SHALL
   report its prerequisite without claiming it.
3. A pass with a selection SHALL still run, for every task, the actions
   that hold or stop work: recording commands, turning auto-merge off,
   stop requests for commands, holds and removals, and claim releases.
   It SHALL still write the epic's state comment and checklist.
4. The selection SHALL preserve existing approval, ownership, readiness,
   and landing rules. A selection alone SHALL authorize no landing. A
   pass lands a selected leaf only when `--land` names it or is `'*'`.
   With a selection, `--land '*'` SHALL authorize no final integration or
   progress PR merge. A pass without `--only` SHALL behave as it does
   today.

## Tasks

- [ ] `advance-scope` Limit advance actions to selected leaves [DR1]
  - A fixture with two independent ready leaves claims and dispatches only
    the selected leaf. A blocked selection names its dependency, and
    an unknown selector leaves the tracker and branches untouched.
  - Tests cover repair, review, base update and landing behavior with a
    selector, independent landing authorization, and a pass with no
    selector.
  - With a selector, a `/avoozl stop` on an unselected task whose PR has
    auto-merge on turns auto-merge off and sends `stop`. An early-eligible
    selection starts early, and `--land '*'` with a selector merges no
    final integration or progress PR.
  - `docs/github-workflow.md`, the `advance` help text and the driver
    skill describe `--only`.
