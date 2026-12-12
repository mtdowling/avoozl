# Phases

The first phase has landed, the second is open and the third is one
leaf.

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
