import { test } from "node:test";
import assert from "node:assert/strict";
import { GitHub, type PullFact } from "../src/github.ts";
import { receipt, verifyLanding } from "../src/integration.ts";
import { policy, target, type Destination } from "../src/policy.ts";
import { runPass } from "../src/pass.ts";
import {
  slug,
  now,
  settings,
  Forge,
  setup,
  pull,
  branch,
  restPull,
} from "./epic-fixtures.ts";

const sdk = settings.repositories.sdk;
const dest = (over: Partial<Destination> = {}): Destination => ({
  ...sdk,
  ...over,
});

/** A merged PR whose head held its base and passed `test` by merge time. */
const merged = (over: Partial<PullFact> = {}) =>
  pull("design", {
    merged: now,
    commit: "landed",
    contained: true,
    open: false,
    ...over,
  });

/** A Forge whose landed commit's checks are `result`, still running when `running`. */
function forge(
  result: { failed: string[]; missing: string[] },
  running = false,
) {
  const hub = new Forge();
  hub.pushed.set("landed", result);
  const checks = hub.checks.bind(hub);
  hub.checks = ((d: Destination, head: string) => {
    const r = checks(d, head);
    return head === "landed" && running
      ? {
          ...r,
          runs: result.missing.map((name) => ({
            name,
            head_sha: head,
            status: "in_progress",
            conclusion: null,
            started_at: now,
            completed_at: null,
            id: 1,
          })),
        }
      : r;
  }) as Forge["checks"];
  return hub;
}

const pass = { failed: [], missing: [] };

test("a landing whose head checks finished after the merge verifies by the landed commit's checks", () => {
  const p = merged({ missing: ["test"] });
  const v = verifyLanding(forge(pass), dest(), "start", p);
  assert.ok(v.proof);
  assert.deepEqual(
    v.proof.checkEvidence?.map((e) => e.head),
    ["landed"],
  );
});

test("a landing waits while the landed commit's required checks run", () => {
  const p = merged({ missing: ["test"] });
  const v = verifyLanding(
    forge({ failed: [], missing: ["test"] }, true),
    dest(),
    "start",
    p,
  );
  assert.equal(v.proof, undefined);
  assert.equal(v.wait, true);
  assert.match(v.reason!, /`test` hadn't passed on head head-desi/);
  assert.match(v.reason!, /Waiting for `test` on the landed commit landed/);
});

test("a landing with no result on either commit names the check and both commits", () => {
  const v = verifyLanding(
    forge({ failed: [], missing: ["test"] }),
    dest(),
    "start",
    merged({ missing: ["test"] }),
  );
  assert.equal(v.wait, false);
  assert.equal(
    v.reason,
    "`test` hadn't passed on head head-desi when it merged. Run `test` on the landed commit landed.",
  );
});

test("a failed check is never made up by the landed commit", () => {
  const head = verifyLanding(
    forge(pass),
    dest(),
    "start",
    merged({ failed: ["test"] }),
  );
  assert.equal(head.proof, undefined);
  assert.equal(
    head.reason,
    "Required checks failed on head head-desi: `test`.",
  );
  const landed = verifyLanding(
    forge({ failed: ["test"], missing: [] }),
    dest(),
    "start",
    merged({ missing: ["test"] }),
  );
  assert.equal(
    landed.reason,
    "Required checks failed on the landed commit landed: `test`.",
  );
});

test("a merge without the required approval names the count and the author", () => {
  const v = verifyLanding(
    forge(pass),
    dest({ reviews: 1 }),
    "start",
    merged({ reviewed: false, author: "owner", reviewEvidence: [] }),
  );
  assert.equal(v.proof, undefined);
  assert.equal(
    v.reason,
    `https://github.com/${slug}/pull/11 merged with 0 of the 1 required approvals of head head-desi. A counted approval comes from a writer other than its author, owner.`,
  );
});

test("a rebase landing whose head missed the base verifies by the landed commit, a merge landing doesn't", () => {
  const p = merged({ incorporated: false });
  assert.ok(
    verifyLanding(forge(pass), dest({ method: "rebase" }), "start", p).proof,
  );
  assert.match(
    verifyLanding(forge(pass), dest({ method: "merge" }), "start", p).reason!,
    /a merge destination verifies only a head that holds its base/,
  );
});

test("the pass reports why a merged task PR doesn't verify, and waits on running checks", () => {
  const { c, hub } = setup();
  c.policy = { ...settings, tasks: {} };
  const design = (over: Partial<PullFact>) =>
    hub.pulls.set(
      branch("design"),
      pull("design", {
        merged: now,
        commit: "merged-design",
        contained: true,
        open: false,
        ...over,
      }),
    );
  runPass(c, true);
  design({ missing: ["test"] });
  hub.pushed.set("merged-design", { failed: [], missing: ["test"] });
  const stuck = runPass(c, true).rows[0].phase;
  assert.equal(stuck.kind, "conflict");
  assert.match(stuck.next, /`test` hadn't passed on head head-desi/);
  hub.pushed.set("merged-design", pass);
  assert.equal(runPass(c, true).rows[0].phase.kind, "done");
});

test("a policy accepts the rebase method and names the methods it accepts", () => {
  const rebase = policy({
    ...settings,
    repositories: { sdk: { ...sdk, method: "rebase" } },
    tasks: {},
  });
  assert.equal(target(rebase, "design", "sdk").method, "rebase");
  assert.throws(
    () =>
      policy({
        ...settings,
        repositories: { sdk: { ...sdk, method: "fast-forward" } },
        tasks: {},
      }),
    /Set method to merge, squash or rebase\./,
  );
});

test("GitHub.observe takes a rebase landing with the head's tree as holding its base", () => {
  const d = target(
    policy({
      ...settings,
      repositories: { sdk: { ...sdk, method: "rebase" } },
      tasks: {},
    }),
    "design",
    "sdk",
  );
  const pr = restPull({
    number: 1,
    ref: "task",
    merged: true,
    merge_commit_sha: "rebased-2",
    user: { login: "worker" },
    merged_by: null,
    html_url: `https://github.com/${slug}/pull/1`,
  });
  // The rebased tip's first parent is the other rebased commit, which the
  // head doesn't contain; only the trees match.
  const commits: Record<string, { tree: string; parents: string[] }> = {
    "rebased-2": { tree: "landed-tree", parents: ["rebased-1"] },
    head: { tree: "landed-tree", parents: ["start"] },
  };
  class Api extends GitHub {
    override list<T>(endpoint: string): T[] {
      return (endpoint.includes("/pulls?") ? [pr] : []) as T[];
    }
    override api<T>(endpoint: string): T {
      if (/pulls\/1$/.test(endpoint)) return pr as T;
      if (endpoint.includes("/compare/")) {
        const [from, to] = endpoint.split("/compare/")[1].split("...");
        const ahead =
          (from === "start" && to === "head") ||
          (from === "rebased-2" && to === "main-tip");
        return { status: ahead ? "ahead" : "diverged" } as T;
      }
      throw Error(`Unexpected ${endpoint}`);
    }
    override ref() {
      return "main-tip";
    }
    override commit(_repo: string, sha: string) {
      const c = commits[sha] ?? { tree: sha, parents: [] };
      return {
        sha,
        tree: { sha: c.tree },
        parents: c.parents.map((p) => ({ sha: p })),
        message: "",
      };
    }
    override checks() {
      return {
        runs: [],
        statuses: [],
        sources: [],
        checkEvidence: [],
        missing: [],
        failed: [],
      };
    }
    override writer() {
      return true;
    }
  }
  const p = new Api().observe(d, "task", "start");
  // ES3.2: an early start names the PR's head branch.
  assert.equal(p?.branch, "task");
  assert.equal(p?.incorporated, true);
  assert.equal(p?.contained, true);
});

const person = { login: "owner", type: "User" };

test("a person's merge on a human-landing destination accepts the PR and names what it lacked", () => {
  const v = verifyLanding(
    forge({ failed: [], missing: ["test"] }),
    dest({ landing: "human", reviews: 1 }),
    "start",
    merged({ missing: ["test"], reviewed: false, merger: person }),
  );
  assert.equal(v.proof?.acceptedBy, "owner");
  assert.deepEqual(v.proof?.unmet, ["test", "reviews"]);
  const evidence = receipt("design", slug, v.proof!);
  assert.equal(evidence.acceptedBy, "owner");
  assert.deepEqual(evidence.unmet, ["test", "reviews"]);
});

test("a person's merge of a head behind its base accepts the PR and names the base", () => {
  const v = verifyLanding(
    forge(pass),
    dest({ landing: "human" }),
    "start",
    merged({ incorporated: false, merger: person }),
  );
  assert.equal(v.proof?.acceptedBy, "owner");
  assert.deepEqual(v.proof?.unmet, ["base"]);
});

test("a person's merge that met every condition is verified, not merely accepted", () => {
  const v = verifyLanding(
    forge(pass),
    dest({ landing: "human" }),
    "start",
    merged({ merger: person }),
  );
  assert.equal(v.proof?.acceptedBy, undefined);
});

test("a merge isn't acceptance on an automatic destination, by a bot or the runner, or off the claim", () => {
  const late = { missing: ["test"], reviewed: false };
  const refused = [
    verifyLanding(
      forge({ failed: [], missing: ["test"] }),
      dest({ landing: "auto" }),
      "start",
      merged({ ...late, merger: person }),
    ),
    verifyLanding(
      forge({ failed: [], missing: ["test"] }),
      dest({ landing: "human" }),
      "start",
      merged({ ...late, merger: { login: "queue[bot]", type: "Bot" } }),
    ),
    verifyLanding(
      forge({ failed: [], missing: ["test"] }),
      dest({ landing: "human" }),
      "start",
      merged({ ...late, merger: { login: "Driver", type: "User" } }),
      "driver",
    ),
    verifyLanding(
      forge({ failed: [], missing: ["test"] }),
      dest({ landing: "human" }),
      "base",
      merged({ ...late, head: "base", merger: person }),
    ),
  ];
  for (const v of refused) assert.equal(v.proof, undefined);
});

test("the pass lands a person's merged task PR on a human destination and stores the acceptance", () => {
  const { c, hub } = setup();
  runPass(c, true);
  hub.pulls.set(
    branch("design"),
    pull("design", {
      merged: now,
      commit: "merged-design",
      contained: true,
      open: false,
      missing: ["test"],
      reviewed: false,
      merger: person,
    }),
  );
  const row = runPass(c, true).rows[0];
  assert.equal(row.phase.kind, "done");
  assert.equal(
    row.phase.next,
    "Accepted owner's merge without `test`, `reviews`.",
  );
  assert.equal(row.artifact?.acceptedBy, "owner");
  const stored = c.ledger.read().state.tasks.design.finished;
  assert.deepEqual(stored?.unmet, ["test", "reviews"]);
});

test("the pass accepts a person's merge of a head behind its base and names the base", () => {
  const { c, hub } = setup();
  runPass(c, true);
  hub.pulls.set(
    branch("design"),
    pull("design", {
      merged: now,
      commit: "merged-design",
      contained: true,
      open: false,
      incorporated: false,
      merger: person,
    }),
  );
  const row = runPass(c, true).rows[0];
  assert.equal(row.phase.kind, "done");
  assert.equal(row.phase.next, "Accepted owner's merge without `base`.");
  assert.deepEqual(c.ledger.read().state.tasks.design.finished?.unmet, [
    "base",
  ]);
});
