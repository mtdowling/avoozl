import test from "node:test";
import assert from "node:assert/strict";
import { diagnose, type Delay } from "../src/delay.ts";
import { GitHubHttpError, type JobRead } from "../src/github.ts";
import { runPass } from "../src/pass.ts";
import { policy } from "../src/policy.ts";
import {
  atMinute,
  branch,
  designRow,
  pull,
  settings,
  setup,
  slug,
} from "./epic-fixtures.ts";

const at = (m: number) => atMinute(m);
const actions = { slug: "github-actions" };
const runUrl = (id: number) => `https://github.com/${slug}/actions/runs/${id}`;
const jobUrl = (run: number, id: number) => `${runUrl(run)}/job/${id}`;

/** A job of run `run` created, started and completed at minute offsets. */
function job(
  run: number,
  id: number,
  name: string,
  created: number,
  started: number | null,
  completed: number | null,
  labels = ["ubuntu-latest"],
): JobRead {
  return {
    id,
    name,
    status:
      completed !== null
        ? "completed"
        : started !== null
          ? "in_progress"
          : "queued",
    created_at: at(created),
    // A queued job reports a placeholder start time.
    started_at: at(started ?? created),
    completed_at: completed === null ? null : at(completed),
    labels,
    html_url: jobUrl(run, id),
  };
}
const workflow = (
  id: number,
  ref: string,
  created: number,
  status = "completed",
) => ({
  id,
  name: "CI",
  head_branch: ref,
  head_sha: "c1",
  event: ref.startsWith("gh-readonly-queue/") ? "merge_group" : "pull_request",
  status,
  run_attempt: 1,
  created_at: at(created),
  run_started_at: at(created),
  html_url: runUrl(id),
});
const verdictRun = (run: number, id: number, status = "in_progress") => ({
  id,
  name: "test",
  status,
  conclusion: null,
  started_at: at(0),
  completed_at: null,
  details_url: jobUrl(run, id),
  html_url: `https://github.com/${slug}/runs/${id}`,
  app: actions,
});

/** The parts of a diagnosis add up to the time it measured. */
function adds(d: Delay) {
  const m = d.minutes!;
  assert.ok(
    Math.abs(
      m.runnerWait + m.execution + m.scheduling + m.unknown - m.elapsed,
    ) < 0.05,
    JSON.stringify(m),
  );
}

test("a saturated runner pool reads as runner wait on the deciding jobs", () => {
  const jobs = [
    job(1, 10, "build", 0, 30, 35),
    // A lint job off the path waits too, and doesn't count.
    job(1, 11, "lint", 0, 40, 42),
    job(1, 12, "unit", 36, 66, 71),
    job(1, 13, "test", 72, null, null, ["self-hosted", "linux"]),
  ];
  const d = diagnose({
    check: "test",
    commit: "c1",
    now: at(84),
    checkRuns: [verdictRun(1, 13, "queued")],
    runs: [workflow(1, "avoozl/mapping/design", 0)],
    jobs: () => jobs,
  });
  adds(d);
  assert.equal(d.kind, "runner-wait");
  assert.deepEqual(
    d.path!.map((p) => p.job),
    ["build", "unit", "test"],
  );
  // The queued verdict's placeholder start is ignored: it is still waiting.
  assert.equal(d.path!.at(-1)!.started, null);
  assert.deepEqual(d.minutes, {
    elapsed: 84,
    runnerWait: 72,
    execution: 10,
    scheduling: 2,
    unknown: 0,
  });
  assert.match(d.advice, /build fewer speculative merge candidates/);
  assert.deepEqual(d.evidence, [jobUrl(1, 10), jobUrl(1, 13)]);
});

test("a slow test with prompt runners reads as execution of that job", () => {
  const jobs = [
    job(2, 20, "build", 0, 0.5, 4.5),
    job(2, 21, "unit", 5, 5.25, 55),
    job(2, 22, "test", 55.5, 55.75, 56),
  ];
  const d = diagnose({
    check: "test",
    commit: "c1",
    now: at(60),
    checkRuns: [verdictRun(2, 22, "completed")],
    runs: [workflow(2, "avoozl/mapping/design", 0)],
    jobs: () => jobs,
    baselineMinutes: 0.5,
  });
  adds(d);
  assert.equal(d.kind, "execution");
  assert.equal(d.minutes!.elapsed, 56);
  assert.equal(d.minutes!.execution, 54);
  assert.match(d.advice, /Investigate the build or test steps of unit/);
  assert.deepEqual(d.evidence, [jobUrl(2, 21), jobUrl(2, 22)]);
  assert.equal(d.baselineMinutes, 0.5);
});

test("a candidate commit rebuilt on a new queue ref counts only its own run", () => {
  const old = "gh-readonly-queue/main/pr-11-aaa",
    ref = "gh-readonly-queue/main/pr-11-bbb";
  const jobs = new Map([
    [3, [job(3, 30, "test", 0, 25, null)]],
    [4, [job(4, 40, "test", 40, 41, null)]],
  ]);
  const d = diagnose({
    check: "test",
    commit: "c1",
    now: at(50),
    checkRuns: [verdictRun(4, 40)],
    runs: [
      workflow(4, ref, 40, "in_progress"),
      workflow(3, old, 0, "in_progress"),
    ],
    jobs: (id) => jobs.get(id)!,
  });
  adds(d);
  assert.equal(d.kind, "rebuilt");
  assert.equal(d.ref, ref);
  // The earlier run's 25-minute runner wait isn't counted again.
  assert.deepEqual(d.minutes, {
    elapsed: 10,
    runnerWait: 1,
    execution: 9,
    scheduling: 0,
    unknown: 0,
  });
  assert.deepEqual(d.superseded, [
    { ref: old, url: runUrl(3), status: "in_progress" },
  ]);
  assert.match(d.advice, /1 still using runners/);
  assert.match(d.advice, /Cancel jobs for replaced queue refs/);
  assert.deepEqual(d.evidence, [runUrl(4), runUrl(3)]);
});

test("a push run repeating a passed merge queue run is flagged", () => {
  const queue = "gh-readonly-queue/main/pr-11-aaa",
    jobs = new Map([[7, [job(7, 70, "test", 30, 31, null)]]]),
    push = { ...workflow(7, "main", 30, "in_progress"), event: "push" },
    diagnosis = (...queued: (string | null)[]) =>
      diagnose({
        check: "test",
        commit: "c1",
        now: at(40),
        checkRuns: [verdictRun(7, 70)],
        runs: [
          push,
          ...queued.map((conclusion) => ({
            ...workflow(6, queue, 0),
            conclusion,
          })),
        ],
        jobs: (id) => jobs.get(id)!,
      });
  const d = diagnosis("success");
  assert.equal(d.kind, "repeated");
  assert.match(d.advice, /Skip push runs on commits the merge queue built/);
  assert.deepEqual(d.evidence, [runUrl(7), runUrl(6)]);
  // With no passed queue run, the push run gets its own diagnosis.
  for (const queued of [[], ["failure"], [null]])
    assert.notEqual(diagnosis(...queued).kind, "repeated", `${queued}`);
});

test("a path with no job tied to its start leaves that time unknown", () => {
  const d = diagnose({
    check: "test",
    commit: "c1",
    now: at(40),
    checkRuns: [verdictRun(5, 50, "completed")],
    runs: [workflow(5, "avoozl/mapping/design", 0)],
    jobs: () => [job(5, 50, "test", 30, 31, 33)],
  });
  adds(d);
  assert.equal(d.kind, "unknown");
  assert.deepEqual(d.minutes, {
    elapsed: 33,
    runnerWait: 1,
    execution: 2,
    scheduling: 0,
    unknown: 30,
  });
  assert.deepEqual(
    d.path!.map((p) => p.job),
    ["test"],
  );
});

test("an external check keeps its own timings and link", () => {
  const d = diagnose({
    check: "test",
    commit: "c1",
    now: at(40),
    checkRuns: [
      {
        ...verdictRun(0, 60),
        app: { slug: "buildkite" },
        details_url: "https://ci.example/build/7",
        started_at: at(10),
      },
    ],
    runs: [],
    jobs: () => assert.fail("no job read"),
  });
  assert.equal(d.kind, "external");
  assert.match(d.advice, /has run 30 minutes/);
  assert.deepEqual(d.evidence, ["https://ci.example/build/7"]);
});

/** design's PR waits 40 minutes on `test`, which stalls its checks. */
function stalled() {
  const { c, hub } = setup();
  const [assignment] = runPass(c, true).assignments;
  const pr = pull("design", { missing: ["test"] });
  hub.pulls.set(assignment.branch, pr);
  runPass(c, true);
  c.now = atMinute(40);
  return { c, hub, pr };
}

test("a pass diagnoses only flagged checks, reading each commit once", () => {
  const { c, hub, pr } = stalled();
  hub.checkRunReads.set(pr.head, [verdictRun(1, 13, "queued")]);
  hub.workflowRunReads.set(pr.head, [
    { ...workflow(1, branch("design"), 0), head_sha: pr.head },
  ]);
  hub.jobReads.set(1, [job(1, 13, "test", 0, null, null)]);
  const row = designRow(runPass(c, false));
  assert.equal(row.notice, "checks stalled");
  assert.equal(row.delay?.length, 1);
  assert.equal(row.delay![0].kind, "runner-wait");
  assert.deepEqual(hub.delayReads, [
    `check-runs ${pr.head}`,
    `runs ${pr.head}`,
    "jobs 1",
  ]);
  // A gate snapshot reads nothing for it.
  hub.delayReads.length = 0;
  c.hub = hub.snapshot();
  assert.equal(designRow(runPass(c, false)).delay, undefined);
  assert.deepEqual(hub.delayReads, []);
});

test("a pass reads no jobs for checks that aren't flagged", () => {
  const { c, hub } = stalled();
  c.now = atMinute(5);
  const row = designRow(runPass(c, false));
  assert.equal(row.notice, null);
  assert.equal(row.delay, undefined);
  assert.deepEqual(hub.delayReads, []);
});

test("a refused job read falls back to the phase's wait and the PR", () => {
  const { c, hub, pr } = stalled();
  hub.commitCheckRuns = () => {
    throw new GitHubHttpError(403, "Resource not accessible (HTTP 403)");
  };
  const [d] = designRow(runPass(c, false)).delay!;
  assert.equal(d.kind, "unavailable");
  assert.match(d.advice, /HTTP 403/);
  assert.deepEqual(d.evidence, [pr.url]);
});

test("a slow queue entry is diagnosed on its queued commit, not the PR head", () => {
  const { c, hub } = setup();
  c.policy = policy({
    ...settings,
    repositories: {
      sdk: { ...settings.repositories.sdk, method: "squash", landing: "auto" },
    },
    tasks: {},
  });
  hub.strictBase = () => false;
  hub.queues.set("main", {
    merge_method: "SQUASH",
    grouping_strategy: "ALLGREEN",
  });
  runPass(c, true);
  const pr = pull("design", {
    queue: { position: 1, state: "AWAITING_CHECKS" },
  });
  hub.pulls.set(branch("design"), pr);
  assert.equal(designRow(runPass(c, true)).phase.kind, "merge-queue");
  let queueReads = 0;
  hub.mergeQueue = () => {
    queueReads++;
    return [
      { number: 11, head: pr.head, commit: "cand", state: "AWAITING_CHECKS" },
    ];
  };
  const ref = "gh-readonly-queue/main/pr-11-base";
  hub.checkRunReads.set("cand", [verdictRun(7, 70, "queued")]);
  hub.workflowRunReads.set("cand", [
    { ...workflow(7, ref, 0), head_sha: "cand" },
  ]);
  hub.jobReads.set(7, [job(7, 70, "test", 0, null, null)]);
  c.now = atMinute(5);
  assert.equal(designRow(runPass(c, false)).delay, undefined);
  c.now = atMinute(40);
  const [d] = designRow(runPass(c, false)).delay!;
  assert.equal(d.commit, "cand");
  assert.equal(d.ref, ref);
  assert.equal(d.kind, "runner-wait");
  assert.equal(queueReads, 1);
  assert.deepEqual(hub.delayReads, ["check-runs cand", "runs cand", "jobs 7"]);
});
