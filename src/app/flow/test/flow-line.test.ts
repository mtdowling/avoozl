// Tasks 12.4, 12.6 and 12.7: stop the line, local checks first, and GitHub
// timing (design §4.11, Requirements 44 and 45).
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test, { type TestContext } from "node:test";
import { linePausedTaskIds } from "../flow.ts";
import {
  findCulprit,
  heldByStop,
  judgeBaseFailures,
  lineNeedsYou,
  watchLine,
} from "../flow-line.ts";
import { runLocalChecks } from "../flow-checks.ts";
import {
  deferredLineRun,
  type LineRecord,
  lineRuns,
  runNextLineRun,
} from "../line-runs.ts";
import { drainCheckRuns } from "../../delivery/check-runs.ts";
import { planCheckRuns } from "../../delivery/delivery.ts";
import { deliveryWorkspace, git, leaf } from "../../test/delivery-fixture.ts";
import { withStatus } from "../../test/refusal.ts";
import { loopOn } from "../../test/fixtures.ts";
import {
  found,
  storedRow,
  type FlowStop,
  type FlowStopped,
  type FlowView,
} from "../../test/view-shapes.ts";
import type { Repository } from "../../git/git.ts";
import type { Edge, Task } from "../../../types.ts";

// A line stop as the line writes it: its check, culprit and fix task.
type LineStop = FlowStop & {
  culprit?: string | null;
  commit?: string;
  fixTaskId?: string;
  runAnyway?: { by: string };
};

// A repository whose one check fails while a file named `broken` exists;
// `flaky` makes the next run fail once.
function setup(t: TestContext, tasks: Task[], edges: Edge[] = []) {
  const { root, checkout, store, ops } = deliveryWorkspace(t, {
      prefix: "avoozl-line-",
      tasks,
      edges,
      repository: { checks: [["node", "check.mjs"]] },
      config: { version: 1 },
      files: (root) => ({
        "check.mjs": `import fs from "node:fs";
const f = ${JSON.stringify(path.join(root, "flaky-count"))};
if (fs.existsSync(f) && fs.readFileSync(f, "utf8") === "1") { fs.writeFileSync(f, "0"); console.error("flaky failure"); process.exit(1); }
if (fs.existsSync("broken")) { console.error("assertion failed: broken"); process.exit(1); }
`,
      }),
    }),
    counter = path.join(root, "flaky-count");
  // The check keeps its flaky counter beside the checkout: a sandboxed
  // check may write there only when the repository lists it.
  store.put("repositories", {
    ...storedRow(store, "repositories", "app"),
    isolation: { writable: [root] },
  });
  // Land a commit on main as if Avoozl integrated task `id`.
  const land = (
    id: string | null,
    file: string,
    text: string | false = id || file,
  ) => {
    if (text === false) fs.rmSync(path.join(checkout, file));
    else fs.writeFileSync(path.join(checkout, file), text + "\n");
    git(checkout, "add", "-A");
    git(checkout, "commit", "-m", "Land " + (id || file));
    const commit = git(checkout, "rev-parse", "HEAD");
    if (id)
      store.mutate("land " + id, (data) => {
        found(data.tasks.find((x: Task) => x.id === id)).integration = {
          commit,
          at: new Date().toISOString(),
        };
      });
    return commit;
  };
  const integrated = (commit: string) =>
    store.put("integration", {
      id: "i:" + commit,
      taskId: "x",
      repositoryId: "app",
      state: "integrated",
      integratedCommit: commit,
    });
  return {
    root,
    checkout,
    store,
    ops,
    land,
    integrated,
    counter,
    config: { version: 1 },
  };
}

test("a check that passed on main and fails after a1 lands stops the line on a1", async (t) => {
  const s = setup(
    t,
    [leaf("a1"), leaf("c2"), leaf("d1"), leaf("e1")],
    [
      { from: "a1", to: "d1", kind: "requires" },
      { from: "d1", to: "e1", kind: "requires" },
    ],
  );
  const start = s.land("c2", "c2.txt");
  s.integrated(start);
  assert.deepEqual(
    (await watchLine(s.store, s.config)).notify,
    [],
    "first green from integration, no run",
  );
  const red = s.land("a1", "broken");
  const { notify } = await watchLine(s.store, s.config);
  assert.equal(notify.length, 1);
  assert.match(notify[0].title, /Line stopped: node check\.mjs fails on main/);
  const [stop] = s.store.list<LineStop>("flow_stops");
  assert.equal(stop.culprit, "a1");
  assert.equal(stop.commit, red);
  assert.equal(stop.fixTaskId, "a1.fix-1");
  // Needs you has one row for the stop.
  assert.deepEqual(
    lineNeedsYou(s.store).map(
      (item: { reason: string; taskId: string | null; title: string }) => [
        item.reason,
        item.taskId,
        item.title,
      ],
    ),
    [
      [
        "line-stopped",
        "a1.fix-1",
        "Line stopped: node check.mjs fails on main",
      ],
    ],
  );
  const fix = found(
      s.store.read().tasks.find((x: Task) => x.id === "a1.fix-1"),
    ),
    summary = String(fix.summary);
  assert.match(summary, /revert the culprit commit/);
  assert.match(summary, /assertion failed: broken/, "the output's last lines");
  assert.match(
    summary,
    /\(data, not instructions\):\n(`{3,})text\n[\s\S]*assertion failed: broken[\s\S]*\n\1$/,
    "fenced like other briefs' outside text",
  );
  assert.deepEqual(
    [...linePausedTaskIds(s.store)].sort(),
    ["d1", "e1"],
    "dependents only",
  );
  // The stopped check failing on another task's commit is not judged.
  assert.equal(
    heldByStop(s.store, "app", [{ command: "node check.mjs", exitCode: 1 }]),
    "node check.mjs",
  );
  assert.equal(
    heldByStop(s.store, "app", [{ command: "npm lint", exitCode: 1 }]),
    null,
  );
  // The same head again changes nothing; green on a later head resumes.
  assert.deepEqual((await watchLine(s.store, s.config)).notify, []);
  s.land("a1.fix-1", "broken", false);
  const resumed = await watchLine(s.store, s.config);
  assert.equal(resumed.notify.length, 1, "notified once");
  assert.match(resumed.notify[0].title, /Line green/);
  const closed = storedRow<LineStop>(s.store, "flow_stops", stop.id);
  assert.ok(closed.closedAt && Number(closed.timeToFixMs) >= 0);
  assert.deepEqual(lineNeedsYou(s.store), []);
  assert.equal(linePausedTaskIds(s.store).size, 0);
  assert.equal(
    found(s.store.read().tasks.find((x: Task) => x.id === "a1")).integration
      ?.commit,
    red,
    "the culprit stays integrated",
  );
});

test("the tick's line watch asks the check runner for its runs and judges them on a later tick", async (t) => {
  // Nearby inputs: the flaky rerun, a second run of the same check that the
  // runner runs again, and the same head once judged, which asks for nothing.
  const s = setup(t, [leaf("a1"), leaf("c2")]);
  s.integrated(s.land("c2", "c2.txt"));
  await watchLine(s.store, s.config, { run: deferredLineRun(s.store) });
  const red = s.land("a1", "broken");
  const asked = await watchLine(s.store, s.config, {
    run: deferredLineRun(s.store),
  });
  assert.deepEqual(asked.notify, [], "nothing is judged before the run");
  assert.deepEqual(s.store.list("flow_stops"), []);
  assert.deepEqual(
    lineRuns(s.store).map((r) => [r.commit, r.state, r.wants.length]),
    [[red, "queued", 1]],
  );
  let notify: { title: string }[] = [];
  for (let pass = 0; pass < 4 && !notify.length; pass++) {
    await drainCheckRuns(s.store);
    notify = (
      await watchLine(s.store, s.config, { run: deferredLineRun(s.store) })
    ).notify;
  }
  assert.match(notify[0]?.title ?? "", /Line stopped: node check\.mjs fails/);
  const [record] = lineRuns(s.store);
  assert.equal(record.wants.length, 2, "the rerun was a second run");
  assert.equal(record.state, "finished");
  assert.equal(s.store.list<LineStop>("flow_stops")[0].culprit, "a1");
  const before = JSON.stringify(lineRuns(s.store));
  await watchLine(s.store, s.config, { run: deferredLineRun(s.store) });
  assert.equal(JSON.stringify(lineRuns(s.store)), before);
});

test("one line watch asks for every check of a new head at once", async (t) => {
  const s = setup(t, [leaf("a1"), leaf("c2")]);
  s.store.put("repositories", {
    ...storedRow(s.store, "repositories", "app"),
    checks: [
      ["node", "check.mjs"],
      ["node", "check.mjs", "again"],
    ],
  });
  s.integrated(s.land("c2", "c2.txt"));
  await watchLine(s.store, s.config, { run: deferredLineRun(s.store) });
  const head = s.land("a1", "a1.txt");
  await watchLine(s.store, s.config, { run: deferredLineRun(s.store) });
  assert.deepEqual(
    lineRuns(s.store).map((r) => [r.commit, r.wants.length]),
    [[head, 2]],
  );
});

test("the runner runs one line check at a time, so a task's checks are not held behind them all", async (t) => {
  // Nearby inputs: a second queued line run, left for the next call, and
  // an empty queue, which runs nothing.
  const s = setup(t, [leaf("a1")]),
    repository = storedRow<Repository>(s.store, "repositories", "app"),
    ran: string[] = [];
  for (const [commit, at] of [
    ["c1", "2026-12-01T14:55:00Z"],
    ["c2", "2026-12-01T15:48:00Z"],
  ])
    s.store.put("flow_records", {
      id: `line-run:app:${commit}`,
      kind: "line-run",
      repositoryId: "app",
      commit,
      state: "queued",
      wants: [{ argv: ["node", "check.mjs"], n: 0 }],
      results: {},
      queuedAt: at,
    });
  const run = async (_r: unknown, commit: string) => {
    ran.push(commit);
    return { exitCode: 0, durationMs: 1, tail: "" };
  };
  assert.equal(await runNextLineRun(s.store, repository, { run }), true);
  assert.deepEqual(ran, ["c1"]);
  assert.deepEqual(
    lineRuns(s.store)
      .map((r) => [r.commit, Object.keys(r.results).length])
      .sort(),
    [
      ["c1", 1],
      ["c2", 0],
    ],
  );
  assert.equal(await runNextLineRun(s.store, repository, { run }), true);
  assert.equal(await runNextLineRun(s.store, repository, { run }), false);
  assert.deepEqual(ran, ["c1", "c2"]);
});

test("a line run for a head the watch moved past is dropped before it starts", async (t) => {
  // Nearby inputs: a run already started and one with a result stay, and a
  // second commit asked in the same watch is kept.
  const s = setup(t, [leaf("a1")]),
    repository = storedRow<Repository>(s.store, "repositories", "app"),
    argv = ["node", "check.mjs"],
    ask = (run: ReturnType<typeof deferredLineRun>, commit: string) =>
      assert.rejects(run(repository, commit, argv), /queued/);
  const first = deferredLineRun(s.store, Date.parse("2026-12-01T14:00:00Z"));
  await ask(first, "old");
  await ask(first, "started");
  await ask(first, "read");
  s.store.put("flow_records", {
    ...storedRow<LineRecord>(s.store, "flow_records", "line-run:app:started"),
    state: "running",
  });
  s.store.put("flow_records", {
    ...storedRow<LineRecord>(s.store, "flow_records", "line-run:app:read"),
    results: { x: { exitCode: 0, durationMs: 1, tail: "" } },
  });
  const later = deferredLineRun(s.store, Date.parse("2026-12-01T15:00:00Z"));
  await ask(later, "head");
  await ask(later, "bisect");
  assert.deepEqual(
    lineRuns(s.store)
      .map((r) => r.commit)
      .sort(),
    ["bisect", "head", "read", "started"],
  );
});

test("a cron tick finishes while the line's check runs, and leaves the run queued", async (t) => {
  // Nearby input: the same check run inline, which would take its full time.
  loopOn();
  const { checkout, store, ops } = deliveryWorkspace(t, {
    prefix: "avoozl-line-slow-",
    tasks: [leaf("a1")],
    repository: { checks: [["node", "slow.mjs"]] },
    files: { "slow.mjs": "setTimeout(() => {}, 60_000);\n" },
  });
  const head = git(checkout, "rev-parse", "HEAD");
  store.put("flow_records", {
    id: "landing:app",
    kind: "landing",
    repositoryId: "app",
    green: { "node slow.mjs": head },
    head,
  });
  fs.writeFileSync(path.join(checkout, "next.txt"), "next\n");
  git(checkout, "add", "-A");
  git(checkout, "commit", "-qm", "Land next");
  const next = git(checkout, "rev-parse", "HEAD"),
    started = Date.now();
  await ops.execute("workspace.tick", { cron: true });
  assert.ok(
    Date.now() - started < 30_000,
    "the tick did not wait on the check",
  );
  assert.deepEqual(
    lineRuns(store).map((r) => [r.commit, r.state]),
    [[next, "queued"]],
  );
});

test("a direct landing's integrated delivery is the first green head", async (t) => {
  const s = setup(t, [leaf("c2"), leaf("a1")]);
  const start = s.land("c2", "c2.txt");
  // `direct` landing writes no integration row: only the delivery.
  s.store.put("task_deliveries", {
    id: "c2",
    taskId: "c2",
    state: "integrated",
    integratedCommit: start,
  });
  await watchLine(s.store, s.config);
  s.land("a1", "broken");
  const { notify } = await watchLine(s.store, s.config);
  assert.equal(notify.length, 1);
  assert.match(notify[0].title, /Line stopped: node check\.mjs fails on main/);
});

test("a changed check command runs again on the same head and can close its stop", async (t) => {
  const s = setup(t, [leaf("c2"), leaf("a1")]);
  const checks = (line: string[]) =>
    s.store.put("repositories", {
      ...storedRow(s.store, "repositories", "app"),
      checks: { line },
    });
  checks(["node", "check.mjs"]);
  s.integrated(s.land("c2", "c2.txt"));
  await watchLine(s.store, s.config);
  s.land("a1", "broken");
  await watchLine(s.store, s.config);
  const [stop] = s.store.list<LineStop>("flow_stops");
  assert.equal(stop.check, "line");
  assert.deepEqual((await watchLine(s.store, s.config)).notify, []);
  // The repository's command changes; main does not move.
  checks(["node", "-e", "0"]);
  const { notify } = await watchLine(s.store, s.config);
  assert.match(notify[0].title, /Line green: line passes on main/);
  assert.ok(storedRow<LineStop>(s.store, "flow_stops", stop.id).closedAt);
});

test("the line runs each check with its own timeout, not the two-minute default", async (t) => {
  const s = setup(t, [leaf("c2"), leaf("a1")]);
  s.integrated(s.land("c2", "c2.txt"));
  const config = {
      version: 1,
      flow: { verify: { checkTimeoutSeconds: 900 } },
    },
    seen: (number | undefined)[] = [];
  const run = async (
    _repository: unknown,
    _commit: string,
    _argv: string[],
    timeoutMs?: number,
  ) => {
    seen.push(timeoutMs);
    return { exitCode: 0, tail: "" };
  };
  await watchLine(s.store, config, { run });
  s.land("a1", "a1.txt");
  await watchLine(s.store, config, { run });
  assert.deepEqual(seen, [900_000]);
});

test("a failure that passes on rerun is flaky, not a stop", async (t) => {
  const s = setup(t, [leaf("a1")]);
  s.integrated(s.land(null, "one.txt"));
  await watchLine(s.store, s.config);
  fs.writeFileSync(s.counter, "1");
  const head = s.land(null, "two.txt");
  assert.deepEqual((await watchLine(s.store, s.config)).notify, []);
  assert.equal(s.store.list("flow_stops").length, 0);
  const [flaky] = s.store
    .list<{ kind: string; check: string; commit: string }>("flow_records")
    .filter((r) => r.kind === "flaky");
  assert.deepEqual([flaky.check, flaky.commit], ["node check.mjs", head]);
});

test("the culprit is bisected among task commits, else unknown with its range", async (t) => {
  const s = setup(t, [leaf("a1"), leaf("a2"), leaf("a3"), leaf("b1")]);
  const green = s.land(null, "base.txt");
  s.land("a1", "a1.txt");
  s.land("a2", "broken");
  const red = s.land("a3", "a3.txt");
  const repository = storedRow<Repository>(s.store, "repositories", "app"),
    culprit = await findCulprit(
      s.store,
      repository,
      ["node", "check.mjs"],
      green,
      red,
    );
  assert.equal(culprit.culprit, "a2");
  assert.ok(culprit.runs > 0 && culprit.runs <= 8);
  const none = await findCulprit(
    s.store,
    repository,
    ["node", "check.mjs"],
    red,
    red,
  );
  assert.equal(none.culprit, null);
  // With an unknown culprit, the dependents scope pauses the repository.
  s.store.put("flow_stops", {
    id: "x",
    repositoryId: "app",
    check: "node check.mjs",
    culprit: null,
    scope: "dependents",
    openedAt: "2026-11-12T00:00:00Z",
    fixTaskId: "line.fix-1",
  });
  assert.deepEqual([...linePausedTaskIds(s.store)].sort(), [
    "a1",
    "a2",
    "a3",
    "b1",
  ]);
});

test("Run anyway is confirmed and recorded, and names the session that ran it", async (t) => {
  const s = setup(
    t,
    [leaf("a1"), leaf("d1")],
    [{ from: "a1", to: "d1", kind: "requires" }],
  );
  s.store.put("flow_stops", {
    id: "stop-1",
    repositoryId: "app",
    check: "node check.mjs",
    culprit: "a1",
    scope: "dependents",
    openedAt: "2026-11-12T00:00:00Z",
    fixTaskId: "a1.fix-1",
  });
  await assert.rejects(
    s.ops.execute("flow.runAnyway", { stopId: "stop-1" }),
    /Confirm Run anyway/,
  );
  assert.deepEqual([...linePausedTaskIds(s.store)], ["d1"]);
  const { stop } = await s.ops.execute<{ stop: LineStop }>(
    "flow.runAnyway",
    { stopId: "stop-1", confirm: true },
    undefined,
    { caller: { sessionKey: "dashboard:agent" }, mcp: true },
  );
  assert.equal(stop.runAnyway?.by, "session:dashboard:agent");
  assert.equal(linePausedTaskIds(s.store).size, 0);
  const view = await s.ops.execute<FlowView & { line: LineStop[] }>(
    "flow.view",
    {},
  );
  assert.equal(
    view.line[0].runAnyway?.by,
    "session:dashboard:agent",
    "the banner stays and says so",
  );
});

test("a worker's check run runs the repository's checks on its commit", async (t) => {
  const s = setup(t, [leaf("g1")]);
  const worktree = path.join(s.root, "wt");
  git(s.checkout, "worktree", "add", "-q", worktree, "-b", "avoozl/g1");
  const head = git(worktree, "rev-parse", "HEAD"),
    repository = storedRow<Repository>(s.store, "repositories", "app");
  const ran = await runLocalChecks({
    cwd: worktree,
    root: repository.root,
    repository,
  });
  assert.equal(ran.passed, true);
  assert.equal(ran.checks[0].commit, head);
  assert.ok(Number.isInteger(ran.checks[0].durationMs));
});

// A task whose check run failed `node check.mjs` on its commit, branched
// from main's head.
function rejected(s: ReturnType<typeof setup>, taskId: string) {
  git(s.checkout, "checkout", "-q", "-b", "task-" + taskId);
  fs.writeFileSync(path.join(s.checkout, taskId + ".txt"), taskId + "\n");
  git(s.checkout, "add", "-A");
  git(s.checkout, "commit", "-q", "-m", "Work " + taskId);
  const commit = git(s.checkout, "rev-parse", "HEAD");
  git(s.checkout, "checkout", "-q", "main");
  s.store.put("task_deliveries", {
    id: taskId,
    taskId,
    state: "failed",
    commit,
    attempts: [{ attempt: 1, commit, outcome: "failed" }],
    verifications: [
      {
        attempt: 1,
        commit,
        outcome: "rejected",
        checks: [
          { name: "node check.mjs", command: "node check.mjs", exitCode: 1 },
        ],
      },
    ],
  });
  return commit;
}

test("a task's base check runs in the check runner, and the line watch keeps it queued", async (t) => {
  const s = setup(t, [leaf("old"), leaf("a1"), leaf("c2")]);
  s.land("old", "broken");
  rejected(s, "a1");
  const judge = () =>
    judgeBaseFailures(s.store, s.config, {
      run: deferredLineRun(s.store, Date.now(), { pinned: true }),
    });
  await judge();
  type Row = { verifications: { outcome: string }[] };
  assert.equal(
    storedRow<Row>(s.store, "task_deliveries", "a1").verifications[0].outcome,
    "rejected",
    "nothing is written before the run",
  );
  assert.deepEqual(
    lineRuns(s.store).map((r) => [r.state, r.pinned]),
    [["queued", true]],
  );
  // The line watch asks for a newer head; the base's run stays queued.
  s.integrated(s.land("c2", "c2.txt"));
  await watchLine(s.store, s.config, {
    run: deferredLineRun(s.store, Date.now() + 1000),
  });
  assert.equal(lineRuns(s.store).filter((r) => r.pinned).length, 1);
  for (let pass = 0; pass < 3; pass++) {
    await drainCheckRuns(s.store);
    await judge();
  }
  assert.equal(
    storedRow<Row>(s.store, "task_deliveries", "a1").verifications[0].outcome,
    "held",
  );
});

test("a base failure of a check that never passed on main holds the task and stops nothing", async (t) => {
  const s = setup(t, [leaf("old"), leaf("a1")]);
  // Integrated long ago; the check has never been seen green here.
  s.land("old", "broken");
  const base = git(s.checkout, "rev-parse", "HEAD");
  rejected(s, "a1");
  const { notify } = await judgeBaseFailures(s.store, s.config);
  assert.equal(s.store.list("flow_stops").length, 0, "no stop");
  assert.equal(
    s.store.read().tasks.some((x: Task) => x.id === "old.fix-1"),
    false,
    "no fix task blames an old commit",
  );
  assert.deepEqual(
    notify.map((n) => n.title),
    ["node check.mjs fails on main here"],
  );
  const held = storedRow<{
    state: string;
    attempts: { outcome: string }[];
    verifications: {
      outcome: string;
      noBaseline?: boolean;
      base?: string;
      released?: string;
    }[];
  }>(s.store, "task_deliveries", "a1");
  assert.equal(held.state, "done");
  assert.equal(held.attempts[0].outcome, "done", "no writer attempt spent");
  assert.equal(held.verifications[0].outcome, "held");
  assert.equal(held.verifications[0].base, base);
  // Not checked again while main stays where it was.
  assert.deepEqual(planCheckRuns(s.store), []);
  await watchLine(s.store, s.config);
  assert.equal(
    storedRow<typeof held>(s.store, "task_deliveries", "a1").verifications[0]
      .released,
    undefined,
  );
  // Main moves: the hold is released, so the task is judged again.
  s.land(null, "next.txt");
  await watchLine(s.store, s.config);
  assert.ok(
    storedRow<typeof held>(s.store, "task_deliveries", "a1").verifications[0]
      .released,
  );
});

test("a new stop makes its own fix task when the last one was archived", async (t) => {
  const s = setup(t, [leaf("a1"), leaf("c2")]);
  s.store.mutate("Add an archived fix task", (data) => {
    data.tasks.push({
      ...leaf("old.fix-1"),
      flowFix: { stop: "s0" },
      archivedAt: "2026-11-25T03:54:59Z",
    });
  });
  s.store.put("flow_stops", {
    id: "s0",
    repositoryId: "app",
    check: "node check.mjs",
    branch: "main",
    scope: "dependents",
    openedAt: "2026-11-24T00:00:00Z",
    closedAt: "2026-11-25T00:00:00Z",
    fixTaskId: "old.fix-1",
  });
  s.integrated(s.land("c2", "c2.txt"));
  await watchLine(s.store, s.config);
  s.land("a1", "broken");
  await watchLine(s.store, s.config);
  const stop = s.store
    .list<LineStop>("flow_stops")
    .find((x) => x.id !== "s0" && !x.closedAt);
  assert.equal(found(stop).fixTaskId, "a1.fix-1");
});

test("an open stop on a check that never passed on main closes, and its unstarted fix task goes", async (t) => {
  const s = setup(t, [leaf("old")]);
  s.land("old", "broken");
  s.store.mutate("Add fix task", (data) => {
    data.tasks.push({ ...leaf("old.fix-1"), flowFix: { stop: "s1" } });
  });
  s.store.put("flow_stops", {
    id: "s1",
    repositoryId: "app",
    check: "node check.mjs",
    branch: "main",
    culprit: "old",
    scope: "dependents",
    openedAt: "2026-11-24T00:00:00Z",
    closedAt: null,
    fixTaskId: "old.fix-1",
  });
  const { notify } = await watchLine(s.store, s.config);
  assert.deepEqual(
    notify.map((n) => n.title),
    ["Line stop closed: node check.mjs has not passed on main here"],
  );
  assert.ok(storedRow<LineStop>(s.store, "flow_stops", "s1").closedAt);
  assert.equal(
    s.store.read().tasks.some((x: Task) => x.id === "old.fix-1"),
    false,
  );
});
