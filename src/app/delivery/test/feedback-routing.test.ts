// Feedback items in `pr_feedback` (pf-2.2, pf-3.1, pf-3.2): keys, one row per
// item, edits after delivery, empty reviews, the demo rows' shape, and routing.
import { cacheClaim } from "../../workers/claims.ts";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test, { type TestContext } from "node:test";
import type { IssueFeedback, PullFeedback } from "../../github/github.ts";
import { POSTED } from "../../github/github-posted.ts";
import { loadLayeredConfig } from "../../settings/layered-config.ts";
import { Store } from "../../store/store.ts";
import { demoConfig, installDemo } from "../../test/demo-fixture.ts";
import { fixture } from "../../test/fixtures.ts";
import { temporaryDirectory } from "../../test/temporary.ts";
import {
  authorCounter,
  type FeedbackRow,
  HIDDEN,
  keepFeedback,
  namedTasks,
  NOT_COUNTED,
  pendingFeedback,
} from "../feedback-routing.ts";

const REPO = "example/code",
  SOURCE = { kind: "pull", number: 41 } as const,
  OWNER = { kind: "pull", branch: "avoozl/config/sample-task" } as const,
  // Every author counts as a writer, for the tests of keying alone.
  COUNT = async () => "writer" as const;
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

test("a review, a line comment and a comment with one GitHub ID get three keys", async (t) => {
  const { store } = fixture(t),
    rows = await keepFeedback(store, REPO, SOURCE, read(), COUNT, OWNER);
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

test("an item read twice keeps one row", async (t) => {
  const { store } = fixture(t);
  await keepFeedback(store, REPO, SOURCE, read(), COUNT, OWNER);
  await keepFeedback(
    store,
    REPO,
    SOURCE,
    read({ comment: "Looks done." }),
    COUNT,
    OWNER,
  );
  assert.equal(store.list("pr_feedback").length, 3);
  assert.equal(
    store.get<FeedbackRow>("pr_feedback", "example/code#comment:77")?.body,
    "Looks done.",
  );
});

test("a delivered item edited afterward is marked and not sent again", async (t) => {
  const { store } = fixture(t),
    id = "example/code#comment:77";
  await keepFeedback(store, REPO, SOURCE, read(), COUNT, OWNER);
  const row = store.get<FeedbackRow>("pr_feedback", id);
  assert.ok(row);
  store.put("pr_feedback", {
    ...row,
    state: "delivered",
    deliveredAt: "2026-11-25T09:45:00Z",
  });
  // An edit before delivery is not an edit after it.
  await keepFeedback(
    store,
    REPO,
    SOURCE,
    read({ commentEdited: "2026-11-25T09:40:00Z" }),
    COUNT,
    OWNER,
  );
  assert.equal(store.get<FeedbackRow>("pr_feedback", id)?.editedAfter, false);
  await keepFeedback(
    store,
    REPO,
    SOURCE,
    read({
      comment: "Also fix Windows.",
      commentEdited: "2026-11-25T10:00:00Z",
    }),
    COUNT,
    OWNER,
  );
  const kept = store.get<FeedbackRow>("pr_feedback", id);
  assert.equal(kept?.editedAfter, true);
  assert.equal(kept?.state, "delivered");
  assert.equal(kept?.body, "Looks close.");
  assert.ok(!ids(pendingFeedback(store, "sample-task")).includes(id));
});

test("a review with an empty body makes no row, and its line comments do", async (t) => {
  const { store } = fixture(t);
  await keepFeedback(store, REPO, SOURCE, read({ review: "  " }), COUNT, OWNER);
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

// Counted authors (pf-3.1, §D4).
const comment = (
  id: string,
  login: string,
  authorType = "User",
  { body = `From ${login}.`, minimized = false } = {},
) => ({
  ...written(body, "2026-11-25T09:30:00Z"),
  id,
  login,
  authorType,
  minimized,
  commit: null,
});
const conversation = (
  comments: ReturnType<typeof comment>[],
): PullFeedback => ({ ...read(), reviews: [], threads: [], comments });
// dana writes, erin approves, and dependabot is listed; the rest are read-only.
const counter = () =>
  authorCounter({
    permission: async (login) => (login === "dana" ? "write" : "read"),
    approver: async (login) => login === "erin",
    bots: ["dependabot"],
  });
const stateOf = (store: Store, id: string) => {
  const row = store.get<FeedbackRow>(
    "pr_feedback",
    `example/code#comment:${id}`,
  );
  return row ? [row.state, row.role, row.reason] : null;
};

test("a writer's, an approver's and a listed bot's items count", async (t) => {
  const { store } = fixture(t);
  await keepFeedback(
    store,
    REPO,
    SOURCE,
    conversation([
      comment("1", "dana"),
      comment("2", "erin"),
      comment("3", "dependabot[bot]", "Bot"),
      comment("4", "dependabot", "Bot"),
    ]),
    counter(),
    OWNER,
  );
  assert.deepEqual(stateOf(store, "1"), ["pending", "writer", null]);
  assert.deepEqual(stateOf(store, "2"), ["pending", "approver", null]);
  assert.deepEqual(stateOf(store, "3"), ["pending", "bot", null]);
  assert.deepEqual(stateOf(store, "4"), ["pending", "bot", null]);
  assert.deepEqual(
    ids(pendingFeedback(store, "sample-task")),
    ["1", "2", "3", "4"].map((id) => `example/code#comment:${id}`),
  );
});

test("a listed login whose author is a User does not count", async (t) => {
  const { store } = fixture(t);
  await keepFeedback(
    store,
    REPO,
    SOURCE,
    conversation([comment("5", "dependabot", "User")]),
    counter(),
    OWNER,
  );
  assert.deepEqual(stateOf(store, "5"), ["shown", null, NOT_COUNTED]);
});

test("a stranger's item is shown with the reason", async (t) => {
  const { store } = fixture(t);
  await keepFeedback(
    store,
    REPO,
    SOURCE,
    conversation([
      comment("6", "mallory"),
      comment("7", "renovate[bot]", "Bot"),
    ]),
    counter(),
    OWNER,
  );
  assert.equal(NOT_COUNTED, "not a writer, approver or listed bot");
  assert.deepEqual(stateOf(store, "6"), ["shown", null, NOT_COUNTED]);
  assert.deepEqual(stateOf(store, "7"), ["shown", null, NOT_COUNTED]);
  assert.deepEqual(pendingFeedback(store, "sample-task"), []);
});

test("an item carrying POSTED gets no row, and a hidden item is shown", async (t) => {
  const { store } = fixture(t);
  await keepFeedback(
    store,
    REPO,
    SOURCE,
    conversation([
      comment("8", "dana", "User", { body: `Checks passed.\n\n${POSTED}` }),
      comment("9", "dana", "User", { minimized: true }),
    ]),
    counter(),
    OWNER,
  );
  assert.equal(stateOf(store, "8"), null);
  assert.equal(HIDDEN, "hidden on GitHub");
  assert.deepEqual(stateOf(store, "9"), ["shown", null, HIDDEN]);
});

test("a writer's permission is read once an hour", async () => {
  let now = 0;
  const calls: string[] = [],
    count = authorCounter({
      permission: async (login) => {
        calls.push(login);
        return "admin";
      },
      approver: async () => false,
      now: () => now,
    });
  assert.equal(await count("Dana", "User"), "writer");
  now = 3_599_999;
  assert.equal(await count("dana", "User"), "writer");
  assert.deepEqual(calls, ["Dana"]);
  now = 3_600_000;
  await count("dana", "User");
  assert.deepEqual(calls, ["Dana", "dana"]);
});

test("a failed permission read is not kept, so the next call reads again", async () => {
  let calls = 0;
  const count = authorCounter({
    permission: async () => {
      calls += 1;
      if (calls === 1) throw Error("502 Bad Gateway");
      return "write";
    },
    approver: async () => false,
    now: () => 0,
  });
  assert.equal(await count("dana", "User"), null);
  assert.equal(await count("dana", "User"), "writer");
  assert.equal(calls, 2);
});

test("an after-done or spec row keeps the role it was read with", async (t) => {
  const { store } = fixture(t);
  await keepFeedback(
    store,
    REPO,
    SOURCE,
    conversation([comment("10", "dana"), comment("11", "dana")]),
    counter(),
    OWNER,
  );
  for (const [id, state] of [
    ["10", "after-done"],
    ["11", "spec"],
  ]) {
    const key = `example/code#comment:${id}`,
      row = store.get<FeedbackRow>("pr_feedback", key);
    assert.ok(row);
    store.put("pr_feedback", { ...row, state });
  }
  // dana loses write access.
  await keepFeedback(
    store,
    REPO,
    SOURCE,
    conversation([comment("10", "dana"), comment("11", "dana")]),
    async () => null,
    OWNER,
  );
  assert.deepEqual(stateOf(store, "10"), ["after-done", "writer", null]);
  assert.deepEqual(stateOf(store, "11"), ["spec", "writer", null]);
});

test("feedback.bots is checked when .avoozl.json loads", () => {
  const workspaceRoot = temporaryDirectory("avoozl-feedback-config-"),
    env = { XDG_CONFIG_HOME: temporaryDirectory("avoozl-feedback-xdg-") },
    write = (feedback: unknown) =>
      fs.writeFileSync(
        path.join(workspaceRoot, ".avoozl.json"),
        JSON.stringify({ version: 1, feedback }),
      ),
    load = () => loadLayeredConfig({ workspaceRoot, env, home: "/unused" });
  write({ bots: ["dependabot", "github-actions[bot]"] });
  assert.deepEqual(load().config.feedback, {
    bots: ["dependabot", "github-actions[bot]"],
  });
  write({ bots: "dependabot" });
  assert.throws(load, /feedback\.bots must be a list/);
  write({ bots: ["a", "a"] });
  assert.throws(load, /feedback\.bots must be a list/);
  write({ users: [] });
  assert.throws(load, /feedback\.users/);
});

// Routing (pf-3.2, §D5). Spec `parser` has p-1, p-2, p-3 and the done p-9;
// spec `other` has q-1; issue-7 is a labeled issue's task.
function routed(t: TestContext) {
  const { store } = fixture(t),
    data = store.read(),
    task = (id: string, planId?: string, status = "planned") => ({
      ...data.tasks[0],
      id,
      ...(planId ? { planId } : {}),
      status,
    });
  store.write({
    ...data,
    revision: data.revision + 1,
    tasks: [
      ...data.tasks,
      task("p-1", "parser"),
      task("p-2", "parser"),
      task("p-3", "parser"),
      task("p-9", "parser", "accepted"),
      task("q-1", "other"),
      task("issue-7"),
    ],
  });
  return store;
}
const ISSUE = { kind: "issue", number: 7 } as const,
  SPEC = { kind: "spec", spec: "parser" } as const;
const onIssue = (...bodies: string[]): IssueFeedback => ({
  number: 7,
  updatedAt: "2026-11-25T10:00:00Z",
  comments: bodies.map((body, index) =>
    comment(String(index + 1), "dana", "User", { body }),
  ),
});
const where = (store: Store) =>
  store
    .list<FeedbackRow>("pr_feedback")
    .map((row) => [row.id, row.taskId, row.state])
    .sort((a, b) => String(a[0]).localeCompare(String(b[0])));

test("an item on a task's pull request goes to that task, and a labeled issue's comment goes to issue-<n>", async (t) => {
  const store = routed(t);
  await keepFeedback(
    store,
    REPO,
    SOURCE,
    conversation([comment("1", "dana")]),
    counter(),
    { kind: "pull", branch: "avoozl/parser/p-1" },
  );
  assert.equal(
    store.get<FeedbackRow>("pr_feedback", "example/code#comment:1")?.spec,
    "parser",
  );
  await keepFeedback(
    store,
    "example/other",
    ISSUE,
    onIssue("Fix it."),
    counter(),
    { kind: "labeled" },
  );
  assert.deepEqual(where(store), [
    ["example/code#comment:1", "p-1", "pending"],
    ["example/other#comment:1", "issue-7", "pending"],
  ]);
  // A pull request whose head is no claim branch is not a task's.
  assert.deepEqual(
    await keepFeedback(
      store,
      "example/third",
      SOURCE,
      conversation([comment("1", "dana")]),
      counter(),
      { kind: "pull", branch: "feature/parser" },
    ),
    [],
  );
  // Nor is a claim branch of a task this workspace does not hold.
  assert.deepEqual(
    await keepFeedback(
      store,
      "example/third",
      SOURCE,
      conversation([comment("1", "dana")]),
      counter(),
      { kind: "pull", branch: "avoozl/ghost/nope" },
    ),
    [],
  );
});

test("a spec issue comment naming a later member of a run goes to the run's worker", async (t) => {
  const store = routed(t);
  cacheClaim(store, REPO, {
    spec: "parser",
    task: "p-1",
    branch: "avoozl/parser/p-1",
    sha: "a".repeat(40),
    own: true,
    lease: {
      ref: "avoozl-lease/parser/p-1/1",
      generation: 1,
      sha: "b".repeat(40),
      members: [
        { id: "p-2", task: "Task p-2", done: [] },
        { id: "p-3", task: "Task p-3", done: [] },
      ],
    },
  });
  await keepFeedback(
    store,
    REPO,
    ISSUE,
    onIssue("In `p-3`, accept `colour`.", "Both `p-2` and `p-3` need it."),
    counter(),
    SPEC,
  );
  assert.deepEqual(where(store), [
    ["example/code#comment:1@p-1", "p-1", "pending"],
    ["example/code#comment:2@p-1", "p-1", "pending"],
  ]);
});

test("a spec issue comment holding a task ID goes to that task, and two IDs go to both", async (t) => {
  const store = routed(t);
  await keepFeedback(
    store,
    REPO,
    ISSUE,
    onIssue("In `p-2`, accept `colour`.", "Both `p-1` and `` p-3 `` need it."),
    counter(),
    SPEC,
  );
  assert.deepEqual(where(store), [
    ["example/code#comment:1@p-2", "p-2", "pending"],
    ["example/code#comment:2@p-1", "p-1", "pending"],
    ["example/code#comment:2@p-3", "p-3", "pending"],
  ]);
  assert.deepEqual(
    store
      .list<FeedbackRow>("pr_feedback")
      .map((row) => row.spec)
      .sort(),
    ["parser", "parser", "parser"],
  );
});

test("a bare ID, an ID inside a fence, and another spec's ID leave the comment on the spec", async (t) => {
  const store = routed(t);
  await keepFeedback(
    store,
    REPO,
    ISSUE,
    onIssue(
      "p-2 is wrong.",
      "Run this:\n\n```\n`p-2`\n```\n",
      "See `q-1`.",
      "~~~~\n```\n`p-2`\n~~~~",
      // A line with an info string does not close a fence.
      "Paste:\n\n```\n## Notes\n```ts\nfoo(`p-2`)\n```\n```\n",
      // Fences inside a list item and a quote.
      "- step\n\n    ~~~\n    `p-2`\n    ~~~\n",
      "> ```\n> `p-2`\n> ```\n",
      // Inside a fence, an indented fence or a list item's fence is code.
      "Quoting the doc:\n\n```markdown\n- step\n\n    ```sh\n    run\n    ```\n\nThen `p-2` runs.\n```\n",
      "```\n- ```\n`p-2`\n```\n",
    ),
    counter(),
    SPEC,
  );
  assert.deepEqual(
    where(store),
    [1, 2, 3, 4, 5, 6, 7, 8, 9].map((id) => [
      `example/code#comment:${id}`,
      null,
      "spec",
    ]),
  );
  // A quote or list item that ends closes the fence inside it, and an
  // indent under 4 is the fence's own.
  const ids = new Set(["p-2"]);
  assert.deepEqual(namedTasks("> ```\n> code\n\n`p-2` please", "parser", ids), [
    "p-2",
  ]);
  assert.deepEqual(namedTasks("- ```\n  code\n`p-2` please", "parser", ids), [
    "p-2",
  ]);
  assert.deepEqual(namedTasks("  ```\ncode `p-2`\n  ```", "parser", ids), []);
  // A tab reaches column 4, and a quote inside a list item keeps its indent.
  for (const body of [
    "- ```make\n\tbuild `p-2`\n  ```\n",
    "10. > ```\n    > `p-2`\n    > ```\n",
    "- - > ```\n    > `p-2`\n    > ```\n",
    "x\n\n    ```\n\t`p-2`\n",
    "x\n\n\t`p-2`\n",
  ])
    assert.deepEqual(namedTasks(body, "parser", ids), [], body);
  // A code span never crosses a paragraph break or a fence, and an HTML
  // comment is not shown.
  for (const body of [
    "a `\n\np-2` b",
    "x `\n```\ncode\n```\np-2` y",
    "<!-- `p-2` -->",
    "<!--\n\n`p-2`\n\n-->",
  ])
    assert.deepEqual(namedTasks(body, "parser", ids), [], body);
  // Prose in a list item, a quote, or a quote's lazy line names a task, and
  // so does a span after a stray backtick in an earlier paragraph.
  assert.deepEqual(namedTasks("Use the ` key\n\nsee `p-2`", "parser", ids), [
    "p-2",
  ]);
  assert.deepEqual(namedTasks("one\n`p-2`\nline", "parser", ids), ["p-2"]);
  for (const body of [
    "- step\n\n    `p-2` please",
    "> see\n> `p-2`",
    "> see\n`p-2` too",
    "- ```make\n\tbuild\n  ```\n\n  then `p-2`",
  ])
    assert.deepEqual(namedTasks(body, "parser", ids), ["p-2"], body);
  assert.deepEqual(pendingFeedback(store, "p-2"), []);
  // An edit that names a task moves the comment to it.
  await keepFeedback(
    store,
    REPO,
    ISSUE,
    onIssue("`p-2` is wrong."),
    counter(),
    SPEC,
  );
  assert.deepEqual(where(store).slice(0, 1), [
    ["example/code#comment:1@p-2", "p-2", "pending"],
  ]);
  assert.equal(store.get("pr_feedback", "example/code#comment:1"), null);
});

test("an item on a done task is after-done, and the task stays done", async (t) => {
  const store = routed(t);
  await keepFeedback(
    store,
    REPO,
    SOURCE,
    conversation([comment("1", "dana")]),
    counter(),
    { kind: "pull", branch: "avoozl/parser/p-9" },
  );
  await keepFeedback(
    store,
    REPO,
    ISSUE,
    onIssue("`p-9` too."),
    counter(),
    SPEC,
  );
  assert.deepEqual(where(store), [
    ["example/code#comment:1", "p-9", "after-done"],
    ["example/code#comment:1@p-9", "p-9", "after-done"],
  ]);
  assert.deepEqual(pendingFeedback(store, "p-9"), []);
  assert.equal(
    store.read().tasks.find((task) => task.id === "p-9")?.status,
    "accepted",
  );
});
