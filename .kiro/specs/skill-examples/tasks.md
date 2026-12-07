# Implementation Plan: Skill examples

## Overview

Add worked examples and a troubleshooting section, then an index of the
skills. Tasks 1 and 2 touch different files and run at once.

## Tasks

- [ ] 1. Add worked examples to the spec-to-issues skill
  - _Requirements: 1.3_
  - [ ] 1.1 Add a design doc example at `skill/spec-to-issues/examples/design.md`
    - Write three tasks, two of which depend on nothing.
    - _Requirements: 1.1_
  - [ ] 1.2 Add a Kiro example at `skill/spec-to-issues/examples/kiro/`
    - Write `requirements.md` with two requirements and `tasks.md` with one group of two sub-tasks.
    - _Requirements: 1.2_

- [ ] 2. Add a troubleshooting section to the work-loop skill
  - Depends on: none
  - Cover a 422 claim, a pending lens status and a refused push.
  - _Requirements: 2.1, 2.2_

- [ ] 3. Checkpoint - Ensure all tests pass

- [ ] 4. Add an index of the skills at `skill/README.md`
  - Depends on: 1, 2
  - _Requirements: 3.1, 3.2_
