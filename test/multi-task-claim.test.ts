import assert from "node:assert/strict";
import test from "node:test";
import { runPass, type Context } from "../src/pass.ts";
import { GitHubHttpError } from "../src/github.ts";
import { RateLimited } from "../src/poll-cache.ts";
import { compile, revision } from "../src/plan.ts";
import { policy, target } from "../src/policy.ts";
import { taskText } from "../src/claims.ts";
import { listedTasks, tasksPerPull } from "../src/task-sets.ts";
import type { Journal } from "../src/state.ts";
import {
  type Forge,
  atMinute,
  branch,
  pull,
  settings,
  setup,
  slug,
} from "./epic-fixtures.ts";

// MT1-MT5, §D1, §D2: the leaves of one list, each with one acceptance line.
const leaf = (id: string, title = `Do ${id}`) => [
  `- [ ] \`${id}\` ${title}`,
  `  - ${id} works.`,
];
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
const parser = ["p-read", "p-report", "p-name", "p-out", "p-more"].flatMap(
  (id) => leaf(id),
);
/** A policy whose sdk destination takes `sdk` and whose tasks take `tasks`. */
const rules = (sdk: Record<string, unknown> = {}, tasks = {}, over = {}) =>
  policy({
    ...settings,
    tasks,
    repositories: { sdk: { ...settings.repositories.sdk, ...sdk } },
    ...over,
  });
function claimed(lines: string[], p = rules(), worker?: Context["worker"]) {
  const { c, hub } = setup(spec(lines));
  c.policy = p;
  if (worker) {
    delete c.session;
    c.worker = worker;
  }
  const report = runPass(c, true);
  const state = () => c.ledger.read().state.tasks;
  return { c, hub, report, state };
}
const row = (r: ReturnType<typeof runPass>, task: string) =>
  r.rows.find((x) => x.task === task)!;
/** A worker that records each call by operation and task. */
function recorder() {
  const calls: string[] = [],
    sent: Parameters<NonNullable<Context["worker"]>["call"]>[1][] = [];
  const worker: Context["worker"] = {
    call(operation, a, r) {
      if (operation !== "lookup") calls.push(`${operation} ${a.task}`);
      if (operation === "dispatch") sent.push(a);
      return {
        state: "accepted",
        id: operation === "dispatch" ? `run-${a.task}-${calls.length}` : r!,
      };
    },
  };
  return { calls, sent, worker };
}

test("MT1.1, MT3.1, MT4.1: a lead with three eligible siblings and tasksPerPull 4 claims four tasks in list order", () => {
  const { calls, sent, worker } = recorder();
  const { hub, report, state } = claimed(
    parser,
    rules({ tasksPerPull: 4 }),
    worker,
  );
  assert.deepEqual(hub.liveClaims, [
    "p-name/1",
    "p-out/1",
    "p-read/1",
    "p-report/1",
  ]);
  // The refs were created in list order.
  assert.deepEqual(
    hub.refCalls.filter((x) => x.startsWith("create")),
    ["p-read", "p-report", "p-name", "p-out"].map(
      (id) => `create refs/avoozl/claims/mapping/${id}/1`,
    ),
  );
  const lead = hub.liveClaim("p-read")!,
    tasks = state();
  for (const id of ["p-report", "p-name", "p-out"]) {
    const r = hub.liveClaim(id)!;
    assert.equal(r.branch, branch("p-read"), id);
    assert.equal(r.start, lead.start, id);
    assert.equal(r.lead, "p-read", id);
    assert.equal(r.leadGeneration, 1, id);
    assert.equal(r.attempt, lead.attempt, id);
    assert.equal(
      r.text,
      taskText({ title: `Do ${id}`, acceptance: [`${id} works.`] }),
      id,
    );
    // MT3.7: a passive attempt on the lead's branch, start and attempt ID.
    const a = tasks[id].attempt!;
    assert.equal(a.assignment.lead, "p-read");
    assert.equal(a.assignment.branch, branch("p-read"));
    assert.equal(a.assignment.attempt, lead.attempt);
    assert.equal(
      a.claimSha,
      hub.claimRefs.get(`refs/avoozl/claims/mapping/${id}/1`),
    );
    assert.equal(a.run, undefined);
  }
  assert.equal(lead.lead, undefined);
  // MT3.4: the lead's state lists its members in list order.
  assert.deepEqual(tasks["p-read"].members, ["p-report", "p-name", "p-out"]);
  // MT4.1, MT4.2: one dispatch, to the lead, listing the three.
  assert.deepEqual(calls, ["dispatch p-read"]);
  assert.deepEqual(
    sent[0].members,
    [
      ["p-report", 1],
      ["p-name", 1],
      ["p-out", 1],
    ].map(([task, generation]) => ({
      task,
      title: `Do ${task}`,
      acceptance: [`${task} works.`],
      generation,
    })),
  );
  // MT4.1: titles and acceptance stay out of the state comment.
  assert.ok(!hub.stateComments().some((x) => x.body.includes("Do p-name")));
  // p-more waits on the set and isn't claimed.
  assert.equal(row(report, "p-more").phase.kind, "prerequisites");
  assert.equal(hub.liveClaim("p-more"), undefined);
});

/** The members the lead `id` took on the first pass. */
const membersOf = (lines: string[], p = rules(), id = "a") =>
  claimed(lines, p).state()[id]?.members ?? [];

test("MT1.2, MT1.3: a group, a phase end, a manual task and an authoring task each end the set before them", () => {
  const ab = [...leaf("a"), ...leaf("b")];
  assert.deepEqual(membersOf([...ab, ...leaf("c")]), ["b", "c"]);
  // A group.
  assert.deepEqual(
    membersOf([
      ...ab,
      "- [ ] `g` Group",
      ...leaf("c").map((l) => `  ${l}`),
      ...leaf("d"),
    ]),
    ["b"],
  );
  // A phase's end.
  assert.deepEqual(membersOf([...ab, "### Phase 2", ...leaf("c")]), ["b"]);
  // A manual task.
  assert.deepEqual(
    membersOf([...ab, ...leaf("c", "Sign it (**MANUAL**)"), ...leaf("d")]),
    ["b"],
  );
  // An authoring task.
  const { c } = setup(
    spec([...ab, ...leaf("c", "Write the [cache](cache.md)")]),
  );
  assert.ok(c.plan.tasks.find((t) => t.id === "c")!.authors);
  assert.deepEqual(
    membersOf([...ab, ...leaf("c", "Write the [cache](cache.md)")]),
    ["b"],
  );
});

test("MT1.2, MT2.2: a different destination or hooks, a claimed task and tasksPerPull 1 each end the set before it", () => {
  const abcd = ["a", "b", "c", "d"].flatMap((id) => leaf(id));
  assert.deepEqual(membersOf(abcd), ["b", "c", "d"]);
  assert.deepEqual(membersOf(abcd, rules({}, { c: { reviews: 1 } })), ["b"]);
  assert.deepEqual(
    membersOf(abcd, rules({}, { c: { prompts: { start: "hooks/c.md" } } })),
    ["b"],
  );
  assert.deepEqual(membersOf(abcd, rules({}, { c: { tasksPerPull: 1 } })), [
    "b",
  ]);
  // A claimed task: another session holds c.
  const { c, hub } = setup(spec(abcd));
  c.policy = rules();
  hub.claimElsewhere("c", 1);
  runPass(c, true);
  assert.deepEqual(c.ledger.read().state.tasks.a.members, ["b"]);
  assert.equal(hub.liveClaim("c")!.attempt, "other-1");
  // A task --only leaves out ends it too.
  const only = setup(spec(abcd));
  only.c.policy = rules();
  runPass({ ...only.c, only: ["a", "b"] }, true);
  assert.deepEqual(only.c.ledger.read().state.tasks.a.members, ["b"]);
  // A lead with tasksPerPull 1 leads a set of only itself.
  assert.deepEqual(membersOf(abcd, rules({}, { a: { tasksPerPull: 1 } })), []);
});

test("MT1.2: a stopped member ends the set before it", () => {
  const abcd = ["a", "b", "c", "d"].flatMap((id) => leaf(id));
  // A first pass with a blocked lead opens the spec issue and claims nothing.
  const { c, hub } = setup(spec(abcd));
  c.policy = rules();
  runPass({ ...c, only: ["d"] }, true);
  assert.equal(hub.liveClaim("a"), undefined);
  hub.command(1, "/avoozl stop c", "alice");
  runPass(c, true);
  assert.deepEqual(c.ledger.read().state.tasks.a.members, ["b"]);
});

test("MT1.3: a lead's own tasksPerPull override caps its set and still takes members", () => {
  const abcd = ["a", "b", "c", "d"].flatMap((id) => leaf(id));
  assert.deepEqual(membersOf(abcd, rules({}, { a: { tasksPerPull: 3 } })), [
    "b",
    "c",
  ]);
  assert.deepEqual(
    membersOf(abcd, rules({ tasksPerPull: 2 }, { a: { tasksPerPull: 4 } })),
    ["b", "c", "d"],
  );
});

test("MT1.3: a parallel group's lanes each form their own set, and its leaves don't join each other", () => {
  const lanes = [
    "- [ ] `g` Build (**PARALLEL**)",
    "  - [ ] `l1` Lane one",
    ...["x1", "x2"].flatMap((id) => leaf(id).map((l) => `    ${l}`)),
    "  - [ ] `l2` Lane two",
    ...["y1", "y2"].flatMap((id) => leaf(id).map((l) => `    ${l}`)),
  ];
  const { state } = claimed(lanes);
  assert.deepEqual(state().x1.members, ["x2"]);
  assert.deepEqual(state().y1.members, ["y2"]);
  const side = claimed([
    "- [ ] `g` Build (**PARALLEL**)",
    ...["z1", "z2"].flatMap((id) => leaf(id).map((l) => `  ${l}`)),
  ]);
  assert.equal(side.state().z1.members, undefined);
  assert.equal(side.state().z2.members, undefined);
  assert.ok(side.state().z2.attempt);
});

test("MT3.2: a member whose ref create finds another attempt ends the set there, and the members before it stay", () => {
  const { c, hub } = setup(spec(parser));
  c.policy = rules();
  hub.beforeClaimRef = (ref) => {
    if (ref.endsWith("/p-name/1")) hub.claimElsewhere("p-name", 1);
  };
  runPass(c, true);
  const tasks = c.ledger.read().state.tasks;
  assert.deepEqual(tasks["p-read"].members, ["p-report"]);
  assert.equal(tasks["p-name"]?.attempt, undefined);
  assert.equal(hub.liveClaim("p-name")!.attempt, "other-1");
  assert.equal(hub.liveClaim("p-report")!.lead, "p-read");
  // Nothing after the taken member was tried.
  assert.ok(!hub.refCalls.some((x) => x.includes("/p-out/")));
});

/**
 * MT3.2: four serial leaves, where `fail` answers each create of c/1 with an
 * error once. The set claims a and b, then c's create fails.
 */
function failing(fail: (hub: Forge) => void) {
  const { c, hub } = setup(
    spec(["a", "b", "c", "d"].flatMap((id) => leaf(id))),
  );
  c.policy = rules();
  let once = false;
  hub.beforeClaimRef = (ref) => {
    if (ref.endsWith("/c/1") && !once) (once = true), fail(hub);
  };
  return { c, hub, tasks: () => c.ledger.read().state.tasks };
}
const http = (status: number) =>
  new GitHubHttpError(status, `Refused (HTTP ${status})`);
// ClaimRefs.claim retries a create with no answer twice.
const thrice = (e: () => Error) => [e(), e(), e()],
  limited = () => new RateLimited(Date.parse(atMinute(30)));

test("MT3.2: a member's create that fails with a 4xx, a 5xx or no answer ends the set there, and the members before it are recorded", () => {
  for (const [name, fail] of [
    ["502", (h: Forge) => h.refusals.push(http(502))],
    ["403", (h: Forge) => h.refusals.push(http(403))],
    ["429", (h: Forge) => h.refusals.push(http(429))],
    // A 422 or no answer with no ref is retried, and the third one fails.
    ["422", (h: Forge) => h.refusals.push(http(422), http(422), http(422))],
    [
      "timeout",
      (h: Forge) =>
        h.refusals.push(
          ...thrice(() => Error("GitHub did not answer in time.")),
        ),
    ],
  ] as const) {
    const { c, hub, tasks } = failing(fail);
    const first = runPass(c, true);
    assert.deepEqual(hub.liveClaims, ["a/1", "b/1"], name);
    assert.deepEqual(tasks().a.members, ["b"], name);
    assert.equal(tasks().a.claiming, undefined, name);
    assert.ok(
      first.actions.some((x) => x.startsWith("Ended a's set before c:")),
      name,
    );
    // The lead is dispatched with b on the same pass.
    assert.deepEqual(
      first.assignments
        .find((x) => x.task === "a")!
        .members!.map((m) => m.task),
      ["b"],
      name,
    );
    const next = runPass({ ...c, now: atMinute(2) }, true);
    assert.notEqual(row(next, "b").phase.kind, "prerequisites", name);
    assert.equal(tasks().b.held, undefined, name);
    // No later pass grows the set (MT3.5).
    assert.deepEqual(tasks().a.members, ["b"], name);
    assert.equal(tasks().c?.attempt, undefined, name);
  }
});

test("MT3.2: a member's create whose answer was lost after GitHub made the ref stays in the set, which ends after it", () => {
  const { c, hub, tasks } = failing((h) => {
    h.lostRef = http(502);
  });
  hub.beforeClaimRef = (ref) => {
    hub.lostRef = ref.endsWith("/c/1") ? http(502) : undefined;
  };
  const first = runPass(c, true);
  assert.deepEqual(hub.liveClaims, ["a/1", "b/1", "c/1"]);
  assert.deepEqual(tasks().a.members, ["b", "c"]);
  assert.ok(first.actions.some((x) => x.startsWith("Ended a's set after c:")));
  // d was never tried, and c's state holds the claim commit its ref names.
  assert.ok(!hub.refCalls.some((x) => x.includes("/d/")));
  assert.equal(
    tasks().c.attempt!.claimSha,
    hub.claimRefs.get("refs/avoozl/claims/mapping/c/1"),
  );
  const next = runPass({ ...c, now: atMinute(2) }, true);
  assert.notEqual(row(next, "c").phase.kind, "prerequisites");
  assert.deepEqual(hub.liveClaims, ["a/1", "b/1", "c/1"]);
});

test("MT3.2: a pass a rate limit stops while it claims members leaves the set for the next pass to record", () => {
  const { c, hub, tasks } = failing((h) => h.refusals.push(...thrice(limited)));
  assert.throws(() => runPass(c, true), RateLimited);
  // The lead's claim and its mark were saved, and b's claim ref is live.
  assert.deepEqual(hub.liveClaims, ["a/1", "b/1"]);
  assert.ok(tasks().a.claiming);
  assert.equal(tasks().b?.attempt, undefined);
  const next = runPass({ ...c, now: atMinute(2) }, true);
  assert.deepEqual(tasks().a.members, ["b"]);
  assert.equal(tasks().a.claiming, undefined);
  assert.ok(next.actions.includes("Recorded b in a's set"));
  assert.deepEqual(
    next.assignments.find((x) => x.task === "a")!.members!.map((m) => m.task),
    ["b"],
  );
  assert.equal(tasks().b.attempt!.assignment.lead, "a");
  assert.notEqual(row(next, "b").phase.kind, "prerequisites");
  // c was never claimed, so the set doesn't grow.
  assert.equal(tasks().c?.attempt, undefined);
  assert.deepEqual(hub.liveClaims, ["a/1", "b/1"]);
});

test("MT3.5: recovery stops at a sibling whose claim names another lead", () => {
  const { c, hub, tasks } = failing((h) => h.refusals.push(...thrice(limited)));
  assert.throws(() => runPass(c, true), RateLimited);
  // Another set's claim on b, in place of a's.
  hub.dropClaim("b");
  hub.claimElsewhere("b", 1, { lead: "z", leadGeneration: 1 });
  runPass({ ...c, now: atMinute(2) }, true);
  assert.equal(tasks().a.members, undefined);
  assert.equal(tasks().a.claiming, undefined);
});

test("MT3.2: a lost answer whose ref read also fails keeps the mark, and the next pass records the member", () => {
  const { c, hub, tasks } = failing(() => {});
  hub.beforeClaimRef = (ref) => {
    hub.lostRef = ref.endsWith("/c/1") ? http(502) : undefined;
  };
  // The confirm read of c's ref fails once.
  const api = hub.api.bind(hub);
  let fail = true;
  hub.api = ((endpoint: string, method?: string, input?: unknown) => {
    if (fail && endpoint.endsWith("/git/ref/avoozl/claims/mapping/c/1")) {
      fail = false;
      throw http(502);
    }
    return api(endpoint, method, input);
  }) as Forge["api"];
  const first = runPass(c, true);
  assert.deepEqual(hub.liveClaims, ["a/1", "b/1", "c/1"]);
  assert.deepEqual(tasks().a.members, ["b"]);
  assert.ok(tasks().a.claiming);
  assert.ok(first.actions.some((x) => x.startsWith("Ended a's set before c:")));
  const next = runPass({ ...c, now: atMinute(2) }, true);
  assert.ok(next.actions.includes("Recorded c in a's set"));
  assert.deepEqual(tasks().a.members, ["b", "c"]);
  assert.equal(tasks().a.claiming, undefined);
  assert.equal(
    tasks().c.attempt!.claimSha,
    hub.claimRefs.get("refs/avoozl/claims/mapping/c/1"),
  );
  assert.notEqual(row(next, "c").phase.kind, "prerequisites");
});

test("MT3.3: a member a lost answer's read confirms counts toward maxClaims", () => {
  const lanes = [
    "- [ ] `g` Build (**PARALLEL**)",
    "  - [ ] `l1` Lane one",
    ...["x1", "x2", "x3"].flatMap((id) => leaf(id).map((l) => `    ${l}`)),
    ...leaf("y1").map((l) => `  ${l}`),
  ];
  const { c, hub } = setup(spec(lanes));
  c.policy = rules({}, {}, { maxClaims: 2 });
  hub.beforeClaimRef = (ref) => {
    hub.lostRef = ref.endsWith("/x2/1") ? http(502) : undefined;
  };
  const report = runPass(c, true);
  assert.deepEqual(c.ledger.read().state.tasks.x1.members, ["x2"]);
  assert.deepEqual(hub.liveClaims, ["x1/1", "x2/1"]);
  assert.equal(row(report, "y1").phase.next, "Claim on the next bounded pass.");
});

test("MT3.2: a read that fails during recovery keeps the mark for the next pass", () => {
  const { c, hub, tasks } = failing((h) => h.refusals.push(...thrice(limited)));
  assert.throws(() => runPass(c, true), RateLimited);
  const b = hub.claimRefs.get("refs/avoozl/claims/mapping/b/1")!,
    commit = hub.commit.bind(hub);
  let fail = true;
  hub.commit = (repo: string, sha: string) => {
    if (fail && sha === b) {
      fail = false;
      throw http(502);
    }
    return commit(repo, sha);
  };
  runPass({ ...c, now: atMinute(2) }, true);
  assert.ok(tasks().a.claiming);
  assert.equal(tasks().a.members, undefined);
  runPass({ ...c, now: atMinute(3) }, true);
  assert.deepEqual(tasks().a.members, ["b"]);
  assert.equal(tasks().a.claiming, undefined);
});

test("MT3.5: recovery stops at a sibling whose claim names the lead at another generation", () => {
  const { c, hub, tasks } = failing((h) => h.refusals.push(...thrice(limited)));
  assert.throws(() => runPass(c, true), RateLimited);
  hub.dropClaim("b");
  hub.claimElsewhere("b", 1, { lead: "a", leadGeneration: 9 });
  runPass({ ...c, now: atMinute(2) }, true);
  assert.equal(tasks().a.members, undefined);
  assert.equal(tasks().a.claiming, undefined);
});

test("MT3.2: a lost answer whose ref another attempt made ends the set before that member", () => {
  const { c, hub, tasks } = failing((h) => {
    h.claimElsewhere("c", 1);
    h.refusals.push(http(502));
  });
  const first = runPass(c, true);
  assert.deepEqual(tasks().a.members, ["b"]);
  assert.equal(hub.liveClaim("c")!.attempt, "other-1");
  assert.ok(first.actions.some((x) => x.startsWith("Ended a's set before c:")));
});

test("MT1.2: a stored attempt whose claim a release covers doesn't end the set", () => {
  const abcd = ["a", "b", "c", "d"].flatMap((id) => leaf(id));
  const { c } = setup(spec(abcd));
  c.policy = rules({ tasksPerPull: 2 });
  runPass(c, true);
  const old = structuredClone(c.ledger.read().state.tasks.b.attempt!);
  const released = seeded(abcd, (tasks) => {
    tasks.c = {
      attempt: {
        ...old,
        assignment: { ...old.assignment, task: "c", generation: 1 },
      },
      released: {
        task: "c",
        generation: 1,
        attempt: old.assignment.attempt,
        reason: "vanished",
        at: atMinute(0),
      },
    };
  });
  runPass(released.c, true);
  assert.deepEqual(released.c.ledger.read().state.tasks.a.members, [
    "b",
    "c",
    "d",
  ]);
  assert.deepEqual(released.hub.liveClaims, ["a/1", "b/1", "c/2", "d/1"]);
});

test("MT1.2: a task whose earlier claims were released joins a set again", () => {
  const { c, hub, state } = claimed(["a", "b", "c"].flatMap((id) => leaf(id)));
  for (const id of ["a", "b", "c"]) hub.dropClaim(id);
  runPass({ ...c, now: atMinute(2) }, true);
  runPass({ ...c, now: atMinute(3) }, true);
  assert.deepEqual(hub.liveClaims, ["a/2", "b/2", "c/2"]);
  assert.deepEqual(state().a.members, ["b", "c"]);
});

test("MT3.3: each claimed task counts toward maxClaims, the set that reaches it finishes, and no task is claimed after it", () => {
  const lanes = [
    "- [ ] `g` Build (**PARALLEL**)",
    "  - [ ] `l1` Lane one",
    ...["x1", "x2", "x3"].flatMap((id) => leaf(id).map((l) => `    ${l}`)),
    ...leaf("y1").map((l) => `  ${l}`),
    ...leaf("y2").map((l) => `  ${l}`),
  ];
  // Two claims: x1's set reaches it and still takes x3.
  const { report, state, hub } = claimed(
    lanes,
    rules({}, {}, { maxClaims: 2 }),
  );
  assert.deepEqual(state().x1.members, ["x2", "x3"]);
  assert.equal(state().y1?.attempt, undefined);
  assert.equal(row(report, "y1").phase.next, "Claim on the next bounded pass.");
  assert.deepEqual(hub.liveClaims, ["x1/1", "x2/1", "x3/1"]);
  // Four claims: x1's set uses three, y1 the fourth, and y2 waits.
  const four = claimed(lanes, rules({}, {}, { maxClaims: 4 }));
  assert.deepEqual(four.hub.liveClaims, ["x1/1", "x2/1", "x3/1", "y1/1"]);
  assert.equal(
    row(four.report, "y2").phase.next,
    "Claim on the next bounded pass.",
  );
});

test("MT3.8, MT4.2: a member waiting only on its set gets no hold, stop, prerequisites row or dispatch, and its row follows the lead's", () => {
  const { calls, worker } = recorder();
  const { c, hub, report, state } = claimed(
    parser,
    rules({ tasksPerPull: 3 }),
    worker,
  );
  for (const id of ["p-report", "p-name"]) {
    assert.notEqual(row(report, id).phase.kind, "prerequisites", id);
    assert.equal(row(report, id).phase.kind, row(report, "p-read").phase.kind);
  }
  const pr = pull("p-read", {
    number: 21,
    url: `https://github.com/${slug}/pull/21`,
    missing: ["test"],
  });
  hub.pulls.set(branch("p-read"), pr);
  for (const write of [true, false]) {
    const next = runPass({ ...c, now: atMinute(write ? 3 : 4) }, write);
    const lead = row(next, "p-read");
    for (const id of ["p-report", "p-name"]) {
      const r = row(next, id);
      assert.equal(r.phase.kind, lead.phase.kind, id);
      assert.equal(r.phase.head, lead.phase.head, id);
      assert.equal(r.pullUrl, pr.url, id);
      assert.equal(state()[id].held, undefined, id);
      assert.equal(state()[id].attempt!.run, undefined, id);
    }
  }
  assert.deepEqual(calls, ["dispatch p-read"]);
  assert.ok(!calls.some((x) => x.startsWith("stop")));
});

test("MT3.5, MT3.7: a stop and resume of the set keeps every member, and members follow the lead's new attempt", () => {
  const { c, hub, state } = claimed(parser, rules({ tasksPerPull: 3 }));
  const before = state()["p-read"].attempt!.assignment.attempt;
  hub.command(1, "/avoozl stop p-read", "alice");
  const stopped = runPass(c, true);
  assert.equal(row(stopped, "p-read").phase.kind, "paused");
  assert.equal(row(stopped, "p-report").phase.kind, "paused");
  hub.command(1, "/avoozl resume p-read", "alice");
  const resumed = runPass({ ...c, now: atMinute(2) }, true),
    tasks = state(),
    after = tasks["p-read"].attempt!.assignment.attempt;
  assert.notEqual(after, before);
  assert.deepEqual(tasks["p-read"].members, ["p-report", "p-name"]);
  for (const id of ["p-report", "p-name"])
    assert.equal(tasks[id].attempt!.assignment.attempt, after, id);
  const [restart] = resumed.assignments;
  assert.equal(restart.task, "p-read");
  assert.deepEqual(
    restart.members!.map((m) => m.task),
    ["p-report", "p-name"],
  );
  assert.deepEqual(hub.liveClaims, ["p-name/1", "p-read/1", "p-report/1"]);
});

test("MT4.1: the lead's assignment lists only the members still in its set and in the plan", () => {
  const restart = (edit: (c: Context, hub: Forge) => Context) => {
    const { c, hub } = claimed(parser, rules({ tasksPerPull: 3 }));
    hub.command(1, "/avoozl stop p-read", "alice");
    runPass(c, true);
    const next = edit(c, hub);
    hub.command(1, "/avoozl resume p-read", "alice");
    const [a] = runPass({ ...next, now: atMinute(2) }, true).assignments;
    return a.members?.map((m) => m.task);
  };
  assert.deepEqual(
    restart((c) => c),
    ["p-report", "p-name"],
  );
  // p-name's claim ref vanished, and a pass let its claim go.
  assert.deepEqual(
    restart((c, hub) => (hub.dropClaim("p-name"), runPass(c, true), c)),
    ["p-report"],
  );
  // A revision removed p-name.
  assert.deepEqual(
    restart((c) => {
      const less = spec(parser.filter((l) => !l.includes("p-name")));
      return {
        ...c,
        plan: compile("mapping", [less]),
        approvals: {
          mapping: {
            ...c.approvals.mapping!,
            sha: "revised",
            revision: revision(less),
            at: atMinute(1),
          },
        },
      };
    }),
    ["p-report"],
  );
});

test("MT3.7: a read-only pass doesn't save a member following the lead's attempt", () => {
  const { c, state } = claimed(parser, rules({ tasksPerPull: 2 }));
  const snap = c.ledger.read(),
    next = structuredClone(snap.state);
  next.tasks["p-report"].attempt!.assignment.attempt = "stale";
  c.ledger.save(snap, next);
  runPass({ ...c, now: atMinute(2) }, false);
  assert.equal(state()["p-report"].attempt!.assignment.attempt, "stale");
  runPass({ ...c, now: atMinute(3) }, true);
  assert.equal(
    state()["p-report"].attempt!.assignment.attempt,
    state()["p-read"].attempt!.assignment.attempt,
  );
});

test("MT5.4, MT5.5: the pass reads the listed tasks from the open PR body, and a changed list records the lead's listed time", () => {
  const { c, hub, state } = claimed(parser, rules({ tasksPerPull: 3 }));
  const pr = pull("p-read", {
    number: 21,
    url: `https://github.com/${slug}/pull/21`,
    missing: ["test"],
    body: "Part of #1\n\nNo headings yet.",
  });
  hub.pulls.set(branch("p-read"), pr);
  runPass({ ...c, now: atMinute(1) }, true);
  // A body with no heading lists the whole set.
  assert.equal(state()["p-read"].listed, undefined);
  pr.body = [
    "Part of #1",
    "### `p-read` Do p-read",
    "- [x] p-read works.",
    "### `p-report` Do p-report",
  ].join("\n");
  runPass({ ...c, now: atMinute(2) }, true);
  assert.equal(state()["p-read"].listed, atMinute(2));
  assert.deepEqual(state()["p-read"].listing, ["p-read", "p-report"]);
  // The same list again keeps the first time.
  runPass({ ...c, now: atMinute(3) }, true);
  assert.equal(state()["p-read"].listed, atMinute(2));
  // A read-only pass records nothing.
  pr.body = "### `p-read` Do p-read";
  runPass({ ...c, now: atMinute(4) }, false);
  assert.equal(state()["p-read"].listed, atMinute(2));
});

test("MT5.3, MT5.4: listed tasks come from the body's headings, and none lists the set", () => {
  const set = ["a", "b", "c"];
  assert.deepEqual(listedTasks(null, set), set);
  assert.deepEqual(
    listedTasks("Part of #1\n\n## `a` Not a task heading", set),
    set,
  );
  assert.deepEqual(
    listedTasks(
      "### `a` A\r\n- [x] Done\r\n###  `b` B\n  ### `c` C\n### `a` Again",
      set,
    ),
    ["a", "b", "c"],
  );
});

test("MT2.1, MT2.3: tasksPerPull 0 or 2.5 fails to load, and the default is 8", () => {
  for (const bad of [0, 2.5, "4"]) {
    assert.throws(() => rules({ tasksPerPull: bad }), /integer of at least 1/);
    assert.throws(
      () => rules({}, { a: { tasksPerPull: bad } }),
      /integer of at least 1/,
    );
  }
  const d = target(rules(), "a");
  assert.equal(d.tasksPerPull, undefined);
  assert.equal(tasksPerPull(d), 8);
  assert.equal(target(rules({ tasksPerPull: 3 }), "a").tasksPerPull, 3);
  // Nine serial leaves: the default set holds eight.
  const nine = Array.from({ length: 9 }, (_, i) => `t${i + 1}`);
  assert.deepEqual(
    membersOf(
      nine.flatMap((id) => leaf(id)),
      rules(),
      "t1",
    ),
    nine.slice(1, 8),
  );
});

test("MT10.1, §D7: a set's claim calls per task equal those of a set of one", () => {
  const calls = (lines: string[], p: ReturnType<typeof rules>) => {
    const { c, hub } = setup(spec(lines));
    c.policy = p;
    const commits = hub.serial,
      writes = hub.writes,
      before = new Map(hub.branches);
    runPass(c, true);
    return {
      writes: hub.writes - writes,
      claims: hub.liveClaims.length,
      commits: hub.serial - commits,
      refs: hub.refCalls.filter((x) => !x.startsWith("list")).length,
      lists: hub.refCalls.filter((x) => x.startsWith("list")).length,
      branches: [...hub.branches.keys()].filter((b) => !before.has(b)).length,
    };
  };
  const one = calls(leaf("p-read"), rules()),
    set = calls(parser, rules({ tasksPerPull: 4 }));
  assert.deepEqual(one, {
    writes: one.writes,
    claims: 1,
    commits: 1,
    refs: 1,
    lists: 1,
    branches: 1,
  });
  // Two calls to claim each task, one list per pass and one branch per set.
  // The members ride on one more state save, whatever their number.
  assert.deepEqual(set, {
    writes: one.writes + 1,
    claims: 4,
    commits: 4,
    refs: 4,
    lists: 1,
    branches: 1,
  });
});

/** A spec issue opened by a pass that claims nothing, then `edit` of its state. */
function seeded(lines: string[], edit: (tasks: Journal["tasks"]) => void) {
  const { c, hub } = setup(spec(lines));
  c.policy = rules();
  runPass({ ...c, only: ["d"] }, true);
  const snap = c.ledger.read(),
    next = structuredClone(snap.state);
  edit(next.tasks);
  c.ledger.save(snap, next);
  return { c, hub };
}

test("MT1.2: a landed task or one with a stored attempt and no release ends the set before it", () => {
  const abcd = ["a", "b", "c", "d"].flatMap((id) => leaf(id));
  const landed = seeded(abcd, (tasks) => {
    tasks.c = {
      finished: {
        task: "c",
        repository: slug,
        head: "h",
        commit: "base",
        url: `https://github.com/${slug}/pull/9`,
        at: atMinute(0),
      },
    };
  });
  runPass(landed.c, true);
  assert.deepEqual(landed.c.ledger.read().state.tasks.a.members, ["b"]);
  // c's stored claim has no ref and no release.
  const { c } = setup(spec(abcd));
  c.policy = rules({ tasksPerPull: 2 });
  runPass(c, true);
  const kept = structuredClone(c.ledger.read().state.tasks.b.attempt!);
  const stale = seeded(abcd, (tasks) => {
    tasks.c = {
      attempt: {
        ...kept,
        assignment: { ...kept.assignment, task: "c", generation: 1 },
      },
    };
  });
  runPass(stale.c, true);
  assert.deepEqual(stale.c.ledger.read().state.tasks.a.members, ["b"]);
});

test("MT3.5: a member counts only while the lead's state lists it at the lead's claim generation", () => {
  const set = (edit: (c: Context, hub: Forge) => void) => {
    const { c, hub } = claimed(parser, rules({ tasksPerPull: 2 }));
    edit(c, hub);
    return row(runPass({ ...c, now: atMinute(2) }, true), "p-report");
  };
  // As claimed, p-report is in p-read's set.
  assert.notEqual(set(() => {}).phase.kind, "prerequisites");
  // The lead's state no longer lists it.
  const unlisted = set((c) => {
    const snap = c.ledger.read(),
      next = structuredClone(snap.state);
    delete next.tasks["p-read"].members;
    c.ledger.save(snap, next);
  });
  assert.equal(unlisted.phase.kind, "prerequisites");
  // The lead holds a later generation.
  const later = set((c, hub) => {
    const snap = c.ledger.read(),
      next = structuredClone(snap.state),
      at = next.tasks["p-read"].attempt!;
    at.assignment.generation = 2;
    hub.claimRefs.set("refs/avoozl/claims/mapping/p-read/2", at.claimSha!);
    hub.claimRefs.delete("refs/avoozl/claims/mapping/p-read/1");
    c.ledger.save(snap, next);
  });
  assert.equal(later.phase.kind, "prerequisites");
  // The lead's claim ref vanished, so the lead let go.
  const gone = set((_c, hub) => hub.dropClaim("p-read"));
  assert.equal(gone.phase.kind, "prerequisites");
});

test("MT1.2, MT3.5: a lead claimed again takes no member another claim holds, and lists none", () => {
  const { c, hub, state } = claimed(parser, rules({ tasksPerPull: 2 }));
  hub.dropClaim("p-read");
  runPass({ ...c, now: atMinute(2) }, true);
  runPass({ ...c, now: atMinute(3) }, true);
  assert.deepEqual(hub.liveClaims, ["p-read/2", "p-report/1"]);
  assert.equal(state()["p-read"].members, undefined);
});

test("MT1.1: an adopted PR leads no set", () => {
  const { c, hub } = setup(spec(parser));
  c.policy = rules();
  hub.pulls.set(
    branch("p-read"),
    pull("p-read", { author: "erin", body: "Built by hand." }),
  );
  hub.open = [
    {
      number: 11,
      url: `https://github.com/${slug}/pull/11`,
      branch: branch("p-read"),
      repo: slug,
      head: "head-p-read",
      author: "erin",
    },
  ];
  runPass(c, true);
  const tasks = c.ledger.read().state.tasks;
  assert.equal(tasks["p-read"].attempt?.host, "adopted");
  assert.equal(tasks["p-read"].members, undefined);
  assert.deepEqual(hub.liveClaims, ["p-read/1"]);
});

test("MT1.2: nextLeaves links only leaves in one untagged list", () => {
  const plan = compile("mapping", [
    spec([
      ...leaf("a"),
      ...leaf("b"),
      "- [ ] `g` Group",
      ...leaf("c").map((l) => `  ${l}`),
      ...leaf("d").map((l) => `  ${l}`),
      "### Phase 2",
      ...leaf("e"),
      "- [ ] `inc` Include the [cache](cache.md)",
      ...leaf("f"),
      ...leaf("h"),
    ]),
  ]);
  assert.ok(plan.tasks.find((t) => t.id === "inc")?.linked);
  assert.deepEqual(plan.next, { a: "b", c: "d", f: "h" });
});
