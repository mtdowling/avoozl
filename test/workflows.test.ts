import { test } from "node:test";
import assert from "node:assert/strict";
import { reports, triggers } from "../src/workflows.ts";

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
    name: "Build v1.2 \${{ matrix.os }}" # a comment
  verdict:
    name: \${{ inputs.fast && 'quick' || 'full' }}
`;
  for (const check of [
    "test",
    "test (ubuntu-latest)",
    "Release / publish",
    "Build v1.2 linux",
    "quick",
    "full",
  ])
    assert.ok(reports(yaml, check), check);
  // The name's text is matched whole and literally.
  for (const check of [
    "tests",
    "Build v1.2",
    "Build v1x2 linux",
    "xBuild v1.2 linux",
    "verdict",
    "slow",
  ])
    assert.ok(!reports(yaml, check), check);
});

test("MQ1.4: triggers reads every form of on:", () => {
  const jobs = "jobs:\n  required-ci:\n    runs-on: x\n";
  const cases: [string, Record<string, string[]>][] = [
    ["on: merge_group\n", { merge_group: [] }],
    ["'on': merge_group # queue\n", { merge_group: [] }],
    ["on: [push, merge_group]\n", { push: [], merge_group: [] }],
    ['"on": [ push, "merge_group" ]\n', { push: [], merge_group: [] }],
    [
      "on: { push: { branches: [main] }, merge_group: { types: [checks_requested] } }\n",
      { push: [], merge_group: ["checks_requested"] },
    ],
    ["on:\n  - push\n  - merge_group\n", { push: [], merge_group: [] }],
    ["on:\n- push\n- merge_group\n", { push: [], merge_group: [] }],
    [
      "on:\n    pull_request:\n    merge_group:\n",
      { pull_request: [], merge_group: [] },
    ],
    [
      "on:\n    push:\n        branches: [main]\n    merge_group:\n        types:\n            - checks_requested\n",
      { push: [], merge_group: ["checks_requested"] },
    ],
    [
      "on:\n  merge_group:\n    types: checks_requested\n  pull_request: { types: [opened] }\n",
      { merge_group: ["checks_requested"], pull_request: ["opened"] },
    ],
    ["name: x\n", {}],
  ];
  for (const [on, want] of cases)
    assert.deepEqual(triggers(on + jobs), want, on);
});
