# ZX

Waits on y, so on the gate g behind it.

<!-- task-graph -->
```mermaid
graph TD
  zx_use["zx-use Use y"]
  spec_y[["spec y"]]
  spec_y --> zx_use
```
<!-- /task-graph -->

## Tasks

- [ ] `zx-use` Use y
  - Depends on spec: `y`
  - It works.
