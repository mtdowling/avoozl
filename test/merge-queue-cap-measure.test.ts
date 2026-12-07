import test from "node:test";
import assert from "node:assert/strict";
import {
  GitHubHttpError,
  type JobRead,
  type QueuedCommit,
} from "../src/github.ts";
import { runPass } from "../src/pass.ts";
import { policy } from "../src/policy.ts";
import {
  capOf,
  capacity,
  measured,
  type BuildSample,
} from "../src/queue-cap.ts";
import {
  atMinute,
  branch,
  designRow,
  queuedDesign,
  slug,
} from "./epic-fixtures.ts";

const runUrl = (id: number) => `https://github.com/${slug}/actions/runs/${id}`;
const key = `${slug}:main`;
// design's PR #11 sits in a squash queue base on `main` from minute 0; each
// queued commit's `test` job waited `wait` minutes for a runner and has run
// since. `rule` adds to the queue rule.
function slow(rule: Record<string, number> = {}, dest = {}) {
  const { c, hub, pr } = queuedDesign(dest, rule);
  let queue: QueuedCommit[] = [];
  const queueReads: string[] = [];
  hub.mergeQueue = () => {
    queueReads.push("queue");
    return structuredClone(queue);
  };
  // The queued commit `commit`, with `others` more entries built beside it,
  // diagnosed at minute `now`.
  const build = (
    commit: string,
    run: number,
    { others = 1, wait = 20, now = 40 } = {},
  ) => {
    queue = [
      { number: 11, head: pr.head, commit, state: "AWAITING_CHECKS" },
      ...Array.from({ length: others }, (_, i) => ({
        number: 41 + i,
        head: `h${i}`,
        commit: `other-${i}`,
        state: "AWAITING_CHECKS",
      })),
      { number: 50, head: "h50", state: "QUEUED" },
    ];
    const ref = `gh-readonly-queue/main/pr-11-${commit}`;
    hub.checkRunReads.set(commit, [
      {
        id: run * 10,
        name: "test",
        status: "in_progress",
        conclusion: null,
        started_at: atMinute(wait),
        completed_at: null,
        details_url: `${runUrl(run)}/job/${run * 10}`,
        html_url: `https://github.com/${slug}/runs/${run * 10}`,
        app: { slug: "github-actions" },
      },
    ]);
    hub.workflowRunReads.set(commit, [
      {
        id: run,
        name: "CI",
        head_branch: ref,
        head_sha: commit,
        event: "merge_group",
        status: "in_progress",
        run_attempt: 1,
        created_at: atMinute(0),
        run_started_at: atMinute(0),
        html_url: runUrl(run),
      },
    ]);
    const job: JobRead = {
      id: run * 10,
      name: "test",
      status: "in_progress",
      created_at: atMinute(0),
      started_at: atMinute(wait),
      completed_at: null,
      labels: ["ubuntu-latest"],
      html_url: `${runUrl(run)}/job/${run * 10}`,
    };
    hub.jobReads.set(run, [job]);
    c.now = atMinute(now);
    return runPass(c, true);
  };
  const samples = () => c.ledger.read().state.capSamples?.[key] ?? [];
  return { c, hub, build, samples, queueReads };
}

test("MQ19.1, MQ19.5: a diagnosed merge-queue row records one sample of its queued commit, and a second diagnosis leaves it", () => {
  const { hub, build, samples, queueReads } = slow({
    max_entries_to_build: 4,
  });
  const r = build("q1", 7);
  assert.equal(designRow(r).delay?.[0].kind, "runner-wait");
  assert.deepEqual(samples(), [
    {
      at: atMinute(40),
      commit: "q1",
      building: 2,
      cap: 4,
      runnerWait: 20,
      execution: 20,
    },
  ]);
  // MQ19.5: only the diagnosis's own reads.
  assert.deepEqual(hub.delayReads, ["check-runs q1", "runs q1", "jobs 7"]);
  assert.equal(queueReads.length, 1);
  // The same commit later, with other numbers, keeps its first sample.
  build("q1", 7, { others: 3, wait: 30, now: 45 });
  assert.deepEqual(
    samples().map((s) => [s.commit, s.building, s.at]),
    [["q1", 2, atMinute(40)]],
  );
});

test("MQ19.1: a queued commit with two slow checks samples the one with the most elapsed minutes", () => {
  const { hub, build, samples } = slow({}, { checks: ["lint", "test"] });
  // lint's run started at minute 25 and its job at 30; test's ran from 20.
  const lintRun = (commit: string) => ({
    ...hub.workflowRunReads.get(commit)![0],
    id: 9,
    name: "Lint",
    created_at: atMinute(25),
    run_started_at: atMinute(25),
    html_url: runUrl(9),
  });
  hub.runJobs = (_repo, id) =>
    id === 9
      ? [
          {
            id: 90,
            name: "lint",
            status: "in_progress",
            created_at: atMinute(25),
            started_at: atMinute(30),
            completed_at: null,
            labels: ["ubuntu-latest"],
            html_url: `${runUrl(9)}/job/90`,
          },
        ]
      : (hub.jobReads.get(id) ?? []);
  const commitRuns = hub.commitCheckRuns.bind(hub),
    runs = hub.workflowRuns.bind(hub);
  hub.commitCheckRuns = (repo, sha) => [
    ...commitRuns(repo, sha),
    {
      id: 90,
      name: "lint",
      status: "in_progress",
      conclusion: null,
      started_at: atMinute(30),
      completed_at: null,
      details_url: `${runUrl(9)}/job/90`,
      html_url: `https://github.com/${slug}/runs/90`,
      app: { slug: "github-actions" },
    },
  ];
  hub.workflowRuns = (repo, sha) => [...runs(repo, sha), lintRun(sha)];
  build("q1", 7);
  assert.deepEqual(
    samples().map((s) => [s.runnerWait, s.execution]),
    [[20, 20]],
  );
});

test("MQ19.1: the state keeps the newest 10 samples per base", () => {
  const { build, samples } = slow();
  for (let i = 1; i <= 11; i++) build(`q${i}`, i, { now: 40 + i });
  assert.deepEqual(
    samples().map((s) => s.commit),
    Array.from({ length: 10 }, (_, i) => `q${i + 2}`),
  );
});

test("MQ19.2, MQ19.3, MQ19.4: three samples with 2 building entries and runner wait equal to execution give an auto cap of 1", () => {
  const { c, hub, build, samples } = slow({ max_entries_to_build: 4 });
  c.samples = new Map();
  for (let i = 1; i <= 3; i++) build(`q${i}`, i);
  assert.deepEqual(
    samples().map((s) => [s.building, s.runnerWait, s.execution]),
    [
      [2, 20, 20],
      [2, 20, 20],
      [2, 20, 20],
    ],
  );
  // MQ19.4: the run's later epics see the samples this pass took.
  assert.deepEqual([...c.samples], [["mapping", { [key]: samples() }]]);
  // An epic that measures its own cap keeps it over a lower one elsewhere.
  const higher = slow({ max_entries_to_build: 4 });
  higher.c.samples = new Map([["other", measuringOne()]]);
  for (let i = 1; i <= 3; i++) higher.build(`q${i}`, i, { wait: 1 });
  assert.equal(
    measured(higher.samples(), { max_entries_to_build: 4 }, atMinute(40))?.cap,
    3,
  );
  // A new head of the PR waits outside a queue holding one entry.
  Object.assign(hub.pulls.get(branch("design"))!, {
    queue: undefined,
    head: "head-design-2",
  });
  hub.outsiders.set(41, { position: 1, state: "QUEUED" });
  const r = runPass(c, true);
  assert.equal(designRow(r).phase.kind, "queue-full");
  assert.match(
    designRow(r).phase.next,
    /: 1 of 1 entries, cap measured from 3 builds, 1st in line./,
  );
});

const sample = (over: Partial<BuildSample> = {}): BuildSample => ({
  at: atMinute(0),
  commit: "q",
  building: 2,
  cap: 2,
  runnerWait: 10,
  execution: 10,
  ...over,
});
const three = (over: Partial<BuildSample> = {}) =>
  [1, 2, 3].map((i) => sample({ commit: `q${i}`, ...over }));
const now = atMinute(60);

test("MQ19.2, MQ19.3: capacities and their median, rounded up", () => {
  assert.equal(capacity(sample(), {}), 1);
  // A sample with no minutes at all counts its building entries.
  assert.equal(
    capacity(sample({ runnerWait: 0, execution: 0, cap: 5 }), {}),
    2,
  );
  assert.equal(measured(three(), { max_entries_to_build: 4 }, now)?.cap, 1);
  // Runner wait under a tenth at cap 1 and limit 5: one entry more.
  assert.equal(
    measured(
      three({ building: 1, cap: 1, runnerWait: 0.5, execution: 10 }),
      { max_entries_to_build: 5 },
      now,
    )?.cap,
    2,
  );
  // That step never passes the build limit.
  assert.equal(
    capacity(sample({ building: 2, cap: 2, runnerWait: 0 }), {
      max_entries_to_build: 2,
    }),
    2,
  );
  // 3 builds at full speed with a little wait: the median rounds up.
  assert.equal(
    measured(
      [
        sample({ building: 3, runnerWait: 5, execution: 10 }),
        sample({ building: 3, runnerWait: 5, execution: 10 }),
        sample({ building: 1, runnerWait: 10, execution: 10 }),
      ],
      { max_entries_to_build: 5 },
      now,
    )?.cap,
    2,
  );
});

test("MQ19.3, MQ19.4: two recent samples, or older ones only, fall back on another epic's lowest cap or the build limit", () => {
  const rule = { max_entries_to_build: 4 };
  const recent = three().slice(0, 2),
    old = three({ at: atMinute(-25 * 60) });
  for (const samples of [recent, old]) {
    assert.deepEqual(capOf("auto", rule, samples, now), {
      cap: 4,
      source: "cap is the build limit, too few builds measured",
      unmeasured: true,
    });
    assert.deepEqual(capOf("auto", rule, samples, now, 1), {
      cap: 1,
      source: "cap measured by another epic, too few builds here",
    });
  }
  // The floor is min_entries_to_merge, unless it exceeds the build limit.
  assert.equal(
    capOf("auto", { ...rule, min_entries_to_merge: 3 }, three(), now)?.cap,
    3,
  );
  assert.equal(
    capOf(
      "auto",
      { max_entries_to_build: 2, min_entries_to_merge: 3 },
      three(),
      now,
    )?.cap,
    2,
  );
  // MQ18.4: a number replaces the measure, and off holds nothing.
  assert.deepEqual(capOf(2, rule, three(), now), {
    cap: 2,
    source: "cap set to 2",
  });
  assert.equal(capOf("off", rule, three(), now), undefined);
});

test("MQ19.4: an epic with no samples takes the cap another epic of the run measured", () => {
  const { c, hub, build } = slow({ max_entries_to_build: 4 });
  // Another epic of this run measured 1.
  c.samples = new Map([["other", measuringOne()]]);
  build("q1", 1);
  hub.pulls.get(branch("design"))!.queue = undefined;
  hub.pulls.get(branch("design"))!.head = "head-design-2";
  hub.outsiders.set(41, { position: 1, state: "QUEUED" });
  const r = runPass(c, true);
  assert.equal(designRow(r).phase.kind, "queue-full");
  assert.match(
    designRow(r).phase.next,
    /1 of 1 entries, cap measured by another epic, too few builds here,/,
  );
});

test("MQ19.1: a refused job read on a queued commit, and a slow check on a PR head, give no sample", () => {
  const { hub, build, samples } = slow();
  hub.runJobs = () => {
    throw new GitHubHttpError(403, "Resource not accessible (HTTP 403)");
  };
  build("q1", 7);
  assert.deepEqual(samples(), []);
  // design's PR, outside the queue, waits 40 minutes on `test` on its
  // head, which a runner started at minute 20.
  const head = slow();
  const p = head.hub.pulls.get(branch("design"))!;
  Object.assign(p, { queue: null, missing: ["test"], pending: ["test"] });
  head.c.now = atMinute(0);
  runPass(head.c, true);
  head.hub.mergeQueue = () => [];
  head.build("q1", 7);
  head.hub.checkRunReads.set(p.head, head.hub.checkRunReads.get("q1")!);
  head.hub.workflowRunReads.set(p.head, [
    { ...head.hub.workflowRunReads.get("q1")![0], head_sha: p.head },
  ]);
  const r = runPass(head.c, true);
  assert.equal(designRow(r).phase.kind, "checks");
  assert.equal(designRow(r).delay?.[0].minutes?.execution, 20);
  assert.deepEqual(head.samples(), []);
});

// 3 samples at minute 40 on main whose capacity is 1: 2 building entries
// that waited for runners as long as they ran.
function measuringOne() {
  return {
    [key]: [1, 2, 3].map((i) => ({
      at: atMinute(40),
      commit: `m${i}`,
      building: 2,
      cap: 2,
      runnerWait: 10,
      execution: 10,
    })),
  };
}

test("MQ19.5: another epic's samples on a base this pass doesn't use cost no rules read", () => {
  // The policy names a second destination, docs on base release, that no
  // task of this epic uses; another epic of the run has samples there.
  const run = (others: Record<string, unknown>) => {
    const { c, hub } = queuedDesign({}, { max_entries_to_build: 4 });
    c.policy = policy({
      ...c.policy,
      repositories: {
        ...c.policy.repositories,
        docs: { ...c.policy.repositories.sdk, base: "release" },
      },
    });
    hub.queues.set("release", {
      merge_method: "SQUASH",
      grouping_strategy: "ALLGREEN",
    });
    const reads: string[] = [],
      rule = hub.queueRule.bind(hub);
    hub.queueRule = (repo, base) => (reads.push(base), rule(repo, base));
    c.samples = new Map([["other", others as never]]);
    runPass(c, true);
    return reads;
  };
  const alone = run({});
  assert.ok(!alone.includes("release"));
  assert.deepEqual(run({ [`${slug}:release`]: measuringOne()[key] }), alone);
});
