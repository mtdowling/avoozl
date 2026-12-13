# A

The first phase has landed, the next two are held and the last waits.

<!-- task-graph -->
```mermaid
graph TD
  subgraph phase_p0["p0 Port the shapes"]
    p0_types["p0-types Generate the shape types"]
  end
  subgraph phase_p1["p1 Port the protocols"]
    p1_json["p1-json Add the JSON protocol"]
  end
  subgraph phase_p2["p2 Port the errors"]
    p2["p2 Port the errors"]
  end
  subgraph phase_p3["p3 Benchmark the client"]
    p3["p3 Benchmark the client"]
  end
  p0_types --> p1_json
  p1_json --> p2
  p2 --> p3
```
<!-- /task-graph -->

## Tasks

- [x] `p0` Port the shapes (**PHASE**)
  - [x] `p0-types` Generate the shape types
    - The types compile.
- [ ] `p1` Port the protocols (**PHASE**)
  - [ ] `p1-json` Add the JSON protocol
    - The JSON tests pass.
- [ ] `p2` Port the errors (**PHASE**)
  - The error tests pass.
- [ ] `p3` Benchmark the client (**PHASE**)
  - The benchmark report is in `docs/bench.md`.
