# C

Waits on spec b.

<!-- task-graph -->
```mermaid
graph TD
  subgraph phase_c_start["c-start Start c"]
    c_start["c-start Start c"]
  end
  subgraph phase_c_use["c-use Use b"]
    c_use["c-use Use b"]
  end
  spec_b[["spec b"]]
  c_start --> c_use
  spec_b --> c_use
```
<!-- /task-graph -->

## Tasks

- [x] `c-start` Start c (**PHASE**)
  - It started.
- [ ] `c-use` Use b (**PHASE**)
  - Depends on spec: `b`
  - It works.
