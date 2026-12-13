# Q

Waits on the gate g.

<!-- task-graph -->
```mermaid
graph TD
  q_use["q-use Use g"]
  spec_g[["spec g"]]
  spec_g --> q_use
```
<!-- /task-graph -->

## Tasks

- [ ] `q-use` Use g
  - Depends on spec: `g`
  - It works.
