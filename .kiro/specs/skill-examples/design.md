# Design Document

## Overview

Three small documentation changes, under `skill/` and in `README.md`. Each task touches its own
files, so the examples and the troubleshooting section can land in
parallel. The index lands last, since it links both.

## Components

- `skill/spec-to-issues/examples/design.md`: a three-task design doc in
  which two tasks can run at once.
- `skill/spec-to-issues/examples/kiro/`: a Kiro spec with one group of two
  sub-tasks and one plain task.
- A `## Troubleshooting` section at the end of `skill/work-loop/SKILL.md`.
- A `## Skills` section in the root `README.md`: one line per skill,
  since all docs live in that one file.

## Testing Strategy

The `Test Avoozl` workflow checks whitespace, each skill's front matter
and each skill's manifest. A reader checks the rest against the
acceptance criteria.
