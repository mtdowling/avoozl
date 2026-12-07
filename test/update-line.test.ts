import assert from "node:assert/strict";
import test from "node:test";
import {
  branchLines,
  candidacy,
  nextBranchUpdates,
  type UpdateCandidate,
} from "../src/branch-updates.ts";
import { Evaluation, type Epic } from "../src/gate.ts";
import { epicJobs, readEpics } from "../src/gate-epics.ts";
import type { PullFact } from "../src/github.ts";
import { runPass } from "../src/pass.ts";
import { policy } from "../src/policy.ts";
import type { Rank } from "../src/queue-cap.ts";
import {
  atMinute,
  branch,
  markdown,
  now,
  pull,
  settings,
  slug,
  specRepo,
} from "./epic-fixtures.ts";
import { gate, green, other } from "./gate-fixtures.ts";
import { linked, row } from "./stack-fixtures.ts";

// UL1-UL4, §D7: design's PR #11 into the squash base `main`, whose line
// the workflow's branch updater takes.
const workflow = policy({
  ...settings,
  tasks: {},
  workflowBranchUpdates: ["sdk"],
  repositories: { sdk: { ...settings.repositories.sdk, method: "squash" } },
});
const sdk = workflow.repositories.sdk;
const url = (n: number) => `https://github.com/${slug}/pull/${n}`;

/** design's PR #11 is green and behind `main` at `advanced`. */
function behindLine() {
  const { c, hub } = green(workflow);
  const pr = hub.pulls.get(branch("design"))!;
  Object.assign(pr, {
    incorporated: false,
    behind: true,
    baseHead: "advanced",
    mergeable: true,
  });
  hub.others.push(other(12, "head-b"));
  return { c, hub, pr };
}

/**
 * Epic `a` as the gate reads it, and a copy `b` whose PR is #12, which
 * `change` may edit. `order` gives the order the gate read them in.
 */
function pair(
  base: ReturnType<typeof gate>,
  change: (b: UpdateCandidate) => void,
) {
  return (order: "ab" | "ba" = "ab") =>
    () => {
      const [a] = base.epics(() => true),
        b: Epic = structuredClone(a);
      for (const r of b.report.rows)
        if (r.pullUrl === url(11)) {
          r.pullUrl = url(12);
          r.phase.next = r.phase.next.replace(url(11), url(12));
        }
      for (const u of b.updates ?? []) {
        Object.assign(u, { number: 12, head: "head-b", url: url(12) });
        u.rank = { ...u.rank, number: 12 };
        change(u);
      }
      return order === "ab" ? [a, b] : [b, a];
    };
}
const picks = (base: ReturnType<typeof gate>, epics: () => Epic[]) =>
  new Evaluation({ ...base, epics }).branchUpdates().map((u) => u.number);

test("UL1.1, UL1.2: over two epics the gate updates the candidate byRank() puts first, in whatever order it read the epics", () => {
  const { c } = behindLine(),
    base = gate(c);
  const [a] = base.epics(() => true);
  assert.deepEqual(
    a.updates?.map((u) => [u.number, u.url, u.state]),
    [[11, url(11), "update"]],
  );
  // generate, fixtures and release wait on design, and no lineAt is stored
  // by the gate's read-only pass, so it ranks as the time of the pass.
  assert.deepEqual(a.updates?.[0].rank, {
    red: false,
    ciSpeed: false,
    waiting: 3,
    since: now,
    number: 11,
  });
  const cases: [string, (b: UpdateCandidate) => void, number][] = [
    ["more waiting tasks", (b) => void (b.rank.waiting = 4), 12],
    ["fewer waiting tasks", (b) => void (b.rank.waiting = 2), 11],
    [
      "CI-SPEED over waiting tasks",
      (b) => Object.assign(b.rank, { ciSpeed: true, waiting: 0 }),
      12,
    ],
    [
      "base-red over CI-SPEED",
      (b) => Object.assign(b.rank, { red: true, waiting: 0 }),
      12,
    ],
    ["equal ranks fall to the lowest number", () => {}, 11],
    ["an earlier since", (b) => void (b.rank.since = atMinute(-5)), 12],
  ];
  for (const [name, change, expected] of cases) {
    const epics = pair(base, change);
    assert.deepEqual(picks(base, epics("ab")), [expected], name);
    // Renaming the epics changes only the order the gate reads them in.
    assert.deepEqual(picks(base, epics("ba")), [expected], `${name}, renamed`);
  }
});

const candidate = (
  number: number,
  rank: Partial<Rank> = {},
  over: Partial<UpdateCandidate> = {},
): UpdateCandidate => ({
  repository: slug,
  base: "main",
  baseHead: "advanced",
  number,
  head: `head-${number}`,
  state: "update",
  progress: false,
  url: url(number),
  rank: { red: false, ciSpeed: false, waiting: 0, since: now, number, ...rank },
  ...over,
});

test("UL1.2, D2: a PR passed over gets the update once the PRs ranked ahead of it land, and a progress PR only when no task PR waits", () => {
  const low = candidate(9),
    high = candidate(14, { waiting: 2 }),
    progress = candidate(8, { waiting: 5 }, { progress: true });
  assert.deepEqual(
    nextBranchUpdates([low, progress, high], slug).map((u) => u.number),
    [14],
  );
  assert.deepEqual(
    nextBranchUpdates([low, progress], slug).map((u) => u.number),
    [9],
  );
  assert.deepEqual(
    nextBranchUpdates([progress], slug).map((u) => u.number),
    [8],
  );
  // A holder of any rank blocks its base, and names the line.
  const [line] = branchLines(
    [high, low, candidate(20, {}, { state: "hold" })],
    slug,
  );
  assert.equal(line.update, undefined);
  assert.equal(line.holder, 20);
  assert.deepEqual(
    line.passed.map((c) => c.number),
    [14, 9],
  );
});

test("UL3.1-UL3.3: a behind PR with auto-merge on is a candidate, and an up-to-date one holds only while it waits on CI or its merge", () => {
  const behind = pull("design", {
    incorporated: false,
    behind: true,
    baseHead: "advanced",
    mergeable: true,
    autoMerge: true,
  });
  assert.equal(candidacy(sdk, behind, "base-update"), "update");
  const current = pull("design", { baseHead: "advanced", autoMerge: true });
  const cases: [Partial<PullFact>, string, string | undefined][] = [
    // Only CI is pending.
    [{ missing: ["test"], pending: ["test"] }, "checks", "hold"],
    // CI runs, auto-merge off: the update under way still holds.
    [{ missing: ["test"], autoMerge: false }, "checks", "hold"],
    // CI passed and only the gate or GitHub's merge is left.
    [{ missing: ["avoozl/gate"] }, "checks", "hold"],
    [{}, "landing", "hold"],
    [{}, "merge-queue", "hold"],
    // A lens, a review, a repair or a person.
    [{ missing: ["avoozl/lens/adversarial"] }, "checks", undefined],
    [{ missing: ["avoozl/lens/adversarial"] }, "review", undefined],
    [{}, "human-review", undefined],
    [{}, "repair", undefined],
    // CI passed, auto-merge off.
    [{ autoMerge: false }, "landing", undefined],
  ];
  for (const [fact, kind, expected] of cases)
    assert.equal(
      candidacy(sdk, { ...current, ...fact }, kind),
      expected,
      `${JSON.stringify(fact)} ${kind}`,
    );
});

test("UL3.2, UL3.3: the pass offers an armed up-to-date PR with the row it gives it", () => {
  const { c, hub } = green(workflow);
  const pr = hub.pulls.get(branch("design"))!;
  Object.assign(pr, { baseHead: "base", autoMerge: true, missing: ["test"] });
  const offered = () => {
    const [a] = gate(c).epics(() => true);
    return a.updates?.map((u) => u.state);
  };
  assert.deepEqual(offered(), ["hold"]);
  // CI passed and the PR waits on a lens no destination check names.
  Object.assign(pr, { missing: ["avoozl/lens/adversarial"] });
  assert.deepEqual(offered(), []);
});

test("UL1.4, UL4.1, UL4.2: base-red reads the base head's checks once, and compares only a PR that passed a check failing there", () => {
  const { c, hub } = behindLine(),
    compares: string[] = [];
  let files = [".github/workflows/ci.yml"];
  hub.changedPaths = (_r, from, to) => {
    compares.push(`${from}..${to}`);
    return files;
  };
  const checks = hub.checks.bind(hub);
  let reads = 0;
  hub.checks = (d, head, ...rest) => {
    if (head === "advanced") reads++;
    return checks(d, head, ...rest);
  };
  const rank = () => {
    reads = 0;
    const r = gate(c).epics(() => true)[0].updates![0].rank;
    assert.equal(reads, 1, "one read of the base head's checks a pass");
    return r;
  };
  // The base head passes every required check: no compare.
  assert.equal(rank().red, false);
  assert.deepEqual(compares, []);
  hub.pushed.set("advanced", { failed: ["test"], missing: [] });
  assert.equal(rank().red, true);
  assert.deepEqual(compares, ["advanced..head-design"]);
  // A PR that changes no workflow file isn't base-red.
  files = ["src/codec.ts"];
  assert.equal(rank().red, false);
});

test("UL1.3: a writing pass stores lineAt at the first base-update row off a queue base, and keeps it across a new head", () => {
  const { c, hub, pr } = behindLine();
  const lineAt = () => c.ledger.read().state.tasks.design.attempt?.lineAt;
  runPass(c, true);
  assert.equal(lineAt(), now);
  c.now = atMinute(10);
  Object.assign(pr, { head: "head-design-2" });
  hub.pushed.set("head-design-2", { failed: [], missing: [] });
  runPass(c, true);
  assert.equal(lineAt(), now);
  // The gate's read-only pass ranks the PR by it.
  assert.equal(gate(c).epics(() => true)[0].updates![0].rank.since, now);
});

test("UL1.3, §D3: on a queue base a stacked PR waiting for a stack rebase keeps lineAt unset; off one it joins the line", () => {
  for (const queue of [true, false]) {
    const { c, hub } = linked({
      missing: [],
      behind: true,
      incorporated: false,
      baseHead: "design-next",
    });
    if (queue)
      hub.queues.set("main", {
        merge_method: "SQUASH",
        grouping_strategy: "ALLGREEN",
      });
    const r = runPass(c, true);
    assert.equal(row(r, "generate").phase.kind, "base-update");
    assert.match(row(r, "generate").phase.next, /waits for a stack rebase/);
    assert.equal(
      c.ledger.read().state.tasks.generate.attempt?.lineAt,
      queue ? undefined : now,
    );
  }
});

test("UL2.1, UL2.2, UL2.4: the gate posts queued naming the PR it updates on each PR it passes over, and keeps base-update on that PR", () => {
  const { c, hub } = behindLine(),
    base = gate(c),
    epics = pair(base, (b) => void (b.rank.waiting = 4))("ba");
  const run = () => new Evaluation({ ...base, epics });
  const first = run(),
    out = first.runAll();
  assert.deepEqual(
    first.branchUpdates().map((u) => u.number),
    [12],
  );
  const by = (n: number) => out.find((v) => v.pr === n)!;
  assert.equal(by(11).state, "pending");
  assert.equal(by(11).reason, "queued: Waiting for #12 to land or drop out.");
  assert.equal(
    by(12).reason,
    `base-update: Waiting for the branch updater on ${url(12)}.`,
  );
  assert.ok(by(11).posted && by(12).posted);
  assert.deepEqual(
    hub.posts.filter((p) => p.startsWith("head-design ")),
    [
      "head-design pending queued: Waiting for #12 to land or drop out. [pass: unseen]",
    ],
  );
  // The text depends only on the holder, so a still line posts nothing new.
  const posts = hub.posts.length;
  run().runAll();
  assert.equal(hub.posts.length, posts);
});

test("UL2.1: while an up-to-date PR holds the line, each behind PR's status names it", () => {
  const { c } = behindLine(),
    base = gate(c),
    epics = pair(base, (b) => void (b.state = "hold"))();
  const run = new Evaluation({ ...base, epics });
  assert.deepEqual(run.branchUpdates(), []);
  assert.equal(
    run.verdict(11)!.reason,
    "queued: Waiting for #12 to land or drop out.",
  );
});

test("UL2.1: a behind progress PR the workflow passes over names the task PR it updates", () => {
  const { c } = behindLine(),
    base = gate(c);
  // Epic b's only candidate is its progress PR #12, which no task row binds.
  const epics = () => {
    const [a] = base.epics(() => true),
      b: Epic = structuredClone(a),
      task = a.updates![0];
    b.report.rows = [];
    b.report.progress = { state: "review", url: url(12), wait: "base-update" };
    b.updates = [
      {
        ...task,
        number: 12,
        head: "head-b",
        url: url(12),
        progress: true,
        rank: { ...task.rank, waiting: 0, number: 12 },
      },
    ];
    return [b, a];
  };
  const run = new Evaluation({ ...base, epics });
  assert.deepEqual(
    run.branchUpdates().map((u) => u.number),
    [11],
  );
  const v = run.verdict(12)!;
  assert.equal(v.state, "pending");
  assert.equal(v.reason, "queued: Waiting for #11 to land or drop out.");
});

test("UL1.2, §D3: every epic pass of one gate run ranks an unset lineAt as the run's one time", (t) => {
  // The spec repository the gate reads, with design's PR #11 behind main.
  const { root, commit } = specRepo(t, "update-line");
  const { c, hub } = behindLine(),
    sha = commit(markdown);
  hub.login = () => "driver";
  hub.branches.set("main", sha);
  hub.commits.set(sha, { ...hub.commits.get("base")!, sha });
  hub.mergedPull = () => ({
    sha,
    at: now,
    number: 93,
    merger: { login: "owner", type: "User" },
    head: sha,
    commits: 1,
  });
  const run = atMinute(-7),
    [epic] = readEpics(
      ["mapping"],
      { root, repo: slug, p: c.policy, hub, now: run },
      true,
    );
  // Not the wall clock.
  assert.deepEqual(
    epic.updates?.map((u) => u.rank.since),
    [run],
  );
  // The gate passes no time, as src/cli.ts does. Each worker thread gets
  // one job, and every job of the run carries the same time, so no epic
  // stamps its own clock. Threads read live GitHub, so only the jobs run
  // here.
  const before = Date.now(),
    jobs = epicJobs(
      ["codec", "parser"],
      { root, repo: slug, p: c.policy, hub },
      true,
    ),
    times = new Set(jobs.map((j) => j.now));
  assert.equal(jobs.length, 2);
  assert.equal(times.size, 1);
  const [shared] = times;
  assert.ok(Date.parse(shared) >= before && Date.parse(shared) <= Date.now());
});

test("UL2.3: in workflow mode a passed-over PR's row stays base-update in status --json", () => {
  const { c } = behindLine(),
    base = gate(c),
    epics = pair(base, (b) => void (b.rank.waiting = 4))();
  assert.equal(
    new Evaluation({ ...base, epics }).verdict(11)!.reason,
    "queued: Waiting for #12 to land or drop out.",
  );
  // `avoozl status --json` prints this read-only pass's report.
  const design = row(runPass(c, false), "design");
  assert.equal(design.phase.kind, "base-update");
  assert.equal(
    design.phase.next,
    `Waiting for the branch updater on ${url(11)}.`,
  );
});
