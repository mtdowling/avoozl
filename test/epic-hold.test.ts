import { test } from "node:test";
import assert from "node:assert/strict";
import { compile, revision } from "../src/plan.ts";
import { runPass, type Context } from "../src/pass.ts";
import { policy } from "../src/policy.ts";
import { Ledger, parseState, type Assignment } from "../src/state.ts";
import { claims, releaseClaim } from "../src/claims.ts";
import { Evaluation } from "../src/gate.ts";
import type { StopReason } from "../src/host.ts";
import {
  atMinute,
  branch,
  pull,
  settings,
  setup,
  slug,
} from "./epic-fixtures.ts";
import { GateForge, gate } from "./gate-fixtures.ts";

// IF6, §D6: `fixtures` is claimed and running when a revision adds the
// `cache` inclusion above it.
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
      ...tasks,
      "- [ ] `fixtures` Write fixtures",
      "  - Fixtures compile.",
    ].join("\n"),
  },
});
const before = spec([]),
  after = spec(["- [ ] `cache` Include the [cache design](cache.md)"]),
  child = {
    name: "cache",
    exists: true,
    flat: true,
    files: {
      "cache.md": [
        "---",
        "repo: sdk",
        "---",
        "# Cache",
        "## Tasks",
        "- [ ] `cache-build` Build the cache",
        "  - It caches.",
      ].join("\n"),
    },
  };
// The comments that hold `fixtures`: its claim and its spec's state comment.
const mapping = (hub: GateForge) =>
  JSON.stringify(
    hub.comments.filter(
      (x) =>
        x.body.includes("`fixtures`") || x.body.includes("for spec `mapping`"),
    ),
  );
type Call = { operation: string; run?: string; stop?: StopReason };

function claimed(
  how: "remote" | "local" | "adopted",
  over: Partial<typeof settings> = {},
) {
  const { c } = setup(before),
    hub = new GateForge();
  Object.assign(c, { hub, ledger: new Ledger(hub, slug, c.plan.name) });
  c.policy = policy({ ...settings, tasks: {}, ...over });
  const calls: Call[] = [];
  if (how === "remote") {
    delete c.session;
    c.worker = {
      call(operation, _a, run, _feedback, _review, stop) {
        calls.push({ operation, run, ...(stop ? { stop } : {}) });
        return {
          state: "accepted",
          id: run ?? "run-1",
          ...(operation === "stop" ? { detail: "Pushed and stopped." } : {}),
        };
      },
    };
  }
  const pr = pull("fixtures", { missing: ["test"], author: "bob" });
  if (how === "adopted") {
    hub.open = [
      {
        number: 11,
        url: pr.url,
        repo: slug,
        branch: branch("fixtures"),
        head: pr.head,
        author: "bob",
      },
    ];
    hub.pulls.set(branch("fixtures"), pr);
    runPass(c, true);
  } else {
    runPass(c, true);
    hub.pulls.set(branch("fixtures"), pr);
    runPass(c, true);
  }
  const claim = c.ledger.read().state.tasks.fixtures.attempt!.claim;
  assert.ok(claim);
  // The owner merges the revision five minutes later.
  const later: Context = {
    ...c,
    now: atMinute(6),
    plan: compile("mapping", [after, child]),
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
  const fixtures = (r: ReturnType<typeof runPass>) =>
    r.rows.find((x) => x.task === "fixtures")!;
  const state = () => c.ledger.read().state.tasks.fixtures;
  return { c: later, first: c, hub, pr, calls, claim, fixtures, state };
}

test("IF1, IF2: a revision that adds an inclusion above a running remote task holds it and sends one stop", () => {
  const { c, hub, pr, calls, claim, fixtures, state } = claimed("remote");
  const report = runPass(c, true),
    row = fixtures(report);
  assert.equal(row.phase.kind, "prerequisites");
  assert.match(row.phase.next, /^Waits for verified landings of cache-build\./);
  // IF2.3: the stop reply's detail shows on the row.
  assert.match(row.phase.next, /Pushed and stopped\./);
  // IF3.3: the row carries the open PR's head and URL.
  assert.equal(row.phase.head, pr.head);
  assert.equal(row.pullUrl, pr.url);
  const stops = calls.filter((x) => x.operation === "stop");
  assert.deepEqual(stops, [
    {
      operation: "stop",
      run: "run-1",
      stop: { reason: "prerequisite", waiting: ["cache-build"] },
    },
  ]);
  assert.deepEqual(state().held?.tasks, ["cache-build"]);
  assert.equal(state().held?.at, c.now);
  // IF2.4: the claim stays current.
  assert.equal(state().attempt?.claim, claim);
  // IF1.3, IF6.3: a second pass sends no stop and edits no comment.
  const comments = mapping(hub);
  runPass(c, true);
  assert.equal(calls.filter((x) => x.operation === "stop").length, 1);
  assert.equal(mapping(hub), comments);
});

test("IF2.3: a laptop session's row tells it to commit, push and stop, once", () => {
  const { c, hub, fixtures, state } = claimed("local");
  const row = fixtures(runPass(c, true));
  assert.equal(row.phase.kind, "prerequisites");
  assert.match(
    row.phase.next,
    new RegExp(
      `Commit your work, push it to ${branch("fixtures")} by name with no force push, then stop\\. Keep the branch and PR\\.`,
    ),
  );
  assert.ok(state().held?.sent);
  const comments = mapping(hub);
  const again = fixtures(runPass(c, true));
  assert.equal(again.phase.next, row.phase.next);
  assert.equal(mapping(hub), comments);
});

test("IF1.4, IF3.4: the gate's read-only pass on the revision push posts pending with the prerequisites tag", () => {
  const { c, hub, pr, state } = claimed("remote");
  const before = JSON.stringify(c.ledger.read().state);
  const [v] = new Evaluation(gate(c)).run([11]);
  assert.equal(v.state, "pending");
  assert.equal(v.pass, "prerequisites");
  assert.match(
    v.reason,
    /^prerequisites: Waits for verified landings of cache-build\./,
  );
  assert.ok(v.posted);
  const [posted] = hub.posts;
  assert.ok(posted.startsWith(`${pr.head} pending prerequisites: `));
  assert.ok(posted.endsWith(" [pass: prerequisites]"));
  // The read-only pass recorded nothing.
  assert.equal(JSON.stringify(c.ledger.read().state), before);
  assert.equal(state().held, undefined);
});

test("IF3.2: a writing pass turns a held PR's auto-merge off and leaves it ready", () => {
  const { c, first, hub, pr, state } = claimed("remote");
  hub.gate = true;
  // Before the revision, the head waits only on checks and is armed.
  runPass(first, true);
  assert.ok(state().attempt?.armed);
  assert.equal(pr.autoMerge, true);
  runPass(c, true);
  assert.equal(pr.autoMerge, false);
  assert.ok(hub.autoMerges.includes(`disarm ${pr.id}`));
  assert.equal(state().attempt?.armed, undefined);
  assert.equal(pr.draft, false);
  assert.equal(pr.open, true);
});

test("IF3.1: a held task gets no repair, steer, base update, lens request or landing, and keeps its claim", () => {
  const { c, hub, pr, calls, claim, fixtures, state } = claimed("remote", {
    lenses: { correctness: "k.md" },
    repositories: {
      sdk: { ...settings.repositories.sdk, lenses: ["correctness"] },
    },
  });
  hub.files.set("k.md", "Check correctness.");
  runPass(c, true);
  const steer = hub.command(
    11,
    "/avoozl steer fixtures\nKeep one cache.",
    "alice",
  );
  Object.assign(pr, {
    missing: [],
    failed: ["test"],
    incorporated: false,
    behind: true,
    baseHead: "moved",
  });
  let updates = 0;
  hub.updateBranch = () => void updates++;
  const report = runPass(c, true);
  assert.equal(fixtures(report).phase.kind, "prerequisites");
  assert.deepEqual(
    calls
      .filter((x) => x.operation !== "stop" && x.operation !== "lookup")
      .map((x) => x.operation),
    ["dispatch"],
  );
  assert.equal(updates, 0);
  assert.deepEqual(report.reviews, []);
  assert.equal(pr.merged, null);
  // CS7.4: the steer waits for the next attempt.
  assert.deepEqual(state().steers, [
    { name: "alice", url: `${pr.url}#issuecomment-${steer.id}` },
  ]);
  assert.equal(state().attempt?.claim, claim);
  assert.equal(state().finished, undefined);
});

test("IF2.5: an adopted PR with no session gets no stop, and its row names the author", () => {
  const { c, hub, calls, fixtures, state } = claimed("adopted");
  assert.equal(state().attempt?.host, "adopted");
  // The runner's pass has a worker, but the adopted PR has no run.
  const runner: Context = {
    ...c,
    session: undefined,
    worker: {
      call(operation) {
        calls.push({ operation });
        return { state: "accepted", id: "run" };
      },
    },
  };
  const row = fixtures(runPass(runner, true));
  assert.equal(row.phase.kind, "prerequisites");
  assert.match(
    row.phase.next,
    /@bob holds https:\/\/github\.com\/test\/sdk\/pull\/11/,
  );
  assert.deepEqual(calls, []);
  assert.equal(state().held?.sent, undefined);
  void hub;
});

test("IF3.5: a held PR that GitHub merged gives a conflict row and no landing", () => {
  const { c, pr, fixtures, state } = claimed("remote");
  runPass(c, true);
  Object.assign(pr, {
    missing: [],
    merged: atMinute(7),
    contained: true,
    commit: "landed-" + pr.head,
    open: false,
  });
  const row = fixtures(runPass({ ...c, now: atMinute(8) }, true));
  assert.equal(row.phase.kind, "conflict");
  assert.match(
    row.phase.next,
    new RegExp(`${pr.url} merged while fixtures waited on cache-build`),
  );
  assert.equal(state().finished, undefined);
});

test("IF2.2: a command stop's request carries reason command", () => {
  const { first, hub, calls } = claimed("remote");
  hub.command(11, "/avoozl stop fixtures", "alice");
  runPass(first, true);
  assert.deepEqual(
    calls.filter((x) => x.operation === "stop"),
    [{ operation: "stop", run: "run-1", stop: { reason: "command" } }],
  );
});

// IF4, §D6: `fixtures` is held on `cache-build`, which `land` merges. After
// `end`, a lookup of the held run says it ended its turn.
function held(how: "remote" | "local" | "adopted") {
  const f = claimed(how),
    worker = f.c.worker,
    dispatched: Assignment[] = [];
  f.c.approvals.cache = {
    ...f.c.approvals.mapping!,
    revision: revision(child),
  };
  let ended = false;
  if (worker)
    f.c.worker = {
      call(operation, a, run, feedback, review, stop) {
        if (operation === "dispatch" && a.task === "fixtures")
          dispatched.push(structuredClone(a));
        const reply = worker.call(operation, a, run, feedback, review, stop);
        return operation === "lookup" && a.task === "fixtures" && ended
          ? { ...reply, wait: "human" as const }
          : reply;
      },
    };
  runPass(f.c, true);
  assert.ok(f.state().held);
  const start = f.state().attempt!.assignment.start,
    site = () => ({
      specIssue: f.state().attempt!.assignment.specIssue!,
      task: "fixtures",
    });
  return {
    ...f,
    dispatched,
    start,
    site,
    end: () => void (ended = true),
    // The worker pushed its last commit, and `cache-build` merges.
    land() {
      f.hub.branches.set(branch("fixtures"), f.pr.head);
      f.hub.pulls.set(
        "avoozl/cache/cache-build",
        pull("cache-build", {
          number: 12,
          url: `https://github.com/${slug}/pull/12`,
        }),
      );
      runPass(f.c, true);
    },
    released: () =>
      f.hub.comments.filter((x) => x.body.startsWith("Released `fixtures`")),
  };
}

test("IF4.1-IF4.6: after the waiting tasks land and the run ended, the held claim gives way to the next generation on the same branch", () => {
  const f = held("remote");
  f.land();
  // IF4.2: the run still works, so the row waits and nothing is released.
  let row = f.fixtures(runPass(f.c, true));
  assert.equal(f.state().held?.ended, undefined);
  assert.equal(row.phase.kind, "prerequisites");
  assert.equal(
    row.phase.next,
    "cache-build landed. Waits for its worker to stop.",
  );
  assert.equal(row.phase.head, f.pr.head);
  assert.deepEqual(f.released(), []);
  assert.equal(f.state().attempt?.claim, f.claim);
  // IF4.5: once the run ended its turn, the behind PR takes the base first.
  f.end();
  Object.assign(f.pr, {
    behind: true,
    incorporated: false,
    baseHead: "moved",
    mergeable: true,
  });
  const updates: string[] = [];
  f.hub.updateBranch = (_repo, number, head) =>
    void updates.push(`${number} ${head}`);
  row = f.fixtures(runPass(f.c, true));
  assert.equal(row.phase.kind, "base-update");
  assert.deepEqual(updates, [`11 ${f.pr.head}`]);
  assert.deepEqual(f.released(), []);
  assert.equal(f.dispatched.length, 0);
  // GitHub's merge update adds one commit on top of the pushed work.
  const merged = "merge-" + f.pr.head;
  Object.assign(f.pr, { head: merged, behind: false, incorporated: true });
  f.hub.branches.set(branch("fixtures"), merged);
  // IF4.4: the PR from the task's branch isn't adopted; the new claim takes it.
  f.hub.open = [
    {
      number: 11,
      url: f.pr.url,
      repo: slug,
      branch: branch("fixtures"),
      head: merged,
      author: "driver",
    },
  ];
  const report = runPass(f.c, true);
  assert.equal(f.state().attempt?.host, "remote");
  row = f.fixtures(report);
  // IF4.3: one `held` release of generation 1, then a claim of generation 2.
  const [release, ...more] = f.released();
  assert.deepEqual(more, []);
  assert.deepEqual(parseState(release.body, "release"), {
    task: "fixtures",
    generation: 1,
    reason: "held",
  });
  const now = claims(f.hub, slug, f.site()).current!;
  assert.equal(now.generation, 2);
  assert.equal(now.released, false);
  assert.equal(now.branch, branch("fixtures"));
  // IF4.4: the new attempt keeps the branch and the old start, starts from
  // the branch head and lists the prerequisites' commits.
  const a = f.state().attempt!.assignment;
  assert.equal(f.state().attempt?.claim, now.id);
  assert.equal(a.branch, branch("fixtures"));
  assert.equal(a.start, f.start);
  assert.equal(a.existingHead, merged);
  assert.equal(a.generation, 2);
  assert.deepEqual(
    a.prerequisites.map((p) => p.commit),
    [f.c.ledger.read().state.tasks["cache-build"].finished!.commit],
  );
  assert.equal(f.dispatched.length, 1);
  assert.equal(f.dispatched[0].existingHead, merged);
  assert.equal(f.dispatched[0].attempt, a.attempt);
  assert.equal(row.phase.kind, "running");
  assert.equal(f.state().held, undefined);
  // IF4.6: the branch and the PR keep every commit; no ref moved back.
  assert.equal(f.hub.branches.get(branch("fixtures")), merged);
  assert.equal(f.pr.open, true);
  // The next pass follows the same PR under the new claim.
  row = f.fixtures(runPass(f.c, true));
  assert.notEqual(row.phase.kind, "conflict");
  assert.equal(row.pullUrl, f.pr.url);
  assert.equal(f.released().length, 1);
  assert.equal(f.dispatched.length, 1);
});

// The hold ends with the run's turn, and the held PR falls behind main.
function endBehind(f: ReturnType<typeof held>) {
  f.land();
  f.end();
  Object.assign(f.pr, {
    behind: true,
    incorporated: false,
    baseHead: "moved",
    mergeable: true,
  });
  const updates: number[] = [];
  f.hub.updateBranch = (_repo, number) => void updates.push(number);
  return updates;
}

test("MQ2.1: a held PR into a queue base gives way to the next claim with no update", () => {
  const f = held("remote");
  f.hub.queues.set("main", {
    merge_method: f.c.policy.repositories.sdk.method.toUpperCase(),
    grouping_strategy: "ALLGREEN",
  });
  const updates = endBehind(f);
  runPass(f.c, true);
  assert.deepEqual(updates, []);
  assert.equal(f.released().length, 1);
});

test("DR1.2: a pass that selects another task doesn't update a held PR whose hold ended", () => {
  const f = held("remote"),
    updates = endBehind(f);
  const row = f.fixtures(runPass({ ...f.c, only: ["cache-build"] }, true));
  assert.equal(row.phase.kind, "prerequisites");
  assert.equal(
    row.phase.next,
    "cache-build landed. Select fixtures with --only to advance it.",
  );
  assert.deepEqual(updates, []);
  runPass({ ...f.c, only: ["fixtures"] }, true);
  assert.deepEqual(updates, [11]);
});

test("IF4.3: a held release posted by another writer ends the hold", () => {
  const f = held("remote");
  f.land();
  runPass(f.c, true);
  assert.deepEqual(f.released(), []);
  const current = claims(f.hub, slug, f.site()).current!;
  f.hub.poster = "alice";
  releaseClaim(f.hub, slug, f.site(), current, "held");
  f.hub.poster = "driver";
  assert.equal(claims(f.hub, slug, f.site()).current?.released, true);
  // The run still works, but the claim gave way.
  const row = f.fixtures(runPass(f.c, true));
  assert.equal(f.released().length, 1);
  const now = claims(f.hub, slug, f.site()).current!;
  assert.equal(now.generation, 2);
  assert.equal(now.by, "driver");
  assert.equal(row.phase.kind, "running");
});

test("IF4.1, IF4.4: a laptop session passing again after its stop resumes the task on its branch", () => {
  const f = held("local");
  f.land();
  const report = runPass(f.c, true),
    a = report.assignments.find((x) => x.task === "fixtures");
  assert.ok(a);
  assert.equal(a.generation, 2);
  assert.equal(a.branch, branch("fixtures"));
  assert.equal(a.start, f.start);
  assert.equal(a.existingHead, f.pr.head);
  assert.equal(f.released().length, 1);
});

test("IF4.3: an adopted PR's hold ends with a held release, and its author's PR is adopted again", () => {
  const f = held("adopted");
  f.land();
  runPass(f.c, true);
  assert.equal(f.released().length, 1);
  const now = claims(f.hub, slug, f.site()).current!;
  assert.equal(now.generation, 2);
  assert.equal(now.login, "bob");
  assert.equal(f.state().attempt?.host, "adopted");
  assert.equal(f.state().held, undefined);
});

test("IF4.7: a held task stopped by command stays paused until resume, and a resume during the hold leaves it held", () => {
  const f = held("remote");
  f.hub.command(11, "/avoozl stop fixtures", "alice");
  runPass(f.c, true);
  assert.ok(f.state().stopped);
  f.hub.command(11, "/avoozl resume fixtures", "alice");
  let row = f.fixtures(runPass(f.c, true));
  assert.equal(f.state().stopped, undefined);
  assert.equal(row.phase.kind, "prerequisites");
  assert.equal(f.state().attempt?.claim, f.claim);
  f.hub.command(11, "/avoozl stop fixtures", "alice");
  f.land();
  f.end();
  row = f.fixtures(runPass(f.c, true));
  assert.equal(row.phase.kind, "paused");
  assert.deepEqual(f.released(), []);
  assert.equal(f.state().attempt?.claim, f.claim);
  f.hub.command(11, "/avoozl resume fixtures", "alice");
  row = f.fixtures(runPass(f.c, true));
  assert.equal(f.released().length, 1);
  assert.equal(claims(f.hub, slug, f.site()).current?.generation, 2);
  assert.equal(row.phase.kind, "running");
});
