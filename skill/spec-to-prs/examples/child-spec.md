# A checkpoint waits on a child spec's work

`segment-design` writes the child spec `segment`. `segment-check` is a
checkpoint: it waits on `segment-design` by list order, and on every
task of `segment` through `Depends on spec:`. Each is its own phase,
since the child lands only when the phase that writes it lands. The
child's tasks aren't in this spec, so the graph draws the child as one
spec node.

The task list in `specs/todo/rewrite/plan.md`:

```markdown
## Tasks

- [ ] `segment-design` Write the segment design spec (**PHASE**)
  - Writes spec: `specs/todo/rewrite/segment.md`
  - The spec has `## Requirements`, `## Design` and `## Tasks`.
- [ ] `segment-check` Check the landed segment (**PHASE**)
  - Depends on spec: `segment`
  - `docs/validation/segment.md` records each check and its result.
```

The graph comment it gets:

````markdown
<!-- spec-to-issues graph -->
<!-- minimal-agent -->
Task graph for `specs/todo/rewrite/plan.md`.

```mermaid
graph TD
  segment_design["segment-design Write the segment design spec"]
  segment_check["segment-check Check the landed segment"]
  spec_segment[["spec segment"]]
  segment_design --> segment_check
  segment_design --> spec_segment
  spec_segment --> segment_check
```

<details><summary>Task graph JSON</summary>

```json
{
  "spec": "plan",
  "path": "specs/todo/rewrite/plan.md",
  "format": "list",
  "blobs": {
    "specs/todo/rewrite/plan.md": "1b2c3d4e5f60718293a4b5c6d7e8f90123456789"
  },
  "phases": [
    {
      "id": "segment-design",
      "title": "Write the segment design spec",
      "open": 1
    },
    {
      "id": "segment-check",
      "title": "Check the landed segment",
      "open": 1
    }
  ],
  "tasks": [
    {
      "id": "segment-design",
      "title": "Write the segment design spec",
      "phase": "segment-design",
      "depends_on": [],
      "door": "two-way"
    },
    {
      "id": "segment-check",
      "title": "Check the landed segment",
      "phase": "segment-check",
      "depends_on": [
        "segment-design"
      ],
      "door": "two-way"
    }
  ]
}
```

</details>
````

The JSON holds no spec link: the spec text does. The `segment-check`
phase PR opens once `segment-design`'s lands, and its integrator builds
`segment-check` only once `segment` is under `specs/done/`, as
[Child specs](../SKILL.md#child-specs) says.
