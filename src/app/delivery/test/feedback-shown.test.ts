// The task shows its feedback (pf-4.2, PF6, §D3, §D5): task.detail lists
// each item routed to the task, oldest first, with its author, link, time,
// state, reason and answer; plan.get lists the spec issue comments that
// name no task (state `spec`), and no other spec's.
import assert from "node:assert/strict";
import test from "node:test";
import { Operations } from "../../api/operations.ts";
import { fixture } from "../../test/fixtures.ts";
import type { FeedbackRow, FeedbackShown } from "../feedback-routing.ts";

const REPO = "example/code";
const row = (key: string, extra: Partial<FeedbackRow>): FeedbackRow => ({
  id: `${REPO}#${key}`,
  taskId: "a",
  spec: "s",
  source: { kind: "pull", number: 41 },
  kind: "comment",
  author: "dana",
  role: "writer",
  at: "2026-11-25T10:00:00Z",
  url: `https://github.com/${REPO}/pull/41#${key}`,
  body: `Text of ${key}.`,
  commit: null,
  state: "delivered",
  reason: null,
  deliveredAt: "2026-11-25T10:01:00Z",
  editedAfter: false,
  answer: null,
  ...extra,
});

test("task.detail and plan.get list the feedback each shows", async (t) => {
  const { root, store } = fixture(t),
    data = store.read();
  store.initialize({
    ...data,
    tasks: [
      {
        id: "a",
        title: "a",
        scope: "s",
        status: "planned",
        track: "s",
        kind: "leaf",
        tags: [],
        acceptance: ["Done."],
        planId: "s",
      },
    ],
  });
  store.put("plans", { id: "s", spec: "s" });
  for (const r of [
    row("comment:2", {
      at: "2026-11-25T11:00:00Z",
      author: "pat",
      role: null,
      state: "shown",
      reason: "not a writer, approver or listed bot",
      deliveredAt: null,
    }),
    row("line:1", {
      kind: "line",
      editedAfter: true,
      answer: "fixed",
      answerNote: "Done in the parser.",
    }),
    row("comment:3", {
      taskId: null,
      source: { kind: "issue", number: 7 },
      state: "spec",
      deliveredAt: null,
    }),
    row("comment:4", {
      taskId: null,
      spec: "other",
      source: { kind: "issue", number: 8 },
      state: "spec",
      deliveredAt: null,
    }),
  ])
    store.put("pr_feedback", r);
  const ops = new Operations(store, { workspaceRoot: root });
  const { feedback } = await ops.execute<{ feedback: FeedbackShown[] }>(
    "task.detail",
    { id: "a" },
  );
  assert.deepEqual(
    feedback.map((item) => [item.key, item.state]),
    [
      ["line:1", "delivered"],
      ["comment:2", "shown"],
    ],
  );
  assert.deepEqual(feedback[0], {
    key: "line:1",
    kind: "line",
    source: { kind: "pull", number: 41 },
    author: "dana",
    url: `https://github.com/${REPO}/pull/41#line:1`,
    at: "2026-11-25T10:00:00Z",
    body: "Text of line:1.",
    state: "delivered",
    reason: null,
    editedAfter: true,
    answer: "fixed",
    answerNote: "Done in the parser.",
  });
  assert.equal(feedback[1].reason, "not a writer, approver or listed bot");
  const plan = await ops.execute<{ feedback: FeedbackShown[] }>("plan.get", {
    id: "s",
  });
  assert.deepEqual(
    plan.feedback.map((item) => [item.key, item.source.number]),
    [["comment:3", 7]],
  );
});
