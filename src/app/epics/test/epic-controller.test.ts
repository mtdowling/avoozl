// The per-epic controller (avoozl-delivery R6.7, R6.8): every unfinished epic
// ends each tick with one action, wait or decision, from the same evidence the
// tick acted on. Ticks here run on a real workspace with a fake roster.
import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import type { Edge, Task } from "../../../types.ts";
import {
  bind,
  deliveryWorkspace,
  leaf,
  workerDone,
} from "../../test/delivery-fixture.ts";
import { loopOn } from "../../test/fixtures.ts";
import { epicControl, readEpicNext } from "../epic-controller.ts";
import { nextView } from "../../workers/runner.ts";
import { readDeliveryPolicy } from "../../tick/tick.ts";
import type { Operations } from "../../api/operations.ts";
import type { Store } from "../../store/store.ts";

// The tick starts work only with the machine's loop on.
loopOn();

type Tick = { dispatch: { task?: string; role?: string }[] };
type Next = {
  epic: string;
  landed: number;
  total: number;
  next: { kind: string; text: string; owner?: string; recheckAt?: string };
};

// Two epics, "ea" and "eb", each with one approved plan "pa" and "pb".
function epics(
  t: TestContext,
  tasks: Task[],
  extra: Partial<Task>[] = [],
  edges: Edge[] = [],
) {
  const made = deliveryWorkspace(t, {
    tasks: tasks.map((task, i) => ({ ...task, ...extra[i] })),
    edges,
    config: {
      version: 1,
      lanes: { local: 4 },
      delivery: { retries: 1 },
    },
  });
  made.store.mutate("epics", (data) => {
    data.epics?.push(
      {
        id: "ea",
        title: "Epic A",
        planId: "ea-plan",
        listed: ["pa"],
        plans: ["pa"],
      },
      {
        id: "eb",
        title: "Epic B",
        planId: "eb-plan",
        listed: ["pb"],
        plans: ["pb"],
      },
    );
  });
  for (const id of ["pa", "pb"])
    made.store.put("plans", { id, spec: id, state: "approved" });
  return made;
}
const tick = (ops: Operations, sessions: unknown[] = []) =>
  ops.execute<Tick>("workspace.tick", { sessions });
const rows = (store: Store) =>
  Object.fromEntries(
    readEpicNext(store).rows.map((row) => [row.epic, row]),
  ) as Record<string, Next>;

test("an epic never ends a tick with none of an action, a wait or a decision", async (t) => {
  // Nearby inputs: a ready task, a running worker, a deferred task, a manual
  // task, a task blocked by another epic, and a finished epic (no line).
  const { store, ops } = epics(t, [
    leaf("a1", { planId: "pa" }),
    leaf("a2", { planId: "pa", status: "deferred" }),
    leaf("b1", { planId: "pb", status: "accepted" }),
  ]);
  const result = await tick(ops);
  const row = rows(store);
  assert.deepEqual(
    result.dispatch.map((d) => d.task),
    ["a1"],
  );
  assert.equal(row.ea.next.kind, "action");
  assert.match(row.ea.next.text, /Started the worker for Task a1/);
  assert.equal(row.eb, undefined, "a finished epic has no line");
  // The worker runs; the deferred task is a person's choice, named with its owner.
  await bind(ops, "a1", "slot-a1", "worker", 1);
  await tick(ops, [{ target: "slot-a1", status: "working" }]);
  const next = rows(store).ea.next;
  assert.equal(next.kind, "decision");
  assert.equal(next.owner, "the owner");
  assert.match(next.text, /Task a2 is deferred/);
  // The deferred task runs: only the wait is left.
  store.mutate("undefer", (data) => {
    data.tasks.find((task) => task.id === "a2")!.status = "planned";
  });
  await tick(ops, [{ target: "slot-a1", status: "working" }]);
  const started = rows(store).ea.next;
  assert.equal(started.kind, "action");
  assert.match(started.text, /Started the worker for Task a2/);
  assert.equal(rows(store).ea.landed, 0);
  assert.equal(rows(store).ea.total, 2);
});

test("epic A waits on review while epic B's ready task starts in the same tick", async (t) => {
  // A's first task is done and awaits review; B's task is ready. B's worker
  // starts in the same tick as A's reviewer, and A's next task starts on the
  // tick after the verdict.
  const { store, ops } = epics(
    t,
    [
      leaf("a1", { planId: "pa" }),
      leaf("a2", { planId: "pa" }),
      leaf("b1", { planId: "pb" }),
    ],
    [],
    [{ from: "a1", to: "a2", kind: "requires" }],
  );
  await workerDone(ops, "a1", "slot-a1");
  const first = await tick(ops, [{ target: "slot-a1", status: "idle" }]);
  assert.deepEqual(
    first.dispatch.map((d) => [d.task, d.role]),
    [
      ["b1", "worker"],
      ["a1", "review:review"],
    ],
    "B's worker starts in the same tick as A's reviewer",
  );
  assert.match(rows(store).ea.next.text, /Started the reviewer for Task a1/);
  assert.match(rows(store).eb.next.text, /Started the worker for Task b1/);
  // Both sessions open. A waits on the review; B on its worker.
  await bind(ops, "b1", "slot-b1", "worker", 1);
  await bind(ops, "a1", "slot-r1", "review:review", 1);
  const roster = [
    { target: "slot-a1", status: "idle" },
    { target: "slot-b1", status: "working" },
    { target: "slot-r1", status: "working" },
  ];
  await tick(ops, roster);
  const waiting = rows(store);
  assert.equal(waiting.ea.next.kind, "wait");
  assert.match(
    waiting.ea.next.text,
    /Waiting for the review verdict on Task a1/,
  );
  assert.ok(Date.parse(String(waiting.ea.next.recheckAt)) > Date.now() - 1000);
  assert.equal(waiting.eb.next.kind, "wait");
  assert.match(waiting.eb.next.text, /Waiting for the worker on Task b1/);
  // The verdict lands and the task is integrated: A starts its next task.
  store.mutate("verdict", (data) => {
    data.tasks.find((task) => task.id === "a1")!.status = "accepted";
  });
  const after = await tick(ops, roster);
  assert.deepEqual(
    after.dispatch.map((d) => d.task),
    ["a2"],
  );
  assert.match(rows(store).ea.next.text, /Started the worker for Task a2/);
});

// The integration branch of epic "ea": the head the last tick read.
function branchHead(store: Store, entry: Record<string, unknown>) {
  store.setMeta("integrationHeads", {
    entries: {
      "o/r@rewrite": {
        planId: "pa",
        sync: "weekly",
        head: "a".repeat(40),
        base: "main",
        behind: 0,
        checks: "green",
        tasksMerged: 3,
        tasksTotal: 4,
        readAt: Date.now(),
        acceptance: { head: "a".repeat(40), at: new Date().toISOString() },
        ...entry,
      },
    },
    landing: {},
  });
}
const facts = (
  store: Store,
  root: string,
  dispatched: Tick["dispatch"] = [],
) => ({
  view: nextView(store, {
    policy: readDeliveryPolicy(root),
    github: null,
  }),
  dispatched,
  startsHeld: null,
  outOfLoop: new Set<string>(),
  now: Date.parse("2026-12-02T00:00:00Z"),
});

test("three of four tasks landed on a green head: the controller names task 4 and starts it", async (t) => {
  const { store, root } = epics(t, [
    leaf("a1", { planId: "pa", status: "accepted" }),
    leaf("a2", { planId: "pa", status: "accepted" }),
    leaf("a3", { planId: "pa", status: "accepted" }),
    leaf("a4", { planId: "pa" }),
  ]);
  branchHead(store, {});
  const started = epicControl(
    store,
    facts(store, root, [{ task: "a4", role: "worker" }]),
  ).rows[0];
  assert.equal(started.landed, 3);
  assert.equal(started.total, 4);
  assert.equal(started.next.kind, "action");
  assert.match(String((started.next as { text: string }).text), /Task a4/);
  // No lane free: it names what task 4 waits for and when it looks again.
  const queued = epicControl(store, facts(store, root)).rows[0].next;
  assert.equal(queued.kind, "wait");
  assert.match(
    queued.text,
    /Task a4 is ready and waits for a free worker lane/,
  );
});

test("every task landed and the head accepted: one line and one notice say what is ready for the owner's merge", async (t) => {
  const { store, root } = epics(
    t,
    ["a1", "a2", "a3", "a4"].map((id) =>
      leaf(id, { planId: "pa", status: "accepted" }),
    ),
  );
  branchHead(store, { tasksMerged: 4 });
  const first = epicControl(store, facts(store, root));
  const line = first.rows[0].next;
  assert.equal(line.kind, "decision");
  assert.equal((line as { owner: string }).owner, "the owner");
  assert.match(
    line.text,
    /Ready for your merge: all 4 tasks landed and rewrite head aaaaaaa/,
  );
  assert.match(line.text, /merge rewrite into main on GitHub/);
  assert.equal(first.notices.length, 1);
  assert.equal(first.notices[0].record, "branch-landing:o/r@rewrite");
  // The same head gives the same notice again, which the queue drops as a duplicate.
  assert.deepEqual(
    epicControl(store, facts(store, root)).notices,
    first.notices,
  );

  // A red head is a decision, a pending one a wait, a behind one a scheduled wait.
  branchHead(store, { tasksMerged: 4, checks: "red" });
  assert.equal(
    epicControl(store, facts(store, root)).rows[0].next.kind,
    "decision",
  );
  branchHead(store, { tasksMerged: 4, checks: "pending" });
  const pending = epicControl(store, facts(store, root)).rows[0].next;
  assert.equal(pending.kind, "wait");
  assert.match(pending.text, /Waiting for the checks on rewrite head aaaaaaa/);
  branchHead(store, { tasksMerged: 4, behind: 2, sync: "off" });
  assert.equal(
    epicControl(store, facts(store, root)).rows[0].next.kind,
    "decision",
  );
  // Approved for this head: the merge is the owner's, on GitHub.
  store.setMeta("integrationHeads", {
    ...store.getMeta<Record<string, unknown>>("integrationHeads"),
    entries: {
      "o/r@rewrite": {
        ...(store.getMeta<{ entries: Record<string, object> }>(
          "integrationHeads",
        )!.entries["o/r@rewrite"] as object),
        behind: 0,
      },
    },
    landing: {
      "o/r@rewrite": {
        head: "a".repeat(40),
        approvedBy: "cli",
        at: "2026-12-02T00:00:00Z",
      },
    },
  });
  const approved = epicControl(store, facts(store, root));
  assert.match(
    approved.rows[0].next.text,
    /is approved\. Merge rewrite into main on GitHub/,
  );
  assert.deepEqual(approved.notices, []);
});

test("every task landed and the owner merged the branch: the epic is finished and has no line", async (t) => {
  const { store, root } = epics(
    t,
    ["a1", "a2"].map((id) => leaf(id, { planId: "pa", status: "accepted" })),
  );
  branchHead(store, {
    tasksMerged: 2,
    tasksTotal: 2,
    merged: { pr: 7, url: null, at: "2026-12-02T03:00:00Z" },
  });
  const done = epicControl(store, facts(store, root));
  assert.equal(
    done.rows.find((row) => row.epic === "ea"),
    undefined,
  );
  assert.deepEqual(done.notices, []);
});
