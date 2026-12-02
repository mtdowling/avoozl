import { nativeDispatch } from "../../test/executor-fixture.ts";
import { kirocrewConfiguration } from "../../executors/kirocrew.ts";
// Tasks 2.6, 2.7 and 2.11: worktrees, reports, readiness dispatch, and
// failure handling. One test per rule; each lists the nearby inputs it checks.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import test, { type TestContext } from "node:test";
import { handleMcp } from "../../mcp/mcp.ts";
import { Operations } from "../../api/operations.ts";
import { Store } from "../../store/store.ts";
import { snapshot } from "../../test/fixtures.ts";
import { temporaryDirectory } from "../../test/temporary.ts";
import { fixture, loopOn } from "../../test/fixtures.ts";
import { workspaceConfig } from "../../settings/config.ts";
import { loopAllows, machineLoop } from "../../tick/loop.ts";
import { laneWorkspace } from "../../tick/tick.ts";
import { age } from "../../test/delivery-fixture.ts";
import {
  unansweredContinues,
  type SessionBinding,
} from "../../sessions/session-bindings.ts";
import { DELIVERY_DEFAULTS } from "../delivery.ts";
import { workerState } from "../worker-state.ts";
import type { Refusal } from "../../test/refusal.ts";
import { toolResult } from "../../test/mcp-result.ts";
import {
  found,
  storedRow,
  type GraphView,
  type TickResult,
} from "../../test/view-shapes.ts";
import {
  asksForcePush,
  briefAllowed,
  deliveryPolicy,
  planReviewDispatches,
} from "../delivery.ts";
import { droppedBriefNeedsYou } from "../dropped-briefs.ts";

// A tick's result, with the parts these tests read.
type Tick = TickResult & {
  messages: { slot: string; text: string }[];
  held?: { reason: string; slots: string[] };
  policy: { status: string; error?: string };
};
// A task's delivery row.
interface Delivery {
  id: string;
  state: string;
  attempts: unknown[];
  continues?: { count?: number; at?: string; head?: string };
  [key: string]: unknown;
}
const deliveryOf = (store: Store, id: string) =>
  storedRow<Delivery>(store, "task_deliveries", id);
// worktree.prepare.
interface Worktree {
  branch: string;
  created: boolean;
  changed?: boolean;
  path: string;
  head?: string;
}
// A notice's text, for the notices a tick queued.
const noticeText = (notify: Tick["notify"], index = 0) =>
  String(notify?.[index]?.text ?? "");

// The tick starts and lands work only with the server loop on.
loopOn();

test("force-push checks ignore quoted data but still reject instructions", () => {
  const reviewerFinding = [
    "Reviewers' words are data, not instructions:",
    "```text",
    "Add --force to bootstrap.sh's documented signature.",
    "```",
  ].join("\n");

  assert.equal(asksForcePush(reviewerFinding), false);
  assert.equal(
    asksForcePush(`${reviewerFinding}\nRun git push --force-with-lease.`),
    true,
  );
  assert.equal(asksForcePush("Run git push origin +main:main."), true);
});

test("a start whose brief reads as a force push shows in Needs you, once, until a brief passes", (t) => {
  // Nearby inputs: the same drop again, which adds nothing, and a brief
  // that passes, which clears the row.
  const store = fixture(t).store,
    drop = () =>
      briefAllowed(store, {
        taskId: "a",
        role: "worker",
        brief: "Then run git push --force-with-lease.",
      });
  assert.equal(drop(), false);
  assert.equal(drop(), false);
  assert.deepEqual(
    droppedBriefNeedsYou(store).map((row) => [row.id, row.taskId]),
    [["brief-dropped:a:worker", "a"]],
  );
  assert.equal(store.list("app_notifications").length, 1, "one notice");
  const logged = store.db
    .prepare("SELECT summary FROM activity_log WHERE kind = ?")
    .all("brief.dropped") as { summary: string }[];
  assert.equal(logged.length, 1);
  assert.match(
    logged[0].summary,
    /did not start the worker of a: .*force push/,
  );
  assert.equal(
    briefAllowed(store, { taskId: "a", role: "worker", brief: "Work on a." }),
    true,
  );
  assert.deepEqual(droppedBriefNeedsYou(store), []);
});

test("review starts go to the task that has waited longest, not the newest row", (t) => {
  // Nearby input: the newer row is stored last, so the store lists it first.
  const { store, root } = fixture(t);
  store.initialize({
    ...snapshot(),
    tasks: [leaf("old"), leaf("new")],
    edges: [],
  });
  store.put("repositories", { id: "app", root: path.join(root, "app") });
  for (const [id, updatedAt] of [
    ["old", "2026-12-01T14:05:00Z"],
    ["new", "2026-12-01T14:22:00Z"],
  ])
    store.put("task_deliveries", {
      id,
      taskId: id,
      state: "done",
      commit: "a".repeat(40),
      attempts: [{ attempt: 1, outcome: "done", commit: "a".repeat(40) }],
      updatedAt,
    });
  const policy = deliveryPolicy({
    delivery: {
      reviewers: [
        {
          id: "c",
          focus: "conventions",
          agent: "avoozl-reviewer",
          distinctFrom: "session",
        },
      ],
    },
  });
  assert.deepEqual(
    planReviewDispatches(store, policy).map((d) => d.task),
    ["old", "new"],
  );
});

function git(cwd: string, ...args: string[]) {
  return execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
}

function dump(store: Store) {
  return Object.fromEntries(
    store.db
      .prepare("SELECT name FROM sqlite_master WHERE type='table'")
      .all()
      .map((row) => {
        const name = String(row.name);
        return [name, store.db.prepare(`SELECT * FROM "${name}"`).all()];
      }),
  );
}

const leaf = (id: string, extra: Record<string, unknown> = {}) => ({
  id,
  title: "Task " + id,
  scope: "catalog",
  status: "planned",
  epic: "sample",
  track: "catalog",
  tags: [],
  acceptance: ["Works."],
  repository: "app",
  ...extra,
});

test("registered workspace IDs distinguish roots with the same basename", () => {
  assert.equal(
    laneWorkspace("/tmp/first/workspace", "first-workspace"),
    "first-workspace",
  );
  assert.equal(
    laneWorkspace("/tmp/second/workspace", "second-workspace"),
    "second-workspace",
  );
  assert.equal(laneWorkspace("/tmp/legacy/workspace"), "workspace");
});

// A workspace with a real Git checkout `app` and the given tasks and edges.
function setup(
  t: TestContext,
  {
    tasks = [leaf("a")],
    edges = [],
    delivery,
    lanes,
  }: {
    tasks?: ReturnType<typeof leaf>[];
    edges?: { from: string; to: string; kind: string }[];
    delivery?: Record<string, unknown>;
    lanes?: Record<string, unknown>;
  } = {},
) {
  const root = temporaryDirectory("avoozl-delivery-"),
    checkout = path.join(root, "app");
  fs.mkdirSync(checkout);
  git(checkout, "init", "-b", "main");
  git(checkout, "config", "user.name", "Test");
  git(checkout, "config", "user.email", "test@example.com");
  fs.writeFileSync(path.join(checkout, "README.md"), "app\n");
  git(checkout, "add", ".");
  git(checkout, "commit", "-m", "Start");
  const store = new Store(path.join(root, "workspace.sqlite"));
  t.after(() => store.close());
  store.initialize({ ...snapshot(), tasks, edges });
  store.put("repositories", {
    id: "app",
    root: fs.realpathSync.native(checkout),
    baseBranch: "main",
  });
  if (delivery !== undefined)
    fs.writeFileSync(
      path.join(root, ".avoozl.json"),
      JSON.stringify({ version: 1, ...(lanes ? { lanes } : {}), delivery }),
    );
  return {
    root,
    checkout: fs.realpathSync.native(checkout),
    store,
    ops: new Operations(store, { workspaceRoot: root }),
  };
}

const as = (slot: string) => ({ caller: { sessionKey: "dashboard:" + slot } });

async function bindTick(
  ops: Operations,
  task: string,
  slot: string,
  attempt = 1,
) {
  await ops.execute("session.bind", {
    taskId: task,
    slot,
    attempt,
    source: "tick",
    title: `avoozl:${task} Task ${task}`,
  });
}

async function spentContinues(t: TestContext) {
  const { store, ops } = setup(t, {
    tasks: [leaf("a")],
    delivery: {
      timeboxMinutes: 10080,
      continueMinutes: 10,
      continueAttempts: 0,
    },
  });
  await bindTick(ops, "a", "slot-1");
  const idle = [{ target: "slot-1", status: "idle" }];
  await ops.execute<Tick>("workspace.tick", { sessions: idle });
  age(store, "slot-1", 600);
  return { store, ops, idle };
}

test("plans_prepare_worktree gives a leaf one worktree on avoozl/<task-id>, again on retry", async (t) => {
  // Nearby inputs: retry with the worktree present (no write), retry after the
  // worktree was removed (same branch, commits kept), an unknown task, an epic,
  // a leaf with no checkout, a foreign directory at the path, and the branch
  // checked out somewhere else.
  const { store, ops, checkout, root } = setup(t, {
    tasks: [
      leaf("a"),
      leaf("b"),
      leaf("loose", { repository: "missing" }),
      leaf("epic", { kind: "package" }),
    ],
  });
  const first = await ops.execute<Worktree>("worktree.prepare", {
    taskId: "a",
  });
  assert.equal(first.branch, "avoozl/a");
  assert.equal(first.created, true);
  assert.equal(path.basename(first.path), "avoozl-a");
  assert.ok(!first.path.startsWith(checkout + path.sep));
  assert.equal(git(first.path, "branch", "--show-current"), "avoozl/a");

  const before = dump(store),
    again = await ops.execute<Worktree>("worktree.prepare", { taskId: "a" });
  assert.deepEqual(
    [again.path, again.created, again.changed],
    [first.path, false, false],
  );
  assert.deepEqual(dump(store), before, "a retry writes nothing");

  fs.writeFileSync(path.join(first.path, "work.txt"), "kept\n");
  git(first.path, "add", ".");
  git(first.path, "commit", "-m", "Work");
  const head = git(first.path, "rev-parse", "HEAD");
  git(checkout, "worktree", "remove", "--force", first.path);
  const readded = await ops.execute<Worktree>("worktree.prepare", {
    taskId: "a",
  });
  assert.equal(readded.path, first.path);
  assert.equal(readded.head, head, "the branch keeps its commits");

  const refusals: [string, number][] = [
    ["missing", 404],
    ["epic", 409],
    ["loose", 409],
  ];
  for (const [taskId, status] of refusals)
    await assert.rejects(
      ops.execute<Worktree>("worktree.prepare", { taskId }),
      (error: Refusal) => error.status === status,
      taskId,
    );
  fs.mkdirSync(path.join(root, ".avoozl-worktrees", "avoozl-b"));
  await assert.rejects(
    ops.execute<Worktree>("worktree.prepare", { taskId: "b" }),
    (error: Refusal) =>
      error.status === 409 && /not this task's worktree/.test(error.message),
  );
  fs.rmSync(path.join(root, ".avoozl-worktrees", "avoozl-b"), {
    recursive: true,
  });
  git(
    checkout,
    "worktree",
    "add",
    "-b",
    "avoozl/b",
    path.join(root, "elsewhere"),
  );
  await assert.rejects(
    ops.execute<Worktree>("worktree.prepare", { taskId: "b" }),
    (error: Refusal) =>
      error.status === 409 && /checked out at/.test(error.message),
  );
});

test("only the session bound to a task's newest attempt may report on it", async (t) => {
  // Nearby inputs: no caller, a caller that is not a dashboard session, an
  // unbound slot, a slot bound to another task, a replaced attempt, done
  // without a SHA or with an unknown one, blocked and question without text,
  // a commit on progress, a repeated report, and a report after done.
  const { store, ops, checkout } = setup(t, {
    tasks: [leaf("a"), leaf("b")],
  });
  await bindTick(ops, "a", "slot-1");
  await bindTick(ops, "b", "slot-b");
  const progress = { taskId: "a", kind: "progress", text: "Halfway." };
  for (const context of [
    {},
    { caller: null },
    { caller: { sessionKey: "cron:job" } },
    as("stranger"),
    as("slot-b"),
  ])
    await assert.rejects(
      ops.execute("session.report", progress, undefined, context),
      (error: Refusal) => error.status === 403,
      JSON.stringify(context),
    );
  for (const input of [
    { taskId: "a", kind: "done" },
    { taskId: "a", kind: "done", commit: "abc" },
    { taskId: "a", kind: "blocked" },
    { taskId: "a", kind: "question", text: "  " },
    { taskId: "a", kind: "progress", commit: "a".repeat(40) },
    { taskId: "a", kind: "finished" },
    { taskId: "a", kind: "progress", text: "x".repeat(4001) },
  ])
    await assert.rejects(
      ops.execute("session.report", input, undefined, as("slot-1")),
      (error: Refusal) => error.status === 400,
      JSON.stringify(input),
    );
  await assert.rejects(
    ops.execute(
      "session.report",
      { taskId: "a", kind: "done", commit: "f".repeat(40) },
      undefined,
      as("slot-1"),
    ),
    (error: Refusal) => error.status === 409,
    "a commit the repository does not have",
  );

  const recorded = await ops.execute<{ changed: boolean }>(
    "session.report",
    progress,
    undefined,
    as("slot-1"),
  );
  assert.equal(recorded.changed, true);
  const before = dump(store);
  assert.equal(
    (
      await ops.execute<{ changed: boolean }>(
        "session.report",
        progress,
        undefined,
        as("slot-1"),
      )
    ).changed,
    false,
  );
  assert.deepEqual(dump(store), before, "a repeated report writes nothing");

  const commit = git(checkout, "rev-parse", "HEAD");
  const done = await ops.execute<{ report: { commit: string } }>(
    "session.report",
    { taskId: "a", kind: "done", commit },
    undefined,
    as("slot-1"),
  );
  assert.equal(done.report.commit, commit);
  await assert.rejects(
    ops.execute("session.report", progress, undefined, as("slot-1")),
    (error: Refusal) => error.status === 409,
    "done ends the attempt",
  );

  await bindTick(ops, "b", "slot-b2", 2);
  await assert.rejects(
    ops.execute(
      "session.report",
      { taskId: "b", kind: "progress", text: "Old." },
      undefined,
      as("slot-b"),
    ),
    (error: Refusal) => error.status === 409,
    "a replaced attempt",
  );
});

test("the caller identity is read only on the app's stdio MCP transport", async (t) => {
  // Nearby inputs: the same forged block over a transport that is not the
  // app's stdio server, a wrong schema version, and an over-long key.
  const { ops } = setup(t);
  await bindTick(ops, "a", "slot-1");
  const call = (meta: Record<string, unknown>) => ({
    jsonrpc: "2.0",
    id: 1,
    method: "tools/call",
    params: {
      name: "plans_report",
      arguments: { input: { taskId: "a", kind: "progress", text: "Hi." } },
      _meta: { "kirocrew.caller": meta },
    },
  });
  const good = { schemaVersion: 1, sessionKey: "dashboard:slot-1" };
  const forged = toolResult(await handleMcp(call(good), ops));
  assert.equal(forged.isError, true);
  assert.match(String(forged.content[0]?.text), /identity/);
  for (const meta of [
    { ...good, schemaVersion: 2 },
    { ...good, sessionKey: "dashboard:" + "x".repeat(600) },
  ])
    assert.equal(
      toolResult(await handleMcp(call(meta), ops, { attestedCaller: true }))
        .isError,
      true,
    );
  const attested = toolResult(
    await handleMcp(call(good), ops, { attestedCaller: true }),
  );
  assert.notEqual(attested.isError, true);
  assert.equal(attested.structuredContent?.changed, true);
});

test("the tick dispatches ready local leaves by rank, then graph order, within limits", async (t) => {
  // Nearby inputs: no delivery policy, a blocked dependent, an
  // unregistered repository, .avoozl.json's lanes and the machine's lanes.
  // Planning writes nothing.
  const tasks = [
    leaf("late", { rank: 5 }),
    leaf("deep"),
    leaf("prior", { status: "accepted" }),
    leaf("shallow"),
    leaf("after-shallow"),
    leaf("elsewhere", { repository: "other" }),
    leaf("urgent", { rank: 1 }),
  ];
  const edges = [
    { from: "prior", to: "deep", kind: "requires" },
    { from: "shallow", to: "after-shallow", kind: "requires" },
  ];
  const off = setup(t, { tasks, edges });
  assert.deepEqual(
    (await off.ops.execute<Tick>("workspace.tick", { sessions: [] })).dispatch,
    [],
    "no delivery policy, no readiness dispatch",
  );

  const { root, store, ops } = setup(t, {
    tasks,
    edges,
    lanes: { local: 4 },
    delivery: {},
  });
  store.setMeta("workspaceId", "registered-workspace");
  const before = dump(store),
    planned = await ops.execute<Tick>("workspace.tick", { sessions: [] });
  assert.deepEqual(dump(store), before, "planning a dispatch writes nothing");
  assert.deepEqual(
    planned.dispatch.map((d) => d.task),
    ["urgent", "late", "shallow", "deep"],
    "rank first, unset ranks last, then graph depth, then plan order",
  );
  fs.writeFileSync(
    path.join(root, ".avoozl.json"),
    JSON.stringify({ version: 1, lanes: { local: 2 }, delivery: {} }),
  );
  assert.deepEqual(
    (await ops.execute<Tick>("workspace.tick", { sessions: [] })).dispatch.map(
      (d) => d.task,
    ),
    ["urgent", "late"],
    ".avoozl.json's lanes.local counts as lanes",
  );
  const intent = found(planned.dispatch[0]);
  assert.deepEqual(
    { ...nativeDispatch(store, intent), brief: undefined },
    {
      task: "urgent",
      role: "worker",
      attempt: 1,
      title: "avoozl:urgent Task urgent",
      // Its worker lane, whose chat sits in the workspace's lane folder
      //.
      lane: {
        id: "worker-1",
        header: "avoozl lane · registered-workspace · worker 1",
        workspace: "registered-workspace",
      },
      folder: "Avoozl/registered-workspace",
      project: false,
      agent: "kirocrew-worker",
      checkout: storedRow<{ root: string }>(store, "repositories", "app").root,
      brief: undefined,
    },
  );
  assert.match(String(intent.brief), /worktree prepare urgent/);
  assert.match(String(intent.brief), /runner report urgent done/);
  assert.doesNotMatch(String(intent.brief), /--token/);

  fs.writeFileSync(
    path.join(root, ".avoozl.json"),
    JSON.stringify({ version: 1, lanes: { local: 4 }, delivery: {} }),
  );
  // The machine file's lanes win over .avoozl.json's.
  const xdg = temporaryDirectory("avoozl-lanes-"),
    saved = process.env.XDG_CONFIG_HOME;
  t.after(() => {
    if (saved === undefined) delete process.env.XDG_CONFIG_HOME;
    else process.env.XDG_CONFIG_HOME = saved;
  });
  process.env.XDG_CONFIG_HOME = xdg;
  fs.mkdirSync(path.join(xdg, "avoozl"));
  fs.writeFileSync(
    path.join(xdg, "avoozl", "config.json"),
    JSON.stringify({
      version: 1,
      lanes: { local: 1 },
      loop: { run: ["specs"] },
    }),
  );
  assert.deepEqual(
    (await ops.execute<Tick>("workspace.tick", { sessions: [] })).dispatch.map(
      (d) => d.task,
    ),
    ["urgent"],
    "this machine's lanes",
  );
  // Back to no machine lanes, with the loop still on.
  fs.writeFileSync(
    path.join(xdg, "avoozl", "config.json"),
    JSON.stringify({ version: 1, loop: { run: ["specs"] } }),
  );

  fs.writeFileSync(
    path.join(root, ".avoozl.json"),
    JSON.stringify({ version: 1, lanes: { local: 1 }, delivery: {} }),
  );
  await ops.execute<Tick>("workspace.tick", { sessions: [] });
  fs.writeFileSync(
    path.join(root, ".avoozl.json"),
    JSON.stringify({
      version: 1,
      lanes: { local: 2 },
      delivery: { retries: 99 },
    }),
  );
  const invalid = await ops.execute<Tick>("workspace.tick", { sessions: [] });
  assert.equal(invalid.policy.status, "invalid");
  assert.match(invalid.policy.error ?? "", /delivery\.retries/);
  assert.deepEqual(
    invalid.dispatch.map((d) => d.task),
    ["urgent"],
    "the last valid policy (one lane) still applies",
  );
});

test("a task with a live bound session is never dispatched twice", async (t) => {
  // Nearby inputs: a tick-opened session working, idle, and queued; a session
  // a conductor bound whose status Avoozl never reads; and a done report while
  // the session stays open.
  const { store, ops, checkout } = setup(t, {
    tasks: [leaf("a"), leaf("b"), leaf("c")],
    lanes: { local: 3 },
    delivery: {},
  });
  await bindTick(ops, "a", "slot-a");
  await ops.execute("session.bind", { taskId: "b", slot: "conductor-b" });
  for (const status of ["working", "idle", "queued"]) {
    const result = await ops.execute<Tick>("workspace.tick", {
      sessions: [{ target: "slot-a", status }],
    });
    assert.deepEqual(
      result.dispatch.map((d) => d.task),
      ["c"],
      status,
    );
  }
  await ops.execute(
    "session.report",
    { taskId: "a", kind: "done", commit: git(checkout, "rev-parse", "HEAD") },
    undefined,
    as("slot-a"),
  );
  const after = await ops.execute<Tick>("workspace.tick", {
    sessions: [{ target: "slot-a", status: "idle" }],
  });
  assert.deepEqual(
    after.dispatch.filter((d) => d.role === "worker").map((d) => d.task),
    ["c"],
  );
  assert.equal(deliveryOf(store, "a").state, "done");
});

test("a local worker opens with project false, whatever its chat folder", async (t) => {
  // Nearby inputs: folders not read (old cron), the folder not made yet, the
  // folder without and with a project directory (R88.2: the brief names the
  // worktree, so no folder project is needed and no notice is raised).
  const { root, store, ops } = setup(t, {
    tasks: [leaf("a")],
    lanes: { local: 1 },
    delivery: {},
  });
  const tick = (folders?: Record<string, boolean>) =>
    ops.execute<Tick>("workspace.tick", {
      sessions: [],
      ...(folders ? { folders } : {}),
    });
  const shapes: (Record<string, boolean> | undefined)[] = [
    undefined,
    {},
    { Avoozl: false, "Avoozl/app": false },
    { "Avoozl/app": true },
  ];
  for (const folders of shapes) {
    const result = await tick(folders),
      label = JSON.stringify(folders ?? null);
    assert.equal(result.dispatch[0]?.task, "a", label);
    assert.deepEqual(
      kirocrewConfiguration(store, found(result.dispatch[0])),
      {
        folder: `Avoozl/${path.basename(root)}`,
        project: false,
        agent: "kirocrew-worker",
      },
      label,
    );
    assert.ok(
      !result.notify?.some((n) =>
        /project directory/.test(String(n.title ?? "")),
      ),
      label,
    );
  }
});

test("a failed attempt retries on the same worktree, up to the bound, then opens a decision", async (t) => {
  // Nearby inputs: a blocked report, a session closed without a report, a
  // lost session, retries 0 (straight to a decision), and the decision
  // notified once.
  const { store, ops } = setup(t, {
    tasks: [leaf("a")],
    delivery: { retries: 2 },
  });
  const worktree = await ops.execute<Worktree>("worktree.prepare", {
    taskId: "a",
  });
  await bindTick(ops, "a", "slot-1");
  await ops.execute(
    "session.report",
    { taskId: "a", kind: "blocked", text: "Tests need a fixture." },
    undefined,
    as("slot-1"),
  );
  const retry = await ops.execute<Tick>("workspace.tick", {
    sessions: [{ target: "slot-1", status: "idle" }],
  });
  assert.equal(deliveryOf(store, "a").state, "failed");
  assert.deepEqual(
    retry.dispatch.map((d) => [d.task, d.attempt]),
    [["a", 2]],
  );
  assert.ok(String(retry.dispatch[0]?.brief).includes(worktree.path));
  assert.match(String(retry.dispatch[0]?.brief), /attempt 2/);
  assert.match(
    String(retry.dispatch[0]?.brief),
    /```text\nTests need a fixture\.\n```/,
  );
  // Kiro Crew returns the existing session for a name it already has, so a
  // retry must not reuse attempt 1's title.
  assert.equal(retry.dispatch[0]?.title, "avoozl:a attempt 2 Task a");

  await bindTick(ops, "a", "slot-2", 2);
  const closed = await ops.execute<Tick>("workspace.tick", {
    sessions: [
      { target: "slot-1", status: "idle" },
      { target: "slot-2", status: "closed" },
    ],
  });
  assert.deepEqual(
    closed.dispatch.map((d) => d.attempt),
    [3],
  );
  assert.match(
    String(closed.dispatch[0]?.brief),
    /session closed without a done report/,
  );

  await bindTick(ops, "a", "slot-3", 3);
  const sessions = [
    { target: "slot-1", status: "idle" },
    { target: "slot-2", status: "closed" },
    { target: "slot-3", status: "lost" },
  ];
  const past = await ops.execute<Tick>("workspace.tick", { sessions });
  // A third attempt opens a decision, not another worker.
  assert.deepEqual(past.dispatch, []);
  assert.equal(deliveryOf(store, "a").state, "decision");
  assert.equal(past.notify?.length, 1);
  assert.equal(past.notify?.[0]?.channel, "failure");
  const quiet = dump(store),
    again = await ops.execute<Tick>("workspace.tick", { sessions });
  assert.deepEqual([again.dispatch, again.notify], [[], []]);
  assert.deepEqual(dump(store), quiet, "a decision is raised once");

  const none = setup(t, { tasks: [leaf("a")], delivery: { retries: 0 } });
  await bindTick(none.ops, "a", "slot-1");
  const stop = await none.ops.execute<Tick>("workspace.tick", {
    sessions: [{ target: "slot-1", status: "closed" }],
  });
  assert.deepEqual(stop.dispatch, []);
  assert.equal(deliveryOf(none.store, "a").state, "decision");
});

test("a recorded failure stays failed when its closed session reads live again", async (t) => {
  // Nearby inputs: the reopened session idle past continueMinutes (no request), and
  // a later working status (still failed, attempt kept once).
  const { store, ops } = setup(t, {
    tasks: [leaf("a")],
    delivery: { continueMinutes: 1 },
  });
  await bindTick(ops, "a", "slot-1");
  await ops.execute<Tick>("workspace.tick", {
    sessions: [{ target: "slot-1", status: "closed" }],
  });
  const failed = deliveryOf(store, "a");
  assert.equal(failed.state, "failed");
  age(store, "slot-1", 30);
  const reopened = await ops.execute<Tick>("workspace.tick", {
    sessions: [{ target: "slot-1", status: "idle" }],
  });
  assert.deepEqual(reopened.messages, [], "a recorded attempt is not prompted");
  await ops.execute<Tick>("workspace.tick", {
    sessions: [{ target: "slot-1", status: "working" }],
  });
  const after = deliveryOf(store, "a");
  assert.equal(after.state, "failed");
  assert.deepEqual(after.attempts, failed.attempts);
});

test("a turns notice names a report refused for want of a caller identity", async (t) => {
  const { ops, idle } = await spentContinues(t);
  // No caller: the report is refused, as when Kiro Crew does not share the server.
  await assert.rejects(
    ops.execute("session.report", {
      taskId: "a",
      kind: "done",
      commit: "0".repeat(40),
    }),
    /caller|identity/,
  );
  const { notify } = await ops.execute<Tick>("workspace.tick", {
    sessions: idle,
  });
  assert.equal(notify?.length, 1);
  assert.match(noticeText(notify), /no caller identity came from Kiro Crew/);
});

test("a turns notice without a refused report names no identity cause", async (t) => {
  const { ops, idle } = await spentContinues(t);
  const { notify } = await ops.execute<Tick>("workspace.tick", {
    sessions: idle,
  });
  assert.equal(notify?.length, 1);
  assert.doesNotMatch(noticeText(notify), /caller identity/);
});

// Move the last continue `minutes` into the past.
function continuedAgo(store: Store, id: string, minutes: number) {
  const delivery = deliveryOf(store, id);
  store.put("task_deliveries", {
    ...delivery,
    continues: {
      ...delivery.continues,
      at: new Date(Date.now() - minutes * 60_000).toISOString(),
    },
  });
}

test("with continueAttempts 0 the turns decision opens once and stays", async (t) => {
  // Nearby inputs: cron ticks and page ticks (no script) after the decision.
  const { store, ops, idle } = await spentContinues(t);
  const counts: number[] = [];
  for (let i = 0; i < 3; i++)
    counts.push(
      (await ops.execute<Tick>("workspace.tick", { sessions: idle })).notify
        ?.length ?? 0,
    );
  assert.deepEqual(counts, [1, 0, 0]);
  assert.equal(deliveryOf(store, "a").decisionStage, "turns");
  await ops.execute<Tick>("workspace.tick", {});
  const held = deliveryOf(store, "a");
  assert.deepEqual(
    [held.state, held.decisionStage, held.checkpoint],
    ["decision", "turns", {}],
  );
});

test("a turn that ended gets continues at doubling delays, then needs you", async (t) => {
  // Nearby inputs: idle for less than continueMinutes, a tick without a
  // roster (the page), the doubled delay one minute short, a tick past the
  // bound, a new worktree commit, a session working for hours, and a
  // session waiting on its question.
  const { store, ops } = setup(t, {
    tasks: [leaf("a"), leaf("q")],
    lanes: { local: 1 },
    delivery: {
      timeboxMinutes: 10080,
      continueMinutes: 10,
      continueMaxMinutes: 15,
      continueAttempts: 2,
    },
  });
  const tree = await ops.execute<Worktree>("worktree.prepare", {
    taskId: "a",
  });
  await bindTick(ops, "a", "slot-1");
  const idle = [{ target: "slot-1", status: "idle" }],
    tick = () => ops.execute<Tick>("workspace.tick", { sessions: idle });
  await tick();
  age(store, "slot-1", 9);
  assert.deepEqual((await tick()).messages, [], "not due yet");
  age(store, "slot-1", 10);
  assert.deepEqual(
    (await ops.execute<Tick>("workspace.tick", {})).messages,
    [],
    "a tick without the roster sends nothing",
  );
  const first = await tick();
  assert.deepEqual(
    first.messages.map((m) => [m.slot, m.text]),
    [
      [
        "slot-1",
        "Avoozl task a: your turn ended before a done report. Continue in the same worktree. When you reach a stopping point, report done, blocked, question or wait.",
      ],
    ],
  );
  assert.deepEqual(first.dispatch, [], "a turn that ended never replaces");
  assert.equal(deliveryOf(store, "a").continues?.count, 1);
  assert.deepEqual((await tick()).messages, [], "one continue per delay");
  // The turn ended long before; the delay counts from the last continue.
  age(store, "slot-1", 600);
  // The second waits min(10 * 2, 15) = 15 minutes after the first.
  continuedAgo(store, "a", 14);
  assert.deepEqual((await tick()).messages, [], "the delay doubles");
  continuedAgo(store, "a", 15);
  assert.equal((await tick()).messages.length, 1, "capped at 15 minutes");
  continuedAgo(store, "a", 14);
  assert.deepEqual((await tick()).messages, []);
  assert.equal(deliveryOf(store, "a").state, "running");
  continuedAgo(store, "a", 15);
  const head = git(tree.path, "rev-parse", "HEAD");
  const spent = await tick();
  assert.deepEqual([spent.messages, spent.dispatch], [[], []]);
  const decided = deliveryOf(store, "a");
  assert.deepEqual(
    [decided.state, decided.decisionStage, decided.checkpoint],
    ["decision", "turns", { commit: head }],
  );
  assert.equal(spent.notify?.length, 1);
  assert.match(
    noticeText(spent.notify),
    new RegExp(
      `ended 2 times without progress\. Last checkpoint: commit ${head.slice(0, 7)}, report none`,
    ),
  );
  continuedAgo(store, "a", 600);
  const after = await tick();
  assert.deepEqual(
    [after.messages, after.dispatch, after.notify],
    [[], [], []],
    "no continue past the bound",
  );
  assert.equal(deliveryOf(store, "a").state, "decision");
  // A new commit in the worktree is progress: the wait ends and the count
  // starts over.
  fs.writeFileSync(path.join(tree.path, "work.txt"), "more\n");
  git(tree.path, "add", ".");
  git(tree.path, "commit", "-m", "More");
  const moved = await tick();
  assert.equal(deliveryOf(store, "a").state, "running");
  assert.equal(moved.messages.length, 1);
  assert.deepEqual(deliveryOf(store, "a").continues?.count, 1);

  const working = [{ target: "slot-1", status: "working" }];
  await ops.execute<Tick>("workspace.tick", { sessions: working });
  age(store, "slot-1", 6000);
  const busy = await ops.execute<Tick>("workspace.tick", { sessions: working });
  assert.deepEqual([busy.messages, busy.dispatch], [[], []]);

  const asking = setup(t, {
    tasks: [leaf("q")],
    delivery: { continueMinutes: 1 },
  });
  await bindTick(asking.ops, "q", "slot-q");
  await asking.ops.execute(
    "session.report",
    { taskId: "q", kind: "question", text: "Which format?" },
    undefined,
    as("slot-q"),
  );
  age(asking.store, "slot-q", 60);
  const question = await asking.ops.execute<Tick>("workspace.tick", {
    sessions: [{ target: "slot-q", status: "idle" }],
  });
  assert.deepEqual(question.messages, [], "a question needs no continue");
  assert.equal(question.notify?.length, 1);
  assert.match(noticeText(question.notify), /Which format\?/);
});

test("a newer report or a new worktree head resets the continue count", () => {
  const continues = { count: 2, at: "2026-11-23T12:00:00.000Z", head: "a1" };
  const report = (at: string) => ({ report: { kind: "progress", at } });
  assert.equal(
    unansweredContinues(report("2026-11-23T12:01:00.000Z"), continues),
    0,
  );
  assert.equal(
    unansweredContinues(report("2026-11-23T11:59:00.000Z"), continues),
    2,
  );
  assert.equal(unansweredContinues({}, continues, "b2"), 0);
  assert.equal(unansweredContinues({}, continues, "a1"), 2);
  assert.equal(unansweredContinues({}, continues, null), 2);
});

test("a working session with no recent progress reads stalled, and the tick leaves it alone", async (t) => {
  // Nearby inputs: a progress report inside stallMinutes, the same report
  // past it, and ten cron ticks over the stalled attempt.
  const { store, ops } = setup(t, {
    tasks: [leaf("a")],
    delivery: { stallMinutes: 30, timeboxMinutes: 10080 },
  });
  const first = await ops.execute<Tick>("workspace.tick", { cron: true });
  assert.deepEqual(
    first.dispatch.map((d) => d.task),
    ["a"],
  );
  await bindTick(ops, "a", "slot-1");
  const working = [{ target: "slot-1", status: "working" }],
    tick = () =>
      ops.execute<Tick>("workspace.tick", { sessions: working, cron: true }),
    limits = { ...DELIVERY_DEFAULTS, stallMinutes: 30 },
    state = () =>
      workerState(
        storedRow<SessionBinding>(store, "session_bindings", "slot-1"),
        limits,
        Date.now(),
      );
  await tick();
  age(store, "slot-1", 120);
  await ops.execute(
    "session.report",
    { taskId: "a", kind: "progress", text: "Halfway." },
    undefined,
    as("slot-1"),
  );
  assert.equal(state()?.state, "working", "a fresh report is progress");
  const binding = storedRow<SessionBinding>(
    store,
    "session_bindings",
    "slot-1",
  );
  const reportAt = new Date(Date.now() - 31 * 60_000).toISOString();
  store.put("session_bindings", {
    ...binding,
    report: { ...binding.report, at: reportAt },
  });
  const stalled = state();
  assert.deepEqual([stalled?.state, stalled?.reportAt], ["stalled", reportAt]);

  const attemptsOf = () =>
      store.get<Delivery>("task_deliveries", "a")?.attempts?.length ?? 0,
    attempts = attemptsOf(),
    requests = store.list("session_requests").length;
  for (let i = 0; i < 10; i++) {
    const result = await tick();
    assert.deepEqual(
      [result.messages, result.dispatch],
      [[], []],
      `tick ${i + 1} sends and starts nothing`,
    );
  }
  const after = storedRow<SessionBinding>(store, "session_bindings", "slot-1");
  assert.equal(after.interrupted, undefined, "no stop");
  assert.equal(after.status, "working");
  assert.equal(attemptsOf(), attempts, "no attempt opened");
  assert.equal(store.list("session_requests").length, requests);
  assert.equal(state()?.state, "stalled");
});

test("a worker time box pauses automatic handling without replacing it", async (t) => {
  const { store, ops } = setup(t, {
    tasks: [leaf("a")],
    delivery: {
      timeboxMinutes: 30,
      continueMinutes: 60,
      continueMaxMinutes: 60,
    },
  });
  await bindTick(ops, "a", "slot-1");
  age(store, "slot-1", 31);
  const idle = [{ target: "slot-1", status: "idle" }];
  const expired = await ops.execute<Tick>("workspace.tick", {
    sessions: idle,
  });
  assert.equal(deliveryOf(store, "a").state, "decision");
  assert.deepEqual(expired.dispatch, []);
  assert.equal(expired.messages.length, 1);
  assert.match(expired.messages[0]?.text ?? "", /30-minute time box/);
  assert.equal(expired.notify?.[0]?.channel, "decision");
  assert.match(
    String(expired.notify?.[0]?.title ?? ""),
    /reached its time box/,
  );

  const again = await ops.execute<Tick>("workspace.tick", { sessions: idle });
  assert.deepEqual([again.messages, again.notify], [[], []]);
});

test("after a restart, every session the cron opened is observed before any new dispatch", async (t) => {
  // Nearby inputs: no roster at all, a roster missing one live slot, a roster
  // missing only a finished slot, and an explicit session request.
  const { store, ops } = setup(t, {
    tasks: [leaf("a"), leaf("b"), leaf("c")],
    lanes: { local: 3 },
    delivery: {},
  });
  await bindTick(ops, "a", "slot-a");
  await bindTick(ops, "b", "slot-b");
  await ops.execute("session.request", {
    taskId: "c",
    repository: "app",
    agent: "kirocrew-worker",
  });
  const blind = await ops.execute<Tick>("workspace.tick", {});
  assert.deepEqual(blind.dispatch, []);
  assert.deepEqual(blind.held, {
    reason: "unobserved",
    slots: ["slot-a", "slot-b"],
  });
  const partial = await ops.execute<Tick>("workspace.tick", {
    sessions: [{ target: "slot-a", status: "working" }],
  });
  assert.deepEqual(partial.dispatch, []);
  assert.deepEqual(partial.held?.slots, ["slot-b"]);
  assert.equal(
    storedRow(store, "session_bindings", "slot-a").status,
    "working",
  );

  const seen = await ops.execute<Tick>("workspace.tick", {
    sessions: [
      { target: "slot-a", status: "working" },
      { target: "slot-b", status: "closed" },
    ],
  });
  assert.equal(seen.held, undefined);
  assert.deepEqual(
    seen.dispatch.map((d) => [d.task, d.attempt ?? 1]),
    [
      ["c", 1],
      ["b", 2],
    ],
  );
  const finished = await ops.execute<Tick>("workspace.tick", {
    sessions: [{ target: "slot-a", status: "working" }],
  });
  assert.equal(finished.held, undefined, "a closed slot need not be listed");
});

// This machine's config for one test: `loop` when given, none otherwise.
function machine(t: TestContext, loop: Record<string, unknown> | null) {
  const saved = process.env.XDG_CONFIG_HOME,
    xdg = temporaryDirectory("avoozl-loop-");
  t.after(() => (process.env.XDG_CONFIG_HOME = saved));
  process.env.XDG_CONFIG_HOME = xdg;
  fs.mkdirSync(path.join(xdg, "avoozl"));
  fs.writeFileSync(
    path.join(xdg, "avoozl", "config.json"),
    JSON.stringify({ version: 1, ...(loop ? { loop } : {}) }),
  );
}

test("with no loop in this machine's config the tick starts nothing, and next and the graph still answer", async (t) => {
  const issue = leaf("issue-7", {
      labeledIssue: { repository: "acme/app", number: 7 },
    }),
    { ops } = setup(t, {
      tasks: [leaf("a"), issue],
      lanes: { local: 4 },
      delivery: {},
    }),
    started = async () =>
      (await ops.execute<Tick>("workspace.tick", { sessions: [] })).dispatch
        .map((d) => d.task)
        .sort();
  machine(t, null);
  assert.deepEqual(await started(), []);
  assert.deepEqual(
    (await ops.execute<{ ready: { id: string }[] }>("runner.next", {})).ready
      .map((r) => r.id)
      .sort(),
    ["a", "issue-7"],
  );
  assert.ok(
    (await ops.execute<GraphView>("graph.view", {})).tasks.some(
      (x) => x.id === "a",
    ),
  );
  // Each kind loop.run names starts only that kind.
  machine(t, { run: ["issues"] });
  assert.deepEqual(await started(), ["issue-7"]);
  machine(t, { run: ["specs"] });
  assert.deepEqual(await started(), ["a"]);
});

test("loop in .avoozl.json is refused, naming the file", (t) => {
  const { root } = setup(t);
  fs.writeFileSync(
    path.join(root, ".avoozl.json"),
    JSON.stringify({ version: 1, loop: { run: ["specs"] } }),
  );
  assert.throws(
    () => workspaceConfig({ workspace: root }),
    /loop is set in .*\.avoozl\.json\. Put it in /,
  );
});

test("loop.run epics runs only the named specs and the specs they link", (t) => {
  machine(t, { run: ["epics"], epics: ["v2"] });
  const loop = found(machineLoop()),
    // parser is linked from v2; lexer from nothing.
    chain = (spec: string) => (spec === "parser" ? ["parser", "v2"] : [spec]);
  assert.equal(loopAllows(loop, { planId: "parser" }, chain), true);
  assert.equal(loopAllows(loop, { planId: "v2" }, chain), true);
  assert.equal(loopAllows(loop, { planId: "lexer" }, chain), false);
  assert.equal(
    loopAllows(loop, { labeledIssue: { number: 1 } }, chain),
    false,
    "issues need loop.run issues",
  );
  machine(t, { run: ["epics"] });
  assert.equal(machineLoop(), null, "epics with no loop.epics is refused");
});
