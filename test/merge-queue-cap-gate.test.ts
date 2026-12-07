import assert from "node:assert/strict";
import test from "node:test";
import { Evaluation, type Epic } from "../src/gate.ts";
import { runPass } from "../src/pass.ts";
import { lowestMeasured, type Samples } from "../src/queue-cap.ts";
import { policy } from "../src/policy.ts";
import { branch, settings, slug } from "./epic-fixtures.ts";
import { gate, green, other } from "./gate-fixtures.ts";

// MQ20.2, MQ20.4, MQ21.1: design's PR #11 passes every check into a gated
// squash queue base on `main` with a cap of `queueCap`, and `entries` PRs no
// task owns fill the queue. `rule` adds to the queue rule.
function held(entries = 1, queueCap: unknown = 1, rule = {}) {
  const { c, hub } = green(
    policy({
      ...settings,
      tasks: {},
      repositories: {
        sdk: {
          ...settings.repositories.sdk,
          method: "squash",
          queueJump: "off",
          queueCap,
        },
      },
    }),
  );
  hub.gate = true;
  hub.strictBase = () => false;
  hub.queues.set("main", {
    merge_method: "SQUASH",
    grouping_strategy: "ALLGREEN",
    ...rule,
  });
  for (let i = 0; i < entries; i++)
    hub.outsiders.set(41 + i, { position: i + 1, state: "QUEUED" });
  return { c, hub };
}

test("MQ20.2: the gate posts pending on a held PR's head, and success once the count falls below the cap", () => {
  const { c, hub } = held();
  const v = new Evaluation(gate(c)).verdict(11)!;
  assert.equal(v.state, "pending");
  assert.match(
    v.reason,
    /^queue-full: Waiting for room in the main merge queue: 1 of 1 entries, cap set to 1, 1st in line\./,
  );
  hub.outsiders.clear();
  assert.equal(new Evaluation(gate(c)).verdict(11)!.state, "success");
});

test("MQ20.4: an entry GitHub added between the gate's PR read and its queue read gets success on its queued commit", () => {
  const { c, hub } = held();
  // The pass read #11 outside the queue, and the gate's queue read has it.
  hub.queue.set("main", [
    { number: 11, head: "head-design", commit: "q1", state: "AWAITING_CHECKS" },
  ]);
  const out = new Evaluation(gate(c)).runAll();
  assert.equal(out.find((v) => !v.commit && v.pr === 11)?.state, "pending");
  const q = out.find((v) => v.commit === "q1")!;
  assert.equal(q.state, "success");
  assert.equal(hub.statuses.get("q1")?.[0].state, "success");
  // A held head that isn't the one it entered with still fails.
  hub.queue.set("main", [
    { number: 11, head: "old-head", commit: "q2", state: "AWAITING_CHECKS" },
  ]);
  const moved = new Evaluation(gate(c))
    .runAll()
    .find((v) => v.commit === "q2")!;
  assert.equal(moved.state, "failure");
});

// The epic `base` reads, and a copy of it whose PR is #12, which `change`
// may edit further.
function pair(base: ReturnType<typeof gate>, change = (_b: Epic) => {}) {
  return () => {
    const [a] = base.epics(() => true);
    const b: Epic = structuredClone(a);
    for (const r of b.report.rows)
      if (r.line) {
        r.pullUrl = `https://github.com/${slug}/pull/12`;
        r.line = {
          ...r.line,
          number: 12,
          stack: 12,
          rank: { ...r.line.rank, number: 12 },
        };
      }
    change(b);
    return [a, b];
  };
}

test("MQ21.1, §D14: with one slot, the gate ranks two epics' held PRs as one line and passes one", () => {
  const { c, hub } = held(0);
  hub.others.push(other(12, "head-b"));
  const base = gate(c);
  // A second epic whose own pass also lets its PR #12 in.
  const epics = pair(base);
  const [own] = epics();
  assert.equal(
    own.report.rows.find((r) => r.task === "design")?.phase.kind,
    "landing",
    "each epic alone lets its PR in",
  );
  // The lowest cap any epic gave the base holds: epic a's own says 2.
  const capped = () => {
    const [a, b] = epics();
    for (const q of a.report.queueCaps ?? []) q.cap = 2;
    return [a, b];
  };
  const low = new Evaluation({ ...base, epics: capped });
  assert.equal(low.verdict(12)!.state, "pending");
  const run = new Evaluation({ ...base, epics });
  assert.equal(run.verdict(11)!.state, "success");
  const second = run.verdict(12)!;
  assert.equal(second.state, "pending");
  assert.match(
    second.reason,
    /^queue-full: Waiting for room in the main merge queue: 1 of 1 entries, cap set to 1, 1st in line./,
  );
});

test("MQ18.2, MQ21.1: a PR any epic counted takes no place in the gate's line", () => {
  const { c, hub } = held(0);
  hub.others.push(other(12, "head-b"));
  const base = gate(c);
  // Epic b's pass counted its own PR #12, which GitHub is about to add.
  const epics = pair(base, (b) => {
    for (const q of b.report.queueCaps ?? []) q.counted = [12];
  });
  const run = new Evaluation({ ...base, epics });
  assert.equal(run.verdict(12)!.state, "success");
  assert.equal(run.verdict(11)!.state, "pending");
});

test("MQ19.4, §D15: the gate holds a PR under the cap another epic's state measured, as the runner's pass does", () => {
  // auto cap, a build limit of 5, and one entry in the queue.
  const { c } = held(1, "auto", { max_entries_to_build: 5 });
  const base = gate(c),
    key = `${slug}:main`;
  // Epics a and c have no PR on main. Each has 3 fresh samples: a's
  // measure a cap of 1 and c's a cap of 2, so the lowest, 1, holds.
  const epics = () => {
    const [b] = base.epics(() => true),
      at = new Date().toISOString(),
      measuring = (building: number) => {
        const e: Epic = structuredClone(b);
        e.report.rows = [];
        e.report.queueCaps = [];
        e.state.capSamples = {
          [key]: [1, 2, 3].map((i) => ({
            at,
            commit: `q${i}`,
            building,
            cap: 2,
            runnerWait: 10,
            execution: 10,
          })),
        };
        return e;
      };
    return [measuring(4), measuring(2), b];
  };
  const v = new Evaluation({ ...base, epics }).verdict(11)!;
  assert.equal(v.state, "pending");
  assert.match(
    v.reason,
    /^queue-full: Waiting for room in the main merge queue: 1 of 1 entries, cap measured by another epic, too few builds here, 1st in line\./,
  );
  // The runner's pass, given every merged epic's samples, gives the same row.
  const row = runPass(
    { ...c, samples: new Map([["a", fresh(2)]]) },
    false,
  ).rows.find((r) => r.task === "design")!;
  assert.equal(row.phase.kind, "queue-full");
  // With no epic measuring, the build limit holds and the PR enters.
  const alone = new Evaluation(base).verdict(11)!;
  assert.equal(alone.state, "success");
});

const key = `${slug}:main`;
// 3 fresh samples on main whose capacity is `building` over 2.
const fresh = (building: number) => ({
  [key]: [1, 2, 3].map((i) => ({
    at: new Date().toISOString(),
    commit: `q${i}`,
    building,
    cap: 2,
    runnerWait: 10,
    execution: 10,
  })),
});
// A gate whose `epics` filters by `wanted` as the CLI's does: design's
// epic has its open PR #11, and "finished" has no open PR but holds
// `samples`. `all` gives the gate every merged epic's samples.
function filtered(
  c: ReturnType<typeof held>["c"],
  samples: Samples,
  all = true,
) {
  const base = gate(c),
    [b] = base.epics(() => true),
    finished: Epic = structuredClone(b);
  finished.report.rows = [];
  finished.report.queueCaps = [];
  finished.state.capSamples = samples;
  const merged = [
    { name: "mapping", specs: ["mapping"], epic: b },
    { name: "finished", specs: ["finished"], epic: finished },
  ];
  return new Evaluation({
    ...base,
    epics: (wanted) =>
      merged.filter((x) => wanted(x.name, x.specs)).map((x) => x.epic),
    ...(all
      ? { samples: () => merged.map((x) => x.epic.state.capSamples) }
      : {}),
  });
}

test("MQ19.4, §D15: the gate takes the cap an epic with no open PR measured, though it loads only epics with one", () => {
  const { c } = held(1, "auto", { max_entries_to_build: 5 });
  const v = filtered(c, fresh(2)).verdict(11)!;
  assert.equal(v.state, "pending");
  assert.match(
    v.reason,
    /: 1 of 1 entries, cap measured by another epic, too few builds here, 1st in line\./,
  );
  // The loaded epics alone miss that epic's samples.
  assert.equal(filtered(c, fresh(2), false).verdict(11)!.state, "success");
});

test("MQ18.4, MQ19.4: another epic's measured cap replaces only a cap that fell back on the build limit", () => {
  // queueCap 3: the measured cap of 1 doesn't apply, and the PR enters.
  const fixed = held(1, 3, { max_entries_to_build: 5 });
  assert.equal(filtered(fixed.c, fresh(2)).verdict(11)!.state, "success");
  // No epic measured: the build limit of 1 holds a full queue.
  const limit = held(1, "auto", { max_entries_to_build: 1 });
  const v = filtered(limit.c, {}).verdict(11)!;
  assert.equal(v.state, "pending");
  assert.match(v.reason, /cap is the build limit, too few builds measured/);
});

test("MQ19.4: lowestMeasured gives each base the lowest cap any state measured, reading each base's rule once", () => {
  const reads: string[] = [];
  const hub = {
    queueRule: (repo: string, base: string) => (
      reads.push(`${repo}:${base}`),
      {
        merge_method: "SQUASH",
        grouping_strategy: "ALLGREEN",
        max_entries_to_build: 5,
      }
    ),
  };
  const now = new Date().toISOString();
  assert.deepEqual(
    [
      ...lowestMeasured(
        [fresh(2), undefined, fresh(4), { "other/repo:main": fresh(2)[key] }],
        settings,
        hub,
        now,
      ),
    ],
    [[key, 1]],
  );
  // A base no destination names has no rule to read.
  assert.deepEqual(reads, [`${slug}:main`]);
});

test("MQ21.3: in the gate, one epic's entry over the cap keeps another epic's base-red PR out of a full queue", () => {
  const { c, hub } = held(1);
  // #11 holds the red base head and passes the failing check.
  hub.pulls.get(branch("design"))!.baseHead = "base";
  hub.pushed.set("base", { failed: ["test"], missing: [] });
  const base = gate(c);
  // Alone, the base-red PR enters the full queue over the cap.
  assert.equal(new Evaluation(base).verdict(11)!.state, "success");
  // Another epic's PR already entered over the cap and is still queued.
  const epics = () => {
    const [a] = base.epics(() => true),
      b: Epic = structuredClone(a);
    b.report.rows = [];
    for (const q of b.report.queueCaps ?? []) q.over = true;
    return [a, b];
  };
  const v = new Evaluation({ ...base, epics }).verdict(11)!;
  assert.equal(v.state, "pending");
  assert.match(v.reason, /^queue-full: .*1st in line/);
});

test("MQ21.3: in the gate, the PR that entered over the cap keeps its slot ahead of a base-red PR that ranks higher", () => {
  const { c, hub } = held(1);
  hub.pulls.get(branch("design"))!.baseHead = "base";
  hub.pushed.set("base", { failed: ["test"], missing: [] });
  hub.others.push(other(12, "head-b"));
  // A writing pass lets #11 in over the cap and records it.
  runPass(c, true);
  assert.equal(
    c.ledger.read().state.tasks.design.attempt!.overCap?.head,
    "head-design",
  );
  // Another epic's base-red PR #12 ranks ahead of #11 on its own.
  const epics = pair(gate(c), (b) => {
    for (const r of b.report.rows)
      if (r.line)
        r.line = {
          ...r.line,
          over: false,
          rank: { ...r.line.rank, number: 5 },
        };
  });
  const run = new Evaluation({ ...gate(c), epics });
  assert.equal(run.verdict(11)!.state, "success");
  assert.equal(run.verdict(12)!.state, "pending");
});
