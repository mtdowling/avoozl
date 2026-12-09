# A checkpoint waits on a child spec's work

`segment-design` writes the child spec `segment`. `segment-check` is a
checkpoint: it waits on `segment-design` by list order, and on every
task of `segment` through `Depends on spec:`. The child's tasks don't
exist yet, so the graph draws the child as one spec node.

The task list in `specs/todo/rewrite/plan.md`:

```markdown
## Tasks

- [ ] `segment-design` Write the segment design spec
  - Writes spec: `specs/todo/rewrite/segment.md`
  - The spec has `## Requirements`, `## Design` and `## Tasks`.
- [ ] `segment-check` Check the landed segment
  - Depends on spec: `segment`
  - `docs/validation/segment.md` records each check and its result.
```

The graph comment it gets. A spec with a `Writes spec:` leaf always
splits, so `prs` is `split`:

````markdown
<!-- spec-to-issues graph -->
<!-- minimal-agent -->
Issue graph for `specs/todo/rewrite/plan.md`.

```mermaid
graph TD
  segment_design["segment-design Write the segment design spec"]
  segment_check["segment-check Check the landed segment"]
  spec_segment[["spec segment"]]
  segment_design --> segment_check
  segment_design --> spec_segment
  spec_segment --> segment_check
```

No one-way doors.

<details><summary>Issue graph JSON</summary>

```json
{
  "spec": "plan",
  "path": "specs/todo/rewrite/plan.md",
  "format": "list",
  "prs": "split",
  "blobs": {
    "specs/todo/rewrite/plan.md": "1b2c3d4e5f60718293a4b5c6d7e8f90123456789"
  },
  "issues": [
    {
      "id": "segment-design",
      "title": "Write the segment design spec",
      "depends_on": [],
      "door": "two-way"
    },
    {
      "id": "segment-check",
      "title": "Check the landed segment",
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

The JSON holds no spec link. The issues come from the spec text:
`segment-design`'s body has the marker
`<!-- writes-spec: specs/todo/rewrite/segment.md -->`, and
`segment-check`'s has `<!-- needs-spec: segment -->`. Once the
`segment` spec's issues exist, each of its last tasks blocks
`segment-check`, as [Child specs](../SKILL.md#child-specs) says.
