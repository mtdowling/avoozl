# Spec formats

The spec-to-issues skill reads two formats. Both name each task with a
stable ID that never changes, so a re-sync can match issues to tasks.

## Design doc

A Markdown file under `design/` with a `## Tasks` section. Each task is a
level-3 heading with an ID and a title, a `Depends on:` line, an optional
`Door:` line and acceptance bullets.

```markdown
## Tasks

### T1 Parse the changelog (R2)

Depends on: none

- `parseChangelog` returns one entry per `## ` heading in `CHANGELOG.md`.

### T2 List the versions on the page (R1)

Depends on: T1

- `/releases` lists each entry, newest first.
```

`Depends on:` is the only order. A task may cite requirements, such as
`(R2)`, and the design lens checks that every requirement has a task. See
the [design doc example](../skill/spec-to-issues/examples/design.md).

## Kiro spec

A folder `.kiro/specs/<name>/` with `requirements.md`, `design.md` and
`tasks.md`. Each top-level task `- [ ] N. Title` becomes one issue, `KN`,
and its sub-tasks `- [ ] N.M Title` become that issue's checklist. A task
waits on the one above it unless a `- Depends on: 1, 3` detail bullet says
otherwise. `_Requirements: 1.2_` lines cite acceptance criteria, whose
text becomes part of the issue's acceptance. The issue tracks progress:
the skill never ticks `tasks.md`. See the
[Kiro example](../skill/spec-to-issues/examples/kiro/tasks.md).

## One-way doors

A `Door: one-way: <why>` line marks a task that adds, changes or removes a
public surface, such as a CLI flag, an export or a config key. Its issue
gets the `one-way-door` label. [skill/doors.md](../skill/doors.md) has the
rules.
