import { test } from "node:test";
import assert from "node:assert/strict";
import type { Destination } from "../src/policy.ts";
import { StoredField, epicShape, storable } from "../src/stored.ts";

// Required<> fails typecheck when Destination gains a field this fixture
// lacks, so every destination field must round-trip below.
const destination: Required<Destination> = {
  repository: "o/r",
  base: "main",
  checks: ["test (ubuntu-latest)", "ci/status"],
  lenses: ["docs"],
  reviewers: ["alice"],
  reviews: 1,
  reviewRoles: { lead: ["alice"] },
  landing: "auto",
  method: "squash",
  shareTaskText: true,
  publishedHeads: ["o/src"],
  publication: "human",
  branch: "avoozl/{spec}/{task}",
  reviewRounds: 5,
  queueJump: "off",
  queueJumpUnblocks: 4,
  queueCap: 2,
  queueTrain: 2,
  tasksPerPull: 3,
  checkSources: {
    "test (ubuntu-latest)": { app: 15368 },
    "ci/status": { creator: "avoozl-gate[bot]" },
  },
};
const record = (d: unknown) => ({
  tasks: { t1: { attempt: { assignment: { destination: d } } } },
});

test("every destination field round-trips through a state comment", () => {
  const stored = storable(record(destination), epicShape, "o/r");
  assert.deepEqual(JSON.parse(JSON.stringify(stored)), record(destination));
});

test("a check source with an unknown key is refused", () => {
  const bad = { ...destination, checkSources: { x: { token: "secret" } } };
  assert.throws(
    () => storable(record(bad), epicShape, "o/r"),
    (e: unknown) =>
      e instanceof StoredField &&
      e.field ===
        "tasks.t1.attempt.assignment.destination.checkSources.x.token",
  );
});
