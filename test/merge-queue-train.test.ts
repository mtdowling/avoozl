import { test } from "node:test";
import assert from "node:assert/strict";
import type { PullFact } from "../src/github.ts";
import { Evaluation } from "../src/gate.ts";
import { runPass, type Context } from "../src/pass.ts";
import { policy } from "../src/policy.ts";
import { pickTrains, headsKey } from "../src/trains.ts";
import { branch, now, pull, settings, setup, slug } from "./epic-fixtures.ts";
import { GateForge, gate } from "./gate-fixtures.ts";

// MQ24, MQ25, §D9: generate and fixtures run side by side under `build`,
// and ship waits on both, into main's squash queue.
const lanes = {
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
      "  - [ ] `generate` Generate unions",
      "    - The generator emits a union.",
      "  - [ ] `fixtures` Write fixtures",
      "    - Fixtures compile.",
      "- [ ] `ship` Ship the mapping",
      "  - The mapping ships.",
    ].join("\n"),
  },
};
const train = "avoozl-train/mapping/build/1",
  trainUrl = `https://github.com/${slug}/pull/31`;
const url = (n: number) => `https://github.com/${slug}/pull/${n}`;
const lane = (id: string, number: number, over: Partial<PullFact> = {}) =>
  pull(id, { number, url: url(number), autoMerge: true, ...over });

/**
 * Two green lane PRs, generate's #21 and fixtures' #22, with `queueTrain`
 * from `dest`. The train push and PR are faked, and each call is logged.
 */
function trains(
  dest: Record<string, unknown> = {},
  rule: Record<string, unknown> = {},
) {
  const hub = new GateForge(),
    { c } = setup(lanes, hub);
  c.policy = policy({
    ...settings,
    repositories: {
      sdk: {
        ...settings.repositories.sdk,
        method: "squash",
        landing: "auto",
        queueJump: "off",
        queueTrain: 2,
        ...dest,
      },
    },
    tasks: {},
    progress: "pull",
  });
  hub.strictBase = () => false;
  hub.queues.set("main", {
    merge_method: "SQUASH",
    grouping_strategy: "ALLGREEN",
    ...rule,
  });
  runPass(c, true);
  hub.pulls.set(branch("generate"), lane("generate", 21));
  hub.pulls.set(branch("fixtures"), lane("fixtures", 22));
  const log: string[] = [];
  let conflict = false;
  hub.trainMerge = (_repo, heads, target) => {
    log.push(`push ${target} ${heads.map((h) => h.sha).join(" ")}`);
    if (conflict) return null;
    hub.branches.set(target, `train-head-${heads.length}`);
    return `train-head-${heads.length}`;
  };
  hub.openPull = (_repo, head, base, title) => {
    log.push(`open ${head} ${base} ${title}`);
    hub.pulls.set(
      head,
      pull("train", {
        number: 31,
        url: trainUrl,
        id: "PR_train",
        branch: head,
        head: hub.branches.get(head)!,
        missing: ["test"],
      }),
    );
    return { number: 31, node_id: "PR_train", html_url: trainUrl };
  };
  hub.closePull = (_repo, n, comment, open = true) => {
    log.push(`comment #${n} ${comment}`);
    if (!open) return;
    log.push(`close #${n}`);
    for (const p of hub.pulls.values()) if (p.number === n) p.open = false;
  };
  hub.deleteBranch = (_repo, b) => {
    log.push(`delete ${b}`);
    hub.branches.delete(b);
  };
  const trainPR = () => hub.pulls.get(train)!;
  const rows = (r: ReturnType<typeof runPass>) =>
    Object.fromEntries(
      r.rows
        .filter((x) => x.task !== "ship")
        .map((x) => [x.task, x.phase.kind]),
    );
  const puts = () =>
    hub.mergeAsync
      .filter((m) => m.method === "PUT")
      .map((m) => m.endpoint.split("/")[4]);
  const calls = (word: string) => log.filter((l) => l.startsWith(word));
  return {
    c,
    hub,
    log,
    trainPR,
    rows,
    puts,
    calls,
    conflict: () => void (conflict = true),
    state: () => c.ledger.read().state,
  };
}
// The train built, with its head green, after `n` passes.
function built(t: ReturnType<typeof trains>) {
  runPass(t.c, true);
  t.trainPR().missing = [];
  return t;
}
const verdict = (c: Context, n: number) => new Evaluation(gate(c)).verdict(n)!;

test("MQ24.3-MQ24.6: two green sibling lanes give one train PR and one queue add, with members `train` and the gate pending on their heads", () => {
  const t = trains();
  const r = runPass(t.c, true);
  // MQ24.5: auto-merge goes off on both before the push.
  assert.deepEqual(t.hub.autoMerges, [
    "disarm PR_generate",
    "disarm PR_fixtures",
  ]);
  assert.deepEqual(t.log, [
    `push ${train} head-generate head-fixtures`,
    `open ${train} main Land build lanes: mapping`,
  ]);
  assert.deepEqual(t.rows(r), { generate: "train", fixtures: "train" });
  // MQ24.7: no add while the train head lacks its checks.
  assert.deepEqual(t.puts(), []);
  assert.equal(r.trains?.[0].wait, "checks");
  for (const n of [21, 22]) {
    const v = verdict(t.c, n);
    assert.equal(v.state, "pending", `#${n}`);
  }
  assert.equal(verdict(t.c, 31).state, "pending");
  t.trainPR().missing = [];
  const next = runPass(t.c, true);
  assert.deepEqual(t.puts(), ["31"]);
  assert.deepEqual(t.hub.queueAdds, []);
  assert.deepEqual(t.rows(next), { generate: "train", fixtures: "train" });
  // MQ25.1: the gate passes the train head while both members ride it.
  assert.equal(verdict(t.c, 31).state, "success");
  assert.equal(verdict(t.c, 21).state, "pending");
  assert.equal(t.calls("push").length, 1);
  // MQ25.7: each member's checklist line names the train PR.
  const body = t.hub.tickets[0].body ?? "";
  for (const id of ["generate", "fixtures"])
    assert.match(body, new RegExp(`\`${id}\` .*\\(#31\\)$`, "m"));
});

test("MQ24.3: with queueTrain 3, two lanes build no train and each is added alone", () => {
  const t = trains({ queueTrain: 3 });
  const r = runPass(t.c, true);
  assert.deepEqual(t.calls("push"), []);
  assert.deepEqual(t.rows(r), { generate: "train", fixtures: "train" });
  runPass(t.c, true);
  assert.deepEqual(t.puts(), ["21", "22"]);
});

test("MQ24.4: lane heads that conflict build no train, and each is added alone", () => {
  const t = trains();
  t.conflict();
  runPass(t.c, true);
  assert.deepEqual(t.calls("open"), []);
  assert.equal(
    Object.values(t.state().trains ?? {})[0].broken?.why,
    "the lane heads conflict",
  );
  runPass(t.c, true);
  runPass(t.c, true);
  assert.deepEqual(t.puts(), ["21", "22"]);
  assert.equal(t.calls("push").length, 1);
});

test("MQ24.1: queueTrain is off, or an integer of at least 2, and never on a rebase destination", () => {
  const load = (v: unknown, method = "squash") =>
    policy({
      ...settings,
      repositories: {
        sdk: { ...settings.repositories.sdk, method, queueTrain: v },
      },
    }).repositories.sdk.queueTrain;
  assert.equal(policy({ ...settings }).repositories.sdk.queueTrain, undefined);
  assert.equal(load("off"), undefined);
  assert.equal(load(2), 2);
  for (const bad of [1, 0, 2.5, "on", true])
    assert.throws(() => load(bad), /queueTrain/, String(bad));
  assert.throws(() => load(2, "rebase"), /rebase/);
  assert.equal(load("off", "rebase"), undefined);
});

// MQ25.2: each event breaks the train with one comment and one delete, and
// no pass builds a train again from the same heads.
const breaks: [string, (t: ReturnType<typeof trains>) => void, RegExp][] = [
  [
    "new head",
    (t) => void (t.hub.pulls.get(branch("generate"))!.head = "head-2"),
    /moved to head-2/,
  ],
  [
    "stop",
    (t) => t.hub.command(21, "/avoozl stop generate", "alice"),
    /generate's row is paused/,
  ],
  [
    "round",
    (t) =>
      t.hub.command(21, "/avoozl steer generate\nKeep one decoder.", "alice"),
    /generate's row is repair/,
  ],
  [
    "member in the queue",
    (t) =>
      void (t.hub.pulls.get(branch("fixtures"))!.queue = {
        position: 1,
        state: "QUEUED",
      }),
    /pull\/22 is in the main merge queue/,
  ],
  [
    "person closes",
    (t) => void (t.trainPR().open = false),
    /pull\/31 was closed/,
  ],
  [
    "failed check",
    (t) => Object.assign(t.trainPR(), { missing: [], failed: ["test"] }),
    /required checks failed on train-head-2: test/,
  ],
];
for (const [name, apply, why] of breaks)
  test(`MQ25.2: ${name} breaks the train`, () => {
    const t = trains();
    runPass(t.c, true);
    apply(t);
    runPass(t.c, true);
    assert.equal(t.calls("comment #31").length, 1, name);
    assert.match(t.calls("comment #31")[0], why, name);
    assert.deepEqual(t.calls("delete"), [`delete ${train}`], name);
    const tr = t.state().trains!["mapping/build/1"];
    assert.match(tr.broken!.why, why, name);
    runPass(t.c, true);
    runPass(t.c, true);
    // No train again from the same heads.
    assert.equal(
      t.calls("push").filter((l) => l.includes("head-generate head-fixtures"))
        .length,
      1,
      name,
    );
    assert.equal(t.calls("comment #31").length, 1, name);
  });

test("MQ25.2: a queue removal breaks the train and dequeues nothing", () => {
  const t = built(trains());
  runPass(t.c, true);
  t.trainPR().queue = { position: 1, state: "QUEUED" };
  runPass(t.c, true);
  assert.ok(t.state().trains!["mapping/build/1"].queued);
  t.trainPR().queue = null;
  t.hub.removals.set(31, { reason: "checks failed", at: now });
  const r = runPass(t.c, true);
  assert.match(
    t.calls("comment #31")[0],
    /removed it from the main merge queue: checks failed/,
  );
  assert.deepEqual(t.calls("close"), ["close #31"]);
  assert.deepEqual(t.calls("delete"), [`delete ${train}`]);
  assert.deepEqual(t.hub.dequeues, []);
  assert.equal(r.rows.find((x) => x.task === "generate")?.phase.kind, "train");
});

test("MQ25.2: a train in the queue whose member moves is taken out first", () => {
  const t = built(trains());
  runPass(t.c, true);
  t.trainPR().queue = { position: 1, state: "QUEUED" };
  t.hub.pulls.get(branch("generate"))!.head = "head-2";
  runPass(t.c, true);
  assert.deepEqual(t.hub.dequeues, ["PR_train"]);
  assert.deepEqual(t.calls("close"), ["close #31"]);
});

// The queue merges the train head as `commit`.
function merged(t: ReturnType<typeof trains>, members = false) {
  Object.assign(t.trainPR(), {
    merged: now,
    commit: "M1",
    contained: true,
    open: false,
    queue: null,
    merger: { login: "github-merge-queue[bot]", type: "Bot" },
  });
  t.hub.pushed.set("M1", { failed: [], missing: [] });
  // GitHub deleted the train branch on its merge.
  t.hub.branches.delete(train);
  if (members)
    for (const id of ["generate", "fixtures"])
      Object.assign(t.hub.pulls.get(branch(id))!, {
        merged: now,
        commit: "train-head-2",
        contained: true,
        open: false,
        merger: { login: "github-merge-queue[bot]", type: "Bot" },
      });
}

test("MQ25.3, MQ25.4: a queue merge of the train gives each member task a receipt and closes the members", () => {
  const t = built(trains());
  runPass(t.c, true);
  for (const id of ["generate", "fixtures"])
    t.hub.branches.set(branch(id), `head-${id}`);
  merged(t);
  const r = runPass(t.c, true);
  assert.deepEqual(t.rows(r), { generate: "done", fixtures: "done" });
  const s = t.state();
  for (const [id, n] of [
    ["generate", 21],
    ["fixtures", 22],
  ] as const) {
    const f = s.tasks[id].finished!;
    assert.equal(f.url, trainUrl, id);
    assert.equal(f.commit, "M1", id);
    assert.equal(f.queued, "M1", id);
    assert.deepEqual(f.member, { url: url(n), head: `head-${id}` }, id);
  }
  assert.ok(s.trains!["mapping/build/1"].landed);
  assert.deepEqual(t.calls("comment"), [
    `comment #21 Landed through the train ${trainUrl} as M1.`,
    `comment #22 Landed through the train ${trainUrl} as M1.`,
  ]);
  assert.deepEqual(t.calls("close"), ["close #21", "close #22"]);
  // GitHub deleted the train branch, so only the member branches go.
  assert.deepEqual(t.calls("delete"), [
    `delete ${branch("generate")}`,
    `delete ${branch("fixtures")}`,
  ]);
  // The checklist ticks both lines with the train PR.
  const body = t.hub.tickets[0].body ?? "";
  assert.match(body, /^- \[x\] `generate` .*\(#31\)$/m);
  runPass(t.c, true);
  assert.equal(t.calls("close").length, 2);
});

test("MQ25.3: members a merge queue marks merged get receipts only from the train, and stay as they are", () => {
  const t = built(trains({ method: "merge" }, { merge_method: "MERGE" }));
  runPass(t.c, true);
  merged(t, true);
  const r = runPass(t.c, true);
  assert.deepEqual(t.rows(r), { generate: "done", fixtures: "done" });
  const s = t.state();
  for (const id of ["generate", "fixtures"])
    assert.equal(s.tasks[id].finished!.url, trainUrl, id);
  assert.deepEqual(t.calls("close"), []);
});

test("MQ25.5: a full queue holds the train as one entry ranked by the tasks waiting on its members", () => {
  const t = built(trains({ queueCap: 1 }));
  t.hub.outsiders.set(41, { position: 1, state: "QUEUED" });
  const r = runPass(t.c, true);
  assert.deepEqual(t.puts(), []);
  const entry = r.trains![0];
  assert.equal(entry.wait, "queue-full");
  assert.equal(entry.line?.size, 1);
  assert.equal(entry.line?.rank.waiting, 1);
  assert.equal(verdict(t.c, 31).state, "pending");
  t.hub.outsiders.clear();
  runPass(t.c, true);
  assert.deepEqual(t.puts(), ["31"]);
});

test("MQ25.6: with landing human, the pass builds the train and adds nothing", () => {
  const t = built(trains({ landing: "human" }));
  const r = runPass(t.c, true);
  assert.equal(t.calls("open").length, 1);
  assert.deepEqual(t.puts(), []);
  assert.equal(r.trains![0].wait, "human-merge");
});

test("MQ24.2: a train takes one PR per lane of one parallel group, in PR number order", () => {
  const c = (number: number, child: string, group = "build") => ({
    number,
    line: "test/sdk:main",
    spec: "mapping",
    group,
    child,
    min: 2,
  });
  assert.deepEqual(
    pickTrains([c(23, "a"), c(21, "b"), c(22, "b"), c(24, "a", "other")]).map(
      (g) => g.map((x) => x.number),
    ),
    [[21, 23]],
  );
  assert.equal(headsKey(["b", "a"]), headsKey(["a", "b"]));
});
