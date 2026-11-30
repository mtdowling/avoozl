// Feedback items in `pr_feedback` (pf-2.2): keys, one row per item, edits
// after delivery, empty reviews, and the demo rows' shape.
import assert from "node:assert/strict";
import path from "node:path";
import test from "node:test";
import type { PullFeedback } from "../../github/github.ts";
import { Store } from "../../store/store.ts";
import { demoConfig, installDemo } from "../../test/demo-fixture.ts";
import { fixture } from "../../test/fixtures.ts";
import { temporaryDirectory } from "../../test/temporary.ts";
import {
  type FeedbackRow,
  keepFeedback,
  pendingFeedback,
} from "../feedback-routing.ts";

const REPO = "example/code",
  SOURCE = { kind: "pull", number: 41 } as const,
  OWNER = { taskId: "sample-task", spec: "config" };
const written = (body: string, at: string, editedAt: string | null = null) => ({
  id: "77",
  body,
  url: "u",
  login: "dana",
  authorType: "User",
  editedAt,
  minimized: false,
  commit: "c1",
  at,
});
// A pull request's feedback where a review, a line comment and a
// conversation comment all carry GitHub ID 77.
function read({
  review = "Rename this.",
  comment = "Looks close.",
  commentEdited = null as string | null,
} = {}): PullFeedback {
  return {
    number: 41,
    url: "u",
    updatedAt: "2026-11-25T10:00:00Z",
    head: "c1",
    base: "main",
    mergeable: "MERGEABLE",
    autoMerge: false,
    mergeState: null,
    reviewDecision: null,
    baseHead: null,
    checks: [],
    reviews: [
      { ...written(review, "2026-11-25T09:00:00Z"), state: "COMMENTED" },
    ],
    comments: [
      {
        ...written(comment, "2026-11-25T09:30:00Z", commentEdited),
        commit: null,
      },
    ],
    threads: [
      {
        id: "t1",
        resolved: false,
        outdated: true,
        path: "src/parse.ts",
        line: null,
        originalLine: 88,
        comments: [written("Accept `colour`.", "2026-11-25T09:00:00Z")],
      },
    ],
  };
}
const ids = (rows: FeedbackRow[]) => rows.map((row) => row.id).sort();

test("a review, a line comment and a comment with one GitHub ID get three keys", (t) => {
  const { store } = fixture(t),
    rows = keepFeedback(store, REPO, SOURCE, read(), OWNER);
  assert.deepEqual(ids(rows), [
    "example/code#comment:77",
    "example/code#line:77",
    "example/code#review:77",
  ]);
  const line = store.get<FeedbackRow>("pr_feedback", "example/code#line:77");
  assert.equal(line?.state, "pending");
  assert.equal(line?.path, "src/parse.ts");
  assert.equal(line?.originalLine, 88);
  assert.equal(line?.outdated, true);
  assert.equal(line?.taskId, "sample-task");
  assert.equal(
    store.get<FeedbackRow>("pr_feedback", "example/code#review:77")
      ?.reviewState,
    "COMMENTED",
  );
});

test("an item read twice keeps one row", (t) => {
  const { store } = fixture(t);
  keepFeedback(store, REPO, SOURCE, read(), OWNER);
  keepFeedback(store, REPO, SOURCE, read({ comment: "Looks done." }), OWNER);
  assert.equal(store.list("pr_feedback").length, 3);
  assert.equal(
    store.get<FeedbackRow>("pr_feedback", "example/code#comment:77")?.body,
    "Looks done.",
  );
});

test("a delivered item edited afterward is marked and not sent again", (t) => {
  const { store } = fixture(t),
    id = "example/code#comment:77";
  keepFeedback(store, REPO, SOURCE, read(), OWNER);
  const row = store.get<FeedbackRow>("pr_feedback", id);
  assert.ok(row);
  store.put("pr_feedback", {
    ...row,
    state: "delivered",
    deliveredAt: "2026-11-25T09:45:00Z",
  });
  // An edit before delivery is not an edit after it.
  keepFeedback(
    store,
    REPO,
    SOURCE,
    read({ commentEdited: "2026-11-25T09:40:00Z" }),
    OWNER,
  );
  assert.equal(store.get<FeedbackRow>("pr_feedback", id)?.editedAfter, false);
  keepFeedback(
    store,
    REPO,
    SOURCE,
    read({
      comment: "Also fix Windows.",
      commentEdited: "2026-11-25T10:00:00Z",
    }),
    OWNER,
  );
  const kept = store.get<FeedbackRow>("pr_feedback", id);
  assert.equal(kept?.editedAfter, true);
  assert.equal(kept?.state, "delivered");
  assert.equal(kept?.body, "Looks close.");
  assert.ok(!ids(pendingFeedback(store, "sample-task")).includes(id));
});

test("a review with an empty body makes no row, and its line comments do", (t) => {
  const { store } = fixture(t);
  keepFeedback(store, REPO, SOURCE, read({ review: "  " }), OWNER);
  assert.deepEqual(ids(store.list<FeedbackRow>("pr_feedback")), [
    "example/code#comment:77",
    "example/code#line:77",
  ]);
});

test("the demo rows have the D3 shape", async () => {
  const { root } = await installDemo(path.join(temporaryDirectory(), "demo")),
    store = new Store(demoConfig(root).dbPath);
  try {
    const rows = store.list<FeedbackRow>("pr_feedback"),
      shape = [
        "id",
        "taskId",
        "spec",
        "source",
        "kind",
        "author",
        "role",
        "at",
        "url",
        "body",
        "commit",
        "state",
        "reason",
        "deliveredAt",
        "editedAfter",
        "answer",
      ];
    assert.ok(rows.length > 0);
    for (const row of rows) {
      for (const key of shape) assert.ok(key in row, `${row.id} ${key}`);
      assert.match(row.id, /^[^#]+#(review|line|comment):\d+$/);
      assert.ok(
        ["pending", "delivered", "shown", "after-done", "spec"].includes(
          row.state,
        ),
      );
    }
  } finally {
    store.close();
  }
});
