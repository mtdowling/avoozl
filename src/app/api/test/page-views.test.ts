import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test, { type TestContext } from "node:test";
import { Operations } from "../operations.ts";
import { principalAllows } from "../../executors/kirocrew/app-backend.ts";
import { classifyOperation } from "../operation-table.ts";
import { Store } from "../../store/store.ts";
import { clearArchivedStops } from "../../delivery/delivery.ts";
import { fixture, snapshot } from "../../test/fixtures.ts";
import { temporaryDirectory } from "../../test/temporary.ts";
import { found } from "../../test/view-shapes.ts";

// graph.view, for the fields these tests read.
interface Graph {
  total: number;
  tasks: {
    id: string;
    kind?: string;
    authority?: string;
    issue?: { number: number };
    complete?: boolean;
    ready?: boolean;
    decision?: string;
    state: string;
    epic?: string | null;
    execution?: { id: string; label: string; state: string }[];
  }[];
  edges: {
    id?: string;
    from: string;
    to: string;
    blocking: boolean;
    satisfied: boolean;
  }[];
  epics: { id: string; count: number; plans: string[] }[];
}
// A query row, and task.get.
interface StateRow {
  id: string;
  status: string;
  complete: boolean;
  state: string;
  stateLabel: string;
  decision?: string;
  kind?: string;
  integration?: { commit?: string };
}
// delivery.view.
interface Delivery {
  items: {
    id: string;
    authority?: string;
    issue?: { number: number } | null;
    sessions: { slot: string; role: string; attempt: number; status: string }[];
    evidence?: unknown;
  }[];
  laneLimit?: number | null;
}
// conflicts.view.
interface Conflicts {
  items: {
    kind: string;
    reason?: string;
    taskId?: string;
    detail?: string;
    deliveryState?: string;
    openedAt?: string | null;
    slot?: string;
    link?: string | null;
    authority?: string;
    issue?: { number: number } | null;
    context: {
      task: { id: string; title?: string };
      text: { acceptance: string[] };
      unblocks: unknown;
      spec: unknown;
    };
  }[];
}

const leaf = (id: string, extra: Record<string, unknown> = {}) => ({
  id,
  title: "Task " + id,
  scope: "catalog",
  status: "planned",
  track: "catalog",
  tags: [],
  acceptance: [id + " is observable."],
  ...extra,
});

// Plan sample (no epic): a chain a -> b -> c, a decision, a blocked task.
// Plan other, in epic "other": a GitHub row.
function graphSnapshot() {
  const data = snapshot();
  data.epics.push({
    id: "other",
    title: "Other",
    planId: "other",
    listed: ["other-plan"],
    plans: ["other-plan"],
  });
  data.tasks = [
    leaf("root", { kind: "package", title: "Sample epic" }),
    leaf("a", { status: "accepted" }),
    leaf("b"),
    leaf("c"),
    leaf("d", { decision: "choose-format" }),
    leaf("e", { status: "blocked" }),
    leaf("g", {
      planId: "other-plan",
      github: { number: 5, url: "https://github.com/example/fixture/issues/5" },
    }),
  ];
  data.edges = [
    { id: "a:requires:b", from: "a", to: "b", kind: "requires" },
    { id: "b:requires:c", from: "b", to: "c", kind: "requires" },
    { id: "a:supports:g", from: "a", to: "g", kind: "supports" },
  ];
  return data;
}

function graphFixture(t: TestContext) {
  const { store } = fixture(t);
  store.initialize(graphSnapshot());
  store.put("plans", {
    id: "other-plan",
    title: "Other plan",
    state: "approved",
    epic: "other",
  });
  return { store, ops: new Operations(store, {}) };
}

const rows = (store: Store) =>
  store.db.prepare("SELECT kind,id,body FROM entities ORDER BY kind,id").all();

test("graph view shows kind, authority, status, blocking edges and ready leaves", async (t) => {
  const { store, ops } = graphFixture(t);
  const before = rows(store);
  const graph = await ops.execute<Graph>("graph.view", {});
  const byId = Object.fromEntries(graph.tasks.map((task) => [task.id, task]));
  assert.equal(graph.total, 7);
  assert.equal(byId.root?.kind, "package");
  assert.equal(byId.g?.authority, "github");
  assert.equal(byId.g?.issue?.number, 5);
  assert.equal(byId.b?.authority, "local");
  assert.equal(byId.a?.complete, true);
  // b's prerequisite is accepted; c waits on b; d has an open decision.
  assert.deepEqual(
    graph.tasks.filter((task) => task.ready).map((task) => task.id),
    ["b", "g"],
  );
  assert.equal(byId.d?.decision, "choose-format");
  assert.deepEqual(
    Object.fromEntries(graph.tasks.map((task) => [task.id, task.state])),
    {
      root: "waiting",
      a: "done",
      b: "ready",
      c: "waiting",
      d: "needs-you",
      e: "needs-you",
      g: "ready",
    },
  );
  const edge = (from: string, to: string) =>
    found(graph.edges.find((item) => item.from === from && item.to === to));
  assert.deepEqual(
    [edge("a", "b").blocking, edge("a", "b").satisfied],
    [true, true],
  );
  assert.deepEqual(
    [edge("b", "c").blocking, edge("b", "c").satisfied],
    [true, false],
  );
  assert.equal(edge("a", "g").blocking, false);
  assert.deepEqual(
    graph.epics.map((epic) => [epic.id, epic.count, epic.plans]),
    [["other", 1, ["other-plan"]]],
  );
  // A task's epic is its plan's; the others are in no epic.
  assert.equal(byId.g?.epic, "other");
  assert.equal(byId.a?.epic, null);
  assert.deepEqual(rows(store), before);
});

test("graph view shows delivery stages inside a task node", async (t) => {
  const { store, ops } = graphFixture(t);
  store.put("task_deliveries", {
    id: "b",
    taskId: "b",
    state: "verified",
    commit: "1".repeat(40),
    attempts: [],
    verifications: [
      { outcome: "accepted", commit: "1".repeat(40) },
      {
        role: "review",
        outcome: "accepted",
        verdict: "approved",
        commit: "1".repeat(40),
      },
    ],
  });
  const graph = await ops.execute<Graph>("graph.view", {});
  const task = found(graph.tasks.find((item) => item.id === "b"));
  assert.deepEqual(
    task.execution?.map((stage) => [stage.label, stage.state]),
    [
      ["Worker", "done"],
      ["Checks", "done"],
      ["Review", "done"],
      ["Land", "running"],
    ],
  );
});

test("a task woken from a wait shows its Worker stage waiting until its next attempt opens", async (t) => {
  const { store, ops } = graphFixture(t);
  const worker = async () =>
    found(
      (await ops.execute<Graph>("graph.view", {})).tasks.find(
        (item) => item.id === "b",
      ),
    ).execution?.[0]?.state;
  const woken = {
    id: "b",
    taskId: "b",
    state: "failed",
    attempts: [{ attempt: 1, outcome: "waiting" }],
    woken: { until: "2026-01-01T00:00:00Z", reason: "Rig", at: "", by: "time" },
  };
  store.put("task_deliveries", woken);
  assert.equal(await worker(), "waiting");
  // A failed attempt after the wake is failed again.
  store.put("task_deliveries", {
    ...woken,
    attempts: [...woken.attempts, { attempt: 2, outcome: "failed" }],
  });
  assert.equal(await worker(), "failed");
  // So does a task the quota step handed to the planner (stall-3.3).
  store.put("task_deliveries", {
    id: "b",
    taskId: "b",
    state: "failed",
    attempts: [{ attempt: 1, outcome: "quota" }],
  });
  assert.equal(await worker(), "waiting");
});

test("a leaf merged into its base is done on the Graph, in query and task.get, as next counts it", async (t) => {
  // Nearby inputs: a leaf a person completes (merged, waiting for that
  // person), and a leaf with no integration.
  const { store } = fixture(t);
  store.initialize({
    ...snapshot(),
    tasks: [
      leaf("merged", {
        kind: "leaf",
        status: "implemented",
        integration: { commit: "f".repeat(40) },
      }),
      leaf("signed", {
        kind: "leaf",
        status: "implemented",
        completion: "person",
        integration: { commit: "e".repeat(40) },
      }),
      leaf("open", { kind: "leaf", status: "implemented" }),
    ],
    edges: [],
  });
  const ops = new Operations(store, {}),
    graph = await ops.execute<Graph>("graph.view", {}),
    listed = await ops.execute<StateRow[]>("query"),
    got = await ops.execute<StateRow>("task.get", { id: "merged" });
  assert.deepEqual(
    Object.fromEntries(
      graph.tasks.map((task) => [task.id, [task.state, task.complete]]),
    ),
    {
      merged: ["done", true],
      signed: ["needs-you", false],
      open: ["ready", false],
    },
  );
  assert.deepEqual(
    Object.fromEntries(
      listed.map((row) => [row.id, [row.stateLabel, row.complete]]),
    ),
    {
      merged: ["Done", true],
      signed: ["Needs you", false],
      open: ["Ready", false],
    },
  );
  // task.get keeps the fields the completion rule reads, so its state is
  // not judged from the status alone.
  assert.equal(got.kind, "leaf");
  assert.equal(got.integration?.commit, "f".repeat(40));
  assert.deepEqual([got.state, got.complete], ["done", true]);
});

test("query and task.get say the state the Graph draws, beside the status", async (t) => {
  const { store, ops } = graphFixture(t);
  store.mutate("Defer one", (data) => {
    found(data.tasks.find((task) => task.id === "c")).status = "deferred";
  });
  const before = rows(store),
    graph = await ops.execute<Graph>("graph.view", {}),
    drawn = new Map(graph.tasks.map((task) => [task.id, task.state])),
    listed = await ops.execute<StateRow[]>("query");
  assert.equal(listed.length, graph.tasks.length);
  for (const row of listed) assert.equal(row.state, drawn.get(row.id), row.id);
  assert.deepEqual(
    Object.fromEntries(
      listed.map((row) => [row.id, [row.status, row.stateLabel]]),
    ),
    {
      root: ["planned", "Waiting"],
      a: ["accepted", "Done"],
      b: ["planned", "Ready"],
      c: ["deferred", "Deferred"],
      d: ["planned", "Needs you"],
      e: ["blocked", "Needs you"],
      g: ["planned", "Ready"],
    },
  );
  // The state sits right after the status it explains.
  const keys = Object.keys(found(listed.find((row) => row.id === "d")));
  assert.deepEqual(
    keys.slice(keys.indexOf("status"), keys.indexOf("status") + 3),
    ["status", "state", "stateLabel"],
  );
  // A filter still reads stored fields; the rows it returns carry the state.
  assert.deepEqual(
    (await ops.execute<StateRow[]>("query", { q: "status:blocked" })).map(
      (row) => [row.id, row.state],
    ),
    [["e", "needs-you"]],
  );
  const shown = await ops.execute<StateRow>("task.get", { id: "d" });
  assert.deepEqual(
    [shown.status, shown.state, shown.stateLabel, shown.decision],
    ["planned", "needs-you", "Needs you", "choose-format"],
  );
  assert.deepEqual(rows(store), before);
});

test("graph view filters by epic and status and keeps edges inside the set", async (t) => {
  const { ops } = graphFixture(t);
  const other = await ops.execute<Graph>("graph.view", { epic: "other" });
  assert.deepEqual(
    other.tasks.map((task) => task.id),
    ["g"],
  );
  assert.deepEqual(other.edges, []);
  const planned = await ops.execute<Graph>("graph.view", {
    epic: ["(none)", "other"],
    status: "planned",
  });
  assert.deepEqual(planned.tasks.map((task) => task.id).sort(), [
    "b",
    "c",
    "d",
    "g",
    "root",
  ]);
  assert.deepEqual(
    planned.edges.map((item) => item.id ?? `${item.from}>${item.to}`),
    ["b>c"],
  );
});

test("delivery view lists leaves with sessions and evidence", async (t) => {
  const { store, ops } = graphFixture(t);
  await ops.execute("session.bind", { taskId: "b", slot: "slot-b-1" });
  await ops.execute("session.status", { slot: "slot-b-1", status: "working" });
  await ops.execute("task.update", {
    id: "a",
    evidence: ["https://example.com/run/1"],
  });
  const before = rows(store);
  const items = await ops.execute<Delivery>("delivery.view", {});
  const byId = Object.fromEntries(items.items.map((item) => [item.id, item]));
  assert.deepEqual(Object.keys(byId).sort(), ["a", "b"]);
  assert.deepEqual(
    byId.b?.sessions.map((session) => [
      session.slot,
      session.role,
      session.attempt,
      session.status,
    ]),
    [["slot-b-1", "worker", 1, "working"]],
  );
  assert.deepEqual(byId.a?.evidence, [{ text: "https://example.com/run/1" }]);
  assert.deepEqual(rows(store), before);
});

test("conflicts view lists decisions, blocked tasks and stopped sessions", async (t) => {
  const { store, ops } = graphFixture(t);
  await ops.execute("session.bind", { taskId: "c", slot: "slot-c-1" });
  await ops.execute("session.status", { slot: "slot-c-1", status: "lost" });
  store.put("task_deliveries", {
    id: "c",
    taskId: "c",
    state: "decision",
    attempts: [],
  });
  const { items } = await ops.execute<Conflicts>("conflicts.view", {});
  // This machine has no loop here; autopilot-settings.test.mjs covers that row.
  assert.deepEqual(
    items
      .filter((item) => item.reason !== "autopilot-off")
      .map((item) => [item.kind, item.taskId]),
    [
      ["decision", "d"],
      ["needs-human", "e"],
      ["stale-session", "c"],
    ],
  );
});

test("conflicts view lists a stopped delivery once, with its last session", async (t) => {
  const { store, ops } = graphFixture(t);
  const cause =
    "review requested changes in 3 rounds; open findings: 3:correctness:F1";
  store.put("task_deliveries", {
    id: "b",
    taskId: "b",
    state: "decision",
    attempts: [],
    cause,
    decisionNotifiedAt: "2026-11-29T12:00:00.000Z",
  });
  const rows = async () =>
    (await ops.execute<Conflicts>("conflicts.view", {})).items.filter(
      (item) =>
        item.taskId === "b" &&
        (item.kind === "stale-session" || item.reason === "delivery-decision"),
    );
  // No session at all: the delivery itself is the row.
  const [alone] = await rows();
  assert.deepEqual(
    (await rows()).map((item) => item.reason ?? item.kind),
    ["delivery-decision"],
  );
  assert.deepEqual(
    {
      kind: found(alone).kind,
      detail: found(alone).detail,
      deliveryState: found(alone).deliveryState,
      openedAt: found(alone).openedAt,
      slot: found(alone).slot,
    },
    {
      kind: "needs-human",
      detail: cause,
      deliveryState: "decision",
      openedAt: "2026-11-29T12:00:00.000Z",
      slot: undefined,
    },
  );
  // An ended session is the one row; no second card.
  await ops.execute("session.bind", { taskId: "b", slot: "slot-b-1" });
  await ops.execute("session.status", { slot: "slot-b-1", status: "lost" });
  assert.deepEqual(
    (await rows()).map((item) => item.kind),
    ["stale-session"],
  );
  // Its row dismissed: the delivery row comes back and still links the
  // ended chat that shows why it stopped.
  store.put("session_bindings", {
    ...found(store.get<{ id: string }>("session_bindings", "slot-b-1")),
    dismissedAt: "2026-11-29T13:00:00.000Z",
  });
  const [back] = await rows();
  assert.equal(found(back).reason, "delivery-decision");
  assert.equal(found(back).slot, "slot-b-1");
  assert.match(String(found(back).link), /slot-b-1/);
});

// Workers and reviewers close their chats after each attempt and round, and
// the tick retries an ended attempt itself. Only a delivery stopped for a
// decision, with nothing newer live or starting, puts an ended session in
// Needs you.
test("conflicts view lists an ended session only when a person must act", async (t) => {
  const binding = (
    slot: string,
    role: string,
    status: string,
    boundAt: string,
  ) => ({
    id: slot,
    slot,
    taskId: "c",
    role,
    attempt: 1,
    title: null,
    source: "tick",
    boundAt,
    status,
  });
  const closedWorker = binding("w1", "worker", "closed", "2026-11-30T10:00Z"),
    closedReview = binding(
      "r1",
      "review:review",
      "closed",
      "2026-11-30T11:00Z",
    ),
    goneWorker = binding("w2", "worker", "gone", "2026-11-30T12:00Z"),
    working = binding("w2", "worker", "working", "2026-11-30T12:00Z");
  const cases = [
    {
      name: "closed review round on an open task",
      delivery: "running",
      sessions: [closedWorker, closedReview],
      slots: [],
    },
    {
      name: "old closed attempt with a newer working attempt",
      delivery: "decision",
      sessions: [closedWorker, closedReview, working],
      slots: [],
    },
    {
      name: "task done awaiting landing",
      delivery: "done",
      sessions: [closedWorker, closedReview],
      slots: [],
    },
    {
      name: "landed task",
      delivery: "integrated",
      sessions: [closedWorker],
      slots: [],
    },
    {
      name: "delivery stopped for a decision with its session gone",
      delivery: "decision",
      sessions: [closedWorker, closedReview, goneWorker],
      slots: [goneWorker.slot],
    },
  ];
  for (const entry of cases) {
    const { store, ops } = graphFixture(t);
    for (const row of entry.sessions) store.put("session_bindings", row);
    store.put("task_deliveries", {
      id: "c",
      taskId: "c",
      state: entry.delivery,
      cause: "the worker failed 3 times",
      attempts: [],
    });
    const stale = (
      await ops.execute<Conflicts>("conflicts.view", {})
    ).items.filter((item) => item.kind === "stale-session") as unknown as {
      slot: string;
      detail: string;
    }[];
    assert.deepEqual(
      stale.map((item) => item.slot),
      entry.slots,
      entry.name,
    );
    for (const item of stale) {
      assert.match(item.detail, /the worker failed 3 times/, entry.name);
      assert.match(item.detail, /Open the chat.*Retry delivery/, entry.name);
    }
  }
});

test("an archived task makes no Needs you row and its stop clears on the tick", async (t) => {
  const { store, ops } = graphFixture(t);
  store.put("task_deliveries", {
    id: "c",
    taskId: "c",
    state: "decision",
    cause: "integration refused: Only a spec's task lands.",
    attempts: [],
  });
  const rows = async () =>
    (await ops.execute<Conflicts>("conflicts.view", {})).items.filter(
      (item) => item.taskId === "c",
    );
  const open = await rows();
  assert.ok(open.length);
  assert.doesNotMatch(JSON.stringify(open), /lands\.\./);
  store.mutate("archive c", (draft) => {
    const task = draft.tasks.find((entry) => entry.id === "c");
    if (task) task.archivedAt = "2026-11-25T00:00:00Z";
  });
  assert.deepEqual(await rows(), []);
  assert.equal(clearArchivedStops(store), 1);
  assert.equal(store.get("task_deliveries", "c") ?? null, null);
});

test("no Needs you row survives an archived, deleted or done task", async (t) => {
  for (const ending of ["archived", "deleted", "done"]) {
    const { store, ops } = graphFixture(t);
    // Every task-bound source at once: a decision, a blocked status, an
    // ended session behind a stopped delivery, an open content decision.
    store.mutate("seed", (draft) => {
      const task = draft.tasks.find((entry) => entry.id === "c");
      if (!task) throw new Error("no task c");
      task.decision = "choose-format";
      task.status = "blocked";
    });
    store.put("task_deliveries", {
      id: "c",
      taskId: "c",
      state: "decision",
      cause: "integration refused: Only a spec's task lands.",
      attempts: [],
    });
    store.put("session_bindings", {
      id: "w1",
      slot: "w1",
      taskId: "c",
      role: "worker",
      attempt: 1,
      source: "tick",
      boundAt: "2026-11-30T10:00Z",
      status: "closed",
    });
    store.put("content_decisions", {
      id: "cd1",
      taskId: "c",
      state: "open",
      kind: "match",
      set: "s",
      rules: ["r"],
      target: "x",
      boundary: "write",
    });
    const forTask = async () =>
      (await ops.execute<Conflicts>("conflicts.view", {})).items.filter(
        (item) => item.taskId === "c",
      );
    assert.ok((await forTask()).length >= 3, "rows exist before");
    store.mutate(ending, (draft) => {
      if (ending === "deleted") {
        draft.tasks = draft.tasks.filter((entry) => entry.id !== "c");
        draft.edges = draft.edges.filter((edge) => edge.to !== "c");
      } else {
        const task = draft.tasks.find((entry) => entry.id === "c");
        if (!task) return;
        if (ending === "archived") task.archivedAt = "2026-11-25T00:00:00Z";
        else task.status = "accepted";
      }
    });
    assert.deepEqual(await forTask(), [], ending);
  }
});

test("Dismiss on a stopped delivery's session row works when the slot was reused", async (t) => {
  const { store, ops } = graphFixture(t);
  store.put("task_deliveries", {
    id: "c",
    taskId: "c",
    state: "decision",
    cause: "integration refused: Only a spec's task lands.",
    attempts: [],
  });
  // A lane slot that a later task reused: the ended binding of c is stored
  // under `<slot>#<boundAt>`, not under the slot.
  store.put("session_bindings", {
    id: "lane-1#2026-11-30T10:00Z",
    slot: "lane-1",
    taskId: "c",
    role: "worker",
    attempt: 1,
    source: "tick",
    boundAt: "2026-11-30T10:00Z",
    status: "closed",
  });
  const staleRows = async () =>
    (await ops.execute<Conflicts>("conflicts.view", {})).items.filter(
      (item) => item.kind === "stale-session",
    );
  const [row] = await staleRows();
  assert.equal(row?.slot, "lane-1");
  const result = await ops.execute<{ settled: unknown[]; refused: unknown[] }>(
    "conflicts.settle",
    { action: "dismiss", items: [{ taskId: "c", slot: "lane-1" }] },
    store.read().revision,
  );
  assert.deepEqual(result.refused, []);
  assert.equal(result.settled.length, 1);
  assert.deepEqual(await staleRows(), []);
});

test("delivery and conflicts views show local or the issue link", async (t) => {
  const { store, ops } = graphFixture(t);
  store.mutate("Put g in delivery with a decision", (data) => {
    const g = found(data.tasks.find((task) => task.id === "g"));
    g.status = "review";
    g.decision = "pick-one";
  });
  await ops.execute("session.bind", { taskId: "b", slot: "slot-b-1" });
  const delivery = Object.fromEntries(
    (await ops.execute<Delivery>("delivery.view", {})).items.map((item) => [
      item.id,
      [item.authority, item.issue?.number ?? null],
    ]),
  );
  assert.deepEqual(delivery, { b: ["local", null], g: ["github", 5] });
  const conflicts = (
    await ops.execute<Conflicts>("conflicts.view", {})
  ).items.map((item) => [
    item.taskId,
    item.authority,
    item.issue?.number ?? null,
  ]);
  assert.deepEqual(conflicts, [
    ["d", "local", null],
    ["e", "local", null],
    ["g", "github", 5],
  ]);
});

test("views read an older read-only database that lacks newer tables", async (t) => {
  const root = temporaryDirectory(),
    dbPath = path.join(root, "workspace.sqlite");
  const older = new Store(dbPath);
  older.initialize(graphSnapshot());
  older.db.exec("DROP TABLE session_bindings");
  older.close();
  fs.chmodSync(dbPath, 0o444);
  const before = fs.readFileSync(dbPath);
  const store = new Store(dbPath);
  t.after(() => store.close());
  assert.equal(store.readOnly, true);
  const ops = new Operations(store, {});
  assert.equal((await ops.execute<Graph>("graph.view", {})).tasks.length, 7);
  assert.deepEqual(
    (await ops.execute<Delivery>("delivery.view", {})).items,
    [],
  );
  assert.deepEqual(
    (await ops.execute<Conflicts>("conflicts.view", {})).items
      .filter((item) => item.reason !== "autopilot-off")
      .map((item) => item.kind),
    ["decision", "needs-human"],
  );
  assert.ok(fs.readFileSync(dbPath).equals(before));
});

test("the views are observe operations any app principal may read", () => {
  for (const operation of ["graph.view", "delivery.view", "conflicts.view"]) {
    assert.equal(classifyOperation(operation), "observe");
    for (const kind of ["owner-session", "app-token", "agent-tool"])
      assert.equal(principalAllows({ kind }, operation), true);
    assert.equal(principalAllows({ kind: "none" }, operation), false);
  }
});

test("the page's resolution actions are the owner's alone", () => {
  for (const operation of ["delivery.retry", "task.update"]) {
    assert.equal(principalAllows({ kind: "owner-session" }, operation), true);
    for (const kind of ["app-token", "agent-tool", "none"])
      assert.equal(principalAllows({ kind }, operation), false, kind);
  }
});

test("delivery view reports this Mac's lane limit from the workspace config", async (t) => {
  const { store } = graphFixture(t);
  const root = temporaryDirectory("avoozl-lanes-");
  const limit = async (config: Record<string, unknown> | null) => {
    if (config)
      fs.writeFileSync(path.join(root, ".avoozl.json"), JSON.stringify(config));
    return (
      await new Operations(store, { workspaceRoot: root }).execute<Delivery>(
        "delivery.view",
        {},
      )
    ).laneLimit;
  };
  assert.equal(await limit(null), null);
  assert.equal(
    await limit({ version: 1, delivery: {}, lanes: { local: 5 } }),
    5,
  );
  assert.equal(await limit({ version: 1, delivery: {} }), 3);
});

test("conflicts view adds each item's spec, task, dependents and earlier review text", async (t) => {
  const { store, ops } = graphFixture(t);
  const { items } = await ops.execute<Conflicts>("conflicts.view", {});
  const decision = found(items.find((item) => item.kind === "decision"));
  assert.equal(decision.taskId, "d");
  assert.deepEqual(decision.context.task, { id: "d", title: "Task d" });
  assert.deepEqual(decision.context.text.acceptance, ["d is observable."]);
  assert.deepEqual(decision.context.unblocks, { total: 0, tasks: [] });
  // Dependents come from blocking edges: a unblocks b.
  const blocked = found(items.find((item) => item.taskId === "e"));
  assert.equal(blocked.context.task.id, "e");
  assert.equal(blocked.context.spec, null);
});
