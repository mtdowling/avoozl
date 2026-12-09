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
- **Build.** Write `PATH` as a list form spec. Before you request the review on
  a head, post or edit the child's graph section on the PR, as the
  spec-to-issues skill's
  [Post the graph](../spec-to-issues/SKILL.md#post-the-graph-on-the-spec-pr)
  step says.
- **Merge.** When the child's graph lists no one-way door, turn on
  auto-merge as for any task. When it lists one, don't: add
  `hold` to the PR, and a person merges it. Log `hold` with
  `"reason":"child spec one-way door"`.
- **Tidy.** Before you close a writing task whose PR merged, run the
  spec-to-issues skill's
  [create step](../spec-to-issues/SKILL.md#create-the-issues-after-the-merge)
  for `PATH`, reading its graph section from that PR. Close the issue
  once the create step's check passes. When the create step stops on a
  difference, leave the issue open, add `hold` to it and post the
  stop comment. Log `child-spec`.
