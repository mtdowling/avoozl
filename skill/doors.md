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

Mark each one-way task with a `Door:` line that says what the door is and
why it is one-way:

```markdown
### T3 Delete the gate workflows (R3)

Depends on: T1
Door: one-way: other repositories call `avoozl-gate.yml` at `@v0`.

- `.github/workflows/avoozl-gate.yml` is gone.
```

In a Kiro spec, write the same line as a detail bullet under the
top-level task: `- Door: one-way: ...`. A task with no `Door:` line is
two-way. When a task without the line adds or removes a public surface,
the spec is wrong: the design lens fails it.

The spec-to-issues skill copies each task's door into the graph JSON as
`"door": "one-way"` or `"door": "two-way"`, with `"door_reason"` for a
one-way door. The graph comment lists every one-way door, one line each:
what it is, why it is one-way, and the task that adds it. Each one-way
issue gets the `one-way-door` label and a `Door:` line in its body.

## At spec review

The design lens checks that:

- Every task that adds, changes or removes a public surface has a
  `Door: one-way` line, and no two-way task does.
- For each one-way door, the spec answers "could this stay internal, or
  be smaller?" Flag a door with no stated consumer, one that duplicates an
  existing surface, and options nobody asked for.

## While building

The work loop reads the issue's `one-way-door` label and `Door:` line
before it writes code.

- Build only the public surface the issue names.
- When the work needs a public surface the issue doesn't name, stop. Post
  a marked comment on the issue that proposes the surface, its smallest
  shape and why the task needs it. Add `needs-human` and push nothing for
  it. A person revises the spec or answers the comment.

## At PR review

The doors lens runs on every PR. It reads the diff against `BASE` and
lists the net change in public surface: each surface added, removed or
widened, with its file and line. It passes when every one-way door in the
diff is named by any of the task issues the PR's body names. A PR with
no task issue names its doors in a `## Doors` section of its body. A PR
with only two-way changes says `All two-way.` in one line.

It fails, and adds `needs-human` to the PR and its issue, on:

- A public surface none of the PR's task issues names.
- A new export with no consumer outside its module.
- A parameter, option or field beyond what the issue asks for.
- A public type that exposes an internal type.

A spec PR changes no public surface itself. Its doors lens checks only
that the PR adds no file outside the spec.
