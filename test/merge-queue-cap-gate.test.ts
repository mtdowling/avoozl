import assert from "node:assert/strict";
import test from "node:test";
import { Evaluation, type Epic } from "../src/gate.ts";
import { policy } from "../src/policy.ts";
import { settings, slug } from "./epic-fixtures.ts";
import { gate, green, other } from "./gate-fixtures.ts";

// MQ20.2, MQ20.4, MQ21.1: design's PR #11 passes every check into a gated
// squash queue base on `main` with a cap of 1, and `entries` PRs no task
// owns fill the queue.
function held(entries = 1) {
  const { c, hub } = green(
    policy({
      ...settings,
      tasks: {},
      repositories: {
        sdk: {
          ...settings.repositories.sdk,
          method: "squash",
          queueJump: "off",
          queueCap: 1,
        },
      },
    }),
  );
  hub.gate = true;
  hub.strictBase = () => false;
  hub.queues.set("main", {
    merge_method: "SQUASH",
    grouping_strategy: "ALLGREEN",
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

test("MQ21.1, §D14: with one slot, the gate ranks two epics' held PRs as one line and passes one", () => {
  const { c, hub } = held(0);
  hub.others.push(other(12, "head-b"));
  const base = gate(c);
  // A second epic whose own pass also lets its PR #12 in.
  const epics = () => {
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
    return [a, b];
  };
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
  const epics = () => {
    const [a] = base.epics(() => true);
    const b: Epic = structuredClone(a);
    for (const r of b.report.rows)
      if (r.line) {
        r.pullUrl = `https://github.com/${slug}/pull/12`;
        r.line = { ...r.line, number: 12, stack: 12 };
      }
    // Epic b's pass counted its own PR #12, which GitHub is about to add.
    for (const q of b.report.queueCaps ?? []) q.counted = [12];
    return [a, b];
  };
  const run = new Evaluation({ ...base, epics });
  assert.equal(run.verdict(12)!.state, "success");
  assert.equal(run.verdict(11)!.state, "pending");
});
