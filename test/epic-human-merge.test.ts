import { test } from "node:test";
import assert from "node:assert/strict";
import { GitHub, GitHubHttpError, type PullFact } from "../src/github.ts";
import { runPass, type Context } from "../src/pass.ts";
import { policy } from "../src/policy.ts";
import type { UpdateCandidate } from "../src/branch-updates.ts";
import { Evaluation } from "../src/gate.ts";
import {
  acceptsBehindMerge,
  branch,
  folder,
  now,
  openProgress,
  pull,
  settings,
  setup,
  slug,
} from "./epic-fixtures.ts";
import { gate, green } from "./gate-fixtures.ts";

// BU9: main lands by a person's squash merge and has no strict rule.
const human = (over: Record<string, unknown> = {}, extra = {}) =>
  policy({
    ...settings,
    repositories: {
      sdk: {
        ...settings.repositories.sdk,
        landing: "human",
        method: "squash",
        earlyStart: false,
        ...over,
      },
    },
    tasks: {},
    ...extra,
  });
const person = { login: "owner", type: "User" };
const behind = (id: string, over: Partial<PullFact> = {}) =>
  pull(id, {
    incorporated: false,
    behind: true,
    baseHead: "moved",
    mergeable: true,
    pending: [],
    ...over,
  });
// design's PR #11 is behind main, merges cleanly and passes `test`.
function leftAlone(p = human()) {
  const { c, hub } = setup();
  c.policy = p;
  hub.strict = false;
  const updates: number[] = [];
  hub.updateBranch = (_r, n) => void updates.push(n);
  hub.conflictPaths = () => ["docs/guide.md"];
  const [work] = runPass(c, true).assignments;
  const pr = behind("design");
  hub.pulls.set(branch("design"), pr);
  return { c, hub, pr, updates, work };
}
const candidates = (c: Context) => {
  const found: UpdateCandidate[] = [];
  runPass(
    {
      ...c,
      session: undefined,
      worker: undefined,
      onUpdateCandidate: (u) => found.push(u),
    },
    false,
  );
  return found.map((u) => u.number);
};

test("BU9.1, BU9.3: a clean, passing PR behind a non-strict human squash base shows human-merge naming both heads and gets no update", () => {
  const { c, pr, updates } = leftAlone();
  for (let i = 0; i < 2; i++) {
    const [row] = runPass(c, true).rows;
    assert.equal(row.phase.kind, "human-merge");
    assert.equal(row.phase.head, "head-design");
    assert.equal(
      row.phase.next,
      `Merge ${pr.url} at head-design. It misses main at moved, which a person's merge accepts.`,
    );
  }
  assert.deepEqual(updates, []);
  assert.equal(c.ledger.read().state.tasks.design.attempt?.updates, undefined);
});

test("BU9.2: the workflow's branch updater is offered no PR left for a person's merge", () => {
  const { c, hub, pr } = leftAlone();
  c.policy = { ...c.policy, workflowBranchUpdates: ["sdk"] };
  assert.equal(runPass(c, true).rows[0].phase.kind, "human-merge");
  assert.deepEqual(candidates(c), []);
  // On a strict base the same PR is offered, as BU1 requires.
  hub.strict = true;
  assert.deepEqual(candidates(c), [11]);
  assert.equal(runPass(c, true).rows[0].phase.owner, "GitHub Actions");
  hub.strict = false;
  pr.pending = ["test"];
  pr.missing = ["test"];
  assert.equal(runPass(c, true).rows[0].phase.kind, "base-update");
});

test("BU9.2: a PR left for a person's merge, or waiting on GitHub's mergeability, holds no line, so the next behind PR gets the update in that pass", () => {
  for (const [mergeable, row] of [
    [true, "human-merge"],
    [null, "base-update"],
  ] as const)
    nextInLine(mergeable, row);
});
function nextInLine(mergeable: boolean | null, kind: string) {
  const { c, hub, updates } = leftAlone();
  hub.pulls.set(
    branch("design"),
    pull("design", {
      merged: now,
      commit: "merged-design",
      contained: true,
      open: false,
      merger: person,
    }),
  );
  runPass(c, true);
  assert.equal(runPass(c, true).assignments.length, 2);
  const at = (n: number) => ({
    number: n,
    url: `https://github.com/${slug}/pull/${n}`,
  });
  hub.pulls.set(
    branch("generate"),
    behind("generate", { ...at(12), mergeable }),
  );
  // fixtures' `test` hasn't reported, so it still needs the update.
  hub.pulls.set(
    branch("fixtures"),
    behind("fixtures", { ...at(13), missing: ["test"] }),
  );
  const kinds = Object.fromEntries(
    runPass(c, true).rows.map((r) => [r.task, r.phase.kind]),
  );
  assert.equal(kinds.generate, kind);
  assert.equal(kinds.fixtures, "base-update");
  assert.deepEqual(updates, [13]);
}

test("BU9.4: a strict rule or unreadable rules keep the one update, whoever may bypass them", () => {
  const { c, hub, updates } = leftAlone();
  hub.strict = true;
  for (let i = 0; i < 2; i++)
    assert.equal(runPass(c, true).rows[0].phase.kind, "base-update");
  assert.deepEqual(updates, [11]);
});

test("BU9.4: the real GitHub layer counts classic strict checks, a strict ruleset with bypass actors and unreadable rules as strict", () => {
  const forbidden = new GitHubHttpError(403, "Must have admin rights");
  const hub = (
    classic: unknown,
    rules: unknown[] | Error,
    bypass: unknown[] = [],
  ) => {
    const h = new GitHub();
    h.optional = <T>(endpoint: string) => {
      assert.equal(endpoint, `repos/${slug}/branches/main/protection`);
      if (classic instanceof Error) throw classic;
      return classic as T;
    };
    h.list = <T>(endpoint: string) => {
      assert.equal(endpoint, `repos/${slug}/rules/branches/main`);
      if (rules instanceof Error) throw rules;
      return rules as T[];
    };
    h.api = <T>() => ({ bypass_actors: bypass }) as T;
    return h;
  };
  const strict = (on: boolean) => [
    { type: "pull_request", ruleset_id: 1, parameters: {} },
    {
      type: "required_status_checks",
      ruleset_id: 2,
      parameters: { strict_required_status_checks_policy: on },
    },
  ];
  const classic = (on: boolean) => ({
    required_status_checks: { strict: on },
    enforce_admins: { enabled: false },
  });
  // Classic protection that admins may bypass.
  const admins = hub(classic(true), []);
  assert.equal(admins.strictRule(slug, "main"), true);
  assert.equal(admins.strictBase(slug, "main"), false);
  // A strict ruleset with a bypass actor.
  const bypassed = hub(null, strict(true), [{ actor_type: "RepositoryRole" }]);
  assert.equal(bypassed.strictRule(slug, "main"), true);
  assert.equal(bypassed.strictBase(slug, "main"), false);
  // Rules it can't read.
  assert.equal(hub(forbidden, []).strictRule(slug, "main"), true);
  assert.equal(hub(null, forbidden).strictRule(slug, "main"), true);
  // No strict rule anywhere.
  assert.equal(hub(null, strict(false)).strictRule(slug, "main"), false);
  assert.equal(hub(classic(false), []).strictRule(slug, "main"), false);
});

test("BU9.6, §D7: a merge destination, a spec PR and the progress PR still get updates", () => {
  for (const over of [{ method: "merge" }, { landing: "auto" }]) {
    const other = leftAlone(human(over));
    assert.equal(runPass(other.c, true).rows[0].phase.kind, "base-update");
    assert.deepEqual(other.updates, [11]);
  }
  // A rebase destination is a person's merge too.
  const rebase = leftAlone(human({ method: "rebase" }));
  assert.equal(runPass(rebase.c, true).rows[0].phase.kind, "human-merge");
  assert.deepEqual(rebase.updates, []);

  const { c, hub, updates } = leftAlone(human({}, { progress: "pull" }));
  hub.specs = [
    {
      number: 36,
      branch: "spec/mapping-limits",
      head: "spec-head",
      paths: ["specs/mapping.md"],
      added: false,
    },
  ];
  hub.pulls.set(
    "spec/mapping-limits",
    behind("spec", {
      number: 36,
      url: `https://github.com/${slug}/pull/36`,
      head: "spec-head",
    }),
  );
  const tracked = "avoozl-progress/mapping/0123456789abcdef",
    progress = behind("progress", {
      number: 7,
      id: "PR_7",
      url: `https://github.com/${slug}/pull/7`,
      head: "progress-head",
    });
  hub.pulls.set(tracked, progress);
  openProgress(c, hub, tracked, progress);
  c.edits = () => [
    { path: "specs/mapping.md", mode: "100644", content: "ticked" },
  ];
  const report = runPass(c, true);
  assert.equal(report.rows[0].phase.kind, "human-merge");
  // design holds no line, so the progress PR isn't queued behind it.
  assert.deepEqual(updates.sort(), [36, 7].sort());
});

test("BU9.5: a conflicting PR still gets one conflict round, and a pending or failed check gets no human-merge row", () => {
  const { c, pr, updates } = leftAlone();
  pr.mergeable = false;
  const conflict = runPass(c, true);
  assert.equal(conflict.rows[0].phase.kind, "repair");
  assert.ok(conflict.actions.includes("Requested a conflict round for design"));
  runPass(c, true);
  const rounds = Object.values(
    c.ledger.read().state.tasks.design.attempt?.repairs ?? {},
  ).filter((r) => r.sources?.[0]?.kind === "conflict");
  assert.equal(rounds.length, 1);
  assert.deepEqual(updates, []);
});

test("BU9.1, BU9.2: while GitHub computes mergeability the pass waits with no update, no updater candidate and no hold, then decides", () => {
  const { c, pr, updates } = leftAlone();
  pr.mergeable = null;
  for (let i = 0; i < 2; i++) {
    const [row] = runPass(c, true).rows;
    assert.equal(row.phase.kind, "base-update");
    assert.match(row.phase.next, /Waiting for GitHub to say whether main/);
  }
  assert.deepEqual(updates, []);
  c.policy = { ...c.policy, workflowBranchUpdates: ["sdk"] };
  assert.deepEqual(candidates(c), []);
  pr.mergeable = true;
  assert.equal(runPass(c, true).rows[0].phase.kind, "human-merge");
  pr.mergeable = false;
  assert.equal(runPass(c, true).rows[0].phase.kind, "repair");
  assert.deepEqual(updates, []);
});

test("BU9.1, BU9.5: a PR that misses any other human-merge condition isn't left for the merge", () => {
  const { c, pr, work } = leftAlone();
  const kind = (facts: Partial<PullFact>) => {
    Object.assign(
      pr,
      behind("design", {
        head: `head-${Object.keys(facts).join("-")}`,
        body: null,
      }),
      facts,
    );
    return runPass(c, true).rows[0].phase.kind;
  };
  for (const facts of [
    { pending: ["test"], missing: ["test"] },
    { missing: ["test"] },
    { failed: ["test"] },
    { behind: false },
    { draft: true },
    { reviewed: false },
    { body: `Fixes #${work.specIssue}` },
  ] as Partial<PullFact>[])
    assert.notEqual(kind(facts), "human-merge", JSON.stringify(facts));
  // The gate only mirrors the row, so its own missing status doesn't count.
  assert.equal(kind({ missing: ["avoozl/gate"] }), "human-merge");
});

test("BU9.1: a review that still requests changes after the worker pushed keeps the PR from human-merge", () => {
  const { c, pr } = leftAlone();
  const review = {
    kind: "review",
    name: "alice",
    head: pr.head,
    url: `${pr.url}#pullrequestreview-1`,
  };
  Object.assign(pr, { changes: true, sources: [review] });
  assert.equal(runPass(c, true).rows[0].phase.kind, "repair");
  pr.head = "pushed";
  assert.notEqual(runPass(c, true).rows[0].phase.kind, "human-merge");
  Object.assign(pr, { changes: false, sources: [] });
  assert.equal(runPass(c, true).rows[0].phase.kind, "human-merge");
});

test("BU9.1, BU3.2: a head after a conflict round needs the worker's resolution comment before it is left for the merge", () => {
  const { c, hub, pr } = leftAlone();
  pr.mergeable = false;
  assert.equal(runPass(c, true).rows[0].phase.kind, "repair");
  let explained = false;
  hub.resolution = () => explained;
  // The worker's head holds the round's base, and main moved on again.
  Object.assign(pr, { head: "resolved", baseHead: "moved-again" });
  pr.mergeable = true;
  assert.notEqual(runPass(c, true).rows[0].phase.kind, "human-merge");
  explained = true;
  assert.equal(runPass(c, true).rows[0].phase.kind, "human-merge");
});

test("BU9.1: an authoring task's PR waits for its sign-off before it is left for the merge", () => {
  const { c, hub } = setup({
    ...folder,
    files: {
      "mapping.md":
        "---\nrepo: sdk\n---\n# Mapping\n## Tasks\n- [ ] `write` Write the [runtime](runtime.md) spec\n  - A reviewer can read it.\n",
    },
  });
  c.policy = human();
  hub.strict = false;
  runPass(c, true);
  hub.pulls.set(branch("write"), behind("write"));
  hub.updateBranch = () => {};
  let signed = false;
  hub.manualSigner = () => signed;
  assert.notEqual(runPass(c, true).rows[0].phase.kind, "human-merge");
  signed = true;
  assert.equal(runPass(c, true).rows[0].phase.kind, "human-merge");
});

test("BU9.5: a read that can't send a conflict round, such as the gate's, never leaves a conflicting PR for the merge", () => {
  const { c, hub } = green(human());
  hub.strict = false;
  const pr = hub.pulls.get(branch("design"))!;
  Object.assign(pr, behind("design"));
  assert.equal(runPass(c, true).rows[0].phase.kind, "human-merge");
  // The base moves into a conflict, and the gate reads before the owner.
  pr.mergeable = false;
  const read = { ...c, session: undefined, worker: undefined };
  assert.notEqual(runPass(read, false).rows[0].phase.kind, "human-merge");
  const [v] = new Evaluation(gate(c)).run([11]);
  assert.notEqual(v.state, "success");
});

test("BU9.3, §D7: the gate posts success on the behind head, and a person's merge of it verifies with base unmet", () => {
  const { c, hub } = green(human());
  hub.strict = false;
  const pr = hub.pulls.get(branch("design"))!;
  Object.assign(pr, {
    incorporated: false,
    behind: true,
    baseHead: "moved",
    mergeable: true,
    pending: [],
  });
  assert.equal(runPass(c, true).rows[0].phase.kind, "human-merge");
  const [v] = new Evaluation(gate(c)).run([11]);
  assert.deepEqual(
    [v.head, v.state, v.pass, v.posted],
    ["head-design", "success", "human-merge", true],
  );
  assert.match(hub.posts[0], /^head-design success /);
  Object.assign(pr, {
    merged: now,
    commit: "merged-design",
    contained: true,
    open: false,
    merger: person,
  });
  acceptsBehindMerge(c);
});
