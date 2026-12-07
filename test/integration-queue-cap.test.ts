import { test } from "node:test";
import assert from "node:assert/strict";
import { Evaluation, type Pull } from "../src/gate.ts";
import type { FinalLine } from "../src/integration.ts";
import { runPass, type Report } from "../src/pass.ts";
import { policy } from "../src/policy.ts";
import { finalFate, type Unit } from "../src/queue-cap.ts";
import { final, onPullCreate } from "./integration-fixtures.ts";
import { GateForge, other } from "./gate-fixtures.ts";
import { atMinute, now, pull, settings, setup, slug } from "./epic-fixtures.ts";

const unit = (number: number, over: Partial<Unit["rank"]> = {}): Unit => ({
  rank: {
    red: false,
    ciSpeed: false,
    waiting: 0,
    since: atMinute(0),
    number,
    ...over,
  },
  size: 1,
});

test("a final PR ranks after base-red PRs and PRs that unblock tasks, with no unblocks of its own", () => {
  const held = [
    unit(23, { since: atMinute(9) }),
    unit(22, { waiting: 2 }),
    unit(21, { red: true }),
  ];
  assert.equal(finalFate(held, 1, 1, 30, atMinute(5)).place, 3);
  // A base-red PR still goes first when the final PR waited longest.
  assert.equal(finalFate([unit(21, { red: true })], 1, 1, 30, now).place, 2);
  // With room and nothing held ahead, it enters.
  assert.equal(finalFate([], 1, 2, 30, now).place, 0);
  assert.equal(finalFate([unit(21, { red: true })], 2, 2, 30, now).place, 2);
});

const queueFull = { text: "Waiting for room.", line: {} as never };

/** A final PR into a queue base `main`, ready, with `line` deciding its place. */
function capped(over: Record<string, unknown> = {}, gate = false) {
  const t = final(over);
  t.hub.queues.set("main", {
    merge_method: "SQUASH",
    grouping_strategy: "ALLGREEN",
  });
  t.hub.gate = gate;
  const since: string[] = [];
  let full = true;
  const line: FinalLine = (_d, number, _url, at) => {
    since.push(`${number} ${at}`);
    return full ? queueFull : undefined;
  };
  const adds = () =>
    t.hub.mergeAsync.filter((m) => m.method === "PUT").map((m) => m.input);
  return {
    ...t,
    since,
    adds,
    run: (at = now) => t.run({ at, line }),
    free: () => void (full = false),
  };
}

test("a full queue holds the final PR out with queue-full and no add, keeping its place across passes", () => {
  const t = capped();
  let row = t.run(atMinute(1));
  assert.deepEqual(
    [row.state, row.wait, row.next],
    ["ready", "queue-full", "Waiting for room."],
  );
  assert.deepEqual(t.adds(), []);
  row = t.run(atMinute(2));
  assert.equal(row.wait, "queue-full");
  // MQ20.5: its place in line is the first pass's.
  assert.deepEqual(t.since, [`30 ${atMinute(1)}`, `30 ${atMinute(1)}`]);
  t.free();
  row = t.run(atMinute(3));
  assert.equal(row.wait, "landing");
  assert.deepEqual(t.adds(), [{ merge_action: "merge_queue", sha: "frozen" }]);
});

test("a held final PR on a covered base still gets auto-merge, and on landing human shows queue-full", () => {
  let t = capped({}, true);
  let row = t.run();
  assert.deepEqual(
    [row.wait, t.hub.autoMerges],
    ["queue-full", ["arm PR_integrate frozen"]],
  );
  row = t.run();
  assert.deepEqual([row.wait, t.hub.autoMerges.length], ["queue-full", 1]);
  t.free();
  assert.equal(t.run().wait, "landing");
  t = capped({ landing: "human" });
  row = t.run();
  assert.deepEqual(
    [row.wait, row.next, t.adds()],
    ["queue-full", "Waiting for room.", []],
  );
  t.free();
  assert.equal(t.run().wait, "human-merge");
});

test("a pass holds a final PR out of a full capped queue, then adds it once room frees", () => {
  const { c, hub } = setup();
  const dest = { ...settings.repositories.sdk, base: "develop" };
  c.policy = {
    ...settings,
    tasks: {},
    repositories: { sdk: dest },
    publicationTask: "release",
    integrations: {
      sdk: {
        ...settings.repositories.sdk,
        base: "release",
        method: "merge",
        queueCap: 1,
      },
    },
  };
  hub.branches.set("develop", "base");
  hub.branches.set("release", "base");
  hub.queues.set("release", {
    merge_method: "MERGE",
    grouping_strategy: "ALLGREEN",
  });
  hub.outsiders.set(41, { position: 1, state: "QUEUED" });
  onPullCreate(hub, (b) =>
    hub.pulls.set(
      b.head,
      pull("round", {
        number: 60,
        url: `https://github.com/${slug}/pull/60`,
        branch: b.head,
        head: hub.ref(slug, b.head)!,
      }),
    ),
  );
  let tip = "base",
    r: Report | undefined;
  const round = () => r?.integrations.find((i) => i.to === "release");
  for (let i = 0; i < 10 && round()?.wait !== "queue-full"; i++) {
    r = runPass(c, true);
    for (const a of r.assignments) {
      const sha = "merged-" + a.task;
      hub.commits.set(sha, {
        sha,
        tree: { sha: "tree" },
        parents: [{ sha: tip }],
        message: "",
      });
      hub.branches.set("develop", (tip = sha));
      hub.pulls.set(
        a.branch,
        pull(a.task, { merged: now, contained: true, commit: sha }),
      );
    }
  }
  const row = round()!;
  assert.equal(row.wait, "queue-full");
  assert.match(row.next, /1 of 1 entries, cap set to 1, 1st in line/);
  assert.deepEqual([row.line?.number, row.line?.rank.waiting], [60, 0]);
  assert.ok(r!.queueCaps?.some((l) => l.base === `${slug}:release`));
  const put = `repos/${slug}/pulls/60/merge-async`;
  assert.ok(!hub.mergeAsync.some((m) => m.endpoint === put));
  hub.outsiders.clear();
  r = runPass(c, true);
  assert.equal(round()?.wait, "landing");
  assert.ok(
    hub.mergeAsync.some((m) => m.endpoint === put && m.method === "PUT"),
  );
  // MQ18.2: its pending request counts as an entry, so a full queue
  // doesn't hold it again.
  hub.asyncResults.set("uuid-1", { status: "pending", details: {} });
  hub.outsiders.set(41, { position: 1, state: "QUEUED" });
  r = runPass(c, true);
  assert.equal(round()?.wait, "landing");
});

test("the gate ranks a final PR in its base's line and holds it while the queue is full", () => {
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
  hub.others = [pr];
  const key = `${slug}:main`.toLowerCase(),
    integration = {
      repository: slug,
      from: "develop",
      to: "main",
      head: "frozen",
      state: "ready" as const,
      wait: "landing",
      owner: "driver",
      next: "Merge it.",
      url: pr.html_url,
      line: {
        base: key,
        number: 30,
        stack: 30,
        size: 1,
        rank: unit(30).rank,
        over: false,
      },
    },
    load = {
      base: key,
      cap: 1,
      source: "cap set to 1",
      counted: [41],
      over: false,
    };
  const evaluate = () =>
    new Evaluation({
      hub,
      repo: slug,
      policy: p,
      epics: () => [
        {
          report: {
            integrations: [integration],
            rows: [],
            queueCaps: [load],
          } as unknown as Report,
          state: {} as never,
        },
      ],
    });
  let v = evaluate().verdict(30)!;
  assert.deepEqual([v.state, v.held], ["pending", true]);
  assert.match(
    v.reason,
    /^queue-full: Waiting for room in the main merge queue: 1 of 1 entries/,
  );
  load.counted = [];
  v = evaluate().verdict(30)!;
  assert.deepEqual([v.state, v.held], ["success", undefined]);
  // MQ20.4: a queued commit of a PR the cap holds still passes.
  integration.wait = "queue-full";
  hub.queue.set("main", [
    { number: 30, head: "frozen", commit: "q1", state: "QUEUED" },
  ]);
  hub.posts = [];
  evaluate().runAll();
  assert.ok(hub.posts.some((s) => s.startsWith("q1 success")));
});
