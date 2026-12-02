// Task stall-4.2: Needs you rows of stage `turns`, a second vanish and a
// refused fallback show the text of workerStateText (stalled-workers §D10).
import assert from "node:assert/strict";
import test from "node:test";
import { workerStateText } from "../../delivery/worker-state-text.ts";
import { fixture } from "../../test/fixtures.ts";
import { conflictsView } from "../page-views.ts";

const AT = "2026-12-01T16:30:00.000Z";
const checkpoint = { commit: "abcdef1234", report: "Halfway", at: AT };

function rowFor(
  t: Parameters<typeof fixture>[0],
  delivery: Record<string, unknown>,
) {
  const { store } = fixture(t),
    task = store.read().tasks[0];
  store.put("session_bindings", {
    id: "s1",
    slot: "s1",
    taskId: task.id,
    role: "worker",
    attempt: 1,
    source: "tick",
    title: null,
    boundAt: AT,
    status: "closed",
    statusAt: AT,
  });
  store.put("task_deliveries", {
    id: task.id,
    taskId: task.id,
    updatedAt: AT,
    ...delivery,
  });
  const [item] = conflictsView(store, store.read()).items.filter(
    (row) => row.taskId === task.id,
  );
  return item;
}

for (const [stage, extra] of [
  ["turns", { continues: { count: 3, at: AT } }],
  ["vanished", {}],
] as const)
  test(`a ${stage} decision shows the words of workerStateText`, (t) => {
    const item = rowFor(t, {
        state: "decision",
        decisionStage: stage,
        checkpoint,
        ...extra,
      }),
      text = workerStateText(
        {
          state: "needs-you",
          since: AT,
          stage,
          ...(stage === "turns" ? { n: 3 } : {}),
          checkpoint,
        },
        { now: Date.now() },
      );
    assert.equal(item?.detail, `${text.cause} ${text.next}`);
    assert.match(String(item?.detail), /Last checkpoint: commit abcdef1/);
  });

test("a refused fallback shows the words of workerStateText", (t) => {
  const item = rowFor(t, {
    state: "quota",
    quota: {
      at: AT,
      slot: "s1",
      attempt: 1,
      primary: "claude-code",
      resetAt: "2026-12-01T17:30:00.000Z",
      fallback: "codex",
      refusal: "is not approved on this machine",
    },
  });
  assert.equal(item?.reason, "fallback-refused");
  assert.match(
    String(item?.detail),
    /^claude-code hit its usage limit\. Fallback codex is not approved on this machine\. Approve it in Settings › Models\. Retrying claude-code at /,
  );
});
