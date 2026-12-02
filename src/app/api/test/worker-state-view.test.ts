// Task stall-4.1: deliveryView sends `workerState` on each worker session
// and a `quota` state for a task in a quota limit with no live session
// (stalled-workers §D10).
import assert from "node:assert/strict";
import test from "node:test";
import { fixture } from "../../test/fixtures.ts";
import { deliveryView } from "../page-views.ts";

const AT = new Date(Date.now() - 5 * 60000).toISOString();
const binding = (taskId: string, extra: Record<string, unknown>) => ({
  id: `s-${taskId}`,
  slot: `s-${taskId}`,
  taskId,
  role: "worker",
  attempt: 1,
  source: "tick",
  title: null,
  boundAt: AT,
  statusAt: AT,
  ...extra,
});

test("a session carries its worker state, and a quota limit with no session gets a row state", (t) => {
  const { store } = fixture(t),
    task = store.read().tasks[0];
  store.put("session_bindings", binding(task.id, { status: "idle" }));
  const [item] = deliveryView(store, store.read()).items;
  assert.equal(item?.quota, null);
  assert.equal(item?.sessions[0]?.workerState?.state, "turn-ended");

  // The session ended on a quota limit: no live session, one row state.
  store.put("session_bindings", binding(task.id, { status: "closed" }));
  store.put("task_deliveries", {
    id: task.id,
    taskId: task.id,
    state: "quota",
    quota: { at: AT, slot: `s-${task.id}`, attempt: 1, primary: "claude-code" },
  });
  const [limited] = deliveryView(store, store.read()).items;
  assert.equal(limited?.sessions[0]?.workerState, null);
  assert.equal(limited?.quota?.state, "quota-retry");
  assert.equal(limited?.quota?.primary, "claude-code");
});
