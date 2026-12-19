<!-- task-graph -->
```mermaid
graph TD
  n_1["n-1 One"]
  n_2["n-2 Two"]
  spec_b[["spec b"]]
  n_1 --> n_2
  spec_b --> n_2
```
<!-- /task-graph -->

## Tasks

- [ ] `n-1` One
  - It works.
- [ ] `n-2` Two
  - Depends on spec: `b`
  - It works.
