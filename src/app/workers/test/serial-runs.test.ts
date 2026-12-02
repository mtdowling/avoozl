// Serial runs, the worker's side (serial-task-runs SR3): the brief lists the
// members, each member's report checks its commit holds its tick, the time
// box starts again at each report, and a blocked member shortens or holds the
// run.
import { execFileSync } from "node:child_process";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test, { type TestContext } from "node:test";
import { Operations } from "../../api/operations.ts";
import {
  cacheClaim,
  parseLease,
  runnerId,
  type LeaseMember,
} from "../claims.ts";
import { issueReportToken, reportByToken } from "../report-match.ts";
import { boxStart, runNotes, runProgress, runView } from "../serial-runs.ts";
import { leaseGitHub } from "../../test/lease-github.ts";
import { landingQueue } from "../../landing/landing-queue.ts";
import { Store } from "../../store/store.ts";
import { snapshot } from "../../test/fixtures.ts";
import { temporaryDirectory } from "../../test/temporary.ts";
import { withStatus } from "../../test/refusal.ts";
import { found } from "../../test/view-shapes.ts";
import { boundWorktrees } from "../../test/delivery-fixture.ts";
import { leafBrief } from "../../delivery/delivery.ts";

const git = (cwd: string, ...args: string[]) =>
  execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
const ids = ["r-1", "r-2", "r-3"];
const leaf = (id: string) => ({
  id,
  title: `Task ${id}`,
  scope: "catalog",
  status: "planned",
  track: "catalog",
  tags: [],
  acceptance: [`${id} works`],
  repository: "app",
  planId: "parser",
});
const members: LeaseMember[] = ids.slice(1).map((id) => ({
  id,
  task: `Task ${id}`,
  done: [`${id} works`],
}));

// The spec's task list with the first `n` boxes ticked.
const spec = (n: number) =>
  [
    "# Runs",
    "",
    "## Tasks",
    "",
    ...ids.map(
      (id, i) =>
        `- [${i < n ? "x" : " "}] \`${id}\` Task ${id}\n  - ${id} works`,
    ),
    "",
  ].join("\n");

// A claim of r-1 with the run r-1 to r-3, a worktree and a bound worker.
async function setup(t: TestContext) {
  const root = temporaryDirectory("avoozl-run-"),
    checkout = path.join(root, "app");
  fs.mkdirSync(path.join(checkout, ".kiro", "specs"), { recursive: true });
  git(checkout, "init", "-b", "main");
  git(checkout, "config", "user.name", "Test");
  git(checkout, "config", "user.email", "test@example.com");
  fs.writeFileSync(path.join(checkout, ".kiro", "specs", "parser.md"), spec(0));
  git(checkout, "add", ".");
  git(checkout, "commit", "-m", "Start");
  const store = new Store(path.join(root, "workspace.sqlite"));
  t.after(() => store.close());
  store.initialize({
    ...snapshot(),
    tasks: ids.map(leaf),
    edges: [],
  });
  store.put("repositories", {
    id: "app",
    root: fs.realpathSync.native(checkout),
    github: "o/app",
    baseBranch: "main",
  });
  const runner = String(await runnerId(fs.realpathSync.native(checkout)));
  cacheClaim(store, "o/app", {
    spec: "parser",
    task: "r-1",
    branch: "avoozl/parser/r-1",
    sha: "a".repeat(40),
    own: true,
    lease: {
      ref: "avoozl-lease/parser/r-1/1",
      generation: 1,
      sha: "b".repeat(40),
      runner,
      members,
    },
  });
  const ops = new Operations(store, { workspaceRoot: root }),
    worktree = (await boundWorktrees(ops, ["r-1"]))["r-1"];
  git(worktree, "config", "user.name", "Test");
  git(worktree, "config", "user.email", "test@example.com");
  const token = found(issueReportToken(store, { taskId: "r-1", attempt: 1 }));
  // Commit `n` ticks in the worktree, as one commit.
  const commit = (n: number, file = `work-${n}.txt`) => {
    fs.writeFileSync(
      path.join(worktree, ".kiro", "specs", "parser.md"),
      spec(n),
    );
    fs.writeFileSync(path.join(worktree, file), "work\n");
    git(worktree, "add", ".");
    git(worktree, "commit", "-m", `Member ${n}`);
    return git(worktree, "rev-parse", "HEAD");
  };
  const report = (taskId: string, state: string, text?: string) =>
    reportByToken(store, ops, {
      taskId,
      state,
      token,
      cwd: worktree,
      ...(text ? { text } : {}),
    });
  return { store, ops, worktree, token, commit, report, runner };
}

test("the brief lists every member in order with its done bullets and its report command", async (t) => {
  const { store } = await setup(t),
    data = store.read(),
    brief = leafBrief(store, data, {
      task: found(data.tasks.find((task) => task.id === "r-1")),
      repository: found(store.get("repositories", "app")),
      attempt: 1,
      delivery: null,
    });
  assert.match(brief, /serial run of 3 tasks/);
  for (const [i, id] of ids.entries()) {
    assert.match(brief, new RegExp(`${i + 1}\\. ${id}: Task ${id}`));
    assert.match(brief, new RegExp(`- ${id} works`));
    assert.match(brief, new RegExp(`runner report ${id} done --workspace `));
  }
  // A task with no later member gets no run text.
  assert.deepEqual(
    runNotes({ id: "x" }, [], () => ""),
    [],
  );
});

test("a member's done report needs its tick and every tick before it in its commit", async (t) => {
  const { store, worktree, commit, report } = await setup(t);
  // Work without a tick.
  fs.writeFileSync(path.join(worktree, "work.txt"), "work\n");
  git(worktree, "add", ".");
  git(worktree, "commit", "-m", "No tick");
  await assert.rejects(
    report("r-1", "done"),
    withStatus(409, /does not tick r-1/),
  );
  // Uncommitted changes are refused too.
  fs.appendFileSync(path.join(worktree, "work.txt"), "more\n");
  await assert.rejects(report("r-1", "done"), withStatus(409, /uncommitted/));
  git(worktree, "checkout", "--", "work.txt");
  const first = commit(1);
  const answer = (await report("r-1", "done")) as { done: number; of: number };
  assert.deepEqual([answer.done, answer.of], [1, 3]);
  assert.equal(runProgress(store, "r-1", 1).done[0].commit, first);
  // The next member reports in order, and its commit holds both ticks.
  await assert.rejects(
    report("r-3", "done"),
    withStatus(409, /Report r-2 first/),
  );
  commit(2);
  assert.equal(((await report("r-2", "done")) as { done: number }).done, 2);
});

test("the last member's done report is the first member's done report, and a time box starts again at each report", async (t) => {
  const { store, ops, commit, report } = await setup(t),
    binding = {
      taskId: "r-1",
      attempt: 1,
      boundAt: "2026-01-01T00:00:00.000Z",
    };
  assert.equal(boxStart(store, binding), Date.parse(binding.boundAt));
  commit(1);
  await report("r-1", "done");
  // A member's report is a checkpoint, not a pull request: Avoozl opens no
  // pull request before the run is done (rule 23.15 with no early review).
  assert.deepEqual(
    landingQueue(store, { repositoryId: "app", base: "main" }),
    [],
  );
  // The view names the members and counts the one reported done.
  assert.deepEqual(runView(store, { id: "r-1", planId: "parser" }), {
    members: [
      { id: "r-1", done: true },
      { id: "r-2", done: false },
      { id: "r-3", done: false },
    ],
    done: 1,
  });
  const afterFirst = boxStart(store, binding);
  assert.ok(afterFirst > Date.parse(binding.boundAt));
  commit(2);
  await report("r-2", "done");
  assert.ok(boxStart(store, binding) >= afterFirst);
  const last = commit(3),
    done = (await report("r-3", "done")) as {
      report: { kind: string; commit: string };
    };
  assert.deepEqual([done.report.kind, done.report.commit], ["done", last]);
  void ops;
});

test("a blocked member with no commit shortens the run, and its lease drops the trailing blocks", async (t) => {
  const { ops, commit, report, runner } = await setup(t),
    github = leaseGitHub();
  github.claim("r-1", {
    runner,
    hours: 1,
    extra: members
      .map((m) => `\nMember: ${m.id}\nTask: ${m.task}\nDone: ${m.done[0]}`)
      .join(""),
  });
  Object.assign(ops, { github });
  const first = found(github.refs.get("avoozl-lease/parser/r-1/1"));
  commit(1);
  await report("r-1", "done");
  commit(2);
  await report("r-2", "done");
  // r-3 is blocked before it has a commit: HEAD is r-2's commit.
  const answer = (await report("r-3", "blocked", "Cannot start")) as {
    report: { kind: string };
  };
  assert.equal(answer.report.kind, "done");
  const renewed = found(
    github.commits.get(found(github.refs.get("avoozl-lease/parser/r-1/1"))),
  );
  assert.deepEqual(parseLease(renewed.message).members, members.slice(0, 1));
  assert.deepEqual(renewed.parents, [first]);
});

test("any other blocked report holds the whole run", async (t) => {
  const { report } = await setup(t);
  // A blocked first member holds the run.
  const blocked = (await report("r-1", "blocked", "No access")) as {
    report: { kind: string };
  };
  assert.equal(blocked.report.kind, "blocked");
});

test("a blocked member whose own work is committed holds the whole run", async (t) => {
  const { commit, report } = await setup(t);
  commit(1);
  await report("r-1", "done");
  // r-2 committed work after r-1's commit, so HEAD is not r-1's commit.
  commit(1, "extra.txt");
  const blocked = (await report("r-2", "blocked", "Half done")) as {
    report: { kind: string };
  };
  assert.equal(blocked.report.kind, "blocked");
});
