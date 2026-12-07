# Design Document

## Overview

Three small documentation changes under `skill/`. Each task touches its own
files, so the examples and the troubleshooting section can land in
parallel. The index lands last, since it links both.

## Components

- `skill/spec-to-issues/examples/design.md`: a three-task design doc in
  which two tasks can run at once.
- `skill/spec-to-issues/examples/kiro/`: a Kiro spec with one group of two
  sub-tasks and one plain task.
- A `## Troubleshooting` section at the end of `skill/work-loop/SKILL.md`.
- `skill/README.md`: one line per skill.

## Testing Strategy

`npm test` runs `test/docs-json.test.ts`, which checks every JSON block in
`skill/`. A reader checks the rest against the acceptance criteria.
