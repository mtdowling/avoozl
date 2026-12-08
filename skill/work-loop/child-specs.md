# Child specs

Part of the [work-loop](SKILL.md) skill. Its names, such as `REPO`, `BASE` and
`SESSION`, mean what the skill says.

An issue with `<!-- writes-spec: PATH -->` is a writing task: its PR
adds the child spec `PATH`, as the
[spec-to-issues](../spec-to-issues/SKILL.md#child-specs) skill says. A
task that waits on the child, with `<!-- needs-spec: NAME -->`, also
waits on the writing task, so the loop keeps the writing issue open
until the child's issues exist.

- **No close on merge.** No PR body has a `Closes #N` line for a writing
  task, alone or as a set member, and the `Minimal` workflow's close job
  skips it. The [Merged](SKILL.md#drive-a-pr) step leaves it open for Tidy.
- **No stack.** No task stacks on a PR that works a writing task.
- **Build.** Write `PATH` as a list form spec. Before you request the
  lenses on a head, post the child's graph comment and the `spec/graph`
  status on the PR, as the spec-to-issues skill's
  [Post the graph](../spec-to-issues/SKILL.md#post-the-graph-on-the-spec-pr)
  step says.
- **Merge.** When the child's graph lists no one-way door, turn on
  auto-merge as for any task. When it lists one, don't: add
  `needs-human` to the PR, and a person merges it. Log
  `{"event":"needs-human","issue":N,"reason":"child spec one-way door"}`.
- **Tidy.** Before you close a writing task whose PR merged, run the
  spec-to-issues skill's
  [create step](../spec-to-issues/SKILL.md#create-the-issues-after-the-merge)
  for `PATH`, reading the graph comment from that PR. Close the issue
  once the create step's check passes. When the create step stops on a
  difference, leave the issue open, add `needs-human` to it and post the
  stop comment. Log
  `{"event":"child-spec","issue":N,"path":"PATH","result":"created"}`,
  or `"result":"stopped"`.
