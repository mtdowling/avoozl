<!-- task-graph -->
```mermaid
graph TD
  m_1["m-1 One"]
  m_2["m-2 Two"]
  spec_b[["spec b"]]
  m_1 --> m_2
  spec_b --> m_1
```
<!-- /task-graph -->

## Tasks

- [ ] `m-1` One
  - Depends on spec: `b`
  - It works.
- [ ] `m-2` Two
  - It works.
