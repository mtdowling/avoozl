// Tasks 12.1–12.3 and 12.5: flow timing from events, phase markers and tool
// rows, the flow settings, and the metrics computed on read (design §4.11).
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test, { type TestContext } from "node:test";
import {
  commandName,
  dropForeignToolSpans,
  flowPolicy,
  ingestToolRows,
  listSpans,
  slowestStage,
  syncSpans,
  taskTiming,
  toolStage,
} from "../flow.ts";
import { Operations } from "../../api/operations.ts";
import { Store } from "../../store/store.ts";
import { seedSpan, snapshot } from "../../test/fixtures.ts";
import { temporaryDirectory } from "../../test/temporary.ts";
import { git, leaf as taskLeaf } from "../../test/delivery-fixture.ts";
import { found, storedRow } from "../../test/view-shapes.ts";

// The flow.view fields these tests read.
interface FlowMetrics {
  metrics: {
    tasks: number;
    leadTimeMs: number;
    flowEfficiency: number;
    firstPassRate: number;
  };
  bottleneck: { stage: string };
  previous: { tasks: number };
  tasks: { taskId: string }[];
}

const leaf = (id: string) => taskLeaf(id, { checks: ["npm test"] });

function setup(
  t: TestContext,
  { tasks = [leaf("a")] }: { tasks?: ReturnType<typeof leaf>[] } = {},
) {
  const root = temporaryDirectory("avoozl-flow-"),
    checkout = path.join(root, "app");
  fs.mkdirSync(checkout);
  git(checkout, "init", "-b", "main");
  git(checkout, "config", "user.name", "Test");
  git(checkout, "config", "user.email", "test@example.com");
  fs.writeFileSync(path.join(checkout, "README.md"), "app\n");
  git(checkout, "add", ".");
  git(checkout, "commit", "-m", "Start");
  const dbPath = path.join(root, "workspace.sqlite"),
    store = new Store(dbPath);
  t.after(() => store.close());
  store.initialize({ ...snapshot(), tasks });
  store.put("repositories", {
    id: "app",
    root: fs.realpathSync.native(checkout),
    baseBranch: "main",
    checks: [["git", "status"]],
  });
  fs.writeFileSync(
    path.join(root, ".avoozl.json"),
    JSON.stringify({
      version: 1,
      lanes: { local: 4 },
      delivery: { retries: 1 },
    }),
  );
  return {
    root,
    dbPath,
    store,
    ops: new Operations(store, { workspaceRoot: root }),
  };
}

const as = (slot: string) => ({ caller: { sessionKey: "dashboard:" + slot } });
const report = (
  ops: Operations,
  slot: string,
  input: Record<string, unknown>,
) => ops.execute("session.report", input, undefined, as(slot));

// Task a's worker attempt 1, bound as slot w1 at 10:00 on a mocked clock.
async function bindAtTen(t: TestContext, ops: Operations) {
  t.mock.timers.enable({
    apis: ["Date"],
    now: Date.parse("2026-11-12T10:00:00Z"),
  });
  await ops.execute("session.bind", {
    taskId: "a",
    slot: "w1",
    role: "worker",
    attempt: 1,
    source: "tick",
  });
}

test("flow settings: defaults, per-repository overrides, and refused keys", () => {
  const policy = flowPolicy({
    flow: { verify: { checkTimeoutSeconds: 60 } },
    repositories: {
      app: { root: ".", flow: { stopTheLine: { scope: "repo" } } },
    },
  });
  assert.equal(policy.workspace.verify.checkTimeoutSeconds, 60);
  assert.deepEqual(
    policy.workspace.verify.protectedPaths,
    [],
    "a missing key is its default",
  );
  // Batching has no setting (R108.8), and retros run as a skill.
  assert.throws(
    () => flowPolicy({ flow: { batch: { by: "epic", max: 0 } } }),
    /flow\.batch is not a flow setting/,
  );
  assert.throws(
    () => flowPolicy({ flow: { retro: { everyTasks: 5 } } }),
    /flow\.retro is not a flow setting/,
  );
  assert.equal(policy.workspace.stopTheLine.scope, "dependents");
  assert.equal(policy.for("app").stopTheLine.scope, "repo");
  assert.equal(
    policy.for("app").verify.checkTimeoutSeconds,
    60,
    "the workspace value carries over",
  );
  assert.equal(policy.for("other").verify.checkTimeoutSeconds, 60);
  // Nearby inputs: an unknown key, a bad value, timing (there is no setting).
  assert.throws(
    () => flowPolicy({ flow: { timing: false } }),
    /flow\.timing is not a flow setting/,
  );
  assert.throws(
    () => flowPolicy({ flow: { verify: { checkTimeoutSeconds: 0 } } }),
    /flow\.verify\.checkTimeoutSeconds must be a whole number 1–86400/,
  );
  assert.throws(
    () => flowPolicy({ flow: { stopTheLine: { scope: "off" } } }),
    /dependents, repo, all/,
  );
});

test("tool rows: a declared check is tests, other shell calls are commands, the rest coding", () => {
  const checks = ["node test/check.mjs"];
  assert.deepEqual(
    toolStage(
      { meta: { kind: "execute", input: { command: "node test/check.mjs" } } },
      checks,
    ),
    {
      stage: "tests",
      detail: "node test/check.mjs",
    },
  );
  assert.deepEqual(
    toolStage(
      {
        meta: {
          kind: "execute",
          input: { command: "npm install --silent left-pad" },
        },
      },
      checks,
    ),
    {
      stage: "commands",
      detail: "npm install",
    },
  );
  assert.equal(
    toolStage({ meta: { kind: "edit", input: { path: "a.js" } } }, checks)
      .stage,
    "coding",
  );
  assert.equal(commandName("FOO=1 git commit -m 'secret words'"), "git commit");
  assert.equal(commandName("ls -la"), "ls");
});

test("a worker attempt's spans come from events and markers and survive a restart", async (t) => {
  const { dbPath, store, ops } = setup(t, { tasks: [leaf("a"), leaf("b")] });
  await bindAtTen(t, ops);
  t.mock.timers.tick(5 * 60_000);
  await report(ops, "w1", {
    taskId: "a",
    kind: "progress",
    phase: "tests",
    text: "running checks",
  });
  t.mock.timers.tick(2 * 60_000);
  await report(ops, "w1", {
    taskId: "a",
    kind: "question",
    text: "Which file?",
  });
  t.mock.timers.tick(10 * 60_000);
  // A restart while waiting: the open span stays open.
  const reopened = new Store(dbPath);
  t.after(() => reopened.close());
  const again = new Operations(reopened, {
    workspaceRoot: path.dirname(dbPath),
  });
  assert.ok(
    listSpans(reopened, { taskId: "a" }).some(
      (s) => s.stage === "waiting" && !s.endedAt,
    ),
  );
  t.mock.timers.tick(60_000);
  await report(again, "w1", {
    taskId: "a",
    kind: "progress",
    phase: "coding",
    text: "answered",
  });
  const spans = listSpans(reopened, { taskId: "a" }).map((s) => [
    s.stage,
    s.source,
    s.startedAt,
    s.endedAt,
  ]);
  assert.deepEqual(spans, [
    [
      "coding",
      "events",
      "2026-11-12T10:00:00.000Z",
      "2026-11-12T10:05:00.000Z",
    ],
    [
      "tests",
      "markers",
      "2026-11-12T10:05:00.000Z",
      "2026-11-12T10:07:00.000Z",
    ],
    // Closed at the event that ended it, not at the restart (10:17).
    [
      "waiting",
      "events",
      "2026-11-12T10:07:00.000Z",
      "2026-11-12T10:18:00.000Z",
    ],
    ["coding", "markers", "2026-11-12T10:18:00.000Z", null],
  ]);
  // Nearby inputs: a phase on a question, an unknown phase.
  await assert.rejects(
    report(again, "w1", {
      taskId: "a",
      kind: "question",
      phase: "tests",
      text: "x",
    }),
    /progress report may mark phase/,
  );
  await assert.rejects(
    report(again, "w1", { taskId: "a", kind: "progress", phase: "lunch" }),
    /progress report may mark phase/,
  );
  // Prompts and output never reach the table.
  const text = JSON.stringify(
    reopened.db.prepare("SELECT * FROM telemetry_spans").all(),
  );
  assert.doesNotMatch(text, /Which file|running checks|answered/);
  void store;
});

test("a wait report closes the worker span at its time and opens waiting (SW6.2)", async (t) => {
  const { store, ops } = setup(t);
  await bindAtTen(t, ops);
  t.mock.timers.tick(5 * 60_000);
  await report(ops, "w1", {
    taskId: "a",
    kind: "wait",
    until: "2026-11-12T14:00:00-06:00",
    text: "Check the rig after 2 p.m.",
  });
  // Hours later, a tick's sync keeps the end at the report.
  t.mock.timers.tick(3 * 60 * 60_000);
  syncSpans(store);
  assert.deepEqual(
    listSpans(store, { taskId: "a" }).map((s) => [
      s.stage,
      s.startedAt,
      s.endedAt,
    ]),
    [
      ["coding", "2026-11-12T10:00:00.000Z", "2026-11-12T10:05:00.000Z"],
      ["waiting", "2026-11-12T10:05:00.000Z", null],
    ],
  );
});

test("tool rows replace the coarse coding stretch and close at done", async (t) => {
  const { store, ops } = setup(t);
  await bindAtTen(t, ops);
  await ops.execute("workspace.tick", {
    sessions: [{ target: "w1", status: "working" }],
  });
  const binding = storedRow<Parameters<typeof ingestToolRows>[1]>(
      store,
      "session_bindings",
      "w1",
    ),
    row = (id: string, minute: number, kind: string, command?: string) => ({
      role: "tool",
      ts: new Date(
        Date.parse("2026-11-12T10:00:00Z") + minute * 60_000,
      ).toISOString(),
      content: "OUTPUT SHOULD NOT BE KEPT",
      meta: {
        tool_call_id: id,
        kind,
        input: command ? { command } : { path: "x.js" },
      },
    });
  assert.equal(
    ingestToolRows(
      store,
      binding,
      [
        row("t1", 1, "edit"),
        row("t2", 4, "execute", "npm install"),
        row("t3", 6, "execute", "npm test"),
      ],
      {
        checks: ["npm test"],
      },
    ),
    3,
  );
  // The same rows read again add nothing.
  assert.equal(
    ingestToolRows(store, binding, [row("t3", 6, "execute", "npm test")], {
      checks: ["npm test"],
    }),
    0,
  );
  // A lane chat's rows from the task it ran before this binding add nothing.
  assert.equal(
    ingestToolRows(
      store,
      binding,
      [row("t0", -90, "execute", "npm test"), row("t00", -30, "edit")],
      { checks: ["npm test"] },
    ),
    0,
  );
  t.mock.timers.tick(9 * 60_000);
  const { path: worktree } = await ops.execute<{ path: string }>(
    "worktree.prepare",
    {
      taskId: "a",
    },
  );
  fs.writeFileSync(path.join(worktree, "a.txt"), "a\n");
  git(worktree, "add", ".");
  git(worktree, "commit", "-m", "a");
  await report(ops, "w1", {
    taskId: "a",
    kind: "done",
    commit: git(worktree, "rev-parse", "HEAD"),
  });
  const spans = listSpans(store, { taskId: "a" }).filter(
    (s) => s.role === "worker",
  );
  assert.deepEqual(
    spans.map((s) => [s.stage, s.source, s.detail, s.endedAt?.slice(11, 16)]),
    [
      ["coding", "tool-calls", null, "10:01"],
      ["coding", "tool-calls", null, "10:04"],
      ["commands", "tool-calls", "npm install", "10:06"],
      ["tests", "tool-calls", "npm test", "10:09"],
    ],
  );
  assert.doesNotMatch(
    JSON.stringify(store.db.prepare("SELECT * FROM telemetry_spans").all()),
    /OUTPUT/,
  );
  const view = await ops.execute<{
    timing: { coarse: boolean; stages: Record<string, number> };
  }>("task.detail", { id: "a" });
  assert.equal(view.timing.coarse, false, "tool-call spans are exact");
  assert.equal(view.timing.stages.tests, 3 * 60_000);
});

test("flow.view computes lead time, flow efficiency and first-pass rate on read", async (t) => {
  const { store, ops } = setup(t, { tasks: [leaf("a"), leaf("b")] });
  const put = (
    id: string,
    task: string,
    stage: string,
    from: string,
    to: string,
    attempt: number | null = 1,
    role: string | null = "worker",
  ) =>
    seedSpan(store, id, task, attempt, role, stage, from, to, "events", null);
  // a: 10 min queued, 30 coding, 20 review, 10 merge = 70 min lead, 40 active.
  put(
    "1",
    "a",
    "queued",
    "2026-11-12T10:00:00Z",
    "2026-11-12T10:10:00Z",
    1,
    null,
  );
  put("2", "a", "coding", "2026-11-12T10:10:00Z", "2026-11-12T10:40:00Z");
  put(
    "3",
    "a",
    "review",
    "2026-11-12T10:40:00Z",
    "2026-11-12T11:00:00Z",
    1,
    "review:r",
  );
  put(
    "4",
    "a",
    "merge",
    "2026-11-12T11:00:00Z",
    "2026-11-12T11:10:00Z",
    null,
    null,
  );
  // b: 20 coding, 20 rework, finished at 50 min: 50 lead, 40 active.
  put("5", "b", "coding", "2026-11-12T10:00:00Z", "2026-11-12T10:20:00Z");
  put("6", "b", "rework", "2026-11-12T10:30:00Z", "2026-11-12T10:50:00Z", 2);
  store.mutate("finish", (data) => {
    found(data.tasks.find((x) => x.id === "a")).integration = {
      at: "2026-11-12T11:10:00Z",
    };
    found(data.tasks.find((x) => x.id === "b")).integration = {
      at: "2026-11-12T10:50:00Z",
    };
  });
  const view = await ops.execute<FlowMetrics>("flow.view", {});
  assert.equal(view.metrics.tasks, 2);
  assert.equal(
    view.metrics.leadTimeMs,
    60 * 60_000,
    "median of 70 and 50 minutes",
  );
  assert.equal(view.metrics.flowEfficiency, 80 / 120);
  assert.equal(view.metrics.firstPassRate, 0.5, "b had a rework span");
  assert.equal(
    view.bottleneck.stage,
    "review",
    "a tie goes to the first waiting stage",
  );
  assert.equal(view.previous.tasks, 0);
  const narrow = await ops.execute<FlowMetrics>("flow.view", {
    stage: "review",
  });
  assert.deepEqual(
    narrow.tasks.map((x) => x.taskId),
    ["a"],
  );
});

test("waits come from check-run and start request records; the rest is unattributed", (t) => {
  // Nearby inputs: uncovered time just before a check wait (not given to
  // it), a canceled request, a verifier request, a delivery verification
  // (no check run), and the time after the last span to the finish.
  const { store } = setup(t);
  const at = (min: number) =>
    new Date(Date.parse("2026-11-12T10:00:00Z") + min * 60_000).toISOString();
  const run = (n: number, queued: number, started: number) =>
    store.put("flow_records", {
      id: `check-run:a:${n}`,
      kind: "check-run",
      taskId: "a",
      attempt: n,
      state: "finished",
      queuedAt: at(queued),
      startedAt: at(started),
    });
  const ask = (
    id: string,
    role: string,
    attempt: number,
    from: number,
    to: number,
    state = "bound",
  ) =>
    store.put("session_requests", {
      id,
      kind: "start",
      state,
      request: { task: "a", role, attempt },
      requestedAt: at(from),
      completedAt: at(to),
    });
  run(1, 20, 45);
  run(2, 75, 80);
  ask("w1", "worker", 1, 4, 5);
  ask("r1", "review:review", 1, 55, 65);
  ask("w2", "worker", 2, 95, 100);
  ask("x", "worker", 3, 120, 125, "canceled");
  ask("v", "verifier", 1, 0, 60);
  store.put("task_deliveries", {
    id: "a",
    taskId: "a",
    verifications: [{ outcome: "accepted" }, { outcome: "accepted" }],
  });
  const put = (
    id: string,
    stage: string,
    from: number,
    to: number,
    attempt: number | null = 1,
    role: string | null = "worker",
  ) =>
    seedSpan(store, id, "a", attempt, role, stage, at(from), at(to), "events");
  put("q", "queued", 0, 5, 1, null);
  put("c", "coding", 5, 15);
  put("k", "checks", 45, 55, 1, null);
  put("r", "review", 65, 75, 1, "review:r");
  put("k2", "checks", 80, 90, 1, null);
  put("w", "rework", 100, 110, 2);
  put("m", "merge", 110, 120, null, null);
  store.mutate("finish", (data) => {
    found(data.tasks.find((x) => x.id === "a")).integration = { at: at(130) };
  });
  const timing = taskTiming(store, found(store.read().tasks[0]));
  const min = (stage: string) => timing.stages[stage] / 60_000;
  assert.equal(timing.leadMs, 130 * 60_000);
  assert.equal(min("check-wait"), 30, "25 + 5 from the two runs' records");
  assert.equal(min("review-wait"), 10);
  assert.equal(min("start-wait"), 6, "1 + 5; canceled and verifier skipped");
  assert.equal(min("unattributed"), 20, "15-20, 90-95 and 120-130");
  assert.equal(timing.checkRuns, 2, "verifications are no check runs");
  assert.equal(timing.attempts, 2);
  assert.deepEqual(slowestStage([timing])?.stage, "check-wait");
});

test("flow.view ages every open wait and times each spec from approval to ready", async (t) => {
  // Nearby inputs: no finished task at all, a bound request, and a review
  // that sent its verdict.
  const { store, ops } = setup(t, { tasks: [leaf("a"), leaf("b")] });
  const ago = (min: number) =>
    new Date(Date.now() - min * 60_000).toISOString();
  store.put("flow_records", {
    id: "check-run:a:1",
    kind: "check-run",
    taskId: "a",
    state: "queued",
    queuedAt: ago(30),
  });
  store.put("session_requests", {
    id: "r",
    kind: "start",
    state: "claimed",
    request: { task: "b", role: "review:review", attempt: 1 },
    requestedAt: ago(240),
  });
  store.put("session_requests", {
    id: "w",
    kind: "start",
    state: "bound",
    request: { task: "b", role: "worker", attempt: 1 },
    requestedAt: ago(300),
    completedAt: ago(299),
  });
  for (const [slot, kind] of [
    ["r1", null],
    ["r2", "done"],
  ] as const)
    store.put("session_bindings", {
      id: slot,
      slot,
      taskId: "a",
      role: "review:review",
      attempt: 1,
      source: "tick",
      boundAt: ago(60),
      ...(kind ? { report: { kind, at: ago(5) } } : {}),
    });
  store.put("approvals", { id: "ap", planId: "p", hash: "h1", at: ago(600) });
  store.put("approvals", { id: "ap2", planId: "p", hash: "h2", at: ago(10) });
  store.mutate("plan", (data) => {
    for (const task of data.tasks) task.planId = "p";
    found(data.tasks.find((x) => x.id === "a")).integration = { at: ago(1) };
  });
  type View = {
    waiting: { taskId: string; stage: string; ageMs: number }[];
    specs: { plan: string; readyAt: string | null; ms: number }[];
  };
  let view = await ops.execute<View>("flow.view", { window: 10 });
  assert.deepEqual(
    view.waiting.map((w) => [w.taskId, w.stage, Math.round(w.ageMs / 60_000)]),
    [["b", "review-wait", 240]],
    "a finished task's waits are not open",
  );
  store.mutate("unfinish", (data) => {
    delete found(data.tasks.find((x) => x.id === "a")).integration;
  });
  view = await ops.execute<View>("flow.view", { window: 10 });
  assert.deepEqual(
    view.waiting.map((w) => [w.taskId, w.stage, Math.round(w.ageMs / 60_000)]),
    [
      ["b", "review-wait", 240],
      ["a", "review", 60],
      ["a", "check-wait", 30],
    ],
  );
  const [spec] = view.specs;
  assert.equal(spec.plan, "p");
  assert.equal(spec.readyAt, null);
  assert.equal(Math.round(spec.ms / 60_000), 600, "from the first approval");
});

test("stored tool spans from before the attempt's binding are dropped once", (t) => {
  // Nearby inputs: the attempt's own tool span, another attempt's span
  // and a second pass.
  const { store } = setup(t);
  const tool = (id: string, stage: string, from: string, to: string | null) =>
    seedSpan(store, id, "a", 1, "worker", stage, from, to, "tool-calls");
  tool(
    "tool-calls:a:1:worker:start#start",
    "coding",
    "2026-11-12T10:00:00Z",
    "2026-11-12T10:00:00Z",
  );
  tool("x1", "commands", "2026-11-12T06:00:00Z", "2026-11-12T09:59:00Z");
  tool("x2", "tests", "2026-11-12T09:59:00Z", "2026-11-12T10:05:00Z");
  tool("own", "coding", "2026-11-12T10:05:00Z", "2026-11-12T10:20:00Z");
  seedSpan(
    store,
    "other",
    "a",
    2,
    "worker",
    "rework",
    "2026-11-12T09:00:00Z",
    "2026-11-12T09:10:00Z",
    "events",
  );
  assert.equal(dropForeignToolSpans(store, listSpans(store)), true);
  const left = listSpans(store, { taskId: "a" });
  assert.deepEqual(left.map((s) => s.id).sort(), [
    "other",
    "own",
    "tool-calls:a:1:worker:start#start",
  ]);
  const start = found(left.find((s) => s.id.endsWith("#start")));
  assert.equal(
    Date.parse(start.endedAt ?? ""),
    Date.parse("2026-11-12T10:05:00Z"),
  );
  assert.equal(dropForeignToolSpans(store, listSpans(store)), false);
  // The tick runs the same pass.
  tool("x3", "commands", "2026-11-12T07:00:00Z", "2026-11-12T08:00:00Z");
  syncSpans(store);
  assert.ok(!listSpans(store, { taskId: "a" }).some((s) => s.id === "x3"));
});
