// A binding whose task is gone, or whose slot a newer binding holds, is
// closed once with why, so In flight drops it and the tick stops reading it.
import assert from "node:assert/strict";
import test from "node:test";
import { fixture } from "../../test/fixtures.ts";
import {
  closeStaleBindings,
  type SessionBinding,
} from "../session-bindings.ts";

const NOW = Date.parse("2026-11-30T12:00:00.000Z");

test("bindings of a gone task, and older bindings of a reused slot, are closed once", (t) => {
  const { store } = fixture(t),
    [task] = store.read().tasks;
  const bind = (
    id: string,
    taskId: string,
    slot: string,
    boundAt: string,
    extra = {},
  ) =>
    store.put("session_bindings", {
      id,
      slot,
      taskId,
      role: "worker",
      attempt: 1,
      source: "tick",
      boundAt,
      ...extra,
    });
  // A deleted task's session, still unread; its delivery outlived it.
  store.put("task_deliveries", {
    id: "deleted-task",
    taskId: "deleted-task",
    state: "decision",
  });
  bind("gone-1", "deleted-task", "lane-a", "2026-11-24T22:22:03.000Z");
  // The lane's chat moved on: the older binding reported, the newer runs.
  bind("old-1", task.id, "lane-b", "2026-11-24T22:00:00.000Z", {
    report: { kind: "done", commit: "abc" },
  });
  bind("new-1", task.id, "lane-b", "2026-11-25T10:00:00.000Z");
  // Already final, and the only binding of its slot: both left alone.
  bind("final-1", task.id, "lane-c", "2026-11-20T00:00:00.000Z", {
    status: "lost",
  });
  bind("live-1", task.id, "lane-d", "2026-11-25T11:00:00.000Z", {
    status: "working",
  });
  // A responder names its discussion, never a task: it stays open.
  bind("respond-1", "discussion-12", "lane-e", "2026-11-25T12:00:00.000Z", {
    role: "responder",
  });
  assert.deepEqual(closeStaleBindings(store, store.read(), NOW).sort(), [
    "gone-1",
    "old-1",
  ]);
  const get = (id: string) =>
    store.get<SessionBinding & { closedFor?: string }>("session_bindings", id);
  assert.deepEqual(
    [get("gone-1")?.status, get("gone-1")?.closedFor],
    ["closed", "task-gone"],
  );
  assert.deepEqual(
    [get("old-1")?.status, get("old-1")?.closedFor],
    ["closed", "superseded"],
  );
  assert.equal(get("old-1")?.report?.kind, "done", "its report stays");
  assert.equal(get("new-1")?.status, undefined);
  assert.equal(get("final-1")?.status, "lost");
  assert.equal(get("live-1")?.status, "working");
  assert.equal(get("respond-1")?.status, undefined);
  // A second pass closes nothing more.
  assert.deepEqual(closeStaleBindings(store, store.read(), NOW), []);
});
