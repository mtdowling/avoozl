import assert from "node:assert/strict";
import test from "node:test";
import { runPass, type Context } from "../src/pass.ts";
import { bind, fromRow, type Pull } from "../src/gate.ts";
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
import { policy } from "../src/policy.ts";
import { StackForge, stackable, stackOf, url } from "./stack-fixtures.ts";
import {
  body,
  claimed,
  ids,
  land,
  leaf,
  parser,
  row,
  rules,
  spec,
} from "./set-fixtures.ts";

// MT9, MT10, §D6, §D7: `p-read` leads a set of the four leaves of one list,
// and its worker's PR #21 lists them.

/** The gate's binding of PR `pr` in pass `r`, and the state it posts. */
function gated(r: ReturnType<typeof runPass>, pr: PullFact, c: Context) {
  const shaped = {
    number: pr.number,
    state: "open",
    draft: false,
    html_url: pr.url,
    head: { ref: pr.branch, sha: pr.head },
    base: { ref: "main" },
    user: { login: "driver" },
  } as Pull;
  const found = bind(
    [{ report: r, state: c.ledger.read().state }],
    shaped,
    c.policy.repositories.sdk,
  )!;
  return { task: found.task, state: fromRow(found.row!)[0] };
}

test("MT9.1, MT9.4: a set's PR with a member's claim ref gone doesn't land, and the gate binds it to the lead's row", () => {
  const { c, hub, pr, tasks } = claimed();
  pr.missing = [];
  hub.dropClaim("p-name");
  // A read-only pass can't claim p-name again, so the set doesn't land.
  const r = runPass({ ...c, now: atMinute(2) }, false);
  assert.notEqual(row(r, "p-read").phase.kind, "landing");
  assert.deepEqual(gated(r, pr, c), { task: "p-read", state: "failure" });
  // Another attempt holds it on a writing pass: still no landing.
  hub.claimElsewhere("p-name", 2, { lead: "z", leadGeneration: 1 });
  const w = runPass({ ...c, now: atMinute(3) }, true);
  assert.equal(row(w, "p-read").phase.kind, "repair");
  assert.equal(pr.merged, null);
  assert.ok(!pr.autoMerge);
  assert.equal(gated(w, pr, c).task, "p-read");
  for (const id of ids) assert.equal(tasks()[id].finished, undefined, id);
});

test("MT9.1, MT9.4: a set's PR with a member stopped doesn't land, and the gate binds it to the lead's row", () => {
  const { c, hub, pr, tasks } = claimed();
  pr.missing = [];
  hub.command(1, "/avoozl stop p-out", "alice");
  for (const minute of [2, 3]) {
    const r = runPass({ ...c, now: atMinute(minute) }, true);
    for (const id of ids) assert.equal(row(r, id).phase.kind, "paused", id);
    assert.deepEqual(gated(r, pr, c), { task: "p-read", state: "failure" });
  }
  assert.equal(pr.merged, null);
  for (const id of ids) assert.equal(tasks()[id].finished, undefined, id);
  // Once every claim holds and nothing is stopped, the lead's row lands
  // and every member's row shows it.
  hub.command(1, "/avoozl resume p-out", "alice");
  runPass({ ...c, now: atMinute(4) }, true);
  const r = runPass({ ...c, now: atMinute(5) }, false);
  for (const id of ids) {
    assert.equal(row(r, id).phase.kind, "landing", id);
    assert.equal(row(r, id).pullUrl, pr.url, id);
  }
  assert.deepEqual(gated(r, pr, c), { task: "p-read", state: "success" });
  land(c, pr, 6);
  for (const id of ids) assert.ok(tasks()[id].finished, id);
});

test("MT9.2, MT9.3, MT9.5: a squash merge gives each listed task a receipt with the same merge commit in one state write, deletes every claim ref, and the checklist shows the PR on each line", () => {
  const { c, hub, pr, tasks } = claimed(parser, rules({ method: "squash" }));
  const saves: string[][] = [];
  const save = c.ledger.save.bind(c.ledger);
  c.ledger.save = (snap, next) => {
    saves.push(ids.filter((id) => next.tasks[id]?.finished));
    return save(snap, next);
  };
  const before = runPass({ ...c, now: atMinute(1) }, true);
  for (const id of ids) assert.equal(row(before, id).pullUrl, pr.url, id);
  const lines = () =>
    hub.tickets[0].body!.split("\n").filter((l) => l.startsWith("- ["));
  for (const id of ids)
    assert.ok(
      lines().some(
        (l) =>
          l.includes(`\`${id}\``) &&
          l.endsWith("(#21)") &&
          l.includes("claimed by @driver"),
      ),
      `${id}: ${lines().join("\n")}`,
    );
  const r = land(c, pr, 2);
  const t = tasks();
  for (const id of ids) {
    assert.equal(row(r, id).phase.kind, "done", id);
    assert.equal(t[id].finished!.commit, "landed-head-p-read", id);
    assert.equal(t[id].finished!.head, pr.head, id);
    assert.equal(t[id].finished!.url, pr.url, id);
    assert.equal(t[id].finished!.task, id, id);
  }
  // No state write holds some of the set's receipts and not the rest.
  assert.ok(saves.every((s) => s.length === 0 || s.length === ids.length));
  assert.ok(saves.some((s) => s.length === ids.length));
  assert.deepEqual(hub.liveClaims, []);
  for (const id of ids)
    assert.ok(
      lines().some(
        (l) => l.startsWith(`- [x] \`${id}\``) && l.endsWith("(#21)"),
      ),
      `${id}: ${lines().join("\n")}`,
    );
});

test("MT9.3: a set merged after its body dropped p-name gives receipts to the tasks the body lists and releases p-name dropped", () => {
  const { c, hub, pr, tasks } = claimed();
  // The worker drops p-name and p-out from the body, and GitHub merges the
  // green PR before any pass reads the change.
  pr.body = body(["p-read", "p-report"]);
  pr.missing = [];
  hub.merge(c.policy.repositories.sdk, pr);
  pr.merged = atMinute(2);
  const r = runPass({ ...c, now: atMinute(3) }, true);
  const t = tasks();
  for (const id of ["p-read", "p-report"]) {
    assert.equal(row(r, id).phase.kind, "done", id);
    assert.equal(t[id].finished!.commit, "landed-head-p-read", id);
  }
  for (const id of ["p-name", "p-out"]) {
    assert.equal(t[id].finished, undefined, id);
    assert.equal(t[id].released!.reason, "dropped", id);
    assert.notEqual(row(r, id).phase.kind, "done", id);
  }
  // Every claim of the set is gone, and p-name then leads a set of its own
  // on its own branch.
  assert.deepEqual(hub.liveClaims, ["p-name/2", "p-out/2"]);
  assert.equal(t["p-name"].attempt!.assignment.branch, branch("p-name"));
});

test("MT9.3: a set whose branch was deleted after its merge recovers every member's landing", () => {
  const { c, hub, pr, tasks } = claimed();
  pr.missing = [];
  hub.merge(c.policy.repositories.sdk, pr);
  pr.merged = atMinute(2);
  hub.branches.delete(branch("p-read"));
  const r = runPass({ ...c, now: atMinute(3) }, true);
  for (const id of ids) {
    assert.equal(
      row(r, id).phase.kind,
      "done",
      `${id}: ${row(r, id).phase.next}`,
    );
    assert.equal(tasks()[id].finished!.commit, "landed-head-p-read", id);
  }
});

/** Drops every task's stored state, as a pass that never saw the set. */
function forget(c: Context) {
  const snap = c.ledger.read(),
    next = structuredClone(snap.state);
  next.tasks = {};
  c.ledger.save(snap, next);
}

test("MT9.3: a set whose stored attempts are gone recovers every member's landing from the branch its claim records, after that branch is deleted", () => {
  const { c, hub, pr, tasks } = claimed();
  pr.missing = [];
  hub.merge(c.policy.repositories.sdk, pr);
  pr.merged = atMinute(2);
  hub.branches.delete(branch("p-read"));
  forget(c);
  const r = runPass({ ...c, now: atMinute(3) }, true);
  for (const id of ids) {
    assert.equal(
      row(r, id).phase.kind,
      "done",
      `${id}: ${row(r, id).phase.next}`,
    );
    assert.equal(tasks()[id].finished!.commit, "landed-head-p-read", id);
  }
});

test("MT9.3: a recovery leaves out a member the merged body doesn't list", () => {
  const { c, hub, pr } = claimed();
  pr.body = body(["p-read", "p-report"]);
  pr.missing = [];
  hub.merge(c.policy.repositories.sdk, pr);
  pr.merged = atMinute(2);
  hub.branches.delete(branch("p-read"));
  forget(c);
  const r = runPass({ ...c, now: atMinute(3) }, true);
  const t = c.ledger.read().state.tasks;
  for (const id of ["p-read", "p-report"])
    assert.equal(row(r, id).phase.kind, "done", id);
  for (const id of ["p-name", "p-out"]) {
    assert.notEqual(row(r, id).phase.kind, "done", id);
    assert.equal(t[id]?.finished, undefined, id);
  }
  // p-name is released dropped, with no branch or start, and its next claim
  // takes its own branch.
  assert.equal(t["p-name"].released!.reason, "dropped");
  assert.equal(t["p-name"].released!.branch, undefined);
  assert.equal(t["p-name"].released!.start, undefined);
  runPass({ ...c, now: atMinute(4) }, true);
  assert.equal(
    c.ledger.read().state.tasks["p-name"].attempt!.assignment.branch,
    branch("p-name"),
  );
});

test("MT9.8: --only naming a member selects the whole set", () => {
  const { c, pr, tasks } = claimed();
  pr.missing = [];
  const off = runPass({ ...c, only: ["p-out"], now: atMinute(2) }, true);
  assert.ok(pr.merged, row(off, "p-read").phase.next);
  runPass({ ...c, only: ["p-out"], now: atMinute(3) }, true);
  for (const id of ids) assert.ok(tasks()[id].finished, id);
  // An unclaimed lead isn't selected by its next sibling.
  const other = setup(spec(parser));
  other.c.policy = rules();
  const r = runPass({ ...other.c, only: ["p-report"] }, true);
  assert.equal(row(r, "p-read").phase.kind, "ready");
  assert.equal(other.c.ledger.read().state.tasks["p-read"]?.attempt, undefined);
});

test("MT9.8: --land naming a member lands the whole set from a laptop session", () => {
  for (const [land, merges] of [
    ["p-name", true],
    ["p-read", true],
    ["other", false],
  ] as const) {
    const { c, hub } = setup(spec(parser));
    c.policy = rules();
    c.land = land;
    runPass(c, true);
    assert.deepEqual(c.ledger.read().state.tasks["p-read"].members, [
      "p-report",
      "p-name",
      "p-out",
    ]);
    const pr = pull("p-read", {
      number: 21,
      url: `https://github.com/${slug}/pull/21`,
      body: body(ids),
    });
    hub.pulls.set(branch("p-read"), pr);
    runPass({ ...c, now: atMinute(2) }, true);
    assert.equal(!!pr.merged, merges, land);
  }
});

// MT9.6: the set on a squash queue base, with p-use and p-last in the next
// phase waiting on it, and two entries of other PRs in the queue.
const after = [...parser, "### Phase 2", ...leaf("p-use"), ...leaf("p-last")];
function queued(unblocks: number, lines = after) {
  const set = claimed(
    lines,
    rules({ method: "squash", landing: "auto", queueJumpUnblocks: unblocks }),
  );
  set.hub.strictBase = () => false;
  set.hub.queues.set("main", {
    merge_method: "SQUASH",
    grouping_strategy: "ALLGREEN",
  });
  for (const i of [0, 1])
    set.hub.outsiders.set(41 + i, { position: i + 1, state: "QUEUED" });
  Object.assign(set.pr, { baseHead: "base", missing: [] });
  return set;
}
const jumps = (hub: Forge) =>
  hub.comments.filter((x) => x.body.startsWith("Jumped")).map((x) => x.body);

test("MT9.6: on a queue base a set gets one queue request, and unblocks counts the tasks waiting on any of its tasks, not its own", () => {
  // p-use and p-last wait on the set: 2, not the 5 that wait on p-read.
  const { c, hub } = queued(2);
  const r = runPass({ ...c, now: atMinute(2) }, true);
  assert.deepEqual(hub.queueAdds, ["PR_p-read head-p-read jump"]);
  assert.deepEqual(jumps(hub), [
    "Jumped the main queue: unblocks, 2 tasks wait on p-read, 2 entries passed, 0 rebuilt.",
  ]);
  for (const id of ids) assert.equal(row(r, id).phase.kind, "merge-queue", id);
  runPass({ ...c, now: atMinute(3) }, true);
  assert.equal(hub.queueAdds.length, 1);
  assert.deepEqual(
    hub.mergeAsync.filter((m) => m.method === "PUT"),
    [],
  );
  // Three would need a set's own tasks to count.
  const fewer = queued(3);
  runPass({ ...fewer.c, now: atMinute(2) }, true);
  assert.deepEqual(fewer.hub.queueAdds, []);
  assert.deepEqual(jumps(fewer.hub), []);
  // With no jump, the set is one merge-async request.
  assert.equal(
    fewer.hub.mergeAsync.filter((m) => m.method === "PUT").length,
    1,
  );
});

test("MT9.6: a (**CI-SPEED**) member gives the set a ci-speed jump", () => {
  const lines = after.map((l) =>
    l.replace("`p-name` Do p-name", "`p-name` Do p-name (**CI-SPEED**)"),
  );
  const { c, hub } = queued(10, lines);
  runPass({ ...c, now: atMinute(2) }, true);
  assert.deepEqual(hub.queueAdds, ["PR_p-read head-p-read jump"]);
  assert.match(jumps(hub)[0], /ci-speed/);
});

test("MT9.7: a task stacks on a set's PR, and a stack merge lands every task of the set", () => {
  const { c, hub, pr, tasks } = claimed(after, rules({ method: "squash" }));
  stackable(c, hub);
  Object.assign(pr, { base: "main", stack: null });
  runPass({ ...c, now: atMinute(2) }, true);
  const a = tasks()["p-use"].attempt!.assignment;
  assert.equal(a.stack?.url, pr.url);
  assert.equal(a.stack?.branch, branch("p-read"));
  assert.equal(a.branch, branch("p-use"));
  // p-use's PR #22 stacks on the set's #21, and both pass.
  const top = pull("p-use", {
    number: 22,
    url: url(22),
    base: branch("p-read"),
    stack: stackOf(2, 2),
    baseHead: pr.head,
  });
  hub.pulls.set(branch("p-use"), top);
  Object.assign(pr, { missing: [], stack: stackOf(1, 2) });
  hub.gate = true;
  const merges: number[] = [];
  hub.merge = (_d, p) => void merges.push(p.number);
  const r = runPass({ ...c, now: atMinute(3) }, true);
  for (const id of [...ids, "p-use"])
    assert.equal(row(r, id).phase.kind, "landing", id);
  // One request names the top PR, holding the set's head below it.
  const puts = hub.mergeAsync.filter((m) => m.method === "PUT");
  assert.deepEqual(
    puts.map((m) => m.endpoint),
    [`repos/${slug}/pulls/22/merge-async`],
  );
  assert.deepEqual(tasks()["p-use"].attempt!.stackMerge!.heads, [
    pr.head,
    top.head,
  ]);
  assert.deepEqual(merges, []);
  // GitHub squashes the set, then p-use on it.
  const merged = {
    merged: atMinute(4),
    open: false,
    contained: true,
    merger: { login: "driver", type: "User" },
  };
  Object.assign(pr, merged, { commit: "squash-set" });
  Object.assign(top, merged, {
    commit: "squash-use",
    base: "main",
    baseHead: "squash-set",
    incorporated: false,
    behind: true,
  });
  const landed = runPass({ ...c, now: atMinute(5) }, true),
    t = tasks();
  for (const id of ids) {
    assert.equal(row(landed, id).phase.kind, "done", id);
    assert.equal(t[id].finished!.commit, "squash-set", id);
  }
  assert.equal(row(landed, "p-use").phase.kind, "done");
  assert.equal(t["p-use"].finished!.commit, "squash-use");
});

// MT10.2, §D7: the GitHub reads and writes a pass makes for one PR.
function counted(tasksPerPull: number) {
  const lens = "avoozl/lens/adversarial";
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
          tasksPerPull,
        },
      },
    }),
  );
  const { c, hub, pr } = set;
  hub.files.set("review/adversarial.md", "Try to break it.\n");
  hub.gate = true;
  const calls: string[] = [];
  const observe = hub.observe.bind(hub),
    list = hub.list.bind(hub);
  hub.observe = (...args) => (
    calls.push(`observe ${args[1]}`), observe(...args)
  );
  hub.list = <T>(endpoint: string) => (
    calls.push(`list ${endpoint}`), list<T>(endpoint)
  );
  const merges: string[] = [];
  hub.merge = (_d, p) => void merges.push(p.id);
  /** A pass at minute `n`, and the calls it made. */
  const pass = (n: number, over: Partial<PullFact>) => {
    Object.assign(pr, over);
    calls.length = 0;
    const r = runPass({ ...c, now: atMinute(n) }, true);
    return { r, calls: [...calls] };
  };
  // The lens runs on the head, then only `test` is pending, then GitHub
  // merges it.
  const reviewing = pass(2, { head: "h1", missing: [lens] }),
    armed = pass(3, { head: "h1", missing: ["test"] }),
    again = pass(4, { head: "h1", missing: ["test"] });
  Object.assign(pr, {
    missing: [],
    merged: atMinute(5),
    contained: true,
    commit: "landed-h1",
    open: false,
    autoMerge: false,
    merger: { login: "driver", type: "User" },
  });
  const verified = pass(6, {});
  return { ...set, reviewing, armed, again, verified, merges };
}

test("MT10.2, MT10.3: a set makes one PR read, one auto-merge call, no merge and one lens review per head, as one task does, and its members reuse the lead's read", () => {
  const set = counted(8),
    one = counted(1);
  assert.deepEqual(set.tasks()["p-read"].members, [
    "p-report",
    "p-name",
    "p-out",
  ]);
  assert.equal(one.tasks()["p-read"].members, undefined);
  for (const step of ["reviewing", "armed", "again", "verified"] as const) {
    // The same calls as a set of one, and none for a member's branch. Once
    // the lone p-read lands, that pass goes on to claim p-report.
    const n = set[step].calls.length;
    assert.deepEqual(set[step].calls, one[step].calls.slice(0, n), step);
    if (step !== "verified") assert.equal(one[step].calls.length, n, step);
    assert.ok(
      set[step].calls.every((x) => !/p-(report|name|out)/.test(x)),
      `${step}: ${set[step].calls.join("\n")}`,
    );
    assert.equal(
      set[step].calls.filter((x) => x === `observe ${branch("p-read")}`).length,
      1,
      step,
    );
  }
  // One lens entry for the head, the lead's.
  assert.deepEqual(
    set.reviewing.r.reviews.map((x) => x.task),
    ["p-read"],
  );
  assert.deepEqual(set.armed.r.reviews, []);
  // One auto-merge call for the head, and no merge call.
  assert.deepEqual(set.hub.autoMerges, ["arm PR_p-read h1"]);
  assert.deepEqual(set.merges, []);
  for (const id of ids) {
    assert.equal(row(set.armed.r, id).phase.kind, "checks", id);
    assert.ok(set.tasks()[id].finished, id);
  }
});
