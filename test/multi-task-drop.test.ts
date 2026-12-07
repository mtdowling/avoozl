import assert from "node:assert/strict";
import test from "node:test";
import { runPass, type Context } from "../src/pass.ts";
import { compile, revision } from "../src/plan.ts";
import { policy } from "../src/policy.ts";
import { fromRow } from "../src/gate.ts";
import type { PullFact } from "../src/github.ts";
import {
  type Forge,
  atMinute,
  branch,
  pull,
  settings,
  setup,
  slug,
} from "./epic-fixtures.ts";
import { stackable } from "./stack-fixtures.ts";

// MT7, MT8, §D3, §D5: `p-read` leads a set of the four leaves of one list,
// each with one acceptance line, and its worker opens PR #21.
const leaf = (id: string, title = `Do ${id}`) => [
  `- [ ] \`${id}\` ${title}`,
  `  - ${id} works.`,
];
const ids = ["p-read", "p-report", "p-name", "p-out"];
const spec = (lines: string[]) => ({
  name: "mapping",
  exists: true,
  flat: true,
  files: {
    "mapping.md": ["---", "repo: sdk", "---", "# Mapping", "## Tasks"]
      .concat(lines)
      .join("\n"),
  },
});
const parser = ids.flatMap((id) => leaf(id));
const rules = (sdk: Record<string, unknown> = {}) =>
  policy({
    ...settings,
    tasks: {},
    repositories: { sdk: { ...settings.repositories.sdk, ...sdk } },
  });
const heading = (id: string) => `### \`${id}\` Do ${id}\n\n- [x] ${id} works.`;
/** A body that lists `tasks` as the worker writes it. */
const body = (tasks: string[]) =>
  ["Part of #1", ...tasks.map(heading)].join("\n\n");
const row = (r: ReturnType<typeof runPass>, task: string) =>
  r.rows.find((x) => x.task === task)!;

/** A remote worker that records each call, and the set's PR #21. */
function claimed(lines = parser, p = rules()) {
  const { c, hub } = setup(spec(lines));
  c.policy = p;
  delete c.session;
  const calls: string[] = [],
    rounds: Parameters<NonNullable<Context["worker"]>["call"]>[3][] = [],
    sent: Parameters<NonNullable<Context["worker"]>["call"]>[1][] = [];
  c.worker = {
    call(operation, a, r, round) {
      if (operation !== "lookup") calls.push(`${operation} ${a.task}`);
      if (operation === "repair") rounds.push(round), sent.push(a);
      return {
        state: "accepted",
        id: operation === "dispatch" ? `run-${a.task}` : r!,
      };
    },
  };
  runPass(c, true);
  const pr = pull("p-read", {
    number: 21,
    url: `https://github.com/${slug}/pull/21`,
    missing: ["test"],
    body: body(ids),
  });
  hub.pulls.set(branch("p-read"), pr);
  const tasks = () => c.ledger.read().state.tasks;
  return { c, hub, pr, calls, rounds, sent, tasks };
}
/** Passes until the PR's checks pass, it merges and the pass verifies it. */
function land(c: Context, pr: PullFact, minute: number) {
  pr.missing = [];
  runPass({ ...c, now: atMinute(minute) }, true);
  assert.ok(pr.merged, "merged");
  return runPass({ ...c, now: atMinute(minute + 1) }, true);
}

test("MT7.2: a body that leaves out the last two members releases both dropped with no branch or start, and the set lands the rest", () => {
  const { c, hub, pr, tasks } = claimed();
  assert.deepEqual(tasks()["p-read"].members, ["p-report", "p-name", "p-out"]);
  pr.body = body(["p-read", "p-report"]);
  const report = runPass({ ...c, now: atMinute(2) }, true);
  assert.ok(report.actions.includes("Dropped p-name, p-out from p-read's set"));
  const t = tasks();
  assert.deepEqual(t["p-read"].members, ["p-report"]);
  for (const id of ["p-name", "p-out"]) {
    const r = t[id].released!;
    assert.equal(r.reason, "dropped", id);
    assert.equal(r.branch, undefined, id);
    assert.equal(r.start, undefined, id);
    assert.equal(r.lead, "p-read", id);
    assert.equal(t[id].attempt, undefined, id);
  }
  // The dropped claims' refs go at the end of the pass.
  assert.deepEqual(hub.liveClaims, ["p-read/1", "p-report/1"]);
  // A read-only pass agrees.
  assert.equal(
    row(runPass({ ...c, now: atMinute(3) }, false), "p-name").phase.kind,
    "prerequisites",
  );
  const landed = land(c, pr, 4);
  const after = tasks();
  for (const id of ["p-read", "p-report"]) {
    assert.equal(row(landed, id).phase.kind, "done", id);
    assert.equal(after[id].finished!.commit, "landed-head-p-read", id);
    assert.equal(after[id].finished!.url, pr.url, id);
  }
  for (const id of ["p-name", "p-out"])
    assert.equal(after[id].finished, undefined, id);
});

test("MT7.2, MT9.3: a merged body that leaves out members gives receipts only to the tasks it lists", () => {
  const { c, pr, tasks } = claimed();
  // The body drops p-out only after the merge read, on a read-only pass.
  runPass({ ...c, now: atMinute(1) }, false);
  pr.body = body(["p-read", "p-report", "p-name"]);
  pr.missing = [];
  // The read-only pass leaves the set as it is.
  runPass({ ...c, now: atMinute(2) }, false);
  assert.deepEqual(tasks()["p-read"].members, ["p-report", "p-name", "p-out"]);
  land(c, pr, 3);
  const t = tasks();
  assert.ok(t["p-name"].finished);
  assert.equal(t["p-out"].finished, undefined);
  assert.equal(t["p-out"].released!.reason, "dropped");
});

for (const kept of [true, false])
  test(`MT7.2, MT7.4: after the set lands from a branch ${kept ? "kept" : "deleted"}, a dropped member claims its own branch at the base head with no receipt`, () => {
    const { c, hub, pr, tasks } = claimed();
    pr.body = body(["p-read", "p-report"]);
    runPass({ ...c, now: atMinute(2) }, true);
    pr.missing = [];
    runPass({ ...c, now: atMinute(3) }, true);
    assert.ok(pr.merged);
    if (!kept) hub.branches.delete(branch("p-read"));
    hub.branches.set("main", "landed-head-p-read");
    const next = runPass(
        { ...c, tip: "landed-head-p-read", now: atMinute(5) },
        true,
      ),
      t = tasks(),
      a = t["p-name"].attempt!.assignment;
    assert.equal(a.branch, branch("p-name"));
    assert.equal(a.start, "landed-head-p-read");
    assert.equal(a.lead, undefined);
    assert.equal(a.stack, undefined);
    assert.equal(t["p-name"].finished, undefined);
    assert.notEqual(row(next, "p-name").phase.kind, "done");
    assert.equal(hub.branches.get(branch("p-name")), "landed-head-p-read");
    // It leads a set of its own.
    assert.deepEqual(t["p-name"].members, ["p-out"]);
  });

test("MT7.4: a dropped member doesn't stack on the set's PR while it waits", () => {
  const { c, hub, pr, tasks } = claimed(parser, rules({ method: "squash" }));
  stackable(c, hub);
  Object.assign(pr, { base: "main", stack: null });
  pr.body = body(["p-read", "p-report"]);
  const report = runPass({ ...c, now: atMinute(2) }, true);
  assert.equal(tasks()["p-name"].released!.reason, "dropped");
  const next = runPass({ ...c, now: atMinute(3) }, true);
  for (const r of [report, next])
    assert.equal(row(r, "p-name").phase.kind, "prerequisites");
  assert.equal(tasks()["p-name"].attempt, undefined);
  // A task released any other way stacks on the same PR.
  const other = claimed(parser, rules({ method: "squash" }));
  stackable(other.c, other.hub);
  Object.assign(other.pr, { base: "main", stack: null });
  const snap = other.c.ledger.read(),
    edited = structuredClone(snap.state);
  edited.tasks["p-read"].members = ["p-report"];
  delete edited.tasks["p-name"].attempt;
  delete edited.tasks["p-out"].attempt;
  edited.tasks["p-name"].released = {
    task: "p-name",
    generation: 1,
    reason: "vanished",
    at: atMinute(1),
  };
  other.c.ledger.save(snap, edited);
  other.hub.dropClaim("p-name");
  other.hub.dropClaim("p-out");
  runPass({ ...other.c, now: atMinute(2) }, true);
  assert.equal(
    other.c.ledger.read().state.tasks["p-name"].attempt?.assignment.stack?.task,
    "p-report",
  );
});

test("MT7.3: a body that skips a member, leaves out the lead or names a task outside the set gives the lead conflict and no landing", () => {
  for (const [name, tasks] of [
    ["names only headings that are no task", ["notes", "todo"]],
    ["leaves out the lead and lists one member", ["p-report"]],
    ["skips a member", ["p-read", "p-name"]],
    ["leaves out the lead", ["p-report", "p-name", "p-out"]],
    ["names a task outside the set", [...ids, "p-more"]],
    ["lists them out of order", ["p-read", "p-name", "p-report", "p-out"]],
  ] as const) {
    const {
      c,
      pr,
      tasks: state,
    } = claimed([...parser, ...leaf("p-more")], rules({ tasksPerPull: 4 }));
    assert.deepEqual(state()["p-read"].members, [
      "p-report",
      "p-name",
      "p-out",
    ]);
    pr.body = body([...tasks]);
    pr.missing = [];
    for (const write of [false, true]) {
      const r = runPass({ ...c, now: atMinute(2) }, write);
      const lead = row(r, "p-read");
      assert.equal(lead.phase.kind, "conflict", name);
      assert.match(lead.phase.next, /pull\/21/, name);
      assert.match(lead.phase.next, new RegExp(`\`${tasks[0]}\``), name);
    }
    assert.equal(pr.merged, null, name);
    // Nothing was dropped.
    assert.deepEqual(state()["p-read"].members, [
      "p-report",
      "p-name",
      "p-out",
    ]);
  }
  // Only headings that name no task: nothing drops, and the claims stay.
  const unknown = claimed();
  unknown.pr.body = body(["notes"]);
  unknown.pr.missing = [];
  for (const minute of [2, 3])
    runPass({ ...unknown.c, now: atMinute(minute) }, true);
  assert.equal(unknown.pr.merged, null);
  assert.deepEqual(unknown.hub.liveClaims, [
    "p-name/1",
    "p-out/1",
    "p-read/1",
    "p-report/1",
  ]);
  for (const id of ids)
    assert.equal(unknown.tasks()[id].released, undefined, id);
  // A body with no heading lists the whole set, and it lands.
  const none = claimed();
  none.pr.body = "Part of #1\n\nNo task headings.";
  land(none.c, none.pr, 2);
  for (const id of ids) assert.ok(none.tasks()[id].finished, id);
  // A heading that names no task, beside the set's, is no task.
  const { c, pr, tasks } = claimed();
  pr.body = `${body(ids)}\n\n### \`notes\` Notes`;
  land(c, pr, 2);
  assert.ok(tasks()["p-out"].finished);
});

// MT8.1, MT8.2: the revision adds the `cache` inclusion before `at`.
const cache = {
  name: "cache",
  exists: true,
  flat: true,
  files: {
    "cache.md":
      "# Cache\n## Tasks\n- [ ] `cache-build` Build the cache\n  - It caches.\n",
  },
};
/** The plan and approvals after a revision to the spec's `lines` that adds `specs`. */
function revised(c: Context, lines: string[], specs: (typeof cache)[] = []) {
  const after = spec(lines),
    next: Context = {
      ...c,
      plan: compile("mapping", [after, ...specs]),
      approvals: {
        mapping: {
          ...c.approvals.mapping!,
          sha: "revised",
          revision: revision(after),
          at: atMinute(5),
        },
        ...Object.fromEntries(
          specs.map((s) => [
            s.name,
            { ...c.approvals.mapping!, revision: revision(s) },
          ]),
        ),
      },
    };
  assert.deepEqual(next.plan.diagnostics, []);
  return next;
}
const include = (c: Context, at: string) => {
  const i = parser.indexOf(`- [ ] \`${at}\` Do ${at}`);
  return revised(
    c,
    [
      ...parser.slice(0, i),
      "- [ ] `cache` Include the [cache design](cache.md)",
      ...parser.slice(i),
    ],
    [cache],
  );
};
/** A worker whose runs have ended, recording each call and dispatch. */
function ended(calls: string[]) {
  const dispatched: Parameters<NonNullable<Context["worker"]>["call"]>[1][] =
    [];
  const worker: Context["worker"] = {
    call(operation, a, r) {
      calls.push(`${operation} ${a.task}`);
      if (operation === "dispatch") dispatched.push(a);
      return operation === "lookup"
        ? { state: "not-started", id: r! }
        : { state: "accepted", id: `run2-${a.task}` };
    },
  };
  return { worker, dispatched };
}

test("MT8.1: an inclusion before a member gives one members round naming it and the members after it, with no review round, and the gate pending", () => {
  const {
    c: before,
    hub,
    pr,
    calls,
    rounds,
    sent,
    tasks,
  } = claimed(parser, rules({ prompts: { "repair.steer": "hooks/steer.md" } }));
  hub.files.set("hooks/steer.md", "Follow the steering.");
  // Auto-merge is on for the head before the revision.
  pr.autoMerge = true;
  const snap = before.ledger.read(),
    armed = structuredClone(snap.state);
  armed.tasks["p-read"].attempt!.armed = {
    head: pr.head,
    id: pr.id!,
    at: atMinute(1),
    number: pr.number,
    url: pr.url,
  };
  before.ledger.save(snap, armed);
  const c = include(before, "p-name");
  assert.deepEqual(c.plan.tasks.find((t) => t.id === "p-name")!.requires, [
    "cache-build",
  ]);
  for (const minute of [6, 7]) {
    const report = runPass({ ...c, now: atMinute(minute) }, true),
      lead = row(report, "p-read");
    assert.equal(lead.phase.kind, "prerequisites");
    assert.match(lead.phase.next, /Drop p-name, p-out from p-read's set/);
    assert.match(lead.phase.next, /cache-build/);
    // The gate posts pending on the head.
    assert.equal(fromRow(lead)[0], "pending");
    for (const id of ["p-name", "p-out"])
      assert.equal(row(report, id).phase.kind, "prerequisites", id);
    // p-report stays in the set and follows the lead's row.
    assert.match(row(report, "p-report").phase.next, /^In p-read's set\./);
  }
  // One round, to the lead, with one members source.
  assert.deepEqual(
    calls.filter((x) => x.startsWith("repair")),
    ["repair p-read"],
  );
  const [round] = rounds;
  assert.deepEqual(
    round!.sources!.map((s) => [s.kind, s.name, s.tasks]),
    [["members", "p-name", ["p-name", "p-out"]]],
  );
  assert.equal(sent[0].prompt, "Follow the steering.");
  // No review round counts, and auto-merge is off.
  const lead = tasks()["p-read"];
  assert.deepEqual(hub.autoMerges, [`disarm ${pr.id}`]);
  assert.equal(pr.autoMerge, false);
  assert.equal(lead.attempt!.armed, undefined);
  assert.equal(lead.held, undefined);
  assert.equal(tasks()["p-name"].held, undefined);
  // A green head doesn't land until the drop.
  pr.missing = [];
  runPass({ ...c, now: atMinute(8) }, true);
  assert.equal(pr.merged, null);
  // The worker drops them, and the rest lands.
  pr.head = "head-dropped";
  pr.body = body(["p-read", "p-report"]);
  runPass({ ...c, now: atMinute(9) }, true);
  assert.equal(tasks()["p-name"].released!.reason, "dropped");
  assert.equal(tasks()["p-name"].held, undefined);
  land(c, pr, 10);
  assert.ok(tasks()["p-report"].finished);
  assert.equal(tasks()["p-name"].finished, undefined);
});

test("MT8.1: a merge before the drop gives the dropped members conflict while the tasks above them land", () => {
  const { c: before, hub, pr, tasks } = claimed();
  const c = include(before, "p-name");
  runPass({ ...c, now: atMinute(6) }, true);
  // A person merges the green PR after the revision's approval.
  pr.missing = [];
  hub.merge(c.policy.repositories.sdk, pr);
  pr.merged = atMinute(7);
  const report = runPass({ ...c, now: atMinute(8) }, true);
  for (const id of ["p-read", "p-report"]) {
    assert.equal(
      row(report, id).phase.kind,
      "done",
      row(report, id).phase.next,
    );
    assert.ok(tasks()[id].finished, id);
  }
  for (const id of ["p-name", "p-out"]) {
    assert.equal(row(report, id).phase.kind, "conflict", id);
    assert.equal(tasks()[id].finished, undefined, id);
  }
});

test("MT8.2: an inclusion before the lead holds the whole set, and the claims after the hold keep the members", () => {
  const { c: before, hub, pr, calls, tasks } = claimed();
  const c = include(before, "p-read");
  const held = runPass({ ...c, now: atMinute(6) }, true);
  for (const id of ids)
    assert.equal(row(held, id).phase.kind, "prerequisites", id);
  assert.ok(tasks()["p-read"].held);
  assert.ok(calls.includes("stop p-read"));
  assert.ok(!calls.some((x) => x.startsWith("repair")));
  // cache-build lands, and the run has stopped.
  const snap = c.ledger.read(),
    next = structuredClone(snap.state);
  next.tasks["cache-build"] = {
    finished: {
      task: "cache-build",
      repository: slug,
      head: "h",
      commit: "base",
      url: `https://github.com/${slug}/pull/9`,
      at: atMinute(6),
    },
  };
  c.ledger.save(snap, next);
  c.worker = ended(calls).worker;
  runPass({ ...c, now: atMinute(7) }, true);
  const t = tasks();
  assert.deepEqual(t["p-read"].members, ["p-report", "p-name", "p-out"]);
  assert.equal(t["p-read"].attempt!.assignment.generation, 2);
  for (const id of ["p-report", "p-name", "p-out"]) {
    assert.equal(t[id].released!.reason, "held", id);
    assert.equal(t[id].attempt!.assignment.leadGeneration, 2, id);
    assert.equal(t[id].attempt!.assignment.branch, branch("p-read"), id);
  }
  assert.deepEqual(
    hub.liveClaims.filter((x) => x.startsWith("p-")),
    ["p-name/2", "p-out/2", "p-read/2", "p-report/2"],
  );
  assert.equal(pr.merged, null);
});

test("MT7.5: a member whose ref vanished is claimed again for the set, and the set lands", () => {
  const { c, hub, pr, tasks } = claimed();
  hub.dropClaim("p-name");
  const report = runPass({ ...c, now: atMinute(2) }, true);
  assert.ok(report.actions.includes("Claimed p-name again for p-read's set"));
  const t = tasks();
  assert.equal(t["p-name"].released!.reason, "vanished");
  assert.equal(t["p-name"].attempt!.assignment.generation, 2);
  assert.equal(t["p-name"].attempt!.assignment.lead, "p-read");
  assert.equal(hub.liveClaim("p-name")!.lead, "p-read");
  assert.deepEqual(t["p-read"].members, ["p-report", "p-name", "p-out"]);
  assert.notEqual(row(report, "p-name").phase.kind, "paused");
  land(c, pr, 3);
  for (const id of ids) assert.ok(tasks()[id].finished, id);
});

test("MT7.5: a member another attempt holds gets one members round for it and the later members, with no review round", () => {
  const { c, hub, rounds, tasks } = claimed();
  hub.dropClaim("p-name");
  hub.claimElsewhere("p-name", 2, { lead: "z", leadGeneration: 1 });
  for (const minute of [2, 3]) {
    const report = runPass({ ...c, now: atMinute(minute) }, true);
    assert.equal(row(report, "p-read").phase.kind, "repair");
    assert.match(row(report, "p-read").phase.next, /p-name lost its claim/);
  }
  assert.equal(rounds.length, 1);
  assert.deepEqual(rounds[0]!.sources![0].tasks, ["p-name", "p-out"]);
  assert.equal(hub.liveClaim("p-name")!.attempt, "other-2");
  assert.equal(tasks()["p-name"].attempt, undefined);
});

test("MT8.3: a revised member's text revises the whole set, and the new claims keep the members", () => {
  const { c: before, calls, tasks, hub, pr } = claimed();
  // The set pushed work.
  hub.ahead.add(pr.head);
  const c = revised(
    before,
    parser.map((l) => l.replace("p-name works.", "p-name works twice.")),
  );
  // The lead's run is told to stop; the members follow its row.
  const told = runPass({ ...c, now: atMinute(6) }, true);
  assert.ok(calls.includes("stop p-read"));
  assert.equal(row(told, "p-name").phase.kind, "claim");
  assert.equal(tasks()["p-name"].attempt!.assignment.generation, 1);
  const { worker, dispatched } = ended(calls);
  c.worker = worker;
  runPass({ ...c, now: atMinute(7) }, true);
  const t = tasks();
  assert.deepEqual(t["p-read"].members, ["p-report", "p-name", "p-out"]);
  for (const id of ["p-report", "p-name", "p-out"]) {
    assert.equal(t[id].released!.reason, "revised", id);
    assert.equal(t[id].attempt!.assignment.leadGeneration, 2, id);
  }
  assert.equal(t["p-read"].released!.reason, "revised");
  assert.deepEqual(
    dispatched
      .find((a) => a.task === "p-read")!
      .members!.map((m) => [m.task, m.acceptance]),
    [
      ["p-report", ["p-report works."]],
      ["p-name", ["p-name works twice."]],
      ["p-out", ["p-out works."]],
    ],
  );
  assert.ok(!calls.includes("dispatch p-name"));
  assert.deepEqual(hub.liveClaims, [
    "p-name/2",
    "p-out/2",
    "p-read/2",
    "p-report/2",
  ]);
});

test("MT8.4: a removed member with a commit gets one members round, is then released removed, and the rest keep the PR", () => {
  const { c: before, hub, pr, rounds, tasks } = claimed();
  hub.compares.set(`base...${pr.head}`, {
    commits: [
      { commit: { message: "Read the token table (p-read)" } },
      { commit: { message: "Report unknown tokens: p-report" } },
      { commit: { message: "Name the file, p-name" } },
    ],
  });
  const c = revised(
    before,
    parser.filter((l) => !l.includes("p-name")),
  );
  c.policy = rules({ reviewRounds: 1 });
  const api = hub.api.bind(hub),
    compares: string[] = [];
  hub.api = ((endpoint: string, method?: string, input?: unknown) => {
    if (endpoint.includes("/compare/")) compares.push(endpoint);
    return api(endpoint, method, input);
  }) as Forge["api"];
  for (const minute of [6, 7]) {
    const report = runPass({ ...c, now: atMinute(minute) }, true);
    assert.equal(row(report, "p-read").phase.kind, "repair");
    assert.match(row(report, "p-read").phase.next, /A revision removed p-name/);
    // RC4's wait doesn't apply while the set holds it.
    assert.ok(!report.waits.some((w) => w.task === "p-name"));
  }
  // The commits are read until the round goes.
  assert.equal(compares.length, 1);
  assert.equal(rounds.length, 1);
  assert.deepEqual(rounds[0]!.sources![0].tasks, ["p-name", "p-out"]);
  // The worker reverts them and drops their headings.
  pr.head = "head-reverted";
  pr.body = body(["p-read", "p-report"]);
  const dropped = runPass({ ...c, now: atMinute(8) }, true),
    t = tasks();
  assert.equal(t["p-name"], undefined);
  assert.equal(hub.liveClaim("p-name"), undefined);
  assert.ok(
    dropped.actions.includes("Released p-name, which a revision removed"),
  );
  assert.equal(t["p-out"].released!.reason, "dropped");
  assert.deepEqual(t["p-read"].members, ["p-report"]);
  assert.equal(t["p-read"].attempt!.assignment.branch, branch("p-read"));
  // The members round used none of the one review round.
  Object.assign(pr, {
    changes: true,
    sources: [
      { kind: "review", name: "bob", head: pr.head, url: `${pr.url}#r1` },
    ],
  });
  const reviewed = runPass({ ...c, now: atMinute(9) }, true);
  assert.equal(row(reviewed, "p-read").phase.kind, "repair");
  assert.equal(rounds.length, 2);
  Object.assign(pr, { changes: false, sources: [] });
  land(c, pr, 10);
  assert.ok(tasks()["p-report"].finished);
});

test("MT8.4: a merge before a removed member's drop lands the tasks above it, and the members after it get conflict", () => {
  const { c: before, hub, pr, tasks } = claimed();
  hub.compares.set(`base...${pr.head}`, {
    commits: [{ commit: { message: "Name the file, p-name" } }],
  });
  const c = revised(
    before,
    parser.filter((l) => !l.includes("p-name")),
  );
  runPass({ ...c, now: atMinute(6) }, true);
  pr.missing = [];
  hub.merge(c.policy.repositories.sdk, pr);
  const report = runPass({ ...c, now: atMinute(7) }, true);
  for (const id of ["p-read", "p-report"]) assert.ok(tasks()[id].finished, id);
  assert.equal(row(report, "p-out").phase.kind, "conflict");
  assert.match(row(report, "p-out").phase.next, /dropped p-out/);
  assert.equal(tasks()["p-out"].finished, undefined);
});

test("MT8.3: a revised member's text before the set pushed work releases the set revised and claims it again", () => {
  const { c: before, tasks, calls } = claimed();
  const c = revised(
    before,
    parser.map((l) => l.replace("p-out works.", "p-out works twice.")),
  );
  runPass({ ...c, now: atMinute(6) }, true);
  const t = tasks();
  assert.deepEqual(t["p-read"].members, ["p-report", "p-name", "p-out"]);
  for (const id of ids) {
    assert.equal(t[id].released!.reason, "revised", id);
    assert.equal(t[id].attempt!.assignment.generation, 2, id);
  }
  assert.ok(!calls.includes("dispatch p-out"));
});

test("MT7.5: a lost member with a prerequisite outside the set, or another destination, isn't claimed again", () => {
  for (const [name, edit] of [
    ["prerequisite", (c: Context) => include(c, "p-name")],
    [
      "destination",
      (c: Context) => ({
        ...c,
        policy: policy({
          ...settings,
          tasks: { "p-name": { reviews: 1 } },
        }),
      }),
    ],
  ] as const) {
    const { c: before, hub, rounds, tasks } = claimed();
    const c = edit(before);
    hub.dropClaim("p-name");
    const report = runPass({ ...c, now: atMinute(6) }, true);
    assert.equal(hub.liveClaim("p-name"), undefined, name);
    assert.match(
      row(report, "p-read").phase.next,
      /p-name lost its claim/,
      name,
    );
    assert.deepEqual(rounds[0]!.sources![0].tasks, ["p-name", "p-out"], name);
    assert.equal(tasks()["p-name"].attempt, undefined, name);
  }
});

test("MT7.5: a lost member another attempt claims first gets a members round", () => {
  const { c, hub, rounds, tasks } = claimed();
  hub.dropClaim("p-name");
  hub.beforeClaimRef = (ref) => {
    if (ref.endsWith("/p-name/2")) hub.claimElsewhere("p-name", 2);
  };
  runPass({ ...c, now: atMinute(2) }, true);
  assert.equal(hub.liveClaim("p-name")!.attempt, "other-2");
  assert.equal(tasks()["p-name"].attempt, undefined);
  assert.deepEqual(rounds[0]!.sources![0].tasks, ["p-name", "p-out"]);
});

test("MT8.1: a stopped set gets no members round, a refused one shows, and a read-only pass names the next step", () => {
  const stopped = claimed();
  const c = include(stopped.c, "p-name");
  const ro = row(runPass({ ...c, now: atMinute(6) }, false), "p-read");
  assert.equal(ro.phase.kind, "prerequisites");
  assert.match(ro.phase.next, /on a writing pass/);
  stopped.hub.command(1, "/avoozl stop p-read", "alice");
  const report = runPass({ ...c, now: atMinute(7) }, true);
  assert.equal(row(report, "p-read").phase.kind, "paused");
  assert.equal(stopped.rounds.length, 0);
  // A worker that refuses the round.
  const refused = claimed();
  refused.c.worker = {
    call: (operation, _a, r) =>
      operation === "repair"
        ? { state: "failed", id: r!, detail: "No such run." }
        : { state: "accepted", id: r ?? "run" },
  };
  const next = row(
    runPass({ ...include(refused.c, "p-name"), now: atMinute(6) }, true),
    "p-read",
  );
  assert.equal(next.phase.kind, "repair-failed");
  assert.equal(next.phase.next, "No such run.");
});

test("MT8.1: a laptop session gets the members round on the lead's assignment", () => {
  const { c, hub } = setup(spec(parser));
  c.policy = rules();
  runPass(c, true);
  hub.pulls.set(
    branch("p-read"),
    pull("p-read", {
      number: 21,
      url: `https://github.com/${slug}/pull/21`,
      missing: ["test"],
    }),
  );
  const report = runPass({ ...include(c, "p-name"), now: atMinute(6) }, true),
    [a] = report.assignments;
  assert.equal(a.task, "p-read");
  assert.equal(row(report, "p-read").phase.owner, "driver (one)");
  assert.equal(row(report, "p-read").phase.kind, "prerequisites");
});

test("MT8.4: a removed member with no commit is released removed at once, and the members after it stay", () => {
  const { c: before, hub, pr, rounds, tasks } = claimed();
  const c = revised(
    before,
    parser.filter((l) => !l.includes("p-name")),
  );
  const report = runPass({ ...c, now: atMinute(6) }, true);
  assert.ok(
    report.actions.includes("Released p-name, which a revision removed"),
  );
  assert.equal(rounds.length, 0);
  assert.equal(tasks()["p-name"], undefined);
  assert.deepEqual(tasks()["p-read"].members, ["p-report", "p-out"]);
  assert.equal(hub.liveClaim("p-name"), undefined);
  pr.body = body(["p-read", "p-report", "p-out"]);
  land(c, pr, 7);
  assert.ok(tasks()["p-out"].finished);
});

test("MT8.5: a command naming a member stops or steers the whole set", () => {
  const { c, hub, rounds, calls } = claimed();
  hub.command(1, "/avoozl stop p-name", "alice");
  const stopped = runPass({ ...c, now: atMinute(2) }, true);
  for (const id of ids) assert.equal(row(stopped, id).phase.kind, "paused", id);
  assert.ok(calls.includes("stop p-read"));
  hub.command(1, "/avoozl resume p-out", "alice");
  const resumed = runPass({ ...c, now: atMinute(3) }, true);
  assert.notEqual(row(resumed, "p-read").phase.kind, "paused");
  hub.command(1, "/avoozl steer p-report\nRename the field.", "alice");
  runPass({ ...c, now: atMinute(4) }, true);
  const steer = rounds.at(-1)!.sources!.find((s) => s.kind === "comment");
  assert.ok(steer);
  assert.equal(calls.at(-1), "repair p-read");
});

// MT6.5 with MT8.5: the lead's PR #21 fails the adversarial lens, whose
// one review round the set already used.
const lensCheck = "avoozl/lens/adversarial";
function capped() {
  const set = claimed(
    parser,
    policy({
      ...settings,
      tasks: {},
      lenses: { adversarial: "review/adversarial.md" },
      repositories: {
        sdk: {
          ...settings.repositories.sdk,
          lenses: ["adversarial"],
          reviewRounds: 1,
        },
      },
    }),
  );
  set.hub.files.set("review/adversarial.md", "Try to break it.\n");
  const fail = (head: string, minute: number) => {
    Object.assign(set.pr, {
      head,
      missing: [],
      failed: [lensCheck],
      sources: [
        {
          kind: "check",
          name: lensCheck,
          head,
          url: `${set.pr.url}#pullrequestreview-${head}`,
        },
      ],
    });
    return runPass({ ...set.c, now: atMinute(minute) }, true);
  };
  fail("h1", 2);
  assert.equal(row(fail("h2", 3), "p-read").phase.kind, "review-cap");
  return { ...set, fail };
}

test("MT6.5, MT8.5: at the cap, a steer naming a member keeps its ID on the lead and drops it and the later members", () => {
  const { c, hub, pr, rounds, tasks, fail } = capped();
  hub.command(1, "/avoozl steer p-out\nDrop p-out too.", "bob");
  hub.command(1, "/avoozl steer p-name\nDrop p-name.", "alice");
  // The steers wait on the lead, each with the member it named.
  runPass({ ...c, now: atMinute(4) }, false);
  const r = fail("h2", 5);
  assert.equal(row(r, "p-read").phase.kind, "repair");
  const round = rounds.at(-1)!;
  assert.deepEqual(
    round.sources!.map((s) => [s.kind, s.name, s.tasks]),
    [
      ["check", lensCheck, undefined],
      ["members", "alice", ["p-name", "p-out"]],
    ],
  );
  // Both member steers are spent.
  assert.equal(tasks()["p-read"].steers, undefined);
  for (const id of ids) assert.equal(tasks()[id].steers, undefined, id);
  // The worker drops them, and the pass releases them `dropped`.
  pr.body = body(["p-read", "p-report"]);
  Object.assign(pr, { head: "h3", failed: [], sources: [] });
  runPass({ ...c, now: atMinute(6) }, true);
  for (const id of ["p-name", "p-out"])
    assert.equal(tasks()[id].released!.reason, "dropped", id);
  assert.deepEqual(tasks()["p-read"].members, ["p-report"]);
});

test("MT8.5, CS5.2: steers naming two members go in one round on the lead, and both are spent", () => {
  const { c, hub, rounds, tasks } = claimed();
  hub.command(1, "/avoozl steer p-report\nRename it.", "alice");
  hub.command(1, "/avoozl steer p-out\nShorten it.", "bob");
  runPass({ ...c, now: atMinute(2) }, true);
  assert.deepEqual(
    rounds.at(-1)!.sources!.map((s) => [s.kind, s.name]),
    [
      ["comment", "alice"],
      ["comment", "bob"],
    ],
  );
  assert.equal(tasks()["p-read"].steers, undefined);
  // A later pass sends nothing more.
  runPass({ ...c, now: atMinute(3) }, true);
  assert.equal(rounds.length, 1);
});

test("MT6.5, MT8.5: at the cap, a steer of the lead's own with a member steer sends one more round that drops nothing", () => {
  const { c, hub, rounds, tasks, fail } = capped();
  hub.command(1, "/avoozl steer p-read\nOne more try.", "alice");
  hub.command(1, "/avoozl steer p-name\nDrop p-name.", "bob");
  runPass({ ...c, now: atMinute(4) }, false);
  fail("h2", 5);
  assert.deepEqual(
    rounds.at(-1)!.sources!.map((s) => [s.kind, s.name]),
    [
      ["check", lensCheck],
      ["comment", "alice"],
      ["comment", "bob"],
    ],
  );
  assert.equal(tasks()["p-read"].steers, undefined);
});
