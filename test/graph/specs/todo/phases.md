# Phases

The first phase has landed, the second is open and the third is one
leaf.

<!-- task-graph -->
```mermaid
graph TD
  subgraph phase_p0["p0 Port the shapes"]
    p0_types["p0-types Generate the shape types"]
  end
  subgraph phase_p1["p1 Port the protocols"]
    p1_json["p1-json Add the JSON protocol"]
    p1_xml["p1-xml Add the XML protocol"]
    p1_check_run["p1-check-run Run the protocol tests"]
  end
  subgraph phase_p2["p2 Benchmark the client"]
    p2["p2 Benchmark the client"]
  end
  p0_types --> p1_json
  p0_types --> p1_xml
  p0_types --> p1_check_run
  p1_json --> p2
  p1_xml --> p2
  p1_check_run --> p2
```
<!-- /task-graph -->

## Tasks

- [x] `p0` Port the shapes (**PHASE**)
  - [x] `p0-types` Generate the shape types
    - The types compile.
- [ ] `p1` Port the protocols (**PARALLEL**) (**PHASE**)
  - [x] `p1-json` Add the JSON protocol
    - The JSON tests pass.
  - [ ] `p1-xml` Add the XML protocol
    - The XML tests pass.
  - [ ] `p1-check` Check both protocols
    - [ ] `p1-check-run` Run the protocol tests
      - Both suites pass.
- [ ] `p2` Benchmark the client (**PHASE**)
  - The benchmark report is in `docs/bench.md`.
