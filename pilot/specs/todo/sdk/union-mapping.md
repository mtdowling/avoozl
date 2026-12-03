---
repo: sdk
category: SDK
---

# Union mapping

The SDK generator accepts a Smithy union and preserves new server variants
when an older client reads a response.
Use JavaScript and Node's built-in test runner for this pilot.

## Tasks

- [ ] `mapping-design` Define the mapping
  - `docs/union-mapping.md` specifies how the generated type represents known and unknown variants.
- [ ] `mapping-work` Implement and exercise the mapping (**PARALLEL**)
  - [ ] `mapping-generator` Implement the approved mapping
    - The generator emits the union representation in the merged design.
  - [ ] `mapping-fixtures` Add compatibility fixtures
    - The fixtures cover one recognized variant and one unknown variant.
- [ ] `mapping-accept` Accept the integrated result
  - `node --test test/union-mapping.test.mjs` exercises the generator against both fixtures on the integrated head.
- [ ] `mapping-release` Authorize publication (**MANUAL**)
  - The release owner reviews the verified integration and records sign-off.
