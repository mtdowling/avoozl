import { test } from "node:test";
import assert from "node:assert/strict";
import { GitHub, GitHubHttpError, type PullFact } from "../src/github.ts";
import { runPass } from "../src/pass.ts";
import { policy } from "../src/policy.ts";
import { landedShape, storable, taskShape } from "../src/stored.ts";
import { branch, now, pull, settings, setup, slug } from "./epic-fixtures.ts";

// MQ6: main lands by squash through a queue that meets MQ1.3.
const allGreen = { merge_method: "SQUASH", grouping_strategy: "ALLGREEN" };
const inQueue = { position: 1, state: "AWAITING_CHECKS" };
const url = `https://github.com/${slug}/pull/11`;

// design's PR #11 into a queue base, in the queue unless `over` says
// otherwise. `gate` says whether the rules require the App's avoozl/gate,
// and `remote` hands the claim to a remote worker whose calls go in `log`
// beside each dequeue.
function queued(
  over: Partial<PullFact> = {},
  { gate = false, remote = false, sdk = {} as Record<string, unknown> } = {},
) {
  const { c, hub } = setup();
  const log: string[] = [];
  if (remote) {
    delete c.session;
    c.worker = {
      call(operation, _a, run) {
        log.push(operation);
        return { state: "accepted", id: run ?? "run-1" };
      },
    };
  }
  c.policy = policy({
    ...settings,
    repositories: {
      sdk: {
        ...settings.repositories.sdk,
        method: "squash",
        earlyStart: false,
        ...sdk,
      },
    },
    tasks: {},
    progress: "pull",
  });
  hub.gate = gate;
  hub.strictBase = () => false;
  hub.queues.set("main", allGreen);
  const dequeue = hub.dequeue.bind(hub);
  hub.dequeue = (id) => {
    log.push(`dequeue ${id}`);
    dequeue(id);
  };
  runPass(c, true);
  const pr = pull("design", { queue: { ...inQueue }, ...over });
  hub.pulls.set(branch("design"), pr);
  const design = () => c.ledger.read().state.tasks.design;
  return { c, hub, pr, log, design };
}
const row = (r: ReturnType<typeof runPass>) =>
  r.rows.find((x) => x.task === "design")!;
const steer = (hub: ReturnType<typeof queued>["hub"]) =>
  hub.command(11, "/avoozl steer design\nKeep one decoder.", "alice");

test("MQ6.1, MQ6.3: a stop, a paused spec and a steering round each give one dequeue, and a second pass gives none", () => {
  const holds: [string, (q: ReturnType<typeof queued>) => void, string][] = [
    [
      "stop",
      (q) => q.hub.command(11, "/avoozl stop design", "alice"),
      "paused",
    ],
    [
      "pause",
      (q) => void (q.hub.tickets[0].labels = [{ name: "spec:paused" }]),
      "paused",
    ],
    ["steer", (q) => steer(q.hub), "repair"],
  ];
  for (const [name, apply, kind] of holds) {
    const q = queued();
    assert.equal(row(runPass(q.c, true)).phase.kind, "merge-queue", name);
    assert.deepEqual(q.hub.dequeues, [], name);
    apply(q);
    const held = runPass(q.c, true);
    assert.equal(row(held).phase.kind, kind, name);
    assert.deepEqual(q.hub.dequeues, ["PR_design"], name);
    assert.ok(
      held.actions.includes(`Took ${url} out of the main merge queue`),
      name,
    );
    assert.equal(q.design().attempt?.queue?.head, "head-design", name);
    assert.ok(q.design().attempt?.queue?.dequeued, name);
    // MQ6.3: GitHub no longer lists it, and the head was dequeued once.
    q.pr.queue = { ...inQueue };
    runPass(q.c, true);
    assert.deepEqual(q.hub.dequeues, ["PR_design"], name);
  }
});

test("MQ6.1: a local steering round's dequeue comes in the pass that hands out the round", () => {
  const { c, hub } = queued();
  runPass(c, true);
  steer(hub);
  const r = runPass(c, true);
  assert.equal(row(r).phase.kind, "repair");
  assert.equal(r.assignments.length, 1);
  assert.deepEqual(hub.dequeues, ["PR_design"]);
});

test("MQ5.2, MQ6.1: a remote steering or repair round is sent only after its dequeue", () => {
  const steered = queued({}, { remote: true });
  runPass(steered.c, true);
  steered.log.length = 0;
  steer(steered.hub);
  assert.equal(row(runPass(steered.c, true)).phase.kind, "repair");
  assert.deepEqual(steered.log, ["dequeue PR_design", "repair"]);

  const fixed = queued({}, { remote: true });
  runPass(fixed.c, true);
  fixed.log.length = 0;
  Object.assign(fixed.pr, {
    changes: true,
    sources: [
      { kind: "review", name: "alice", head: "head-design", url: `${url}#r1` },
    ],
  });
  assert.equal(row(runPass(fixed.c, true)).phase.kind, "repair");
  assert.deepEqual(fixed.log, ["dequeue PR_design", "repair"]);
});

test("MQ6.1: a review-cap hold gives one dequeue", () => {
  const { c, hub, pr } = queued(
    {
      queue: null,
      changes: true,
      sources: [{ kind: "review", name: "alice", head: "a", url: `${url}#r1` }],
      head: "a",
    },
    { sdk: { reviewRounds: 1 } },
  );
  assert.equal(row(runPass(c, true)).phase.kind, "repair");
  Object.assign(pr, {
    head: "b",
    changes: false,
    sources: [],
    queue: { ...inQueue },
  });
  assert.equal(row(runPass(c, true)).phase.kind, "merge-queue");
  Object.assign(pr, {
    changes: true,
    sources: [{ kind: "review", name: "alice", head: "b", url: `${url}#r2` }],
  });
  for (let i = 0; i < 2; i++)
    assert.equal(row(runPass(c, true)).phase.kind, "review-cap");
  assert.deepEqual(hub.dequeues, ["PR_design"]);
});

test("MQ6.2: a stopped PR waiting to enter the queue gets auto-merge turned off and no dequeue", () => {
  const { c, hub } = queued(
    { queue: null, missing: ["test"], pending: ["test"] },
    { gate: true },
  );
  assert.equal(row(runPass(c, true)).phase.kind, "checks");
  assert.deepEqual(hub.autoMerges, ["arm PR_design head-design"]);
  hub.command(11, "/avoozl stop design", "alice");
  assert.equal(row(runPass(c, true)).phase.kind, "paused");
  assert.deepEqual(hub.autoMerges, [
    "arm PR_design head-design",
    "disarm PR_design",
  ]);
  assert.deepEqual(hub.dequeues, []);
});

test("MQ6.3: a PR that merged or closed, or a pass that doesn't control the attempt or doesn't write, makes no dequeue", () => {
  for (const end of [
    { open: false },
    { open: false, merged: "2026-01-01T00:00:00Z" },
  ]) {
    const { c, hub, pr } = queued();
    runPass(c, true);
    hub.command(11, "/avoozl stop design", "alice");
    Object.assign(pr, end);
    runPass(c, true);
    assert.deepEqual(hub.dequeues, [], JSON.stringify(end));
  }
  const other = queued();
  runPass(other.c, true);
  other.hub.command(11, "/avoozl stop design", "alice");
  runPass({ ...other.c, session: "two" }, true);
  assert.deepEqual(other.hub.dequeues, []);
  const reader = queued();
  runPass(reader.c, true);
  reader.hub.tickets[0].labels = [{ name: "spec:paused" }];
  runPass(reader.c, false);
  assert.deepEqual(reader.hub.dequeues, []);
  // A PR read with no node ID gives the mutation nothing to name.
  const bare = queued({ id: undefined });
  runPass(bare.c, true);
  bare.hub.command(11, "/avoozl stop design", "alice");
  runPass(bare.c, true);
  assert.deepEqual(bare.hub.dequeues, []);
});

test("MQ6.4: a pass that doesn't write records no queue entry and reads no removal", () => {
  const { c, hub, pr, design } = queued();
  runPass(c, false);
  assert.equal(design().attempt?.queue, undefined);
  runPass(c, true);
  pr.queue = null;
  hub.removals.set(11, { reason: "MERGE_CONFLICT", at: now });
  runPass(c, false);
  assert.deepEqual(hub.removalReads, []);
  assert.equal(design().attempt?.queue?.removed, undefined);
});

test("MQ6.3: a head a person adds again after its dequeue isn't dequeued a second time", () => {
  const { c, hub, pr } = queued();
  runPass(c, true);
  hub.tickets[0].labels = [{ name: "spec:paused" }];
  runPass(c, true);
  hub.tickets[0].labels = [];
  pr.queue = { ...inQueue };
  assert.equal(row(runPass(c, true)).phase.kind, "merge-queue");
  hub.tickets[0].labels = [{ name: "spec:paused" }];
  runPass(c, true);
  assert.deepEqual(hub.dequeues, ["PR_design"]);
});

test("MQ6.4: a removal holds only while the base has a queue, and GitHub's reason is kept as plain text", () => {
  const { c, hub, pr } = queued();
  runPass(c, true);
  pr.queue = null;
  hub.removals.set(11, { reason: "MERGE\nCONFLICT", at: now });
  assert.match(row(runPass(c, true)).phase.next, /: MERGE CONFLICT\./);
  hub.queues.delete("main");
  hub.strictBase = () => true;
  assert.notEqual(row(runPass(c, true)).phase.kind, "human-merge");
});

test("MQ6.1: the base's queue entries say a PR is queued when its own read doesn't", () => {
  const { c, hub } = queued({ queue: undefined });
  hub.queueEntries = () => new Map([[11, { ...inQueue }]]);
  assert.equal(row(runPass(c, true)).phase.kind, "merge-queue");
  hub.command(11, "/avoozl stop design", "alice");
  runPass(c, true);
  assert.deepEqual(hub.dequeues, ["PR_design"]);
});

test("MQ6.3: a dequeue GitHub refuses is made once per head", () => {
  const { c, hub } = queued();
  runPass(c, true);
  let calls = 0;
  hub.dequeue = () => {
    calls++;
    throw new GitHubHttpError(422, "Pull request is not in the queue");
  };
  hub.command(11, "/avoozl stop design", "alice");
  const r = runPass(c, true);
  assert.ok(
    r.actions.some((a) =>
      a.startsWith(`GitHub refused to take ${url} out of the main merge queue`),
    ),
  );
  runPass(c, true);
  assert.equal(calls, 1);
});

test("MQ6.4: a PR GitHub removed shows the reason, read once, and isn't added again for the same head and base head", () => {
  for (const gate of [true, false]) {
    const { c, hub, pr, design } = queued({}, { gate });
    assert.equal(row(runPass(c, true)).phase.kind, "merge-queue");
    pr.queue = null;
    pr.autoMerge = false;
    hub.removals.set(11, { reason: "MERGE_CONFLICT", at: now });
    for (let i = 0; i < 2; i++) {
      const r = row(runPass(c, true));
      assert.equal(r.phase.kind, "human-merge", `gate ${gate}`);
      assert.match(
        r.phase.next,
        /GitHub removed .* at head-design from the main merge queue: MERGE_CONFLICT\. Add it with Merge when ready, or push a new head\./,
      );
    }
    assert.deepEqual(hub.removalReads, [11]);
    assert.equal(design().attempt?.queue?.removed?.reason, "MERGE_CONFLICT");
    assert.deepEqual(hub.mergeAsync, []);
    assert.deepEqual(hub.autoMerges, []);
    assert.deepEqual(hub.dequeues, []);
  }
});

test("MQ6.4: a PR merge-async added and GitHub removed before a pass saw it queued isn't added again", () => {
  const { c, hub, pr } = queued({ queue: null });
  hub.asyncAnswer = { status: "enqueued", details: {} };
  assert.equal(row(runPass(c, true)).phase.kind, "landing");
  // A removal older than the request is an earlier entry's.
  hub.removals.set(11, { reason: "MANUAL", at: "2025-12-31T00:00:00Z" });
  assert.match(row(runPass(c, true)).phase.next, /GitHub added/);
  hub.removalReads.length = 0;
  hub.removals.set(11, { reason: "FAILED_CHECKS", at: now });
  for (let i = 0; i < 2; i++)
    assert.match(row(runPass(c, true)).phase.next, /: FAILED_CHECKS\./);
  assert.equal(hub.mergeAsync.filter((m) => m.method === "PUT").length, 1);
  assert.deepEqual(hub.removalReads, [11]);
  // A new head enters again.
  pr.head = "head-design-2";
  assert.equal(row(runPass(c, true)).phase.kind, "landing");
  assert.equal(hub.mergeAsync.filter((m) => m.method === "PUT").length, 2);
});

test("MQ6.1, MQ6.4, MQ8.1: the GitHub layer dequeues and reads the newest removal with one GraphQL call each", () => {
  const sent: { endpoint: string; method?: string; input: unknown }[] = [];
  const hub = (nodes: unknown[]) => {
    const h = new GitHub();
    h.api = <T>(endpoint: string, method?: string, input?: unknown) => {
      sent.push({ endpoint, method, input });
      return {
        data: { repository: { pullRequest: { timelineItems: { nodes } } } },
      } as T;
    };
    return h;
  };
  hub([]).dequeue("PR_34");
  const off = sent[0].input as { query: string; variables: unknown };
  assert.equal(sent[0].endpoint, "graphql");
  assert.match(off.query, /dequeuePullRequest\(input: \{ id: \$id \}\)/);
  assert.deepEqual(off.variables, { id: "PR_34" });
  assert.deepEqual(
    hub([{ reason: "MERGE_CONFLICT", createdAt: now }]).queueRemoval(slug, 41),
    { reason: "MERGE_CONFLICT", at: now },
  );
  const read = sent[1].input as { query: string; variables: unknown };
  assert.match(
    read.query,
    /timelineItems\(last: 1, itemTypes: \[REMOVED_FROM_MERGE_QUEUE_EVENT\]\)/,
  );
  assert.match(read.query, /RemovedFromMergeQueueEvent \{ createdAt reason \}/);
  assert.deepEqual(read.variables, { owner: "test", name: "sdk", number: 41 });
  assert.equal(hub([]).queueRemoval(slug, 41), null);
  // An event with no time can't be told from an earlier entry's.
  assert.equal(hub([{ reason: "MANUAL" }]).queueRemoval(slug, 41), null);
  assert.equal(sent.length, 4);
});

test("MQ6.3, MQ6.4: a head a pass dequeued waits for a person or a new head, with no removal read", () => {
  const { c, hub, pr } = queued();
  runPass(c, true);
  hub.tickets[0].labels = [{ name: "spec:paused" }];
  runPass(c, true);
  assert.deepEqual(hub.dequeues, ["PR_design"]);
  hub.tickets[0].labels = [];
  const r = row(runPass(c, true));
  assert.equal(r.phase.kind, "human-merge");
  assert.match(
    r.phase.next,
    /Avoozl took .* at head-design out of the main merge queue\. Add it with Merge when ready/,
  );
  assert.deepEqual(hub.removalReads, []);
  assert.equal(hub.mergeAsync.length, 0);
  pr.head = "head-design-2";
  assert.equal(row(runPass(c, true)).phase.kind, "landing");
});

test("MQ6.1: a paused spec dequeues a PR GitHub added after the last pass read it, through merge-async or auto-merge", () => {
  for (const gate of [false, true]) {
    const { c, hub, pr } = queued({ queue: null }, { gate });
    hub.asyncAnswer = { status: "enqueued", details: {} };
    assert.equal(row(runPass(c, true)).phase.kind, "landing", `gate ${gate}`);
    // GitHub adds it in the background, and the next pass is paused.
    pr.queue = { ...inQueue };
    hub.tickets[0].labels = [{ name: "spec:paused" }];
    assert.equal(row(runPass(c, true)).phase.kind, "paused");
    assert.deepEqual(hub.dequeues, ["PR_design"], `gate ${gate}`);
    runPass(c, true);
    assert.deepEqual(hub.dequeues, ["PR_design"], `gate ${gate}`);
  }
  // The stop case reads its PR, and dequeues the same way.
  const { c, hub, pr } = queued({ queue: null });
  hub.asyncAnswer = { status: "enqueued", details: {} };
  runPass(c, true);
  pr.queue = { ...inQueue };
  hub.command(11, "/avoozl stop design", "alice");
  runPass(c, true);
  assert.deepEqual(hub.dequeues, ["PR_design"]);
});

test("MQ6.1: a paused pass takes out the head of the attempt's newest queue record", () => {
  const { c, hub, pr } = queued();
  runPass(c, true);
  hub.tickets[0].labels = [{ name: "spec:paused" }];
  runPass(c, true);
  hub.tickets[0].labels = [];
  // A new head enters through merge-async after the first dequeue.
  Object.assign(pr, { head: "head-design-2", queue: null });
  hub.asyncAnswer = { status: "enqueued", details: {} };
  const later = { ...c, now: "2026-01-01T13:00:00.000Z" };
  assert.equal(row(runPass(later, true)).phase.kind, "landing");
  pr.queue = { ...inQueue };
  hub.tickets[0].labels = [{ name: "spec:paused" }];
  runPass(later, true);
  assert.deepEqual(hub.dequeues, ["PR_design", "PR_design"]);
});

test("MQ6: a landed task's state drops its queue records, and a running one keeps them", () => {
  const queue = {
      head: "h",
      at: now,
      number: 11,
      url,
      id: "PR_design",
      dequeued: now,
      removed: { reason: "MANUAL", at: now },
    },
    enqueue = {
      head: "h",
      at: now,
      number: 11,
      url,
      id: "PR_design",
      state: "enqueued",
    },
    armed = { head: "h", id: "PR_design", at: now, number: 11, url },
    task = { attempt: { queue, enqueue, armed } };
  const running = storable(task, taskShape, slug)
    .attempt as typeof task.attempt;
  assert.deepEqual(running, { queue, enqueue, armed });
  const landed = storable(task, landedShape, slug).attempt as Record<
    string,
    unknown
  >;
  for (const k of ["queue", "enqueue", "armed"])
    assert.equal(landed?.[k], undefined, k);
});
