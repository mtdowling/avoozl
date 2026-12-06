import { test } from "node:test";
import assert from "node:assert/strict";
import { reports } from "../src/workflows.ts";

test("a job reports its name, its matrix and reusable checks, and an expression's strings", () => {
  const yaml = `on:
  push:
jobs:
  test:
    strategy:
      matrix:
        os: [ubuntu-latest]
  call:
    name: Release
    uses: ./.github/workflows/release.yml
  pick:
    name: "Build \${{ matrix.os }}" # a comment
  verdict:
    name: \${{ inputs.fast && 'quick' || 'full' }}
`;
  for (const check of [
    "test",
    "test (ubuntu-latest)",
    "Release / publish",
    "Build linux",
    "quick",
    "full",
  ])
    assert.ok(reports(yaml, check), check);
  for (const check of ["tests", "Build", "verdict", "slow"])
    assert.ok(!reports(yaml, check), check);
});
