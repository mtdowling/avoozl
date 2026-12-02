// Checkpoint reports (pf-6.2, PF10, feedback routing §D11): `plans_report`
// kind `checkpoint`, `runner report TASK checkpoint` and a `process` result
// in state `checkpoint` each record a `pending` row and leave the attempt
// open. The D11 refusals each name their cause.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import test, { type TestContext } from "node:test";
import { fileURLToPath } from "node:url";
import { Operations } from "../../api/operations.ts";
import {
  CHECKPOINT_TAKEN,
  finishProcessSession,
} from "../../executors/process.ts";
import { readChildResult, RESULT_FILE } from "../../executors/supervisor.ts";
import type { Repository } from "../../git/git.ts";
import type { SessionBinding } from "../../sessions/session-bindings.ts";
import { boundWorktrees, git } from "../../test/delivery-fixture.ts";
import { reportWorkspace } from "../../test/report-workspace.ts";
import { temporaryDirectory } from "../../test/temporary.ts";
import { found } from "../../test/view-shapes.ts";
import { localSteps, processSteps } from "../delivery.ts";
import { listCheckpoints } from "../checkpoints.ts";
import { issueReportToken } from "../../workers/report-match.ts";

const cli = fileURLToPath(new URL("../../../../cli.ts", import.meta.url));
const config = temporaryDirectory("avoozl-checkpoint-config-");
function plainEnv() {
  const env: NodeJS.ProcessEnv = { ...process.env, XDG_CONFIG_HOME: config };
  for (const name of Object.keys(env))
    if (/^(AVOOZL|KIROCREW)(_|$)|^PORT$/.test(name)) delete env[name];
  return env;
}

// Tasks a and b with worktrees and bound sessions; the repository lands by
// pull request with early review on, unless `early` is false.
async function setup(t: TestContext, { early = true } = {}) {
  const root = temporaryDirectory("avoozl-checkpoint-"),
    store = reportWorkspace(t, root),
    repository = found(store.get<Repository>("repositories", "app"));
  store.put("repositories", {
    ...repository,
    landing: "pr",
    github: "acme/app",
    ...(early ? { earlyReview: true } : {}),
  });
  const ops = new Operations(store, { workspaceRoot: root }),
    wt = await boundWorktrees(ops, ["a", "b"]);
  for (const taskId of ["a", "b"])
    store.put("task_deliveries", {
      id: taskId,
      taskId,
      state: "running",
      attempts: [],
    });
  return { root, store, ops, wt };
}
const report = (ops: Operations, input: Record<string, unknown>, task = "a") =>
  ops.execute("session.report", { taskId: task, ...input }, undefined, {
    caller: { sessionKey: `dashboard:slot-${task}` },
  });
const commit = (worktree: string, file: string) => {
  fs.writeFileSync(path.join(worktree, file), "work\n");
  git(worktree, "add", ".");
  git(worktree, "commit", "-qm", `Change ${file}`);
  return git(worktree, "rev-parse", "HEAD");
};

test("a checkpoint report records a pending row and leaves the attempt open", async (t) => {
  const { store, ops, wt } = await setup(t),
    first = commit(wt.a, "one.txt");
  await report(ops, {
    kind: "checkpoint",
    commit: first,
    ready: "One is ready.",
    underway: "Two.",
    criteria: [1],
  });
  const second = commit(wt.a, "two.txt");
  await report(ops, { kind: "checkpoint", commit: second, ready: "Two too." });
  const rows = listCheckpoints(store, "a");
  assert.deepEqual(
    rows.map((row) => [row.number, row.commit, row.state, row.criteria]),
    [
      [1, first, "pending", [1]],
      [2, second, "pending", []],
    ],
  );
  assert.partialDeepStrictEqual(rows[0], {
    id: "a#1",
    attempt: 1,
    ready: "One is ready.",
    underway: "Two.",
    reason: null,
  });
  // No report ended the attempt, and the session still reports done.
  assert.equal(
    store.get<SessionBinding>("session_bindings", "slot-a")?.report,
    undefined,
  );
  await report(ops, { kind: "done", commit: second });
});

test("each refusal names its cause", async (t) => {
  const { ops, store, wt } = await setup(t),
    head = commit(wt.a, "one.txt");
  const refused = async (input: Record<string, unknown>, pattern: RegExp) =>
    assert.rejects(
      report(ops, {
        kind: "checkpoint",
        ready: "Ready.",
        commit: head,
        ...input,
      }),
      (error: Error) => pattern.test(error.message),
    );
  await refused({ criteria: [2] }, /Criterion 2 is not a position/);
  await refused({ criteria: [0] }, /Criterion 0 is not a position/);
  await refused({ ready: undefined }, /needs ready/);
  await refused(
    { commit: "0".repeat(40) },
    /is not in this task's worktree history/,
  );
  await refused({ commit: "abc" }, /full lowercase commit SHA/);
  // The commit of the task's own start is not new work, but it is in
  // history; only the newest checkpoint's commit is a repeat.
  await report(ops, { kind: "checkpoint", ready: "Ready.", commit: head });
  await refused({}, /already checkpoint 1/);
  // A commit outside the task's history from its start commit.
  git(wt.b, "checkout", "-q", "--orphan", "other");
  fs.writeFileSync(path.join(wt.b, "o.txt"), "o\n");
  git(wt.b, "add", "o.txt");
  git(wt.b, "commit", "-qm", "Other");
  const orphan = git(wt.b, "rev-parse", "HEAD");
  await refused({ commit: orphan }, /is not in this task's worktree history/);
  // A report of another kind that names a commit.
  await assert.rejects(
    report(ops, { kind: "progress", commit: head }),
    /Only a done or checkpoint report names a commit/,
  );
  await assert.rejects(
    report(ops, { kind: "progress", ready: "x" }),
    /Only a checkpoint report has ready/,
  );
  // The delivery is not running.
  store.put("task_deliveries", {
    id: "a",
    taskId: "a",
    state: "verified",
    attempts: [],
  });
  await refused(
    { commit: commit(wt.a, "three.txt") },
    /delivery is not running/,
  );
  assert.equal(listCheckpoints(store, "a").length, 1);
});

test("a repository with no early review refuses a checkpoint", async (t) => {
  const { ops, wt } = await setup(t, { early: false }),
    head = commit(wt.a, "one.txt");
  await assert.rejects(
    report(ops, { kind: "checkpoint", ready: "Ready.", commit: head }),
    /does not use early review/,
  );
});

test("runner report TASK checkpoint records the same row, and its help lists it", async (t) => {
  const { root, store, wt } = await setup(t),
    head = commit(wt.a, "one.txt"),
    file = path.join(root, "checkpoint.json");
  fs.writeFileSync(
    file,
    JSON.stringify({ ready: "Ready.", underway: "More.", criteria: [1] }),
  );
  const out = spawnSync(
    process.execPath,
    [
      cli,
      "runner",
      "report",
      "a",
      "checkpoint",
      "--token",
      found(issueReportToken(store, { taskId: "a", attempt: 1 })),
      "--commit",
      head,
      "--checkpoint",
      file,
      "--workspace",
      root,
    ],
    { cwd: wt.a, encoding: "utf8", env: plainEnv() },
  );
  assert.equal(out.status, 0, out.stderr);
  assert.partialDeepStrictEqual(listCheckpoints(store, "a")[0], {
    commit: head,
    state: "pending",
    ready: "Ready.",
    criteria: [1],
  });
  const help = spawnSync(process.execPath, [cli, "help", "runner"], {
    encoding: "utf8",
    env: plainEnv(),
  });
  assert.match(
    help.stdout,
    /runner report TASK_ID done\|blocked\|wait\|checkpoint/,
  );
});

test("a process result in state checkpoint records the row at HEAD and queues one send", async (t) => {
  const { store, ops, wt } = await setup(t);
  commit(wt.b, "one.txt");
  fs.mkdirSync(path.join(wt.b, path.dirname(RESULT_FILE)), { recursive: true });
  fs.writeFileSync(
    path.join(wt.b, RESULT_FILE),
    JSON.stringify({
      state: "checkpoint",
      checkpoint: { ready: "Ready.", criteria: [1] },
    }),
  );
  const read = readChildResult(wt.b);
  assert.equal(read.state, "checkpoint");
  const finish = () =>
    finishProcessSession(
      ops,
      { slot: "slot-b", taskId: "b", role: "worker" },
      { ...read, worktree: wt.b },
      store,
    );
  const sends = () =>
    store
      .list<{ kind?: string; request: { text?: string; slot?: string } }>(
        "session_requests",
      )
      .filter((row) => row.kind === "send")
      .map((row) => row.request);
  await finish();
  const rows = listCheckpoints(store, "b");
  assert.equal(rows.length, 1);
  assert.equal(rows[0].commit, git(wt.b, "rev-parse", "HEAD"));
  assert.deepEqual(
    sends().map(({ slot, text }) => [slot, text]),
    [["slot-b", CHECKPOINT_TAKEN]],
  );
  // The same commit again is refused, and the child is told so.
  await finish();
  assert.equal(listCheckpoints(store, "b").length, 1);
  assert.match(
    String(sends().find((send) => send.text !== CHECKPOINT_TAKEN)?.text),
    /^Checkpoint refused: .*already checkpoint 1/,
  );
  assert.equal(
    store.get<SessionBinding>("session_bindings", "slot-b")?.report,
    undefined,
  );
  // A state with a checkpoint object elsewhere, or a bad object, is a bad file.
  fs.writeFileSync(
    path.join(wt.b, RESULT_FILE),
    JSON.stringify({ state: "done", checkpoint: { ready: "x" } }),
  );
  assert.match(String(readChildResult(wt.b).problem), /result file must be/);
});

test("both briefs name the checkpoint step only for a repository with early review", () => {
  const task = { id: "a" },
    on = { landing: "pr", earlyReview: true },
    off = { landing: "pr" },
    steps = (repository: unknown) => [
      localSteps(task, repository).join("\n"),
      localSteps(task, repository, {
        cliReport: { worktree: "/w", workspace: null },
      }).join("\n"),
      processSteps(task, { repository }).join("\n"),
    ];
  for (const text of steps(on))
    assert.match(text, /commit and report a checkpoint\. Do not push\./);
  for (const text of steps(off)) assert.doesNotMatch(text, /checkpoint/);
});
