# Y

Ready now, but its second phase waits on the gate g.

<!-- task-graph -->
```mermaid
graph TD
  subgraph phase_y1["y1 Start y"]
    y1["y1 Start y"]
  end
  subgraph phase_y2["y2 Finish y"]
    y2_b["y2-b Use g"]
  end
  spec_g[["spec g"]]
  y1 --> y2_b
  spec_g --> y2_b
```
<!-- /task-graph -->

## Tasks

- [ ] `y1` Start y (**PHASE**)
  - It started.
- [ ] `y2` Finish y (**PHASE**)
  - [ ] `y2-b` Use g
    - Depends on spec: `g`
    - It works.
