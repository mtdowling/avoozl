import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import type { TestContext } from "node:test";
import { bindContentRules } from "../../content/content-rules.ts";
import { fixture } from "../../test/fixtures.ts";
import { temporaryDirectory } from "../../test/temporary.ts";
import { HISTORY, postReviewOutput } from "../review-output.ts";
import type { Store } from "../../store/store.ts";
import { GitHubClient } from "../../github/github.ts";
import { fixedCredentials } from "../../test/github-credentials.ts";
import { found } from "../../test/view-shapes.ts";

const SHA = "a".repeat(40),
  START = "2026-11-01T00:00:00.000Z",
  LATER = "2026-11-02T00:00:00.000Z";

// A store with task `sample-task` in plan `config`, its spec issue #9 in
// example/code, and a GitHub that records each comment.
function setup(t: TestContext) {
  const { store } = fixture(t);
  store.mutate("Plan the task", (data) => {
    data.tasks[0].planId = "config";
  });
  store.put("receipts", {
    id: "github-parent:plan:config",
    kind: "github-parent",
    level: "plan",
    parentId: "config",
    repository: "example/code",
    number: 9,
  });
  const comments: {
      id: number;
      repository: string;
      number: number;
      body: string;
    }[] = [],
    edits: number[] = [],
    github = {
      createIssueComment: async (
        repository: string,
        number: number,
        body: string,
      ) => {
        comments.push({ id: comments.length + 1, repository, number, body });
        return { id: comments.length };
      },
      updateIssueComment: async (
        _repository: string,
        id: number | string,
        body: string,
      ) => {
        edits.push(Number(id));
        found(comments.find((c) => c.id === Number(id))).body = body;
        return {};
      },
      listIssueComments: async (repository: string, number: number) =>
        comments.filter(
          (c) => c.repository === repository && c.number === number,
        ),
    };
  return { store, github, comments, edits };
}

const review = (
  store: Store,
  attempt: number,
  at: string,
  findings: (typeof FINDING)[] = [],
) =>
  store.put("session_bindings", {
    id: `review-${attempt}`,
    slot: `review-${attempt}`,
    taskId: "sample-task",
    role: "reviewer",
    attempt,
    report: {
      kind: "done",
      commit: SHA,
      text: "Two defects.",
      review: { verdict: "changes-requested", findings, closures: [] },
      at,
    },
  });

const FINDING = {
  id: "F1",
  kind: "defect",
  paths: ["src/config.mjs"],
  text: "An empty file throws instead of giving the defaults.",
};

test("the first pass posts nothing; a later review round is one spec issue comment, once", async (t) => {
  const { store, github, comments } = setup(t);
  review(store, 1, "2026-10-30T00:00:00.000Z");
  assert.deepEqual(
    await postReviewOutput(store, github, { now: Date.parse(START) }),
    [],
  );
  assert.equal(comments.length, 0, "older rounds are not posted");
  review(store, 2, LATER, [
    FINDING,
    {
      ...FINDING,
      id: "F2",
      kind: "observation",
      text: "A name could be clearer.",
    },
  ]);
  await postReviewOutput(store, github, { now: Date.parse(LATER) });
  assert.equal(comments.length, 1);
  const [comment] = comments;
  assert.deepEqual([comment.repository, comment.number], ["example/code", 9]);
  assert.match(
    comment.body,
    /^<!-- avoozl:review task=sample-task round=2 kind=reviewer -->/,
  );
  assert.match(comment.body, /aaaaaaaaaaaa .*\*\*changes-requested\*\*/);
  assert.match(comment.body, /- \*\*blocking\*\* F1 \(`src\/config\.mjs`\)/);
  assert.match(comment.body, /- \*\*follow-up\*\* F2 /, "an observation");
  await postReviewOutput(store, github, { now: Date.parse(LATER) });
  assert.equal(comments.length, 1, "posted once");
});

test("a task with a pull request gets its output there", async (t) => {
  const { store, github, comments } = setup(t);
  store.setMeta("review-output.since", START);
  store.put("repositories", { id: "code", github: "example/code", root: "/x" });
  store.mutate("Name the repository", (data) => {
    data.tasks[0].repository = "code";
  });
  store.put("task_deliveries", {
    id: "sample-task",
    taskId: "sample-task",
    pr: 31,
  });
  review(store, 1, LATER);
  await postReviewOutput(store, github, { now: Date.parse(LATER) });
  assert.deepEqual(
    comments.map((c) => [c.repository, c.number]),
    [["example/code", 31]],
  );
});

// A finished check run of round `attempt` with a failing test, and the
// delivery's verification of it (`outcome`, base checked or not).
const checkRun = (
  store: Store,
  attempt: number,
  verification: Record<string, unknown> | null = {
    outcome: "rejected",
    baseChecked: true,
  },
  tail = "not ok 3 - reads an empty file",
) => {
  store.put("flow_records", {
    id: `check-run:sample-task:${attempt}`,
    kind: "check-run",
    taskId: "sample-task",
    attempt,
    state: "finished",
    head: SHA,
    endedAt: LATER,
    checks: [
      { name: "lint", command: "npm run lint", exitCode: 0 },
      { name: "test", command: "npm test", exitCode: 1, tail },
    ],
  });
  const delivery = store.get<{ verifications?: unknown[] }>(
    "task_deliveries",
    "sample-task",
  );
  store.put("task_deliveries", {
    id: "sample-task",
    taskId: "sample-task",
    verifications: [
      ...(delivery?.verifications ?? []),
      ...(verification ? [{ attempt, ...verification }] : []),
    ],
  });
};

test("a judged failing check run is posted with its command and output tail, without color codes", async (t) => {
  const { store, github, comments } = setup(t);
  store.setMeta("review-output.since", START);
  checkRun(
    store,
    1,
    undefined,
    "\u001b[2mnot ok 3\u001b[22m - reads an empty file",
  );
  await postReviewOutput(store, github, { now: Date.parse(LATER) });
  assert.equal(comments.length, 1);
  assert.match(comments[0].body, /\*\*1 failed\*\*/);
  assert.match(comments[0].body, /`npm test` exited 1/);
  assert.match(comments[0].body, /not ok 3 - reads an empty file/);
  assert.doesNotMatch(comments[0].body, /npm run lint/);
  assert.doesNotMatch(comments[0].body, /\u001b|\[2m/);
});

test("a check run held as not judged, or not judged yet, is not posted", async (t) => {
  const { store, github, comments } = setup(t);
  store.setMeta("review-output.since", START);
  checkRun(store, 1, {
    outcome: "held",
    cause: "not judged: `test` also fails on the base aaaaaaaaaaaa",
    baseChecked: true,
  });
  checkRun(store, 2, {
    outcome: "held",
    cause: "not judged: the line is stopped on `test`",
  });
  checkRun(store, 3, { outcome: "failed", cause: "checks not run: x" });
  checkRun(store, 4, null);
  checkRun(store, 5, { outcome: "rejected" });
  await postReviewOutput(store, github, { now: Date.parse(LATER) });
  assert.equal(comments.length, 0);
  // Round 5 is posted once the base check judges it the task's own.
  checkRun(store, 5, { outcome: "rejected", baseChecked: true });
  await postReviewOutput(store, github, { now: Date.parse(LATER) });
  assert.equal(comments.length, 1);
  assert.match(comments[0].body, /round=5 kind=checks/);
});

test("each later round edits the task's one comment, newest first, with a bounded history", async (t) => {
  const { store, github, comments, edits } = setup(t);
  store.setMeta("review-output.since", START);
  review(store, 1, LATER);
  await postReviewOutput(store, github, { now: Date.parse(LATER) });
  checkRun(store, 2);
  await postReviewOutput(store, github, { now: Date.parse(LATER) });
  assert.equal(comments.length, 1, "one comment per task");
  assert.deepEqual(edits, [1]);
  const body = comments[0].body;
  assert.match(
    body,
    /^<!-- avoozl:review task=sample-task round=2 kind=checks -->\nChecks of/,
  );
  assert.match(
    body,
    /Earlier rounds, newest first:\n- Review of `sample-task` at aaaaaaaaaaaa \(reviewer, round 1\)/,
  );
  for (let n = 3; n <= 20; n++)
    review(store, n, `2026-11-02T00:00:${String(n).padStart(2, "0")}.000Z`);
  await postReviewOutput(store, github, { now: Date.parse(LATER) });
  assert.equal(comments.length, 1);
  assert.equal(edits.length, 2, "one edit per pass, however many rounds");
  const earlier = comments[0].body
    .split("\n")
    .filter((l) => l.startsWith("- Review of") || l.startsWith("- Checks of"));
  assert.equal(earlier.length, HISTORY);
  assert.match(comments[0].body, /round=20 kind=reviewer/);
  assert.match(earlier[0], /round 19/);
});

test("after a rebuild the comment is found again by its marker and edited", async (t) => {
  const { store, github, comments, edits } = setup(t);
  store.setMeta("review-output.since", START);
  review(store, 1, LATER);
  await postReviewOutput(store, github, { now: Date.parse(LATER) });
  store.remove("receipts", "review-output:comment:sample-task");
  review(store, 2, LATER);
  await postReviewOutput(store, github, { now: Date.parse(LATER) });
  assert.equal(comments.length, 1);
  assert.deepEqual(edits, [1]);
  assert.match(
    comments[0].body,
    /- Review of `sample-task` at aaaaaaaaaaaa \(reviewer, round 1\)/,
  );
});

test("review output writes go through the GitHub write pacer", async (t) => {
  const { store } = setup(t);
  store.setMeta("review-output.since", START);
  const seen: string[] = [],
    github = new GitHubClient({
      credentials: fixedCredentials("t"),
      apiUrl: "https://api.example.test",
      fetch: async (url, init) => {
        seen.push(`${init?.method} ${new URL(String(url)).pathname}`);
        return new Response(
          JSON.stringify(init?.method === "GET" ? [] : { id: 7 }),
          {
            status: 200,
          },
        );
      },
    }).bind(store);
  review(store, 1, LATER);
  await postReviewOutput(store, github, { now: Date.parse(LATER) });
  review(store, 2, LATER);
  await postReviewOutput(store, github, { now: Date.parse(LATER) });
  assert.deepEqual(seen, [
    "GET /repos/example/code/issues/9/comments",
    "POST /repos/example/code/issues/9/comments",
    "PATCH /repos/example/code/issues/comments/7",
  ]);
  assert.deepEqual(
    store.db
      .prepare("SELECT method, path FROM github_write_journal ORDER BY id")
      .all()
      .map((row) => `${row.method} ${row.path}`),
    seen.slice(1),
  );
});

test("output the content rules refuse is held, not posted", async (t) => {
  const { store, github, comments } = setup(t),
    ws = temporaryDirectory("avoozl-review-output-");
  fs.mkdirSync(path.join(ws, ".avoozl", "local", "content-rules"), {
    recursive: true,
  });
  fs.writeFileSync(
    path.join(ws, ".avoozl.json"),
    JSON.stringify({
      contentRules: { sets: [{ id: "private", boundaries: ["github"] }] },
    }),
  );
  fs.writeFileSync(
    path.join(ws, ".avoozl", "local", "content-rules", "private.txt"),
    "plan: made-up-private-plan\n",
  );
  bindContentRules(store, {
    workspaceRoot: ws,
    configFile: path.join(ws, "no-config.json"),
    machine: { hostname: "made-up-host", username: "madeupuser" },
  });
  store.setMeta("review-output.since", START);
  review(store, 1, LATER, [
    { ...FINDING, text: "It names made-up-private-plan." },
  ]);
  await postReviewOutput(store, github, { now: Date.parse(LATER) });
  assert.equal(comments.length, 0);
  assert.equal(
    store.get("receipts", "review-output:sample-task:1:reviewer")?.state,
    "held",
  );
});

test("a failed post is tried again on the next pass", async (t) => {
  const { store, github, comments } = setup(t);
  store.setMeta("review-output.since", START);
  review(store, 1, LATER);
  const post = github.createIssueComment;
  github.createIssueComment = async () => {
    throw new Error("GitHub is down");
  };
  assert.deepEqual(
    (await postReviewOutput(store, github, { now: Date.parse(LATER) })).map(
      (failed) => failed.error,
    ),
    ["GitHub is down"],
  );
  github.createIssueComment = post;
  await postReviewOutput(store, github, { now: Date.parse(LATER) });
  assert.equal(comments.length, 1);
});
