import { test } from "node:test";
import assert from "node:assert/strict";
import { compile, revision } from "../src/plan.ts";
import { runPass, type Context } from "../src/pass.ts";
import { policy } from "../src/policy.ts";
import { Ledger } from "../src/state.ts";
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
