import { execFileSync } from "node:child_process";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test, { type TestContext } from "node:test";
import {
  cliReportCaller,
  issueReportToken,
  matchCliReport,
  reportByToken,
} from "../report-match.ts";
import { Operations } from "../../api/operations.ts";
import { Store } from "../../store/store.ts";
import { snapshot } from "../../test/fixtures.ts";
import { temporaryDirectory } from "../../test/temporary.ts";
import { withStatus, type Refusal } from "../../test/refusal.ts";
import { found } from "../../test/view-shapes.ts";
import { boundWorktrees } from "../../test/delivery-fixture.ts";
import {
  deliveryPolicy,
  reconcileDeliveries,
  type Delivery,
} from "../../delivery/delivery.ts";
import { readChildResult, RESULT_FILE } from "../../executors/supervisor.ts";
import { finishProcessSession } from "../../executors/process.ts";
import { listSessionBindings } from "../../sessions/session-bindings.ts";

// What session.report answers.
type Reported = {
  report: { kind: string; commit?: string; until?: string; text?: string };
};

const git = (cwd: string, ...args: string[]) =>
  execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
const leaf = (id: string) => ({
  id,
  title: "Task " + id,
  scope: "catalog",
  status: "planned",
  epic: "sample",
  track: "catalog",
  tags: [],
  acceptance: ["Works."],
  repository: "app",
});

// Two leaves, each with a real worktree and a bound session.
async function setup(t: TestContext) {
  const root = temporaryDirectory("avoozl-report-"),
    checkout = path.join(root, "app");
  fs.mkdirSync(checkout);
  git(checkout, "init", "-b", "main");
  git(checkout, "config", "user.name", "Test");
  git(checkout, "config", "user.email", "test@example.com");
  fs.writeFileSync(path.join(checkout, "README.md"), "app\n");
  git(checkout, "add", ".");
  git(checkout, "commit", "-m", "Start");
  const store = new Store(path.join(root, "workspace.sqlite"));
  t.after(() => store.close());
  store.initialize({
    ...snapshot(),
    tasks: [leaf("a"), leaf("b")],
    edges: [],
  });
  store.put("repositories", {
    id: "app",
    root: fs.realpathSync.native(checkout),
    baseBranch: "main",
  });
  const ops = new Operations(store, { workspaceRoot: root }),
    paths = await boundWorktrees(ops, ["a", "b"]);
  return { store, ops, paths };
}

test("a token matches its task from the worktree or a folder below it", async (t) => {
  const { store, paths } = await setup(t),
    token = found(issueReportToken(store, { taskId: "a", attempt: 1 }));
  fs.mkdirSync(path.join(paths.a, "sub"));
  for (const cwd of [paths.a, path.join(paths.a, "sub")])
    assert.equal(
      matchCliReport(store, { taskId: "a", token, cwd }).slot,
      "slot-a",
    );
});

test("wrong, malformed, other-task and replaced tokens get 403 and never echo the token", async (t) => {
  const { store, ops, paths } = await setup(t),
    token = found(issueReportToken(store, { taskId: "a", attempt: 1 })),
    tokenB = found(issueReportToken(store, { taskId: "b", attempt: 1 })),
    refuse = (input: { taskId: string; token?: string }, pattern: RegExp) =>
      assert.throws(
        () => matchCliReport(store, { cwd: paths.a, ...input }),
        (e: Refusal) =>
          e.status === 403 &&
          pattern.test(e.message) &&
          !e.message.includes(token),
      );
  refuse({ taskId: "a", token: "0".repeat(48) }, /does not match/);
  refuse({ taskId: "a", token: "nope" }, /malformed/);
  refuse({ taskId: "a" }, /malformed/);
  refuse({ taskId: "a", token: tokenB }, /does not match/);
  // A new attempt replaces the token.
  await ops.execute("session.bind", {
    taskId: "a",
    slot: "slot-a2",
    attempt: 2,
    source: "tick",
    title: "avoozl:a Task a",
  });
  refuse({ taskId: "a", token }, /does not match/);
  assert.equal(
    matchCliReport(store, {
      taskId: "a",
      token: found(issueReportToken(store, { taskId: "a", attempt: 2 })),
      cwd: paths.a,
    }).slot,
    "slot-a2",
  );
});

test("a report from another task's worktree, a symlink out, or a missing folder gets 403", async (t) => {
  const { store, paths } = await setup(t),
    token = found(issueReportToken(store, { taskId: "a", attempt: 1 })),
    link = path.join(paths.a, "escape");
  fs.symlinkSync(paths.b, link);
  for (const cwd of [paths.b, link, path.join(paths.a, "missing")])
    assert.throws(
      () => matchCliReport(store, { taskId: "a", token, cwd }),
      withStatus(403, /worktree/),
    );
});

test("a matched report is accepted without MCP identity, an unmatched one is not", async (t) => {
  const { store, ops, paths } = await setup(t),
    token = found(issueReportToken(store, { taskId: "a", attempt: 1 })),
    progress = { taskId: "a", kind: "progress", text: "Halfway." };
  await assert.rejects(
    ops.execute("session.report", progress, undefined, {}),
    withStatus(403),
  );
  const binding = matchCliReport(store, { taskId: "a", token, cwd: paths.a }),
    done = await ops.execute<Reported>("session.report", progress, undefined, {
      caller: cliReportCaller(binding),
    });
  assert.ok(done.report);
  // Task a's token cannot speak for task b.
  assert.throws(() =>
    matchCliReport(store, { taskId: "b", token, cwd: paths.b }),
  );
});

test("reportByToken reads the commit from HEAD and refuses a wrong token or worktree", async (t) => {
  const { store, ops, paths } = await setup(t),
    token = found(issueReportToken(store, { taskId: "a", attempt: 1 }));
  await assert.rejects(
    reportByToken(store, ops, {
      taskId: "a",
      state: "done",
      token,
      cwd: paths.b,
    }),
    withStatus(403),
  );
  await assert.rejects(
    reportByToken(store, ops, {
      taskId: "a",
      state: "done",
      token: "1".repeat(48),
      cwd: paths.a,
    }),
    withStatus(403),
  );
  fs.writeFileSync(path.join(paths.a, "x.txt"), "x\n");
  git(paths.a, "add", ".");
  git(
    paths.a,
    "-c",
    "user.name=T",
    "-c",
    "user.email=t@e.x",
    "commit",
    "-m",
    "Work",
  );
  const result = await reportByToken(store, ops, {
    taskId: "a",
    state: "done",
    token,
    cwd: paths.a,
  });
  assert.partialDeepStrictEqual(result, {
    report: { commit: git(paths.a, "rev-parse", "HEAD") },
  });
});

// Stalled workers SW6.1, SW6.2 (§D9.1): a timed wait.
const HOUR = 3_600_000;
// `ms` from now as an ISO 8601 time at -06:00.
const centralTime = (ms: number) =>
  new Date(Date.now() + ms - 6 * HOUR).toISOString().replace("Z", "-06:00");
const writeResult = (worktree: string, value: unknown) => {
  fs.mkdirSync(path.join(worktree, path.dirname(RESULT_FILE)), {
    recursive: true,
  });
  fs.writeFileSync(path.join(worktree, RESULT_FILE), JSON.stringify(value));
};

test("a wait by command line or result file ends the attempt as waiting, counted against no bound", async (t) => {
  const { store, ops, paths } = await setup(t),
    token = found(issueReportToken(store, { taskId: "a", attempt: 1 })),
    until = centralTime(2 * HOUR),
    text = "Check the hardware test result after 2 p.m.";
  const chat = (await reportByToken(store, ops, {
    taskId: "a",
    state: "wait",
    token,
    cwd: paths.a,
    until,
    text,
  })) as Reported;
  assert.equal(chat.report.kind, "wait");
  assert.equal(chat.report.until, new Date(until).toISOString());
  writeResult(paths.b, { state: "waiting", text, until });
  const read = readChildResult(paths.b);
  assert.deepEqual(read, { state: "waiting", text, until });
  await finishProcessSession(
    ops,
    { slot: "slot-b", taskId: "b", role: "worker" },
    { ...read, worktree: paths.b },
    store,
  );
  // Each executor's read after the report finds the session ended, so the
  // guard lets the attempt end (SW6.4).
  for (const binding of listSessionBindings(store))
    store.put("session_bindings", {
      ...binding,
      status: "idle",
      statusAt: new Date(Date.now() + 1000).toISOString(),
    });
  // No retries at all: a wait is still not a failure.
  await reconcileDeliveries(
    store,
    deliveryPolicy({ delivery: { retries: 0 } }),
    {},
  );
  for (const id of ["a", "b"]) {
    const delivery = found(store.get<Delivery>("task_deliveries", id));
    assert.equal(delivery.state, "waiting", id);
    assert.partialDeepStrictEqual(delivery.attempts, [
      {
        attempt: 1,
        outcome: "waiting",
        until: new Date(until).toISOString(),
        lastReport: text,
      },
    ]);
  }
});

test("a wait with a bad wake time or reason is refused with the reason", async (t) => {
  const { store, ops, paths } = await setup(t),
    token = found(issueReportToken(store, { taskId: "a", attempt: 1 })),
    wait = (fields: { until?: string; text?: string }) =>
      reportByToken(store, ops, {
        taskId: "a",
        state: "wait",
        token,
        cwd: paths.a,
        text: "Wait for the rig.",
        ...fields,
      });
  for (const [fields, reason] of [
    [{ until: undefined }, /needs until/],
    [{ until: "2026-11-24T14:00:00" }, /with a zone/],
    [{ until: "tomorrow" }, /with a zone/],
    // Times Date.parse would roll over to another day.
    [{ until: "2026-02-30T10:00:00Z" }, /real ISO 8601 time/],
    [{ until: "2026-11-24T24:00:00Z" }, /real ISO 8601 time/],
    [{ until: centralTime(-60_000) }, /not in the future/],
    [{ until: centralTime(73 * HOUR) }, /more than 72 hours ahead/],
    [{ until: centralTime(HOUR), text: "  " }, /at most 300 characters/],
    [{ until: centralTime(HOUR), text: "x".repeat(301) }, /at most 300/],
  ] as const)
    await assert.rejects(wait(fields), withStatus(400, reason));
  // Only a wait names until.
  await assert.rejects(
    ops.execute(
      "session.report",
      { taskId: "a", kind: "progress", until: centralTime(HOUR) },
      undefined,
      { caller: cliReportCaller({ slot: "slot-a" }) },
    ),
    withStatus(400, /Only a wait report names until/),
  );
  // A child cannot be told: its refused wait is recorded blocked with why.
  writeResult(paths.b, { state: "waiting", text: "x" });
  assert.match(String(readChildResult(paths.b).problem), /"waiting"/);
  await finishProcessSession(
    ops,
    { slot: "slot-b", taskId: "b", role: "worker" },
    {
      state: "waiting",
      text: "Wait for the rig.",
      until: centralTime(-HOUR),
      worktree: paths.b,
    },
    store,
  );
  const binding = found(
    store.get<{ report?: { kind: string; text: string } }>(
      "session_bindings",
      "slot-b",
    ),
  );
  assert.equal(binding.report?.kind, "blocked");
  assert.match(
    String(binding.report?.text),
    /^The wait report was refused: .*not in the future/,
  );
});
