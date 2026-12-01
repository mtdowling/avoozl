// Task 31.1: Stop all agents (design §4.11, Requirement 64.12-64.16). A
// person's full stop pauses everything, stops each running session Avoozl
// opened, keeps worktrees, and marks each attempt "Interrupted by stop";
// Resume starts each again on the same worktree, agent and model.
import assert from "node:assert/strict";
import path from "node:path";
import test, { type TestContext } from "node:test";
import { openStops } from "../flow.ts";
import {
  INTERRUPTED,
  deliveryPolicy,
  liveAttempt,
  planReadyDispatches,
  planReviewDispatches,
  reconcileDeliveries,
} from "../../delivery/delivery.ts";
import { groupedCall } from "../../mcp/mcp-tools.ts";
import { Operations } from "../../api/operations.ts";
import { Store } from "../../store/store.ts";
import { snapshot } from "../../test/fixtures.ts";
import { temporaryDirectory } from "../../test/temporary.ts";
import { leaf as fixtureLeaf } from "../../test/delivery-fixture.ts";
import { withStatus } from "../../test/refusal.ts";
import { found, storedRow } from "../../test/view-shapes.ts";
import type { SessionBinding } from "../../sessions/session-bindings.ts";
import type { NotificationRow } from "../../tick/notifications.ts";
import type { Task } from "../../../types.ts";

// A binding a full stop marked, and a task's delivery record.
type Bound = SessionBinding & { interrupted?: { stop: string } };
interface Delivery {
  state: string;
  attempts: { attempt: number; outcome: string; cause?: string }[];
}
// What flow.stop answers for a full stop.
interface Stopped {
  stop: {
    id: string;
    full: boolean;
    scope: string;
    manual: boolean;
    by: unknown;
    sessions: {
      slot: string;
      stopped: boolean;
      model?: string;
      error?: string;
    }[];
  };
}

const leaf = (id: string, extra: Partial<Task> = {}) =>
  fixtureLeaf(id, { repository: "r1", ...extra });

const binding = (
  slot: string,
  taskId: string,
  extra: Record<string, unknown> = {},
) => ({
  id: slot,
  slot,
  taskId,
  role: "worker",
  attempt: 1,
  source: "tick",
  status: "working",
  title: `avoozl:${taskId} Task ${taskId}`,
  boundAt: "2026-11-13T00:00:00Z",
  ...extra,
});

function setup(t: TestContext, { refuse = new Set<string>() } = {}) {
  const root = temporaryDirectory("avoozl-full-stop-"),
    store = new Store(path.join(root, "workspace.sqlite")),
    stopped: string[] = [];
  t.after(() => store.close());
  store.initialize({
    ...snapshot(),
    tasks: [leaf("a1"), leaf("a2"), leaf("a3"), leaf("b1")],
    edges: [],
  });
  store.put("repositories", {
    id: "r1",
    root: temporaryDirectory("avoozl-r1-"),
  });
  // a1: a running worker the tick opened, on its own model.
  store.put("session_bindings", binding("s-a1", "a1", { model: "model-a1" }));
  // a2: a checks session the tick opened on a done delivery.
  store.put("task_deliveries", {
    id: "a2",
    taskId: "a2",
    state: "done",
    commit: "c".repeat(40),
    attempts: [
      { attempt: 1, slot: "s-a2", outcome: "done", commit: "c".repeat(40) },
    ],
  });
  store.put(
    "session_bindings",
    binding("s-a2", "a2", {
      status: "closed",
      report: { kind: "done", commit: "c".repeat(40) },
    }),
  );
  store.put(
    "session_bindings",
    binding("s-a2-v", "a2", { role: "review:c", commit: "c".repeat(40) }),
  );
  // a3: a Crew Mode conductor's worker; Avoozl did not open it.
  store.put("session_bindings", binding("s-a3", "a3", { source: "conductor" }));
  // b1: a worker Kiro Crew refuses to stop.
  store.put("session_bindings", binding("s-b1", "b1"));
  const ops = new Operations(store, {
    workspaceRoot: root,
    sessionStopper: async (slot: string) => {
      if (refuse.has(slot))
        throw Error("Kiro Crew refused the session stop (404).");
      stopped.push(slot);
    },
  });
  return { root, store, ops, stopped };
}

test("stop_all stops every agent; stop_line never does; only where sessions can be stopped", async (t) => {
  const { store, stopped } = setup(t);
  assert.deepEqual(
    groupedCall("plans_control", {
      action: "stop_all",
      input: { reason: "x" },
    }),
    { operation: "flow.stop", input: { reason: "x", full: true } },
  );
  assert.deepEqual(
    groupedCall("plans_session", {
      action: "stop_line",
      input: { scope: "all", reason: "x", full: true },
    }),
    { operation: "flow.stop", input: { scope: "all", reason: "x" } },
  );
  // The CLI without the app backend has no session stopper.
  const local = new Operations(store, {});
  await assert.rejects(
    local.execute("flow.stop", { full: true, reason: "x" }, undefined, {
      local: true,
    }),
    withStatus(409, /Avoozl page/),
  );
  assert.equal(openStops(store).length, 0);
  assert.deepEqual(stopped, []);
  assert.equal(
    storedRow<Bound>(store, "session_bindings", "s-a1").interrupted,
    undefined,
  );
});

test("an agent tool's full stop names the agent", async (t) => {
  const { ops, stopped } = setup(t);
  const { stop } = await ops.execute<Stopped>(
    "flow.stop",
    { full: true, reason: "x" },
    undefined,
    { caller: { sessionKey: "chat-1" }, mcp: true },
  );
  assert.deepEqual(stop.by, { kind: "agent", name: "session:chat-1" });
  assert.deepEqual(stopped.sort(), ["s-a1", "s-a2-v", "s-b1"]);
});

test("a full stop stops each running chat Avoozl opened and marks it interrupted", async (t) => {
  const { store, ops, stopped } = setup(t, { refuse: new Set(["s-b1"]) });
  const { stop } = await ops.execute<Stopped>("flow.stop", {
    full: true,
    reason: "runaway agents",
  });
  assert.equal(stop.full, true);
  assert.equal(stop.scope, "all");
  assert.equal(stop.manual, true);
  assert.deepEqual(stop.by, { kind: "person", name: "dashboard" });
  assert.deepEqual(stopped.sort(), ["s-a1", "s-a2-v"]);
  const bySlot = Object.fromEntries(stop.sessions.map((s) => [s.slot, s]));
  assert.deepEqual(Object.keys(bySlot).sort(), ["s-a1", "s-a2-v", "s-b1"]);
  assert.equal(bySlot["s-a1"].stopped, true);
  assert.equal(bySlot["s-a1"].model, "model-a1");
  assert.equal(bySlot["s-b1"].stopped, false);
  assert.match(bySlot["s-b1"].error ?? "", /refused/);

  const a1 = storedRow<Bound>(store, "session_bindings", "s-a1");
  assert.equal(a1.interrupted?.stop, stop.id);
  assert.equal(liveAttempt(a1), false);
  assert.equal(
    storedRow<Bound>(store, "session_bindings", "s-a2-v").interrupted?.stop,
    stop.id,
  );
  // Refused and not Avoozl's: left alone.
  assert.equal(
    storedRow<Bound>(store, "session_bindings", "s-b1").interrupted,
    undefined,
  );
  assert.equal(
    storedRow<Bound>(store, "session_bindings", "s-a3").interrupted,
    undefined,
  );

  const delivery = storedRow<Delivery>(store, "task_deliveries", "a1");
  assert.equal(delivery.state, "interrupted");
  assert.deepEqual(
    delivery.attempts.map((a) => [a.attempt, a.outcome, a.cause]),
    [[1, "interrupted", INTERRUPTED]],
  );
  assert.equal(store.get("task_deliveries", "b1"), null);
  assert.ok(
    store
      .list<NotificationRow>("app_notifications")
      .some((n) => /All agents stopped/.test(n.payload.title)),
  );

  // The tick neither requests a check-in nor counts the stopped chat as a failure,
  // and nothing new starts, checks and reviews included.
  const policy = deliveryPolicy({
    delivery: { retries: 0, continueMinutes: 1 },
  });
  const { messages } = await reconcileDeliveries(store, policy, {
    script: true,
    now: Date.parse("2026-11-14T00:00:00Z"),
  });
  assert.ok(!messages.some((m) => m.slot === "s-a1"));
  assert.equal(
    storedRow<Delivery>(store, "task_deliveries", "a1").state,
    "interrupted",
  );
  assert.deepEqual(planReadyDispatches(store, policy), []);
  assert.deepEqual(planReviewDispatches(store, policy), []);
  const view = await ops.execute<{
    stops: { id: string; full?: boolean; sessions: unknown[] }[];
  }>("flow.view", {});
  assert.ok(
    view.stops.some(
      (s) => s.id === stop.id && s.full && s.sessions.length === 3,
    ),
  );
});

test("Resume starts each interrupted task again on the same branch and model", async (t) => {
  const { store, ops } = setup(t);
  store.put("task_worktrees", {
    id: "a1",
    taskId: "a1",
    repository: "r1",
    path: "/tmp/wt-a1",
    branch: "avoozl/a1",
  });
  const { stop } = await ops.execute<Stopped>("flow.stop", {
    full: true,
    reason: "pause",
  });
  await ops.execute("flow.resume", { stopId: stop.id }, undefined, {
    mcp: true,
  });
  assert.equal(
    storedRow<Delivery>(store, "task_deliveries", "a1").state,
    "failed",
  );
  const policy = deliveryPolicy({
    lanes: { local: 5 },
    delivery: { retries: 0 },
    roles: { worker: { model: "policy-model", agent: "policy-agent" } },
  });
  // A stop counts as ended only once a later status read confirms it (SW2.2).
  assert.ok(!planReadyDispatches(store, policy).some((d) => d.task === "a1"));
  // Kiro Crew keeps a stopped chat: the read it can give is idle.
  await ops.execute("session.status", { slot: "s-a1", status: "idle" });
  const dispatch = planReadyDispatches(store, policy).find(
    (d) => d.task === "a1",
  );
  assert.ok(dispatch, "a1 is dispatched again");
  assert.equal(dispatch.attempt, 2);
  assert.equal(dispatch.model, "model-a1");
  const brief = found(dispatch.brief, "the brief");
  assert.match(brief, /Resume in \/tmp\/wt-a1/);
  assert.match(brief, /Interrupted by stop/);
  assert.match(brief, /git status/);
  // The interrupted attempt spent no retry: retries 0 still allows it.
  assert.ok(
    !storedRow<Delivery>(store, "task_deliveries", "a1").attempts.some(
      (a) => a.outcome === "failed",
    ),
  );
  // The review session opens again once the stop is resumed.
  assert.ok(planReviewDispatches(store, policy).some((d) => d.task === "a2"));
});
