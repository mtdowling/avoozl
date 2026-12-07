import { test } from "node:test";
import assert from "node:assert/strict";
import { Evaluation, type Pull } from "../src/gate.ts";
import type { Report } from "../src/pass.ts";
import { policy } from "../src/policy.ts";
import { GitHubHttpError } from "../src/github.ts";
import { final } from "./integration-fixtures.ts";
import { GateForge, other } from "./gate-fixtures.ts";
import { now, slug } from "./epic-fixtures.ts";

const rule = (merge_method = "SQUASH") => ({
  merge_method,
  grouping_strategy: "ALLGREEN",
});

/** A final PR into a queue base `main`, ready but behind its base. */
function queued(over: Record<string, unknown> = {}, method = "SQUASH") {
  const t = final(over);
  t.hub.queues.set("main", rule(method));
  t.facts.incorporated = false;
  const updates: number[] = [];
  t.hub.updateBranch = (_r, n) => void updates.push(n);
  const adds = () =>
    t.hub.mergeAsync.filter((m) => m.method === "PUT").map((m) => m.input);
  return { ...t, updates, adds };
}

test("a behind final PR into a queue base gets one queue add from its frozen head", () => {
  const t = queued();
  let row = t.run();
  assert.deepEqual([row.state, row.wait], ["ready", "landing"]);
  assert.deepEqual(t.adds(), [{ merge_action: "merge_queue", sha: "frozen" }]);
  assert.deepEqual(t.state.finalQueue?.sdk, {
    head: "frozen",
    at: t.state.finalQueue?.sdk.at,
    number: 30,
    state: "pending",
    uuid: "uuid-1",
  });
  t.hub.asyncResults.set("uuid-1", { status: "enqueued", details: {} });
  row = t.run();
  assert.equal(row.wait, "landing");
  assert.equal(t.adds().length, 1);
  t.facts.queue = { position: 2, state: "QUEUED" };
  row = t.run();
  assert.deepEqual(
    [row.wait, row.next],
    [
      "merge-queue",
      `https://github.com/${slug}/pull/30 is at position 2 of the main merge queue (QUEUED).`,
    ],
  );
  assert.deepEqual([t.merged, t.updates, t.adds().length], [[], [], 1]);
});

test("where the rules cover the queue base, the final PR's add is auto-merge pinned to its head", () => {
  let t = queued();
  t.hub.gate = true;
  let row = t.run();
  assert.deepEqual(
    [row.wait, t.hub.autoMerges],
    ["landing", ["arm PR_integrate frozen"]],
  );
  assert.deepEqual([t.adds(), t.state.finalQueue?.sdk.state], [[], "armed"]);
  row = t.run();
  assert.equal(row.wait, "landing");
  assert.match(row.next, /once avoozl\/gate is green/);
  assert.equal(t.hub.autoMerges.length, 1);
  t.facts.autoMerge = false;
  row = t.run();
  assert.deepEqual(
    [row.wait, row.next],
    [
      "human-merge",
      `Add https://github.com/${slug}/pull/30 to the main merge queue with Merge when ready; auto-merge was turned off on frozen.`,
    ],
  );
  assert.deepEqual([t.hub.autoMerges.length, t.adds()], [1, []]);
  // A repository that allows no auto-merge gets the queue request instead.
  t = queued();
  t.hub.gate = true;
  t.hub.armMerge = () => {
    throw new GitHubHttpError(
      422,
      "Auto merge is not allowed for this repository",
    );
  };
  row = t.run();
  assert.deepEqual(
    [row.wait, t.adds()],
    ["landing", [{ merge_action: "merge_queue", sha: "frozen" }]],
  );
  assert.equal(t.state.finalQueue?.sdk.state, "pending");
  // Any other refusal asks a person, with GitHub's message.
  t = queued();
  t.hub.gate = true;
  t.hub.armMerge = () => {
    throw new GitHubHttpError(422, "Pull request is in draft state");
  };
  row = t.run();
  assert.deepEqual([row.wait, t.adds()], ["human-merge", []]);
  assert.match(
    row.next,
    /refused auto-merge on .*: Pull request is in draft state/,
  );
});

test("a failed queue request asks a person to add the final PR", () => {
  const t = queued();
  t.hub.asyncAnswer = { status: "failed", details: { message: "Not ready" } };
  t.run();
  const row = t.run();
  assert.deepEqual(
    [row.wait, row.next],
    [
      "human-merge",
      `GitHub didn't add https://github.com/${slug}/pull/30 to the main merge queue: Not ready. Add it with Merge when ready.`,
    ],
  );
  assert.equal(t.adds().length, 1);
});

test("a method that differs from the rule, or a rebase queue under a merge commit, gives policy and no add", () => {
  let t = queued({ method: "merge" });
  let row = t.run();
  assert.equal(row.wait, "policy");
  assert.match(
    row.next,
    /merge_method SQUASH, and the destination's method is merge/,
  );
  assert.deepEqual(t.adds(), []);
  t = queued({ method: "rebase" }, "REBASE");
  t.hub.compares.set("main...frozen", {
    total_commits: 2,
    commits: [{ parents: [{}] }, { parents: [{}, {}] }],
  });
  row = t.run();
  assert.equal(row.wait, "policy");
  assert.match(
    row.next,
    /merge_method REBASE, and final PR head frozen holds a merge commit/,
  );
  assert.deepEqual(t.adds(), []);
  t.hub.compares.set("main...frozen", {
    total_commits: 1,
    commits: [{ parents: [{}] }],
  });
  assert.equal(t.run().wait, "landing");
  assert.equal(t.adds().length, 1);
});

test("landing human adds no final PR to the queue", () => {
  const t = queued({ landing: "human" });
  const row = t.run();
  assert.deepEqual(
    [row.wait, row.next],
    [
      "human-merge",
      `Add https://github.com/${slug}/pull/30 to the main merge queue with Merge when ready.`,
    ],
  );
  assert.deepEqual(t.adds(), []);
});

test("a queue merge of the recorded head verifies with both commits, and on landing human the enqueuer merged", () => {
  const merge = (t: ReturnType<typeof queued>) => {
    Object.assign(t.facts, {
      open: false,
      merged: now,
      commit: "queued-merge",
      contained: true,
      merger: { login: "github-merge-queue[bot]", type: "Bot" },
    });
    t.hub.pushed.set("queued-merge", { failed: [], missing: [] });
  };
  let t = queued();
  t.run();
  merge(t);
  let row = t.run();
  assert.equal(row.state, "merged");
  assert.deepEqual(
    [row.artifact?.commit, row.artifact?.queued],
    ["queued-merge", "queued-merge"],
  );
  // With no landing decision recorded for it, the merge doesn't verify.
  t = queued();
  merge(t);
  row = t.run();
  assert.deepEqual(
    [row.wait, row.next],
    [
      "conflict",
      "The queue merged head frozen with no landing decision recorded for it.",
    ],
  );
  t = queued({ landing: "human" });
  t.hub.enqueuer = () => ({ login: "carol", type: "User" });
  merge(t);
  // A check the queued commit missed makes it the person's acceptance.
  t.hub.pushed.set("queued-merge", { failed: [], missing: ["ci"] });
  row = t.run();
  assert.equal(row.state, "merged");
  assert.deepEqual(
    [row.artifact?.acceptedBy, row.artifact?.unmet, row.artifact?.queued],
    ["carol", ["ci"], "queued-merge"],
  );
});

test("the gate passes a final PR and its queued commit only while its integration row lands", () => {
  const p = policy({
    specsPath: "specs",
    specsBranch: "trunk",
    runner: "driver",
    repositories: {
      sdk: { repository: slug, base: "develop", checks: ["test"] },
    },
    integrations: { sdk: { base: "main", checks: ["ci"] } },
  });
  const hub = new GateForge(),
    pr: Pull = other(30, "frozen", "develop");
  hub.others = [pr, other(31, "x", "topic")];
  hub.queue.set("main", [
    { number: 30, head: "frozen", commit: "q1", state: "QUEUED" },
  ]);
  const integration = {
    repository: slug,
    from: "develop",
    to: "main",
    head: "frozen",
    state: "ready" as const,
    wait: "merge-queue",
    owner: "driver",
    next: "In the queue.",
    url: pr.html_url,
  };
  let loads = 0;
  const evaluate = () =>
    new Evaluation({
      hub,
      repo: slug,
      policy: p,
      epics: (wanted) => {
        loads += wanted("mapping", ["mapping"]) ? 1 : 0;
        return [
          {
            report: {
              integrations: [integration],
              rows: [],
            } as unknown as Report,
            state: {} as never,
          },
        ];
      },
    });
  assert.equal(evaluate().verdict(31), null);
  let v = evaluate().verdict(30)!;
  assert.deepEqual([v.state, v.pass], ["success", "merge-queue"]);
  assert.equal(loads, 1);
  hub.posts = [];
  evaluate().runAll();
  assert.ok(hub.posts.some((s) => s.startsWith("q1 success")));
  integration.wait = "checks";
  hub.posts = [];
  evaluate().runAll();
  assert.ok(hub.posts.some((s) => s.startsWith("q1 failure")));
  integration.wait = "merge-queue";
  integration.head = "older";
  v = evaluate().verdict(30)!;
  assert.deepEqual(
    [v.state, v.reason],
    ["failure", "The final PR head isn't older."],
  );
});
