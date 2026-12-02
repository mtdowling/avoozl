// Task 41.1: the scheduler for spec drivers. Unblock ranking, repository-wide
// path holds and the branch-only release rule (R102.3). Workspaces are
// scratch copies.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import type { TestContext } from "node:test";
import { Operations } from "../../api/operations.ts";
import { Store } from "../../store/store.ts";
import { branchOnly, scheduleReady } from "../spec-scheduler.ts";
import { snapshot } from "../../test/fixtures.ts";
import { temporaryDirectory } from "../../test/temporary.ts";
import { loopOn } from "../../test/fixtures.ts";
import type { TickResult } from "../../test/view-shapes.ts";
import type { Edge, Task } from "../../../types.ts";

// The tick starts and lands work only with the server loop on.
loopOn();

const leaf = (id: string, extra: Partial<Task> = {}): Task => ({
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

const ids = (tasks: { id: string }[]) => tasks.map((task) => task.id);

test("ranking: more unblocked first within a rank; pins and ranks stay first", () => {
  const tasks = [
      leaf("pin2"),
      leaf("pin1"),
      leaf("urgent", { rank: 1 }),
      leaf("few"),
      leaf("many"),
      leaf("x"),
      leaf("y"),
      leaf("z"),
    ],
    data = {
      ...snapshot(),
      tasks,
      edges: [
        { from: "many", to: "x", kind: "requires" },
        { from: "x", to: "y", kind: "requires" },
        { from: "few", to: "z", kind: "sequence" },
        { from: "pin1", to: "z", kind: "requires" },
        { from: "pin1", to: "y", kind: "requires" },
      ],
    };
  const { order, notes } = scheduleReady({
    data,
    candidates: tasks.slice(0, 5),
    pinned: new Set(["pin2", "pin1"]),
  });
  assert.deepEqual(order, ["pin2", "pin1", "urgent", "many", "few"]);
  assert.equal(notes.get("many"), "Next: unblocks 2 tasks.");
  assert.equal(notes.get("few"), "Next: unblocks 1 task.");
  assert.equal(notes.has("urgent"), false);
});

test("a branch-only prerequisite releases only its own spec's work in its repository", () => {
  const onBranch = {
      commit: "a".repeat(40),
      into: "avoozl/spec-a/work",
      branch: "avoozl/a",
    },
    tasks = [
      leaf("verified", {
        planId: "spec-a",
        status: "accepted",
        integration: onBranch,
      }),
      leaf("landed", {
        planId: "spec-a",
        status: "accepted",
        integration: { ...onBranch, into: "main" },
      }),
      leaf("same-spec", { planId: "spec-a" }),
      leaf("cross-spec", { planId: "spec-b" }),
      leaf("cross-repo", { planId: "spec-a", repository: "lib" }),
      leaf("after-landed", { planId: "spec-b" }),
    ],
    edges = [
      { from: "verified", to: "same-spec", kind: "requires" },
      { from: "verified", to: "cross-spec", kind: "requires" },
      { from: "verified", to: "cross-repo", kind: "sequence" },
      { from: "landed", to: "after-landed", kind: "requires" },
    ];
  assert.equal(branchOnly(tasks[0], "main"), true);
  assert.equal(branchOnly(tasks[1], "main"), false);
  assert.equal(branchOnly(tasks[0], "avoozl/spec-a/work"), false);
  const { order, held } = scheduleReady({
    data: { ...snapshot(), tasks, edges },
    candidates: tasks.slice(2),
  });
  assert.deepEqual(order, ["same-spec", "after-landed"]);
  assert.match(held.get("cross-spec") ?? "", /Waits for verified to land/);
  assert.match(held.get("cross-repo") ?? "", /Waits for verified to land/);
});

// A workspace with a real checkout `app`, a tick-run delivery policy and
// the given tasks.
function workspace(
  t: TestContext,
  { tasks, edges = [] }: { tasks: Task[]; edges?: Edge[] },
) {
  const root = temporaryDirectory("avoozl-scheduler-"),
    checkout = path.join(root, "app");
  fs.mkdirSync(checkout);
  const git = (...args: string[]) =>
    execFileSync("git", args, { cwd: checkout });
  git("init", "-q", "-b", "main");
  git("config", "user.name", "Test");
  git("config", "user.email", "test@example.com");
  fs.writeFileSync(path.join(checkout, "README.md"), "app\n");
  git("add", ".");
  git("commit", "-q", "-m", "Start");
  const store = new Store(path.join(root, "workspace.sqlite"));
  t.after(() => store.close());
  store.initialize({ ...snapshot(), tasks, edges });
  store.put("repositories", {
    id: "app",
    root: fs.realpathSync.native(checkout),
    baseBranch: "main",
  });
  fs.writeFileSync(
    path.join(root, ".avoozl.json"),
    JSON.stringify({ version: 1, lanes: { local: 4 }, delivery: {} }),
  );
  return { root, store, ops: new Operations(store, { workspaceRoot: root }) };
}

const dispatched = async (ops: Operations) =>
  (
    await ops.execute<TickResult>("workspace.tick", { sessions: [] })
  ).dispatch.map((d) => d.task);

test("the tick dispatches the leaf that unblocks more first, within a rank", async (t) => {
  const { ops } = workspace(t, {
    tasks: [
      leaf("few"),
      leaf("many"),
      leaf("x"),
      leaf("y"),
      leaf("top", { rank: 1 }),
    ],
    edges: [
      { from: "many", to: "x", kind: "requires" },
      { from: "many", to: "y", kind: "requires" },
    ],
  });
  assert.deepEqual(await dispatched(ops), ["top", "many", "few"]);
});

test("a full repository's ready leaves are deferred, and other repositories keep their order", () => {
  const tasks = [
      leaf("a-first", { repository: "app" }),
      leaf("b-first", { repository: "lib" }),
      leaf("a-second", { repository: "app" }),
    ],
    data = {
      ...snapshot(),
      tasks,
      edges: [{ from: "a-first", to: "a-second", kind: "requires" }],
    },
    congested = new Map([["app", "Waiting for app to land."]]);
  const open = scheduleReady({ data, candidates: tasks.slice(0, 2) });
  assert.deepEqual(open.order, ["a-first", "b-first"]);
  const full = scheduleReady({
    data,
    candidates: tasks.slice(0, 2),
    congested,
  });
  assert.deepEqual(full.order, ["b-first"]);
  assert.deepEqual(
    [...full.deferred],
    [["a-first", "Waiting for app to land."]],
  );
  assert.equal(full.held.size, 0);
});

// A workspace with a second repository `lib`, and a finished patch of each
// `waiting` task in `app`, verified and waiting on landing. `app-next`
// unblocks `after`, so it ranks before `lib-next` when `app` takes claims.
function busyWorkspace(t: TestContext, waiting: string[]) {
  const made = workspace(t, {
    tasks: [
      ...waiting.map((id) => leaf(id)),
      leaf("app-next"),
      leaf("lib-next", { repository: "lib" }),
      leaf("after", { repository: "lib" }),
    ],
    edges: [{ from: "app-next", to: "after", kind: "requires" }],
  });
  const app = made.store.get<{ root: string }>("repositories", "app");
  made.store.put("repositories", {
    id: "lib",
    root: app?.root,
    baseBranch: "main",
  });
  for (const id of waiting)
    made.store.put("task_deliveries", {
      id,
      taskId: id,
      state: "verified",
      attempts: [],
    });
  return made;
}

test("the tick starts no new work in a repository with a full queue, and starts it once a patch lands", async (t) => {
  const { store, ops } = busyWorkspace(t, ["p1", "p2", "p3"]);
  assert.deepEqual(await dispatched(ops), ["lib-next"]);
  // A patch lands: the queue is under the limit and the top leaf is claimed.
  store.put("task_deliveries", {
    id: "p3",
    taskId: "p3",
    state: "integrated",
    attempts: [],
  });
  assert.deepEqual((await dispatched(ops)).slice(0, 1), ["app-next"]);
});

test("a deferred leaf stays ready and says why, and is not claimed", async (t) => {
  const { ops } = busyWorkspace(t, ["p1", "p2", "p3"]),
    view = await ops.execute<{
      ready: { id: string; waiting?: string }[];
    }>("runner.next", {});
  assert.deepEqual(
    view.ready.map((row) => [row.id, Boolean(row.waiting)]),
    [
      ["app-next", true],
      ["lib-next", false],
    ],
  );
  assert.match(
    view.ready[0].waiting ?? "",
    /3 finished patches are waiting on checks or landing/,
  );
});

test("landingQueueLimit 0 turns the hold off", async (t) => {
  const { root, ops } = busyWorkspace(t, ["p1", "p2", "p3"]);
  fs.writeFileSync(
    path.join(root, ".avoozl.json"),
    JSON.stringify({
      version: 1,
      lanes: { local: 4 },
      delivery: { landingQueueLimit: 0 },
    }),
  );
  assert.deepEqual((await dispatched(ops)).slice(0, 1), ["app-next"]);
});
