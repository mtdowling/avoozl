# Demo

<!-- task-graph -->
```mermaid
graph TD
  subgraph phase_p1["p1 Build the first part"]
    p1_a["p1-a Add the part"]
  end
  subgraph phase_p2["p2 Build the second part"]
    p2["p2 Build the second part"]
  end
  p1_a --> p2
```
<!-- /task-graph -->

## Tasks

- [ ] `p1` Build the first part (**PHASE**)
  - [ ] `p1-a` Add the part
    - The part exists.
- [ ] `p2` Build the second part (**PHASE**)
  - The second part exists.
