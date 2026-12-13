# D

Waits on spec c, which waits on b and a.

<!-- task-graph -->
```mermaid
graph TD
  d_use["d-use Use c"]
  spec_c[["spec c"]]
  spec_c --> d_use
```
<!-- /task-graph -->

## Tasks

- [ ] `d-use` Use c
  - Depends on spec: `c`
  - It works.
