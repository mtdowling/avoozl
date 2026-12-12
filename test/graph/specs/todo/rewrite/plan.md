<!-- task-graph -->
```mermaid
graph TD
  subgraph phase_segment_design["segment-design Write the segment design spec"]
    segment_design["segment-design Write the segment design spec"]
  end
  subgraph phase_segment_check["segment-check Check the landed segment"]
    segment_check["segment-check Check the landed segment"]
  end
  spec_segment[["spec segment"]]
  segment_design --> segment_check
  segment_design --> spec_segment
  spec_segment --> segment_check
```
<!-- /task-graph -->

## Tasks

- [ ] `segment-design` Write the segment design spec (**PHASE**)
  - Writes spec: `specs/todo/rewrite/segment.md`
  - The spec has `## Requirements`, `## Design` and `## Tasks`.
- [ ] `segment-check` Check the landed segment (**PHASE**)
  - Depends on spec: `segment`
  - `docs/validation/segment.md` records each check and its result.
