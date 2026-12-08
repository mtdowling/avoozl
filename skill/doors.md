# One-way and two-way doors

Every task and every PR says which kind of change it makes. A one-way door
needs a person's approval in the spec before any loop builds it. The
spec-to-issues, lens-review and work-loop skills all follow this file.

## Tell them apart

A **one-way door** is a change that is costly or impossible to undo once
others depend on it:

- A new, changed or removed public interface: an exported function, type
  or constant, a CLI command or flag, a config or policy key, a file or
  spec format, a wire or protocol shape, an MCP tool name or schema, an
  environment variable, or a reusable workflow other repositories call.
- Persisted data or its schema.
- A published release, package or tag.
- A repository or ruleset setting.
- Deleting data or history.
- A public post, such as a release note or an issue in another
  repository.

A **two-way door** is an internal change that can change again later with
no one outside noticing: a private function, a test, a refactor, docs
that describe the current behavior, or a file only this repository reads.
A work-loop session's own log file is two-way: only a measuring session
reads it.

Deleting a public surface is a one-way door too. Someone may call it.

Delete a workflow in two steps: disable it first with
`gh workflow disable NAME --repo REPO`, then delete its file. Old
branches still carry the file, so the workflow keeps running on their PR
events and posting statuses until it is disabled.

## Keep the public surface small

Lean toward fewer public APIs. Keep a thing internal unless a task truly
needs it public, and never grow the public surface without saying so.

- Default to not exported, not a flag and not a config key. A helper used
  only inside its package stays unexported.
- Build only the public surface the task names, at its smallest size: no
  extra parameters, options or fields beyond what the spec asks for.
- A public type never exposes an internal type.
- A deletion that shrinks the surface is good, when the spec names it.

## In a spec

Mark each one-way task with a `- Door: one-way: <why>` bullet under its
leaf that says what the door is and why it is one-way:

```markdown
- [ ] `gate-delete` Delete the gate workflows (R3)
  - Door: one-way: other repositories call `avoozl-gate.yml` at `@v0`.
  - `.github/workflows/avoozl-gate.yml` is gone.
```

A task with no `Door:` bullet is two-way. When a task without the bullet
adds or removes a public surface, the spec is wrong: the design lens fails
it.

The spec-to-issues skill copies each task's door into the graph JSON as
`"door": "one-way"` or `"door": "two-way"`, with `"door_reason"` for a
one-way door. The graph comment lists every one-way door, one line each:
what it is, why it is one-way, and the task that adds it. Each one-way
issue gets the `one-way-door` label and a `Door:` line in its body.

## At spec review

The design lens checks each task's door, as
[briefs/design.md](lens-review/briefs/design.md) says.

## While building

The work loop builds only the public surface the issue names, as its
[Work the task](work-loop/SKILL.md#work-the-task) step 3 says.

## At PR review

The doors lens checks the PR's net change in public surface, as
[briefs/doors.md](lens-review/briefs/doors.md) says.
