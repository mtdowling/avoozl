import { test } from "node:test";
import assert from "node:assert/strict";
import { compile, revision } from "../src/plan.ts";
import { runPass, type Context } from "../src/pass.ts";
import { handoff } from "../src/handoff.ts";
import { removedTasks } from "../src/removed.ts";
import { claims, releaseClaim } from "../src/claims.ts";
import { Ledger, parseState, stateBlock } from "../src/state.ts";
import { Evaluation } from "../src/gate.ts";
import type { StopReason } from "../src/host.ts";
import { atMinute, branch, now, pull, setup, slug } from "./epic-fixtures.ts";
import { GateForge, gate } from "./gate-fixtures.ts";

// §D6: `fixtures` and `cache` are claimed, then a revision renames
// `fixtures` to `samples` and removes `cache`.
const spec = (tasks: string[]) => ({
  name: "mapping",
  exists: true,
  flat: true,
  files: {
    "mapping.md": [
      "---",
      "repo: sdk",
      "---",
      "# Mapping",
      "## Tasks",
      "- [ ] `build` Build the mapping (**PARALLEL**)",
      ...tasks,
    ].join("\n"),
  },
});
const before = spec([
    "  - [ ] `fixtures` Write fixtures",
    "    - Fixtures compile.",
    "  - [ ] `cache` Cache unions",
    "    - It caches.",
  ]),
  after = spec([
    "  - [ ] `samples` Write samples",
    "    - Samples compile.",
    "  - [ ] `docs` Document unions",
    "    - The docs build.",
  ]);

type Call = { operation: string; task: string; stop?: StopReason };
function revised(work: boolean, remote = false) {
  const { c } = setup(before),
    hub = new GateForge(),
    calls: Call[] = [];
  Object.assign(c, { hub, ledger: new Ledger(hub, slug, c.plan.name) });
  if (remote) {
    delete c.session;
    c.worker = {
      call(operation, a, run, _feedback, _review, stop) {
        calls.push({ operation, task: a.task, ...(stop ? { stop } : {}) });
        return { state: "accepted", id: run ?? `run-${a.task}` };
      },
    };
  }
  runPass(c, true);
  const claimed = Object.entries(c.ledger.read().state.tasks)
    .filter(([, t]) => t.attempt?.claim)
    .map(([id]) => id)
    .sort();
  assert.deepEqual(claimed, ["cache", "fixtures"]);
  const pr = pull("cache", { url: `https://github.com/${slug}/pull/34` });
  if (work) {
    hub.branches.set(branch("cache"), pr.head);
    hub.open = [
      {
        number: 34,
        url: pr.url,
        repo: slug,
        branch: branch("cache"),
        head: pr.head,
        author: "driver",
      },
    ];
  }
  const later: Context = {
    ...c,
    now: atMinute(6),
    plan: compile("mapping", [after]),
    approvals: {
      mapping: {
        ...c.approvals.mapping!,
        sha: "revised",
        revision: revision(after),
        at: atMinute(5),
      },
    },
  };
  assert.deepEqual(later.plan.diagnostics, []);
  return { c: later, hub, pr, calls };
}
const stored = (c: Context) => c.ledger.read().state.tasks;
const current = (c: Context, task: string) =>
  claims(c.hub, slug, { specIssue: 1, task }).current;
const stops = (calls: Call[]) => calls.filter((x) => x.operation === "stop");

test("RC2.1-RC2.3: handoff --json lists each removed task's spec, claim, branch, PR and work", () => {
  const { c, pr } = revised(true);
  assert.deepEqual(handoff(c, "inspect").removed, [
    {
      task: "cache",
      spec: "mapping",
      claim: { generation: 1, login: "driver", released: false },
      branch: branch("cache"),
      pull: pr.url,
      work: true,
    },
    {
      task: "fixtures",
      spec: "mapping",
      claim: { generation: 1, login: "driver", released: false },
      branch: branch("fixtures"),
      pull: null,
      work: false,
    },
  ]);
  // The plan's own tasks are never listed.
  assert.ok(!handoff(c, "inspect").removed.some((r) => r.task === "samples"));
});

test("RC2.4: a pass reports a removed task with an open PR as one conflict wait", () => {
  const { c, pr } = revised(true);
  for (const write of [false, true]) {
    const waits = runPass(c, write).waits.filter((w) =>
      ["cache", "fixtures"].includes(w.task),
    );
    assert.equal(waits.length, 1);
    const [w] = waits;
    assert.equal(w.task, "cache");
    assert.equal(w.phase.kind, "conflict");
    assert.match(w.phase.next, /^cache was removed from mapping/);
    assert.ok(w.phase.next.includes(branch("cache")));
    assert.ok(w.phase.next.includes(pr.url));
  }
});

test("RC2.2: a removed task's branch commits count as work with no PR", () => {
  const { c, hub } = revised(false);
  hub.branches.set(branch("fixtures"), "pushed");
  const listed = handoff(c, "inspect").removed;
  assert.deepEqual(
    listed.map((r) => [r.task, r.work, r.pull]),
    [
      ["cache", false, null],
      ["fixtures", true, null],
    ],
  );
  const [w] = runPass(c, false).waits.filter((x) => x.task === "fixtures");
  assert.equal(w.phase.kind, "conflict");
  assert.ok(w.phase.next.includes(branch("fixtures")));
});

test("RC2.5: a removed task with a verified landing isn't listed or reported", () => {
  const { c, hub } = revised(true);
  const snap = c.ledger.read(),
    state = structuredClone(snap.state);
  state.tasks.cache.finished = {
    task: "cache",
    repository: slug,
    head: "head-cache",
    commit: "landed-cache",
    url: `https://github.com/${slug}/pull/34`,
    at: now,
    checks: [],
    reviews: [],
  };
  c.ledger.save(snap, state, c.tip);
  const before = JSON.stringify(hub.comments);
  assert.deepEqual(
    handoff(c, "inspect").removed.map((r) => r.task),
    ["fixtures"],
  );
  assert.ok(!runPass(c, false).waits.some((w) => w.task === "cache"));
  // The landing stays as stored.
  assert.equal(JSON.stringify(hub.comments), before);
  assert.equal(
    c.ledger.read().state.tasks.cache.finished?.commit,
    "landed-cache",
  );
});

test("RC2.1: an unreleased claim with no stored state counts, a released one doesn't", () => {
  const { c, hub } = revised(false);
  const snap = c.ledger.read(),
    state = structuredClone(snap.state);
  delete state.tasks.cache;
  delete state.tasks.fixtures;
  c.ledger.save(snap, state, c.tip);
  const fixtures = claims(hub, slug, { specIssue: 1, task: "fixtures" })
    .current!;
  releaseClaim(hub, slug, { specIssue: 1, task: "fixtures" }, fixtures);
  assert.deepEqual(handoff(c, "inspect").removed, [
    {
      task: "cache",
      spec: "mapping",
      claim: { generation: 1, login: "driver", released: false },
      branch: branch("cache"),
      pull: null,
      work: false,
    },
  ]);
});

test("RC5.2: finding removed tasks reads no comment and one branch per task", () => {
  const { c, hub } = revised(true);
  const snap = c.ledger.read();
  const calls: string[] = [],
    list = hub.list.bind(hub),
    ref = hub.ref.bind(hub);
  hub.list = <T>(endpoint: string) => (calls.push(endpoint), list<T>(endpoint));
  hub.ref = (repo: string, name: string) => (
    calls.push(`ref ${name}`), ref(repo, name)
  );
  let pullReads = 0;
  const found = removedTasks(
    hub,
    slug,
    c.policy,
    c.plan,
    snap.state,
    snap,
    () => (pullReads++, hub.taskPulls()),
  );
  assert.equal(found.length, 2);
  assert.deepEqual(
    calls.filter((x) => x.includes("/comments")),
    [],
  );
  assert.deepEqual(calls.sort(), [
    `ref ${branch("cache")}`,
    `ref ${branch("fixtures")}`,
  ]);
  assert.equal(pullReads, 2);
});

test("RC3.1: a writing pass releases a removed task with no work and drops its state", () => {
  const { c, hub } = revised(true);
  const report = runPass(c, true);
  assert.ok(
    report.actions.includes("Released fixtures, which a revision removed"),
  );
  const [release] = hub.comments.filter((x) =>
    x.body.includes("<!-- avoozl:release "),
  );
  assert.deepEqual(parseState(release.body, "release"), {
    task: "fixtures",
    generation: 1,
    reason: "removed",
  });
  assert.equal(current(c, "fixtures")?.released, true);
  assert.equal(stored(c).fixtures, undefined);
  // RC4.1: the task with work keeps its claim and state.
  assert.equal(current(c, "cache")?.released, false);
  assert.ok(stored(c).cache.attempt);
  // A second pass finds nothing to release.
  const comments = hub.comments.length;
  assert.ok(!runPass(c, true).actions.some((a) => a.startsWith("Released")));
  assert.equal(hub.comments.length, comments);
});

test("RC3.3, RC4.2: a removed task's running remote run gets one stop with reason removed", () => {
  const { c, hub, calls } = revised(true, true);
  // Avoozl armed auto-merge on the removed task's PR before the revision.
  const snap = c.ledger.read(),
    state = structuredClone(snap.state);
  assert.ok(
    state.tasks.cache.attempt?.ack && state.tasks.fixtures.attempt?.ack,
  );
  state.tasks.cache.attempt!.armed = {
    head: "head-cache",
    id: "PR_34",
    at: now,
  };
  c.ledger.save(snap, state, c.tip);
  const report = runPass(c, true);
  assert.deepEqual(stops(calls), [
    { operation: "stop", task: "cache", stop: { reason: "removed" } },
    { operation: "stop", task: "fixtures", stop: { reason: "removed" } },
  ]);
  assert.deepEqual(hub.autoMerges, ["disarm PR_34"]);
  assert.ok(report.actions.includes("Turned off auto-merge for cache"));
  // RC4.1-RC4.2: the PR keeps its claim, branch and PR, and isn't drafted or closed.
  assert.equal(current(c, "cache")?.released, false);
  assert.equal(hub.branches.get(branch("cache")), "head-cache");
  assert.equal(hub.open.length, 1);
  assert.equal(stored(c).cache.removed, c.now);
  assert.equal(stored(c).cache.attempt?.armed, undefined);
  // A second pass sends no stop and turns nothing off.
  runPass(c, true);
  assert.equal(stops(calls).length, 2);
  assert.deepEqual(hub.autoMerges, ["disarm PR_34"]);
});

test("RC3.3: a laptop session gets an action to stop its worker", () => {
  const { c } = revised(false);
  const report = runPass(c, true);
  assert.ok(
    report.actions.includes(
      "Tell session one to stop its worker on fixtures, which a revision removed.",
    ),
  );
});

test("RC3.4: handoff --prune releases removed tasks with no work and leaves the epic paused", () => {
  const { c } = revised(true);
  handoff(c, "pause");
  // A paused pass releases nothing.
  runPass(c, true);
  assert.equal(current(c, "fixtures")?.released, false);
  const out = handoff(c, "prune");
  assert.equal(out.paused, true);
  assert.deepEqual(out.pruned, ["fixtures"]);
  assert.deepEqual(
    out.removed.map((r) => r.task),
    ["cache"],
  );
  assert.equal(c.ledger.read().state.paused, true);
  assert.equal(current(c, "fixtures")?.released, true);
  assert.equal(stored(c).fixtures, undefined);
  assert.equal(current(c, "cache")?.released, false);
});

test("RC4.3, RC4.5: --prune TASK releases work and leaves its branch and PR", () => {
  const { c, hub, pr } = revised(true);
  hub.pulls.set(branch("cache"), { ...pr, number: 34 });
  const person = { ...c, login: "alice", session: "two" },
    open = JSON.stringify(hub.open),
    merges = [...hub.autoMerges];
  const out = handoff(person, "prune", ["cache"]);
  assert.deepEqual(out.pruned, ["cache"]);
  assert.equal(current(c, "cache")?.released, true);
  assert.equal(stored(c).cache, undefined);
  assert.equal(hub.branches.get(branch("cache")), pr.head);
  assert.equal(JSON.stringify(hub.open), open);
  assert.deepEqual(hub.autoMerges, merges);
  // A pass no longer reports it, and the gate holds it for no task.
  assert.ok(!runPass(c, true).waits.some((w) => w.task === "cache"));
  const v = new Evaluation(gate(c)).verdict(34)!;
  assert.equal(v.kind, "other");
  assert.equal(v.task, undefined);
});

test("RC4.3-RC4.4: --prune TASK refuses the runner, a plan task and a task not removed", () => {
  const { c } = revised(true);
  const person = { ...c, login: "alice", session: "two" };
  // The fixture's session runs as the runner login.
  assert.throws(
    () => handoff(c, "prune", ["cache"]),
    /Only a person's session/,
  );
  assert.throws(
    () => handoff({ ...c, session: undefined }, "prune", ["cache"]),
    /Only a person's session/,
  );
  assert.throws(
    () => handoff(person, "prune", ["samples"]),
    /still in the plan/,
  );
  assert.throws(() => handoff(person, "prune", ["nope"]), /isn't a removed/);
  assert.equal(current(c, "cache")?.released, false);
});

test("RC3.2: a removed release posted by another writer counts", () => {
  const { c, hub } = revised(false);
  const post = (reason?: string) =>
    hub.post(
      1,
      stateBlock(
        { task: "fixtures", generation: 1, ...(reason && { reason }) },
        "release",
      ),
      "bob",
    );
  post();
  assert.equal(current(c, "fixtures")?.released, false);
  post("removed");
  assert.equal(current(c, "fixtures")?.released, true);
});
