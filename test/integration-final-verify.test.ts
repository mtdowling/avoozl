import { test } from "node:test";
import assert from "node:assert/strict";
import { integrate } from "../src/integration.ts";
import { policy, type Destination } from "../src/policy.ts";
import type { PullFact } from "../src/github.ts";
import type { Journal } from "../src/state.ts";
import { Forge, now, pull, slug } from "./epic-fixtures.ts";

/** One task landed on `develop`, whose final PR into `main` is `final`. */
function final(over: Record<string, unknown> = {}, task = {}) {
  const p = policy({
    specsPath: "specs",
    specsBranch: "trunk",
    runner: "driver",
    repositories: {
      sdk: {
        repository: slug,
        base: "develop",
        checks: ["test"],
        method: "squash",
        landing: "auto",
        ...task,
      },
    },
    integrations: { sdk: { base: "main", checks: ["ci"], ...over } },
  });
  const hub = new Forge();
  hub.branches.set("develop", "frozen");
  hub.branches.set("main", "main-1");
  const proof = {
    task: "design",
    head: "task-head",
    repository: slug,
    commit: "task-merge",
    url: `https://github.com/${slug}/pull/12`,
    at: now,
  };
  const state: Journal = {
    version: 1,
    epic: "mapping",
    tracking: slug,
    specIssues: {},
    tasks: {
      design: {
        finished: proof,
        attempt: {
          assignment: {
            task: "design",
            start: "claim-start",
            destination: p.repositories.sdk,
          } as never,
          session: "one",
          host: "local",
        },
      },
    },
  };
  const facts = pull("integrate", {
    number: 30,
    url: `https://github.com/${slug}/pull/30`,
    branch: "develop",
    head: "frozen",
  });
  hub.pulls.set("develop", facts);
  const merged: string[] = [];
  hub.merge = (d: Destination, q: PullFact) => {
    merged.push(`${d.method} ${q.head}`);
  };
  const run = () =>
    integrate(hub, p, state, new Map([["design", proof]]), true, () => {})[0];
  return { hub, state, facts, merged, run };
}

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
