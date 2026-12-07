import { test } from "node:test";
import assert from "node:assert/strict";
import { GitHub, type PullFact } from "../src/github.ts";
import { runPass } from "../src/pass.ts";
import { policy } from "../src/policy.ts";
import { fromRow } from "../src/gate.ts";
import { taskStatus } from "../src/projects-sync.ts";
import { admit, capOf, heldText, type Rank } from "../src/queue-cap.ts";
import {
  atMinute,
  branch,
  now,
  pull,
  settings,
  setup,
  slug,
} from "./epic-fixtures.ts";

const allGreen = { merge_method: "SQUASH", grouping_strategy: "ALLGREEN" };
// generate waits on nothing and two tasks wait on it; fixtures waits on
// nothing and nothing waits on it. `tag` ends fixtures' title.
const lanes = (tag = "") => ({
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
      "- [ ] `lanes` Build the mapping (**PARALLEL**)",
      "  - [ ] `gen` Generate",
      "    - [ ] `generate` Generate unions",
      "      - The generator emits a union.",
      "    - [ ] `emit` Emit unions",
      "      - Unions are emitted.",
      "    - [ ] `check` Check unions",
      "      - Unions check.",
      `  - [ ] \`fixtures\` Write fixtures${tag}`,
      "    - Fixtures compile.",
    ].join("\n"),
  },
});
type Spec = ReturnType<typeof lanes>;
const url = (n: number) => `https://github.com/${slug}/pull/${n}`;
// generate's PR #21 and fixtures' PR #22 pass every check into a squash
// queue base on `main` whose cap is `cap`, with jumps off.
function capBase({
  spec = lanes(),
  gate = false,
  landing = "auto",
  dest = { queueCap: 1 } as Record<string, unknown>,
  rule = {},
  over = {} as Record<string, Partial<PullFact>>,
  full = 0,
  login,
}: {
  spec?: Spec;
  gate?: boolean;
  landing?: string;
  dest?: Record<string, unknown>;
  rule?: Record<string, unknown>;
  over?: Record<string, Partial<PullFact>>;
  /** Entries in the queue before the first pass claims. */
  full?: number;
  /** The login whose pass claims, when not the runner's. */
  login?: string;
} = {}) {
  const { c, hub } = setup(spec);
  if (login) c.login = login;
  c.policy = policy({
    ...settings,
    repositories: {
      sdk: {
        ...settings.repositories.sdk,
        method: "squash",
        landing,
        queueJump: "off",
        // One task per PR, unless a test asks for sets.
        tasksPerPull: 1,
        ...dest,
      },
    },
    tasks: {},
    progress: "pull",
  });
  hub.gate = gate;
  hub.strictBase = () => false;
  hub.queues.set("main", { ...allGreen, ...rule });
  for (let i = 0; i < full; i++)
    hub.outsiders.set(41 + i, { position: i + 1, state: "QUEUED" });
  runPass(c, true);
  for (const [id, n] of [
    ["generate", 21],
    ["fixtures", 22],
  ] as const)
    hub.pulls.set(
      branch(id),
      pull(id, { number: n, url: url(n), baseHead: "base", ...over[id] }),
    );
  return { c, hub };
}
type Hub = ReturnType<typeof capBase>["hub"];
const rowOf = (r: ReturnType<typeof runPass>, task: string) =>
  r.rows.find((x) => x.task === task)!;
const kinds = (r: ReturnType<typeof runPass>) =>
  Object.fromEntries(
    ["generate", "fixtures"].map((id) => [id, rowOf(r, id).phase.kind]),
  );
const puts = (hub: Hub) =>
  hub.mergeAsync.filter((m) => m.method === "PUT").map((m) => m.endpoint);
const put = (n: number) => `repos/${slug}/pulls/${n}/merge-async`;
// Entries of PRs no task owns, at positions 1 up.
function fill(hub: Hub, n = 1) {
  hub.outsiders.clear();
  for (let i = 0; i < n; i++)
    hub.outsiders.set(41 + i, { position: i + 1, state: "QUEUED" });
}
// Every GitHub write the fixture records.
const writes = (hub: Hub) => [
  hub.writes,
  hub.mergeAsync.filter((m) => m.method === "PUT").length,
  hub.queueAdds.length,
  hub.autoMerges.length,
  hub.dequeues.length,
  hub.comments.length,
];

test("MQ20.1, MQ20.2, MQ8.2: a full queue holds each PR that would land, naming the count, cap, source and place, with no queue request", () => {
  const { c, hub } = capBase();
  fill(hub);
  const r = runPass(c, true);
  assert.deepEqual(kinds(r), {
    generate: "queue-full",
    fixtures: "queue-full",
  });
  // generate has more waiting tasks, so it is first in line.
  assert.equal(
    rowOf(r, "generate").phase.next,
    `Waiting for room in the main merge queue: 1 of 1 entries, cap set to 1, 1st in line. ${url(21)} enters once room frees.`,
  );
  assert.match(rowOf(r, "fixtures").phase.next, /, 2nd in line\. /);
  assert.equal(rowOf(r, "generate").phase.owner, "driver");
  assert.deepEqual(puts(hub), []);
  assert.deepEqual(hub.queueAdds, []);
  assert.deepEqual(hub.autoMerges, []);
  // MQ20.3: no comment and no notice.
  assert.equal(rowOf(r, "generate").notice, null);
  assert.ok(!hub.comments.some((x) => x.issue === 21 || x.issue === 22));
  // MQ20.1: the same count, cap and place give the same text and no write.
  const before = writes(hub),
    again = runPass(c, true);
  assert.deepEqual(writes(hub), before);
  for (const id of ["generate", "fixtures"])
    assert.equal(rowOf(again, id).phase.next, rowOf(r, id).phase.next);
});

test("MQ20.2, MQ21.1: an entry that leaves a full queue lets the first PR in order land with one add, and the other waits", () => {
  const { c, hub } = capBase();
  fill(hub);
  runPass(c, true);
  hub.outsiders.clear();
  hub.asyncResults.set("uuid-1", { status: "pending", details: {} });
  const r = runPass(c, true);
  assert.deepEqual(kinds(r), { generate: "landing", fixtures: "queue-full" });
  assert.deepEqual(puts(hub), [put(21)]);
  assert.match(
    rowOf(r, "fixtures").phase.next,
    /: 1 of 1 entries, cap set to 1, 1st in line\./,
  );
  // MQ18.2: the pending request counts, so the next pass adds nothing.
  const next = runPass(c, true);
  assert.deepEqual(kinds(next), {
    generate: "landing",
    fixtures: "queue-full",
  });
  assert.deepEqual(puts(hub), [put(21)]);
});

test("MQ20.2: on a gated base a held PR keeps auto-merge on and the gate's row is pending; the first in order gets success once room frees", () => {
  const { c, hub } = capBase({ gate: true });
  fill(hub);
  const r = runPass(c, true);
  assert.deepEqual(kinds(r), {
    generate: "queue-full",
    fixtures: "queue-full",
  });
  assert.deepEqual(hub.autoMerges, [
    "arm PR_generate head-generate",
    "arm PR_fixtures head-fixtures",
  ]);
  assert.equal(fromRow(rowOf(r, "generate"))[0], "pending");
  assert.deepEqual(puts(hub), []);
  // A second pass arms nothing more.
  runPass(c, true);
  assert.equal(hub.autoMerges.length, 2);
  hub.outsiders.clear();
  const freed = runPass(c, true);
  assert.deepEqual(kinds(freed), {
    generate: "landing",
    fixtures: "queue-full",
  });
  assert.equal(fromRow(rowOf(freed, "generate"))[0], "success");
  assert.equal(fromRow(rowOf(freed, "fixtures"))[0], "pending");
  // GitHub adds the PR once the gate is green: no request from the pass.
  assert.deepEqual(puts(hub), []);
  assert.equal(hub.autoMerges.length, 2);
});

test("MQ18.2, MQ18.3: a PR on a gated base with auto-merge on and the gate green on its head counts before GitHub adds it, from either PR read", () => {
  // fixtures outranks generate, so generate holds a slot only by counting.
  // `queue` null is a PR read that holds its entry, as a snapshot's does.
  const run = (autoMerge: boolean, queue?: null) => {
    const { c, hub } = capBase({
      spec: lanes(" (**CI-SPEED**)"),
      gate: true,
      dest: { queueCap: 2 },
      over: { generate: { autoMerge, queue }, fixtures: { queue } },
    });
    fill(hub);
    hub.gates.set("head-generate", "success");
    return kinds(runPass(c, true));
  };
  for (const queue of [undefined, null]) {
    assert.deepEqual(run(true, queue), {
      generate: "landing",
      fixtures: "queue-full",
    });
    // A green head with auto-merge off isn't about to enter.
    assert.deepEqual(run(false, queue), {
      generate: "queue-full",
      fixtures: "landing",
    });
  }
});

test("MQ21.2: two held PRs and one slot let in base-red, then ci-speed, then more waiting tasks, then the oldest, then the lowest number", () => {
  // One entry under a cap of 2 leaves one slot.
  const first = (setupFor: () => ReturnType<typeof capBase>) => {
    const { c, hub } = setupFor();
    fill(hub);
    const r = runPass(c, true);
    assert.equal(
      Object.values(kinds(r)).filter((k) => k === "queue-full").length,
      1,
    );
    return Object.entries(kinds(r)).find(([, k]) => k === "landing")?.[0];
  };
  // More waiting tasks: generate.
  const two = { queueCap: 2 };
  assert.equal(
    first(() => capBase({ dest: two })),
    "generate",
  );
  // ci-speed beats waiting tasks.
  assert.equal(
    first(() => capBase({ spec: lanes(" (**CI-SPEED**)"), dest: two })),
    "fixtures",
  );
  // base-red beats ci-speed, with queueJump off: fixtures holds the red
  // base head and passes the failing check; generate is behind it.
  const red = (spec: Spec, behind: string) => () => {
    const b = capBase({
      spec,
      dest: two,
      over: { [behind]: { behind: true, mergeable: true } },
    });
    b.hub.pushed.set("base", { failed: ["test"], missing: [] });
    b.hub.compares.set(`base...head-${behind}`, {
      files: [{ filename: "src/union.ts" }],
    });
    return b;
  };
  assert.equal(first(red(lanes(" (**CI-SPEED**)"), "fixtures")), "generate");
  assert.equal(first(red(lanes(), "generate")), "fixtures");
});

test("MQ21.2, MQ20.5: with equal reasons the PR that first would land goes first, then the lower number, and the place survives a new head", () => {
  const twin = lanesTwin();
  const { c, hub } = capBase({ spec: twin });
  fill(hub);
  // fixtures (#22) would land five minutes before generate (#21).
  const gen = hub.pulls.get(branch("generate"))!;
  hub.pulls.delete(branch("generate"));
  runPass(c, true);
  hub.pulls.set(branch("generate"), gen);
  c.now = atMinute(5);
  let r = runPass(c, true);
  assert.match(rowOf(r, "fixtures").phase.next, /1st in line/);
  assert.match(rowOf(r, "generate").phase.next, /2nd in line/);
  // A new head keeps fixtures' place.
  hub.pulls.get(branch("fixtures"))!.head = "head-fixtures-2";
  r = runPass(c, true);
  assert.match(rowOf(r, "fixtures").phase.next, /1st in line/);
  assert.equal(c.ledger.read().state.tasks.fixtures.attempt!.lineAt, now);
  // The same time: the lower PR number.
  const tie = capBase({ spec: twin });
  fill(tie.hub);
  r = runPass(tie.c, true);
  assert.match(rowOf(r, "generate").phase.next, /1st in line/);
});

// generate and fixtures side by side, with nothing waiting on either.
function lanesTwin(): Spec {
  return {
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
        "- [ ] `lanes` Build the mapping (**PARALLEL**)",
        "  - [ ] `generate` Generate unions",
        "    - The generator emits a union.",
        "  - [ ] `fixtures` Write fixtures",
        "    - Fixtures compile.",
      ].join("\n"),
    },
  };
}

test("MQ21.3: a full queue still lets in one base-red PR over the cap, and no second one while it is in the queue", () => {
  const { c, hub } = capBase({ spec: lanesTwin() });
  fill(hub);
  hub.pushed.set("base", { failed: ["test"], missing: [] });
  const r = runPass(c, true);
  // Both are red; generate has the lower number.
  assert.deepEqual(kinds(r), { generate: "landing", fixtures: "queue-full" });
  assert.deepEqual(puts(hub), [put(21)]);
  assert.equal(
    c.ledger.read().state.tasks.generate.attempt!.overCap?.head,
    "head-generate",
  );
  // In the queue now, the entry over the cap keeps fixtures out.
  hub.pulls.get(branch("generate"))!.queue = {
    position: 2,
    state: "QUEUED",
  };
  hub.asyncResults.set("uuid-1", { status: "enqueued", details: {} });
  let next = runPass(c, true);
  assert.deepEqual(kinds(next), {
    generate: "merge-queue",
    fixtures: "queue-full",
  });
  assert.deepEqual(puts(hub), [put(21)]);
  // Once it leaves the queue, the record clears and fixtures may enter over the cap.
  hub.pulls.get(branch("generate"))!.queue = null;
  hub.removals.set(21, { reason: "failed checks", at: atMinute(1) });
  next = runPass(c, true);
  assert.equal(
    c.ledger.read().state.tasks.generate.attempt!.overCap,
    undefined,
  );
  assert.equal(rowOf(next, "fixtures").phase.kind, "landing");
  assert.deepEqual(puts(hub), [put(21), put(22)]);
});

test("MQ18.2, MQ18.3: a person's PR with auto-merge on and the gate green counts from a snapshot's PR read, and outside one only this epic's PRs do", () => {
  // `queue` null is a PR read that holds its entry, as a snapshot's does.
  const run = (queue?: null) => {
    const { c, hub } = capBase({
      gate: true,
      dest: { queueCap: 3 },
      over: { generate: { queue }, fixtures: { queue } },
    });
    fill(hub);
    hub.people.push({ number: 30, head: "head-30", autoMerge: true });
    hub.gates.set("head-30", "success");
    return runPass(c, true);
  };
  const snap = run(null);
  assert.deepEqual(kinds(snap), {
    generate: "landing",
    fixtures: "queue-full",
  });
  assert.match(rowOf(snap, "fixtures").phase.next, /: 3 of 3 entries,/);
  // shortcut: outside a snapshot, the person's PR isn't seen.
  assert.deepEqual(kinds(run()), { generate: "landing", fixtures: "landing" });
});

test("MQ21.3: the entry over the cap ends when its PR moves to a new head", () => {
  const { c, hub } = capBase({ spec: lanesTwin() });
  fill(hub);
  hub.pushed.set("base", { failed: ["test"], missing: [] });
  hub.asyncResults.set("uuid-1", { status: "pending", details: {} });
  runPass(c, true);
  const at = () => c.ledger.read().state.tasks.generate.attempt!;
  assert.equal(at().overCap?.head, "head-generate");
  hub.pulls.get(branch("generate"))!.head = "head-generate-2";
  runPass(c, true);
  assert.notEqual(at().overCap?.head, "head-generate");
});

test("MQ20.2, MQ13.1: a held PR that could jump keeps auto-merge off on a gated base", () => {
  const { c, hub } = capBase({
    gate: true,
    spec: lanes(" (**CI-SPEED**)"),
    dest: { queueCap: 1, queueJump: "auto" },
  });
  fill(hub);
  assert.deepEqual(kinds(runPass(c, true)), {
    generate: "queue-full",
    fixtures: "queue-full",
  });
  // fixtures' tag gives it a jump, so only generate is armed.
  assert.deepEqual(hub.autoMerges, ["arm PR_generate head-generate"]);
});

test("MQ20.4: a count above the cap, as after the cap fell, dequeues nothing, and the queued PRs keep their merge-queue rows", () => {
  const { c, hub } = capBase();
  for (const [id, position] of [
    ["generate", 2],
    ["fixtures", 3],
  ] as const)
    hub.pulls.get(branch(id))!.queue = { position, state: "QUEUED" };
  fill(hub);
  for (let i = 0; i < 2; i++)
    assert.deepEqual(kinds(runPass(c, true)), {
      generate: "merge-queue",
      fixtures: "merge-queue",
    });
  assert.deepEqual(hub.dequeues, []);
});

test("MQ20.5: a review on a held PR goes to its worker with no dequeue, and the PR keeps its place", () => {
  const { c, hub } = capBase();
  fill(hub);
  runPass(c, true);
  const placed = c.ledger.read().state.tasks.generate.attempt!.lineAt;
  Object.assign(hub.pulls.get(branch("generate"))!, {
    changes: true,
    sources: [
      {
        kind: "review",
        name: "alice",
        url: `${url(21)}#pullrequestreview-1`,
        head: "head-generate",
      },
    ],
  });
  const r = runPass(c, true);
  assert.equal(rowOf(r, "generate").phase.kind, "repair");
  assert.ok(r.assignments.some((a) => a.task === "generate"));
  assert.deepEqual(hub.dequeues, []);
  // The fix pushes a new head; it waits in its old place.
  Object.assign(hub.pulls.get(branch("generate"))!, {
    changes: false,
    sources: [],
    head: "head-generate-2",
  });
  const after = runPass(c, true);
  assert.match(rowOf(after, "generate").phase.next, /1st in line/);
  assert.equal(c.ledger.read().state.tasks.generate.attempt!.lineAt, placed);
});

test("MQ22.1: the next ready task is claimed and gets its assignment while the queue is full", () => {
  const { c, hub } = capBase({ spec: withDocs(), full: 3 });
  const r = runPass(c, true);
  assert.deepEqual(kinds(r), {
    generate: "queue-full",
    fixtures: "queue-full",
  });
  assert.ok(c.ledger.read().state.tasks.docs.attempt, "docs is claimed");
  assert.ok(
    r.assignments.some((a) => a.task === "docs"),
    "docs gets its assignment while the PRs wait for room",
  );
});

// lanesTwin plus docs, which waits on nothing and has no PR yet.
function withDocs(): Spec {
  const twin = lanesTwin();
  return {
    ...twin,
    files: {
      "mapping.md": `${twin.files["mapping.md"]}\n  - [ ] \`docs\` Write docs\n    - Docs build.`,
    },
  };
}

test("MQ18.1, MQ18.4: queueCap off and a base with no merge_queue rule hold nothing", () => {
  const off = capBase({ dest: { queueCap: "off" } });
  fill(off.hub, 3);
  assert.deepEqual(kinds(runPass(off.c, true)), {
    generate: "landing",
    fixtures: "landing",
  });
  assert.deepEqual(puts(off.hub), [put(21), put(22)]);
  const plain = capBase();
  plain.hub.queues.clear();
  plain.hub.strictBase = () => true;
  fill(plain.hub, 3);
  const r = runPass(plain.c, true);
  assert.deepEqual(kinds(r), { generate: "landing", fixtures: "landing" });
  assert.ok(!r.queueCaps);
});

test("MQ18.4, MQ19.4: queueCap 2 caps at 2, and auto with no samples caps at max_entries_to_build", () => {
  const two = capBase({ dest: { queueCap: 2 } });
  fill(two.hub, 1);
  let r = runPass(two.c, true);
  assert.deepEqual(kinds(r), { generate: "landing", fixtures: "queue-full" });
  assert.match(
    rowOf(r, "fixtures").phase.next,
    /2 of 2 entries, cap set to 2,/,
  );
  const auto = capBase({ dest: {}, rule: { max_entries_to_build: 3 } });
  fill(auto.hub, 2);
  r = runPass(auto.c, true);
  assert.deepEqual(kinds(r), { generate: "landing", fixtures: "queue-full" });
  assert.match(
    rowOf(r, "fixtures").phase.next,
    /3 of 3 entries, cap is the build limit, too few builds measured,/,
  );
});

test("MQ20.6: landing human at a full queue shows queue-full owned by the owner, not human-merge, and makes no call", () => {
  // alice's session claimed, so the owner isn't the runner.
  const { c, hub } = capBase({ landing: "human", login: "alice" });
  fill(hub);
  const r = runPass(c, true);
  assert.deepEqual(kinds(r), {
    generate: "queue-full",
    fixtures: "queue-full",
  });
  assert.equal(c.ledger.read().state.tasks.generate.attempt!.actor, "alice");
  assert.equal(rowOf(r, "generate").phase.owner, "alice");
  assert.ok(!r.rows.some((x) => x.phase.kind === "human-merge"));
  assert.deepEqual(
    [puts(hub), hub.queueAdds, hub.autoMerges, hub.dequeues],
    [[], [], [], []],
  );
  // Room frees: the first in line is the person's to merge again.
  hub.outsiders.clear();
  assert.deepEqual(kinds(runPass(c, true)), {
    generate: "human-merge",
    fixtures: "queue-full",
  });
});

test("MQ21.5: a held set's PR ranks by the tasks waiting on any of its tasks, not its own, and each member's row shows the lead's queue-full row", () => {
  const run = (tasksPerPull: number) => {
    const { c, hub } = capBase({
      dest: { queueCap: 1, tasksPerPull },
      over: { fixtures: { number: 20, url: url(20) } },
    });
    fill(hub);
    return runPass(c, true);
  };
  // generate's set takes emit, and check waits on emit: one waiting task.
  const two = run(2);
  assert.match(rowOf(two, "generate").phase.next, /1st in line/);
  assert.match(rowOf(two, "fixtures").phase.next, /2nd in line/);
  assert.equal(rowOf(two, "emit").phase.kind, "queue-full");
  assert.equal(
    rowOf(two, "emit").phase.next,
    `In generate's set. ${rowOf(two, "generate").phase.next}`,
  );
  // Every task that waits on generate is in its set, so none counts, and
  // fixtures' lower number goes first.
  const three = run(3);
  assert.match(rowOf(three, "fixtures").phase.next, /1st in line/);
  assert.match(rowOf(three, "check").phase.next, /2nd in line/);
});

test("MQ18.1: queueCap is auto, off or a positive integer, and defaults to auto", () => {
  const load = (queueCap?: unknown) =>
    policy({
      ...settings,
      repositories: {
        sdk: {
          ...settings.repositories.sdk,
          ...(queueCap === undefined ? {} : { queueCap }),
        },
      },
    }).repositories.sdk.queueCap;
  assert.equal(load(), undefined);
  assert.equal(load("auto"), undefined);
  assert.equal(load("off"), "off");
  assert.equal(load(2), 2);
  for (const bad of ["fast", 0, 1.5, -1])
    assert.throws(
      () => load(bad),
      /Set queueCap to auto, off or a positive integer\./,
    );
});

test("MQ18.3: GitHub.openQueue reads the queue entries and auto-merge from a snapshot's open PR read, and nothing outside one", () => {
  const read: string[] = [];
  class Hub extends GitHub {
    snap = true;
    entries = true;
    override get snapshotted() {
      return this.snap;
    }
    override list<T>(endpoint: string): T[] {
      read.push(endpoint);
      if (!this.entries) return [{ number: 3, head: { sha: "c" } }] as T[];
      return [
        {
          number: 1,
          head: { sha: "a" },
          merge_queue_entry: { position: 1, state: "QUEUED" },
          auto_merge: null,
        },
        {
          number: 2,
          head: { sha: "b" },
          merge_queue_entry: null,
          auto_merge: { enabledAt: now },
        },
      ] as T[];
    }
  }
  const hub = new Hub(),
    d = { repository: slug, base: "core dev" };
  assert.deepEqual(hub.openQueue(d), [
    { number: 1, head: "a", queued: true, autoMerge: false },
    { number: 2, head: "b", queued: false, autoMerge: true },
  ]);
  assert.deepEqual(read, [`repos/${slug}/pulls?state=open&base=core%20dev`]);
  // A read that holds no entries, as GitHub's REST list, gives none.
  hub.entries = false;
  assert.equal(hub.openQueue(d), undefined);
  hub.snap = false;
  assert.equal(hub.openQueue(d), undefined);
  assert.equal(read.length, 2);
});

test("PJ3.1: a queue-full row shows In review on the project board", () => {
  assert.equal(taskStatus("queue-full", false, false), "In review");
});

test("MQ21.4: a stack takes one place and enters whole, holding the PRs behind it until it fits or the queue is empty", () => {
  const rank = (n: number, red = false): Rank => ({
    red,
    ciSpeed: false,
    waiting: 0,
    since: now,
    number: n,
  });
  const stack = { rank: rank(1), size: 3 },
    single = { rank: rank(2), size: 1 };
  // Room 1: both held, the single PR behind the stack too.
  assert.deepEqual(
    admit([stack, single], 0 + 1, 2, false).map((f) => f.in),
    [false, false],
  );
  // Room 3 lets the stack in; the single PR waits.
  assert.deepEqual(
    admit([stack, single], 0, 3, false).map((f) => f.in),
    [true, false],
  );
  // An empty queue lets in a stack larger than the cap.
  assert.deepEqual(
    admit([stack, single], 0, 1, false).map((f) => f.in),
    [true, false],
  );
  // A stack larger than the free room holds while entries remain.
  assert.deepEqual(
    admit([{ rank: rank(1), size: 2 }], 1, 2, false).map((f) => f.in),
    [false],
  );
  // MQ21.3: the entry already over the cap keeps its slot, ahead of a PR
  // that ranks higher, even once the base is green again.
  assert.deepEqual(
    admit(
      [
        { rank: rank(1, true), size: 1 },
        { rank: rank(2), size: 1, over: true },
      ],
      2,
      2,
      false,
    ).map((f) => [f.unit.rank.number, f.in]),
    [
      [2, true],
      [1, false],
    ],
  );
  // MQ21.4: no PR enters behind a stack first in line, base-red or not,
  // and a base-red stack gets no entry over the cap.
  assert.deepEqual(
    admit(
      [
        { rank: rank(1, true), size: 2 },
        { rank: rank(2, true), size: 1 },
      ],
      1,
      2,
      false,
    ).map((f) => f.in),
    [false, false],
  );
  assert.deepEqual(
    admit([{ rank: rank(1, true), size: 2 }], 2, 2, false).map((f) => f.in),
    [false],
  );
  // MQ21.3: one base-red PR over the cap, and none while one is in.
  assert.deepEqual(
    admit([single, { rank: rank(3, true), size: 1 }], 2, 2, false).map((f) => [
      f.unit.rank.number,
      f.in,
      f.in && f.over,
    ]),
    [
      [3, true, true],
      [2, false, false],
    ],
  );
  assert.deepEqual(
    admit([{ rank: rank(3, true), size: 1 }], 2, 2, true).map((f) => f.in),
    [false],
  );
});

test("§D14: the held text names the place as an ordinal", () => {
  const cap = capOf(2, {}, [], now)!;
  for (const [n, word] of [
    [1, "1st"],
    [2, "2nd"],
    [3, "3rd"],
    [4, "4th"],
    [11, "11th"],
    [12, "12th"],
    [13, "13th"],
    [21, "21st"],
  ] as const)
    assert.match(
      heldText("u", "main", 2, cap, n),
      new RegExp(`, ${word} in line`),
    );
});
