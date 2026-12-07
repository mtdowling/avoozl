import { test } from "node:test";
import assert from "node:assert/strict";
import { final } from "./integration-fixtures.ts";
import { now } from "./epic-fixtures.ts";

test("a person's merge of a behind final PR on landing human verifies and names the merger", () => {
  const t = final({ landing: "human" });
  Object.assign(t.facts, {
    open: false,
    merged: now,
    commit: "final-merge",
    contained: true,
    incorporated: false,
    merger: { login: "carol", type: "User" },
  });
  const row = t.run();
  assert.equal(row.state, "merged");
  assert.deepEqual(
    [row.artifact?.acceptedBy, row.artifact?.unmet, row.artifact?.commit],
    ["carol", ["base"], "final-merge"],
  );
  assert.equal(t.state.integrated?.sdk.acceptedBy, "carol");
});

test("a final PR missing a task's commit, or merged past the freeze, doesn't verify", () => {
  const t = final({ landing: "human" });
  Object.assign(t.facts, {
    open: false,
    merged: now,
    commit: "final-merge",
    contained: true,
    merger: { login: "carol", type: "User" },
  });
  t.hub.ahead.add("task-merge");
  let row = t.run();
  assert.deepEqual(
    [row.state, row.wait, row.next],
    [
      "waiting",
      "conflict",
      "Verify every required commit on the integration head.",
    ],
  );
  t.hub.ahead.clear();
  t.facts.head = "later";
  row = t.run();
  assert.deepEqual(
    [row.state, row.wait, row.next],
    [
      "waiting",
      "conflict",
      "The final PR merged head later, and the frozen head is frozen.",
    ],
  );
  assert.equal(t.state.integrated, undefined);
});

test("a merged final PR whose landed checks still run waits on checks", () => {
  const t = final();
  Object.assign(t.facts, {
    open: false,
    merged: now,
    commit: "final-merge",
    contained: true,
    incorporated: false,
  });
  const checks = t.hub.checks.bind(t.hub);
  t.hub.checks = (d, head, ...rest) => ({
    ...checks(d, head, ...rest),
    runs: [{ name: "ci", status: "in_progress" }] as never,
  });
  let row = t.run();
  assert.deepEqual([row.wait, row.owner], ["checks", "CI"]);
  assert.match(row.next, /Waiting for `ci` on the landed commit final-mer/);
  t.hub.pushed.set("final-merge", { failed: [], missing: [] });
  row = t.run();
  assert.equal(row.state, "merged");
});

test("an integration's method merges its final PR over the destination's", () => {
  for (const [method, want] of [
    [{ method: "merge" }, "merge frozen"],
    [{}, "squash frozen"],
  ] as const) {
    const t = final(method);
    assert.equal(t.run().wait, "landing");
    assert.deepEqual(t.merged, [want]);
  }
});
