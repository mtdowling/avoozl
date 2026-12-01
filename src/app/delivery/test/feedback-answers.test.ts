// A worker's answers to its feedback (pf-4.1, PF5, PF6.5, §D8): a chat's
// `runner report --feedback FILE` and a `process` child's result file
// record each answer on its item, an answer for an item not delivered to the
// task or a scope answer with no suggestion is refused, each scope answer
// is one Needs you row per task and item, and a feedback round's commit that
// changes the task's spec text goes back with the files named.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import test, { type TestContext } from "node:test";
import { fileURLToPath } from "node:url";
import { Operations } from "../../api/operations.ts";
import { finishProcessSession } from "../../executors/process.ts";
import { readChildResult, RESULT_FILE } from "../../executors/supervisor.ts";
import type { Repository } from "../../git/git.ts";
import type { SessionBinding } from "../../sessions/session-bindings.ts";
import type { Store } from "../../store/store.ts";
import { boundWorktrees, git } from "../../test/delivery-fixture.ts";
import { withStatus } from "../../test/refusal.ts";
import { reportWorkspace } from "../../test/report-workspace.ts";
import { temporaryDirectory } from "../../test/temporary.ts";
import { found } from "../../test/view-shapes.ts";
import { issueReportToken } from "../../workers/report-match.ts";
import { scopeNeedsYou } from "../feedback-answers.ts";
import type { FeedbackRow } from "../feedback-routing.ts";
import { pathOutcome, verifyPaths } from "../verify.ts";

const cli = fileURLToPath(new URL("../../../../cli.ts", import.meta.url)),
  REPO = "example/code",
  SPEC = "specs/parser.md",
  SPEC_TEXT = "# Parser\n\n- [ ] `a` Report unknown tokens\n\nKeep `colour`.\n";

// The CLI's environment with no workspace, server or Kiro Crew settings.
const config = temporaryDirectory("avoozl-answers-config-");
function plainEnv() {
  const env: NodeJS.ProcessEnv = { ...process.env, XDG_CONFIG_HOME: config };
  for (const name of Object.keys(env))
    if (/^(AVOOZL|KIROCREW)(_|$)|^PORT$/.test(name)) delete env[name];
  return env;
}

// A feedback row of `taskId`, delivered unless `state` says otherwise.
const row = (
  key: string,
  taskId: string,
  extra: Partial<FeedbackRow> = {},
): FeedbackRow => ({
  id: `${REPO}#${key}`,
  taskId,
  spec: "parser",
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
  deliveredAt: "2026-11-25T10:05:00Z",
  editedAfter: false,
  answer: null,
  ...extra,
});

// Tasks a and b with worktrees and bound sessions, the spec on main, and
// their delivered and pending items.
async function setup(t: TestContext) {
  const root = temporaryDirectory("avoozl-answers-"),
    store = reportWorkspace(t, root),
    checkout = found(store.get<Repository>("repositories", "app")).root;
  fs.mkdirSync(path.join(checkout, "specs"));
  fs.writeFileSync(path.join(checkout, SPEC), SPEC_TEXT);
  git(checkout, "add", ".");
  git(checkout, "commit", "-qm", "Spec");
  const ops = new Operations(store, { workspaceRoot: root }),
    wt = await boundWorktrees(ops, ["a", "b"]);
  store.transaction(() => {
    for (const put of [
      row("comment:1", "a"),
      row("line:2", "a", { kind: "line" }),
      row("comment:3", "a", { state: "pending", deliveredAt: null }),
      row("comment:9", "b"),
      // A spec issue comment that named both tasks.
      row("comment:5@a", "a", { source: { kind: "issue", number: 3 } }),
      row("comment:5@b", "b", { source: { kind: "issue", number: 3 } }),
    ])
      store.put("pr_feedback", put);
  });
  return { root, store, ops, wt, checkout };
}

const item = (store: Store, id: string) =>
  found(store.get<FeedbackRow>("pr_feedback", `${REPO}#${id}`));
const report = (ops: Operations, input: Record<string, unknown>) =>
  ops.execute("session.report", { taskId: "a", ...input }, undefined, {
    caller: { sessionKey: "dashboard:slot-a" },
  });
const commit = (worktree: string, file: string, text: string) => {
  fs.mkdirSync(path.dirname(path.join(worktree, file)), { recursive: true });
  fs.writeFileSync(path.join(worktree, file), text);
  git(worktree, "add", ".");
  git(worktree, "commit", "-qm", `Change ${file}`);
  return git(worktree, "rev-parse", "HEAD");
};
const scopeNotices = (store: Store) =>
  store
    .list<{ payload: { title: string } }>("app_notifications")
    .filter((n) => /feedback asks for a spec change/.test(n.payload.title));

test("runner report --feedback FILE records each answer, and refuses what was not delivered or a scope with no suggestion", async (t) => {
  const { root, store, ops, wt } = await setup(t);
  commit(wt.a, "src/a.ts", "work\n");
  // Nearby inputs, each refused: a pending item, another task's item, a
  // scope with no suggestion, an unknown answer, and a wait with answers.
  const refused: [unknown, RegExp][] = [
    [[{ item: "comment:3", answer: "fixed" }], /not delivered to a/],
    [[{ item: "comment:9", answer: "fixed" }], /not delivered to a/],
    [[{ item: "comment:1", answer: "scope", note: "x" }], /suggests/],
    [[{ item: "comment:1", answer: "maybe" }], /fixed, no-change, scope/],
    [{ item: "comment:1" }, /at most 50/],
  ];
  for (const [feedback, pattern] of refused)
    await assert.rejects(
      report(ops, { kind: "done", feedback }),
      withStatus(400, pattern),
    );
  await assert.rejects(
    report(ops, {
      kind: "progress",
      feedback: [{ item: "comment:1", answer: "fixed" }],
    }),
    withStatus(400, /done or blocked/),
  );
  assert.equal(
    store.get<SessionBinding>("session_bindings", "slot-a")?.report,
    undefined,
  );
  const file = path.join(root, "answers.json");
  fs.writeFileSync(
    file,
    JSON.stringify([
      { item: "comment:1", answer: "fixed", note: "Accepts `colour`." },
      { item: "line:2", answer: "no-change", note: "Already right." },
      {
        item: "comment:5",
        answer: "scope",
        note: "Removing the key breaks compatibility.",
        suggestion: "Add a task to remove `colour` after one release.",
      },
    ]),
  );
  const out = spawnSync(
    process.execPath,
    [
      cli,
      "runner",
      "report",
      "a",
      "done",
      "--token",
      found(issueReportToken(store, { taskId: "a", attempt: 1 })),
      "--feedback",
      file,
      "--workspace",
      root,
    ],
    { cwd: wt.a, encoding: "utf8", env: plainEnv() },
  );
  assert.equal(out.status, 0, out.stderr);
  assert.partialDeepStrictEqual(item(store, "comment:1"), {
    answer: "fixed",
    answerNote: "Accepts `colour`.",
  });
  assert.equal(item(store, "line:2").answer, "no-change");
  assert.partialDeepStrictEqual(item(store, "comment:5@a"), {
    answer: "scope",
    suggestion: "Add a task to remove `colour` after one release.",
  });
  assert.equal(item(store, "comment:5@b").answer, null, "b's row is its own");
  assert.equal(item(store, "comment:3").answer, null);
  // One Needs you row and one notice for the scope answer, with the item's
  // text, its link and the suggestion.
  const view = await ops.execute<{
    items: { id: string; link?: string; detail?: string; title?: string }[];
  }>("conflicts.view", {});
  const rows = view.items.filter((i) => i.id.startsWith("feedback-scope:"));
  assert.equal(rows.length, 1);
  assert.equal(rows[0].id, "feedback-scope:a:comment:5");
  assert.equal(rows[0].title, "a: feedback asks for a spec change");
  assert.equal(rows[0].link, `https://github.com/${REPO}/pull/41#comment:5@a`);
  for (const text of [
    "Text of comment:5@a.",
    "Add a task to remove `colour` after one release.",
    "pull request an approver merges (rule 7.5)",
  ])
    assert.ok(rows[0].detail?.includes(text), text);
  assert.equal(scopeNotices(store).length, 1);
});

test("a result file's feedback list records each answer, and a labeled issue's row says to edit the issue and label it again", async (t) => {
  const { store, ops, wt } = await setup(t);
  store.mutate("Label b", (data) => {
    const task = found(data.tasks.find((x) => x.id === "b"));
    task.labeledIssue = { repository: REPO, number: 7 };
  });
  const answers = [
    {
      item: "comment:9",
      answer: "scope",
      suggestion: "Say in the issue that old keys stay.",
    },
  ];
  const write = (value: unknown) => {
    fs.mkdirSync(path.join(wt.b, path.dirname(RESULT_FILE)), {
      recursive: true,
    });
    fs.writeFileSync(path.join(wt.b, RESULT_FILE), JSON.stringify(value));
  };
  write({ state: "done", text: "Kept the key.", feedback: answers });
  const read = readChildResult(wt.b);
  assert.deepEqual(read.feedback, answers);
  const finish = () =>
    finishProcessSession(
      ops,
      { slot: "slot-b", taskId: "b", role: "worker" },
      { ...read, worktree: wt.b },
      store,
    );
  await finish();
  assert.equal(
    store.get<SessionBinding>("session_bindings", "slot-b")?.report?.kind,
    "done",
  );
  assert.equal(item(store, "comment:9").answer, "scope");
  // The same answer again is still one row and one notice.
  await finish();
  const rows = scopeNeedsYou(store);
  assert.equal(rows.length, 1);
  assert.match(
    rows[0].detail,
    /Edit the issue and add its label again to change what b must do \(rule 11\.1\), or dismiss the row: https:\/\/github\.com\/example\/code\/issues\/7/,
  );
  assert.equal(scopeNotices(store).length, 1);
  // A feedback list that is not a list is a bad result file.
  write({ state: "done", text: "x", feedback: { item: "comment:9" } });
  assert.match(String(readChildResult(wt.b).problem), /"feedback"/);
});

test("a child's refused answers are recorded blocked with why", async (t) => {
  const { store, ops, wt } = await setup(t);
  await finishProcessSession(
    ops,
    { slot: "slot-b", taskId: "b", role: "worker" },
    {
      state: "done",
      text: "Done.",
      feedback: [{ item: "comment:1", answer: "fixed" }],
      worktree: wt.b,
    },
    store,
  );
  const reported = store.get<SessionBinding>(
    "session_bindings",
    "slot-b",
  )?.report;
  assert.equal(reported?.kind, "blocked");
  assert.match(
    String(reported?.text),
    /^The report was refused: Item comment:1 was not delivered to b\./,
  );
  assert.equal(item(store, "comment:1").answer, null);
});

test("a child's item that is no item key, too long or with a control character, is recorded blocked with it quoted short", async (t) => {
  for (const bad of ["c".repeat(5000), "comment:\u00019"]) {
    const { store, ops, wt } = await setup(t);
    await finishProcessSession(
      ops,
      { slot: "slot-b", taskId: "b", role: "worker" },
      {
        state: "done",
        text: "Done.",
        feedback: [{ item: bad, answer: "fixed" }],
        worktree: wt.b,
      },
      store,
    );
    const reported = store.get<SessionBinding>(
      "session_bindings",
      "slot-b",
    )?.report;
    assert.equal(reported?.kind, "blocked");
    assert.match(String(reported?.text), /is no item key such as comment:123/);
    assert.ok(String(reported?.text).length < 300);
  }
});

test("a child's wait that carries answers is recorded blocked, not dropped", async (t) => {
  const { store, ops, wt } = await setup(t);
  await finishProcessSession(
    ops,
    { slot: "slot-b", taskId: "b", role: "worker" },
    {
      state: "waiting",
      until: new Date(Date.now() + 3_600_000).toISOString(),
      text: "Waiting on CI.",
      feedback: [{ item: "comment:9", answer: "fixed" }],
      worktree: wt.b,
    },
    store,
  );
  const reported = store.get<SessionBinding>(
    "session_bindings",
    "slot-b",
  )?.report;
  assert.equal(reported?.kind, "blocked");
  assert.match(String(reported?.text), /done or blocked report answers/);
  assert.equal(item(store, "comment:9").answer, null);
});

test("a scope row leaves Needs you once dismissed, or once its task is done or deferred", async (t) => {
  const { store, ops, wt } = await setup(t);
  const scope = [
    { item: "comment:1", answer: "scope", suggestion: "Keep the key." },
    { item: "line:2", answer: "scope", suggestion: "Drop the key later." },
  ];
  commit(wt.a, "src/a.ts", "work\n");
  await report(ops, { kind: "done", feedback: scope });
  assert.equal(scopeNeedsYou(store).length, 2);
  const settle = (items: Record<string, unknown>[]) =>
    ops.execute<{ settled: unknown[]; refused: { reason: string }[] }>(
      "conflicts.settle",
      { action: "dismiss", items },
      store.read().revision,
    );
  const wrong = await settle([{ taskId: "b", feedback: "comment:1" }]);
  assert.match(wrong.refused[0].reason, /No scope answer/);
  const done = await settle([{ taskId: "a", feedback: "comment:1" }]);
  assert.equal(done.settled.length, 1);
  assert.deepEqual(
    scopeNeedsYou(store).map((r) => r.feedback),
    ["line:2"],
  );
  assert.ok(item(store, "comment:1").dismissedAt);
  store.mutate("Defer a", (data) => {
    found(data.tasks.find((x) => x.id === "a")).status = "deferred";
  });
  assert.equal(scopeNeedsYou(store).length, 0);
  store.mutate("Reopen a", (data) => {
    found(data.tasks.find((x) => x.id === "a")).status = "planned";
  });
  assert.equal(scopeNeedsYou(store).length, 1);
  store.mutate("Finish a", (data) => {
    found(data.tasks.find((x) => x.id === "a")).status = found(
      data.statuses.find((s) => s.complete),
    ).id;
  });
  assert.equal(scopeNeedsYou(store).length, 0);
});

test("a feedback round whose commit changes the task's spec text goes back with the files named", async (t) => {
  const { store, wt } = await setup(t),
    repository = found(store.get<Repository>("repositories", "app")),
    task = { id: "a", planId: "parser" };
  store.put("plans", {
    id: "parser",
    spec: "parser",
    specFolder: "specs/",
    files: { "parser.md": SPEC_TEXT },
  });
  const verdict = (sha: string) =>
    verifyPaths(store, { task, repository, commit: sha });
  // Only the checkbox: not a change of the spec text.
  const ticked = commit(wt.a, SPEC, SPEC_TEXT.replace("[ ]", "[x]"));
  assert.equal((await verdict(ticked)).specText, undefined);
  const edited = commit(wt.a, SPEC, `${SPEC_TEXT}Drop \`colour\`.\n`);
  const held = await verdict(edited);
  assert.deepEqual(held.specText, [SPEC]);
  assert.deepEqual(pathOutcome({ paths: held }), {
    outcome: "rejected",
    cause: `a feedback round changed the task's spec text, which only a person changes by approval; restore it in: ${SPEC}`,
  });
  // A Markdown file added under the spec folder is held as well.
  const added = commit(wt.a, "specs/parser-more.md", "# More\n");
  assert.deepEqual((await verdict(added)).specText?.toSorted(), [
    "specs/parser-more.md",
    SPEC,
  ]);
  // A sibling folder whose name starts the same is not the spec folder.
  const sibling = commit(wt.a, "specs-old/notes.md", "# Notes\n");
  assert.deepEqual((await verdict(sibling)).specText?.toSorted(), [
    "specs/parser-more.md",
    SPEC,
  ]);
  // A task that got no feedback round is not held for it.
  store.transaction(() => {
    for (const r of store.list<FeedbackRow>("pr_feedback"))
      store.remove("pr_feedback", r.id);
  });
  assert.equal((await verdict(edited)).specText, undefined);
});

test("runner report help lists --feedback FILE", () => {
  const out = spawnSync(process.execPath, [cli, "help", "runner"], {
    encoding: "utf8",
  });
  assert.equal(out.status, 0, out.stderr);
  assert.match(out.stdout, /runner report TASK_ID .*\[--feedback FILE\]/);
});
