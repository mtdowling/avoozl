# B

One phase that waits on spec a.

<!-- task-graph -->
```mermaid
graph TD
  b_use["b-use Use the protocols"]
  spec_a[["spec a"]]
  spec_a --> b_use
```
<!-- /task-graph -->

## Tasks

- [ ] `b-use` Use the protocols
  - Depends on spec: `a`
  - The client calls them.
