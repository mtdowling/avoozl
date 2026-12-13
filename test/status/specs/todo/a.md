# A

The first phase has landed, the second is held and the third waits.

<!-- task-graph -->
```mermaid
graph TD
  subgraph phase_p0["p0 Port the shapes"]
    p0_types["p0-types Generate the shape types"]
  end
  subgraph phase_p1["p1 Port the protocols"]
    p1_json["p1-json Add the JSON protocol"]
  end
  subgraph phase_p2["p2 Benchmark the client"]
    p2["p2 Benchmark the client"]
  end
  p0_types --> p1_json
  p1_json --> p2
```
<!-- /task-graph -->

## Tasks

- [x] `p0` Port the shapes (**PHASE**)
  - [x] `p0-types` Generate the shape types
    - The types compile.
- [ ] `p1` Port the protocols (**PHASE**)
  - [ ] `p1-json` Add the JSON protocol
    - The JSON tests pass.
- [ ] `p2` Benchmark the client (**PHASE**)
  - The benchmark report is in `docs/bench.md`.
