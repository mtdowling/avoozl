# Requirements Document

## Introduction

The minimal Avoozl skills describe their rules in prose. New users and
fresh agent sessions learn faster from small worked examples, a short
troubleshooting section and an index of the skills.

## Glossary

- **Spec_Skill**: `skill/spec-to-issues/SKILL.md` and its folder.
- **Loop_Skill**: `skill/work-loop/SKILL.md`.
- **Skill_Index**: the `## Skills` section of the root `README.md`.

## Requirements

### Requirement 1: Worked examples for the spec skill

**User Story:** As a spec author, I want one small example of each spec
format, so that I can copy the shape the skill reads.

#### Acceptance Criteria

1. THE Spec_Skill folder SHALL contain a design doc example at `skill/spec-to-issues/examples/design.md` with at least three tasks, two of which have no dependency path between them.
2. THE Spec_Skill folder SHALL contain a Kiro example at `skill/spec-to-issues/examples/kiro/` with a `requirements.md` and a `tasks.md`, where one top-level task has at least two sub-tasks.
3. THE Spec_Skill SHALL link each example from its SKILL.md.

### Requirement 2: Troubleshooting the work loop

**User Story:** As a person watching loop sessions, I want the loop to
handle common failures the same way every time, so that their logs compare.

#### Acceptance Criteria

1. THE Loop_Skill SHALL say what to do when a claim answers 422, when a `lens/*` status stays pending for more than 30 minutes, and when a push is refused.
2. WHEN the Loop_Skill describes one of those cases, THE Loop_Skill SHALL name the log event to write for it.

### Requirement 3: Skill index

**User Story:** As a new session, I want one page that lists the skills,
so that I start with the right one.

#### Acceptance Criteria

1. THE Skill_Index SHALL list each skill under `skill/` with its path and a one-line purpose.
2. THE Skill_Index SHALL say which skill a new loop session starts with and which skill a spec author runs.
