import { test } from "node:test";
import assert from "node:assert/strict";
import { GitHub, GitHubHttpError, type PullFact } from "../src/github.ts";
import { integrate } from "../src/integration.ts";
import { runPass } from "../src/pass.ts";
import { progressPR } from "../src/progress.ts";
import { policy } from "../src/policy.ts";
import type { Journal } from "../src/state.ts";
import {
  atMinute,
  branch,
  now,
  progressHub,
  pull,
  settings,
  setup,
  slug,
} from "./epic-fixtures.ts";

// mtdowling/avoozl's App and the strict CI rule it joins.
const app = 6037439;
function rulesHub(
  variable: string | null | Error,
  checks: { context: string; integration_id?: number }[],
  strict = true,
) {
  const hub = new GitHub();
  hub.optional = <T>(endpoint: string) => {
    assert.equal(endpoint, `repos/${slug}/actions/variables/AVOOZL_APP_ID`);
    if (variable instanceof Error) throw variable;
    return (variable === null ? null : { value: variable }) as T;
  };
  hub.list = <T>(endpoint: string) => {
    assert.equal(endpoint, `repos/${slug}/rules/branches/main`);
    return [
      { type: "pull_request", parameters: {} },
      {
        type: "required_status_checks",
        parameters: {
          strict_required_status_checks_policy: strict,
          required_status_checks: [
            { context: "test (ubuntu-latest)", integration_id: 15368 },
            ...checks,
          ],
        },
      },
    ] as T[];
  };
  return hub;
}

test("GP7.1: a base is a gate repo only when a strict rule requires avoozl/gate from the App AVOOZL_APP_ID names", () => {
  const gate = { context: "avoozl/gate", integration_id: app };
  assert.equal(rulesHub(String(app), [gate]).gated(slug, "main"), true);
  assert.equal(rulesHub(`${app}\n`, [gate]).gated(slug, "main"), true);
  // Another producer, no source, no strict checks, no variable or no read.
  assert.equal(
    rulesHub(String(app), [{ ...gate, integration_id: 15368 }]).gated(
      slug,
      "main",
    ),
    false,
  );
  assert.equal(
    rulesHub(String(app), [{ context: "avoozl/gate" }]).gated(slug, "main"),
    false,
  );
  assert.equal(rulesHub(String(app), [gate], false).gated(slug, "main"), false);
  assert.equal(rulesHub(null, [gate]).gated(slug, "main"), false);
  assert.equal(
    rulesHub(new GitHubHttpError(403, "Forbidden"), [gate]).gated(slug, "main"),
    false,
  );
  assert.equal(rulesHub(String(app), []).gated(slug, "main"), false);
});

// design's PR #11 waits on `test`, with reviewers the old rule comparison
// never covered.
function gated(over: Record<string, unknown> = {}) {
  const { c, hub } = setup();
  c.policy = policy({
    ...settings,
    tasks: {},
    repositories: {
      sdk: { ...settings.repositories.sdk, reviewers: ["alice"], ...over },
    },
  });
  hub.gate = true;
  runPass(c, true);
  const pr = pull("design", { missing: ["test"] });
  hub.pulls.set(branch("design"), pr);
  return { c, hub, pr };
}

test("GP7.1: covered() is the one gate test, so a gate repo arms named-reviewer PRs and any other repo's pass merges them", () => {
  for (const gate of [true, false]) {
    const { c, hub, pr } = gated();
    hub.gate = gate;
    assert.equal(runPass(c, true).rows[0].phase.kind, "checks");
    assert.deepEqual(hub.autoMerges, gate ? ["arm PR_design head-design"] : []);
    if (gate) continue;
    pr.missing = [];
    runPass(c, true);
    assert.equal(pr.commit, "landed-head-design");
  }
});

test("GP7.2: in a gate repo the pass turns on auto-merge pinned to a green head instead of merging it", () => {
  const { c, hub, pr } = gated();
  pr.missing = [];
  let merges = 0;
  hub.merge = () => void merges++;
  const row = runPass(c, true).rows[0];
  assert.equal(row.phase.kind, "landing");
  assert.match(row.phase.next, /GitHub auto-merges .* once avoozl\/gate/);
  assert.deepEqual(hub.autoMerges, ["arm PR_design head-design"]);
  assert.equal(
    c.ledger.read().state.tasks.design.attempt?.armed?.head,
    pr.head,
  );
  runPass(c, true);
  assert.equal(hub.autoMerges.length, 1);
  assert.equal(merges, 0);
  // A person who turns auto-merge off gets the merge; the pass doesn't.
  pr.autoMerge = false;
  assert.equal(runPass(c, true).rows[0].phase.kind, "human-merge");
  assert.equal(merges, 0);
});

test("GP7.2: with landing human or without --land nobody turns auto-merge on, and a refusal on a clean head gets the pinned merge", () => {
  for (const ready of [{ landing: "human" }, {}]) {
    const { c, hub, pr } = gated(ready);
    if (!("landing" in ready)) c.land = undefined;
    pr.missing = [];
    runPass(c, true);
    assert.deepEqual(hub.autoMerges, []);
    assert.equal(pr.merged, null);
  }
  const { c, hub, pr } = gated();
  pr.missing = [];
  hub.armMerge = () => {
    throw new GitHubHttpError(422, "Pull request is in clean status");
  };
  runPass(c, true);
  assert.equal(pr.commit, "landed-head-design");
});

test("GP7.2: a gate repo's progress PR gets auto-merge instead of the pass's merge", () => {
  const calls: string[] = [];
  const { hub, dest, journal } = progressHub(calls);
  for (const cover of [true, false]) {
    calls.length = 0;
    const s = journal();
    progressPR(hub, "o/r", "main", "tip", s, [], true, () => {}, {
      dest: { ...dest, landing: "auto" },
      auto: true,
      cover: () => cover,
    });
    assert.deepEqual(calls, cover ? ["arm head-progress"] : ["merge"]);
  }
});

test("GP7.3: a repo with no branch rules keeps the human merge, and final integration PRs keep the SHA-pinned merge", () => {
  const { c, hub, pr } = gated({ landing: "human" });
  hub.gate = false;
  pr.missing = [];
  assert.equal(runPass(c, true).rows[0].phase.kind, "human-merge");
  assert.deepEqual(hub.autoMerges, []);
  assert.equal(pr.merged, null);

  const p = policy({
    ...settings,
    repositories: {
      sdk: { repository: "team/sdk-next", base: "main", checks: ["test"] },
    },
    integrations: {
      sdk: {
        repository: "team/sdk",
        base: "main",
        checks: ["ci"],
        landing: "auto",
      },
    },
  });
  const final = new GitHub(),
    merged: string[] = [];
  final.gated = () => true;
  final.strictBase = () => true;
  final.forkOf = () => true;
  final.compare = () => true;
  final.ref = (repo) => (repo === "team/sdk-next" ? "shadow-head" : "base");
  final.observe = () => pull("integrate", { head: "shadow-head" });
  final.merge = (_d, f) => void merged.push(f.head);
  final.armMerge = () => assert.fail("integration PRs aren't armed");
  const proof = {
    task: "design",
    head: "task-design",
    repository: "team/sdk-next",
    commit: "merged-design",
    url: `https://github.com/${slug}/pull/12`,
    at: now,
  };
  const [assignment] = runPass(setup().c, true).assignments;
  const state = {
    tasks: {
      design: {
        finished: proof,
        attempt: {
          assignment: { ...assignment, destination: p.repositories.sdk },
          session: "one",
          host: "local",
        },
      },
    },
  } as unknown as Journal;
  const [row] = integrate(
    final,
    p,
    state,
    new Map([["design", proof]]),
    true,
    () => {},
  );
  assert.deepEqual([row.state, row.wait], ["ready", "landing"]);
  assert.deepEqual(merged, ["shadow-head"]);
});

test("GP7.4: a task PR whose gate is missing for longer than one sweep gets one dispatch, and an agreeing gate gets none", () => {
  const { c, hub, pr } = gated();
  // The pass holds the head on checks, so the gate should be pending.
  runPass(c, true);
  assert.deepEqual(hub.dispatches, []);
  c.now = atMinute(4);
  runPass(c, true);
  assert.deepEqual(hub.dispatches, []);
  c.now = atMinute(5);
  const report = runPass(c, true);
  assert.deepEqual(hub.dispatches, [slug]);
  assert.ok(
    report.actions.includes("Asked GitHub Actions to run the gate for design"),
  );
  c.now = atMinute(30);
  runPass(c, true);
  assert.deepEqual(hub.dispatches, [slug]);
  // A gate that agrees clears the record, and a new head starts over.
  hub.gates.set(pr.head, "pending");
  runPass(c, true);
  assert.equal(c.ledger.read().state.tasks.design.attempt?.gate, undefined);
  pr.head = "head-design-2";
  hub.gates.set(pr.head, "success");
  runPass(c, true);
  c.now = atMinute(40);
  runPass(c, true);
  assert.deepEqual(hub.dispatches, [slug, slug]);
  // Outside a gate repo the pass never dispatches.
  const other = gated();
  other.hub.gate = false;
  for (const n of [0, 10, 20]) {
    other.c.now = atMinute(n);
    runPass(other.c, true);
  }
  assert.deepEqual(other.hub.dispatches, []);
});

test("GP7.4: the real GitHub layer reads the newest gate status and dispatches the caller on the default branch", () => {
  const hub = new GitHub(),
    sent: [string, string, unknown][] = [];
  hub.list = <T>() =>
    [
      { context: "test", state: "success" },
      { context: "avoozl/gate", state: "pending" },
      { context: "avoozl/gate", state: "success" },
    ] as T[];
  assert.equal(hub.gateStatus(slug, "h"), "pending");
  hub.list = <T>() => [] as T[];
  assert.equal(hub.gateStatus(slug, "h"), null);
  hub.api = <T>(endpoint: string, method = "GET", input?: unknown): T => {
    sent.push([endpoint, method, input]);
    return { default_branch: "trunk" } as T;
  };
  hub.dispatchGate(slug);
  assert.deepEqual(sent, [
    [`repos/${slug}`, "GET", undefined],
    [
      `repos/${slug}/actions/workflows/avoozl.yml/dispatches`,
      "POST",
      { ref: "trunk" },
    ],
  ]);
});
