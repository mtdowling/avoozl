# G

A gate: waits on specs c and d.

<!-- task-graph -->
```mermaid
graph TD
  g_check["g-check Check c and d"]
  spec_c[["spec c"]]
  spec_d[["spec d"]]
  spec_c --> g_check
  spec_d --> g_check
```
<!-- /task-graph -->

## Tasks

- [ ] `g-check` Check c and d
  - Depends on spec: `c`
  - Depends on spec: `d`
  - Both landed.
