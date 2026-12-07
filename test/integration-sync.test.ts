import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { GitHub, GitHubHttpError, type PullFact } from "../src/github.ts";
import { git } from "../src/source.ts";
import { policy, type Destination, type Policy } from "../src/policy.ts";
import { runPass } from "../src/pass.ts";
import { syncIntegrations } from "../src/sync.ts";
import type { Journal } from "../src/state.ts";
import { Forge, now, pull, settings, setup, slug } from "./epic-fixtures.ts";

const branch = "avoozl-sync/sdk/1";

/**
 * The integration head `develop` holds a sync head only once it is the
 * merge of that head (`merge-<head>`), `fixed` by a person, or listed in
 * the returned set.
 */
function apart(hub: Forge) {
  const holds = new Set<string>(),
    compare = hub.compare.bind(hub);
  hub.compare = (repo, a, tip) =>
    tip === hub.branches.get("develop") && /^(sync-|their-|old-|left)/.test(a)
      ? holds.has(a) || tip === `merge-${a}` || tip === "fixed"
      : compare(repo, a, tip);
  return holds;
}

/** A hub whose integration branch `develop` misses its final base `main`. */
function forge(hub = new Forge(), final = "final-1") {
  const holds = apart(hub);
  hub.branches.set("develop", "int-1");
  hub.branches.set("main", final);
  hub.rewritten.add(`${final}..int-1`);
  const merges: string[][] = [],
    opened: Record<string, string>[] = [],
    landed: string[] = [];
  let answer: string | null = "sync-1";
  hub.syncMerge = (repo, ours, theirs, target, message) => {
    merges.push([
      repo,
      `${ours.branch}@${ours.sha}`,
      `${theirs.branch}@${theirs.sha}`,
      target,
      message,
    ]);
    if (answer) hub.branches.set(target, answer);
    return answer;
  };
  const api = hub.api.bind(hub);
  hub.api = <T>(endpoint: string, method = "GET", body?: unknown): T => {
    if (endpoint !== `repos/${slug}/pulls` || method !== "POST")
      return api<T>(endpoint, method, body);
    const b = body as Record<string, string>;
    opened.push(b);
    hub.pulls.set(
      b.head,
      pull("sync", {
        number: 40,
        url: `https://github.com/${slug}/pull/40`,
        branch: b.head,
        head: hub.branches.get(b.head)!,
        missing: ["test"],
      }),
    );
    return null as T;
  };
  const merge = hub.merge.bind(hub);
  hub.merge = (d: Destination, p: PullFact) => {
    landed.push(`${d.method} ${p.head}`);
    merge(d, hub.pulls.get(p.branch)!);
    hub.pulls.get(p.branch)!.commit = "merge-" + p.head;
  };
  return {
    hub,
    holds,
    merges,
    opened,
    landed,
    conflictNext() {
      answer = null;
    },
    sync: () => hub.pulls.get(branch)!,
  };
}

function rules(over: Record<string, unknown> = {}, final = {}): Policy {
  return policy({
    specsPath: "specs",
    specsBranch: "trunk",
    lenses: { adversarial: "lenses/adversarial.md" },
    runner: "driver",
    repositories: {
      sdk: {
        repository: slug,
        base: "develop",
        checks: ["test"],
        lenses: [],
        method: "squash",
        landing: "auto",
        ...over,
      },
    },
    integrations: { sdk: { base: "main", checks: ["final"], ...final } },
  });
}

function run(
  f: ReturnType<typeof forge>,
  state: Journal,
  p = rules(),
  over: { write?: boolean; land?: boolean; blocker?: string } = {},
) {
  let saves = 0;
  const rows = syncIntegrations(
    {
      hub: f.hub,
      policy: p,
      state,
      write: over.write ?? true,
      land: over.land ?? true,
      save: () => saves++,
      login: "driver",
      blocker: () => over.blocker,
    },
    ["sdk"],
  );
  return { rows, saves, row: rows[0] };
}

const journal = (): Journal => ({
  version: 1,
  epic: "mapping",
  tracking: slug,
  specIssues: {},
  tasks: {},
});

test("a pass syncs the final base into the integration branch through one sync PR", () => {
  const { c, hub } = setup();
  c.policy = {
    ...settings,
    repositories: {
      sdk: { ...settings.repositories.sdk, base: "develop" },
    },
    integrations: {
      sdk: { ...settings.repositories.sdk, base: "main", checks: ["final"] },
    },
  };
  const { merges, opened, landed } = forge(hub, "base");
  const wait = () => runPass(c, true).waits.find((w) => w.task === "sync/sdk");
  assert.equal(wait()?.phase.kind, "checks");
  assert.deepEqual(merges, [
    [slug, "develop@int-1", "main@base", branch, "Sync main into develop"],
  ]);
  assert.deepEqual(
    [opened[0].title, opened[0].head, opened[0].base],
    ["Sync main into develop", branch, "develop"],
  );
  assert.equal(wait()?.phase.kind, "checks");
  hub.pulls.get(branch)!.missing = [];
  assert.equal(wait()?.phase.kind, "landing");
  assert.deepEqual(landed, ["merge sync-1"]);
  hub.branches.set("develop", "merge-sync-1");
  assert.equal(wait(), undefined);
  assert.equal(wait(), undefined);
  assert.equal(opened.length, 1);
  assert.equal(merges.length, 1);
  assert.deepEqual(c.ledger.read().state.syncs?.sdk, {
    n: 1,
    into: "int-1",
    base: "base",
    head: "sync-1",
    done: true,
  });
});

test("an open sync PR keeps its head while the final base moves, and the next sync is number 2", () => {
  const f = forge(),
    state = journal();
  run(f, state);
  f.hub.branches.set("main", "final-2");
  f.hub.rewritten.add("final-2..int-1");
  let { row } = run(f, state);
  assert.deepEqual([row.kind, row.head], ["checks", "sync-1"]);
  assert.equal(f.merges.length, 1);
  f.sync().missing = [];
  run(f, state);
  assert.deepEqual(f.landed, ["merge sync-1"]);
  f.hub.branches.set("develop", "int-2");
  f.hub.rewritten.add("final-2..int-2");
  row = run(f, state).row;
  assert.equal(row.kind, "checks");
  assert.equal(f.merges.at(-1)?.[3], "avoozl-sync/sdk/2");
  assert.deepEqual(f.merges.at(-1)?.slice(1, 3), [
    "develop@int-2",
    "main@final-2",
  ]);
  assert.equal(state.syncs?.sdk.n, 2);
});

test("a sync merges with a merge commit at its pushed head over any destination method", () => {
  for (const method of ["squash", "rebase", "merge"]) {
    const f = forge(),
      state = journal();
    run(f, state, rules({ method }, { method: "squash" }));
    f.sync().missing = [];
    run(f, state, rules({ method }, { method: "squash" }));
    assert.deepEqual(f.landed, ["merge sync-1"]);
  }
});

test("a second epic syncs past another epic's merged sync PR whose branch was deleted", () => {
  const f = forge(),
    state = journal();
  f.hub.pulls.set(
    branch,
    pull("sync", {
      number: 39,
      branch,
      head: "old-sync",
      open: false,
      merged: now,
      commit: "merge-other",
      contained: true,
    }),
  );
  let { row } = run(f, state);
  assert.equal(row.kind, "checks");
  assert.equal(f.merges[0][3], "avoozl-sync/sdk/2");
  assert.equal(f.opened[0].head, "avoozl-sync/sdk/2");
  f.hub.pulls.get("avoozl-sync/sdk/2")!.missing = [];
  row = run(f, state).row;
  assert.equal(row.kind, "landing");
  assert.deepEqual(f.landed, ["merge sync-1"]);
});

test("a person's close of another epic's sync PR pauses every epic on the integration until it reopens", () => {
  for (const kept of [true, false]) {
    const f = forge(),
      state = journal(),
      theirs = pull("sync", {
        number: 39,
        url: `https://github.com/${slug}/pull/39`,
        branch,
        head: "old-sync",
        open: false,
      });
    f.hub.pulls.set(branch, theirs);
    // The closed PR's branch is kept, or deleted.
    if (kept) f.hub.branches.set(branch, "old-sync");
    for (let i = 0; i < 2; i++) {
      const { row } = run(f, state);
      assert.deepEqual([row.task, row.kind], ["sync/sdk", "paused"]);
      assert.match(row.next, /pull\/39 was closed without a merge/);
    }
    assert.deepEqual([f.merges, f.opened, f.landed], [[], [], []]);
    theirs.open = true;
    assert.equal(run(f, state).row.kind, "landing");
    assert.deepEqual(f.landed, ["merge old-sync"]);
  }
});

test("a person's squash of another epic's sync PR stops every epic until the branch holds its head", () => {
  const f = forge(),
    state = journal();
  f.hub.pulls.set(
    branch,
    pull("sync", {
      number: 39,
      url: `https://github.com/${slug}/pull/39`,
      branch,
      head: "old-sync",
      open: false,
      merged: now,
      commit: "squash-other",
      contained: true,
    }),
  );
  f.hub.rewritten.add("old-sync..squash-other");
  f.hub.rewritten.add("old-sync..int-1");
  for (let i = 0; i < 2; i++) {
    const { row } = run(f, state);
    assert.equal(row.kind, "conflict");
    assert.match(
      row.next,
      /landed as squash-ot, which doesn't hold the sync head old-sync/,
    );
  }
  assert.deepEqual([f.merges, f.opened], [[], []]);
  // A person merges the sync head into the branch; the next sync is 2.
  f.hub.branches.set("develop", "merge-old-sync");
  f.hub.rewritten.add("final-1..merge-old-sync");
  assert.equal(run(f, state).row.kind, "checks");
  assert.equal(f.merges[0][3], "avoozl-sync/sdk/2");
});

test("a pushed sync branch whose PR create GitHub refused is every epic's one sync PR", () => {
  const f = forge(),
    a = journal(),
    b = journal(),
    allow = refusePulls(f);
  // Epic A pushes sync 1, and GitHub refuses its PR.
  assert.equal(run(f, a).row.kind, "configuration");
  assert.equal(f.hub.branches.get(branch), "sync-1");
  allow();
  // Epic B opens the PR from A's branch instead of pushing sync 2.
  let { row } = run(f, b);
  assert.deepEqual([row.kind, row.head], ["checks", "sync-1"]);
  assert.deepEqual(
    f.opened.map((o) => o.head),
    [branch],
  );
  assert.equal(f.merges.length, 1);
  // A's next pass and B's find that one PR.
  run(f, a);
  run(f, b);
  assert.equal(f.opened.length, 1);
  f.sync().missing = [];
  row = run(f, a).row;
  assert.equal(row.kind, "landing");
  assert.deepEqual(f.landed, ["merge sync-1"]);
  f.hub.branches.set("develop", "merge-sync-1");
  assert.equal(run(f, b).rows.length, 0);
  assert.equal(f.opened.length, 1);
});

test("a sync branch left with no PR is the sync, and a read-only pass only names it", () => {
  const f = forge(),
    state = journal();
  f.hub.branches.set("avoozl-sync/sdk/3", "left");
  assert.deepEqual(
    run(f, state, rules(), { write: false }).row.kind,
    "dispatch",
  );
  assert.equal(f.opened.length, 0);
  run(f, state);
  assert.deepEqual(f.merges, []);
  assert.deepEqual(
    f.opened.map((o) => o.head),
    ["avoozl-sync/sdk/3"],
  );
  assert.equal(state.syncs?.sdk.n, 3);
});

/** GitHub refuses every PR create until the returned call. */
function refusePulls(f: ReturnType<typeof forge>) {
  const api = f.hub.api.bind(f.hub);
  let refuse = true;
  f.hub.api = <T>(endpoint: string, method = "GET", body?: unknown): T => {
    if (refuse && method === "POST")
      throw new GitHubHttpError(422, "Validation Failed (HTTP 422)");
    return api<T>(endpoint, method, body);
  };
  return () => {
    refuse = false;
  };
}

/** GitHub refuses a PR from a branch the integration head already holds. */
function noEmptyPulls(f: ReturnType<typeof forge>) {
  const api = f.hub.api.bind(f.hub);
  f.hub.api = <T>(endpoint: string, method = "GET", body?: unknown): T => {
    const head = (body as { head?: string } | undefined)?.head;
    if (method === "POST" && head && f.holds.has(f.hub.branches.get(head)!))
      throw new GitHubHttpError(
        422,
        `No commits between develop and ${head} (HTTP 422)`,
      );
    return api<T>(endpoint, method, body);
  };
}

test("a sync branch a person merged with no PR ends that sync, and the next takes the next number", () => {
  const f = forge(),
    state = journal();
  noEmptyPulls(f);
  f.hub.branches.set(branch, "left");
  f.holds.add("left");
  const { row } = run(f, state);
  assert.equal(row.kind, "checks");
  assert.deepEqual(
    [f.merges[0][3], f.opened.map((o) => o.head)],
    ["avoozl-sync/sdk/2", ["avoozl-sync/sdk/2"]],
  );
});

test("a refused sync PR whose branch a person merged leaves every epic with nothing to do", () => {
  const f = forge(),
    a = journal(),
    b = journal();
  noEmptyPulls(f);
  const allow = refusePulls(f);
  assert.equal(run(f, a).row.kind, "configuration");
  allow();
  // A person merges avoozl-sync/sdk/1 into develop by hand.
  f.holds.add("sync-1");
  f.hub.rewritten.delete("final-1..int-1");
  for (const s of [a, b, a]) assert.deepEqual(run(f, s).rows, []);
  assert.deepEqual([f.opened, f.merges.length], [[], 1]);
  assert.equal(a.syncs?.sdk.done, true);
});

test("a closed or open sync PR whose head the integration branch holds ends that sync", () => {
  for (const open of [false, true]) {
    const f = forge(),
      state = journal();
    f.hub.pulls.set(
      branch,
      pull("sync", { number: 39, branch, head: "old-sync", open }),
    );
    f.holds.add("old-sync");
    const { row } = run(f, state);
    assert.equal(row.kind, "checks");
    assert.equal(f.merges[0][3], "avoozl-sync/sdk/2");
    assert.deepEqual(f.landed, []);
  }
});

test("another epic's or a person's open sync PR is the integration's one sync PR", () => {
  const f = forge(),
    state = journal(),
    open = pull("sync", {
      number: 38,
      url: `https://github.com/${slug}/pull/38`,
      branch,
      head: "their-sync",
      missing: ["test"],
    });
  f.hub.pulls.set(branch, open);
  f.hub.open = [
    {
      number: 38,
      url: open.url,
      repo: slug,
      branch,
      head: "their-sync",
      author: "carol",
    },
  ];
  let { row } = run(f, state);
  assert.deepEqual([row.kind, row.head], ["checks", "their-sync"]);
  assert.deepEqual([f.merges, f.opened], [[], []]);
  open.missing = [];
  row = run(f, state).row;
  assert.equal(row.kind, "landing");
  assert.deepEqual(f.landed, ["merge their-sync"]);
  assert.deepEqual(f.merges, []);
});

test("a conflicting merge pushes nothing and holds conflict until a head moves", () => {
  const f = forge(),
    state = journal();
  f.conflictNext();
  let { row, saves } = run(f, state);
  assert.deepEqual([row.task, row.kind], ["sync/sdk", "conflict"]);
  assert.match(
    row.next,
    /main at final-1 doesn't merge cleanly into develop at int-1/,
  );
  assert.equal(f.opened.length, 0);
  assert.equal(f.hub.branches.has(branch), false);
  assert.ok(saves > 0);
  ({ row, saves } = run(f, state));
  assert.equal(row.kind, "conflict");
  assert.equal(saves, 0);
  assert.equal(f.merges.length, 1);
  f.hub.branches.set("develop", "int-2");
  f.hub.rewritten.add("final-1..int-2");
  run(f, state);
  assert.equal(f.merges.length, 2);
  assert.equal(f.merges[1][3], branch);
  // A branch that came to hold the final base ends the conflict.
  f.hub.rewritten.clear();
  assert.deepEqual(run(f, state).rows, []);
  assert.equal(state.syncs?.sdk.conflict, undefined);
});

test("a refused sync push gives configuration with GitHub's message", () => {
  const f = forge();
  f.hub.syncMerge = () => {
    throw Error("remote: Permission to test/sdk.git denied to driver.");
  };
  const { row } = run(f, journal());
  assert.deepEqual(
    [row.kind, row.next],
    [
      "configuration",
      `GitHub refused the sync push to ${branch}: remote: Permission to test/sdk.git denied to driver.`,
    ],
  );
});

test("a sync PR waits for the destination's checks with no lens or review", () => {
  const f = forge(),
    state = journal(),
    seen: Destination[] = [],
    observe = f.hub.observe.bind(f.hub);
  f.hub.observe = (d, ...rest) => (seen.push(d), observe(d, ...rest));
  const p = rules({ lenses: ["adversarial"], reviews: 2 });

  run(f, state, p);
  run(f, state, p);
  assert.deepEqual(
    [seen[0].checks, seen[0].lenses, seen[0].reviews],
    [["test"], [], 0],
  );
});

test("failed checks on the sync head give checks naming them and no merge", () => {
  const f = forge(),
    state = journal();
  run(f, state);
  Object.assign(f.sync(), { missing: [], failed: ["test"] });
  const { row } = run(f, state);
  assert.equal(row.kind, "checks");
  assert.match(row.next, /Required checks failed on sync head sync-1 .*`test`/);
  assert.deepEqual(f.landed, []);
});

test("a task PR about to land keeps the sync PR unmerged and queued", () => {
  const f = forge(),
    state = journal();
  run(f, state);
  f.sync().missing = [];
  const task = `https://github.com/${slug}/pull/12`;
  const { row } = run(f, state, rules(), { blocker: task });
  assert.equal(row.kind, "queued");
  assert.match(row.next, /Waiting for .*pull\/12 to land/);
  assert.deepEqual(f.landed, []);
});

test("the pass queues the sync behind a landing task PR or one rerunning on the integration head", () => {
  const { c, hub } = setup();
  c.policy = {
    ...settings,
    repositories: { sdk: { ...settings.repositories.sdk, base: "develop" } },
    tasks: {},
    integrations: {
      sdk: { ...settings.repositories.sdk, base: "main" },
    },
  };
  hub.branches.set("develop", "int-1");
  hub.rewritten.add("base..int-1");
  apart(hub);
  hub.syncMerge = (_r, _o, _t, target) => (
    hub.branches.set(target, "sync-1"), "sync-1"
  );
  const sync = pull("sync", {
    number: 40,
    url: `https://github.com/${slug}/pull/40`,
    branch,
    head: "sync-1",
    missing: ["test"],
  });
  hub.pulls.set(branch, sync);
  // Open before the first pass, as another epic or a person left it.
  hub.open = [
    {
      number: 40,
      url: sync.url,
      repo: slug,
      branch,
      head: "sync-1",
      author: "carol",
    },
  ];
  const syncRow = () => {
    const r = runPass(c, true);
    return {
      kind: r.waits.find((w) => w.task === "sync/sdk")?.phase,
      task: r.rows.find((t) => t.task === "design")?.phase.kind,
    };
  };
  const [a] = runPass(c, true).assignments;
  const task = pull(a.task, { pending: ["test"], missing: ["test"] });
  hub.pulls.set(a.branch, task);
  sync.missing = [];
  let row = syncRow();
  assert.equal(row.task, "checks");
  assert.equal(row.kind?.kind, "queued");
  assert.match(row.kind!.next, /pull\/11 to land before merging .*pull\/40/);
  // Pending checks on a head that misses the integration head hold nothing.
  task.incorporated = false;
  task.pending = [];
  task.missing = [];
  hub.merge = (_d, p) => {
    throw new GitHubHttpError(409, `merged ${p.head}`);
  };
  hub.updateBranch = () => {};
  row = syncRow();
  assert.notEqual(row.task, "landing");
  assert.equal(row.kind?.kind, "configuration");
  // A task PR whose row is `landing` goes first.
  task.incorporated = true;
  hub.merge = (_d, p) => {
    assert.notEqual(p.head, "sync-1");
  };
  row = syncRow();
  assert.equal(row.task, "landing");
  assert.equal(row.kind?.kind, "queued");
});

test("landing human leaves the sync PR open with human-merge", () => {
  const f = forge(),
    state = journal();
  run(f, state, rules({ landing: "human" }));
  f.sync().missing = [];
  const { row } = run(f, state, rules({ landing: "human" }));
  assert.deepEqual(
    [row.kind, row.next],
    [
      "human-merge",
      `Merge https://github.com/${slug}/pull/40 with a merge commit.`,
    ],
  );
  assert.deepEqual(f.landed, []);
  assert.equal(run(f, state, rules(), { land: false }).row.kind, "human-merge");
});

test("a person's squash gives conflict until the sync head is merged, with no new sync PR", () => {
  const f = forge(),
    state = journal();
  run(f, state);
  Object.assign(f.sync(), {
    missing: [],
    open: false,
    merged: now,
    commit: "squash-1",
    contained: true,
  });
  f.hub.ahead.add("sync-1");
  f.hub.branches.set("develop", "squash-1");
  f.hub.rewritten.add("final-1..squash-1");
  for (let i = 0; i < 2; i++) {
    const { row } = run(f, state);
    assert.equal(row.kind, "conflict");
    assert.match(
      row.next,
      /landed as squash-1, which doesn't hold the sync head sync-1/,
    );
  }
  assert.equal(f.merges.length, 1);
  assert.equal(f.opened.length, 1);
  // A person reconciles by merging the sync head into the branch.
  f.hub.ahead.delete("sync-1");
  f.hub.rewritten.add("sync-1..squash-1");
  f.hub.branches.set("develop", "fixed");
  assert.deepEqual(run(f, state).rows, []);
  assert.equal(state.syncs?.sdk.done, true);
});

test("a person's close gives paused with no new sync PR, and a reopen resumes", () => {
  const f = forge(),
    state = journal();
  run(f, state);
  Object.assign(f.sync(), { missing: [], open: false });
  for (let i = 0; i < 2; i++) {
    const { row } = run(f, state);
    assert.equal(row.kind, "paused");
    assert.match(row.next, /pull\/40 was closed without a merge/);
  }
  assert.equal(f.merges.length, 1);
  assert.equal(f.opened.length, 1);
  f.sync().open = true;
  assert.equal(run(f, state).row.kind, "landing");
});

test("a frozen integration and a shadow integration get no sync PR", () => {
  const f = forge(),
    state = journal();
  state.freeze = { sdk: "int-1" };
  assert.deepEqual(run(f, state).rows, []);
  delete state.freeze;
  assert.deepEqual(
    run(f, state, rules({}, { repository: "team/final" })).rows,
    [],
  );
  assert.deepEqual([f.merges, f.opened], [[], []]);
  assert.equal(run(f, state).row.kind, "checks");
});

test("a held final base, a read-only pass and a lost push answer start no other sync", () => {
  const f = forge(),
    state = journal();
  f.hub.rewritten.clear();
  assert.deepEqual(run(f, state).rows, []);
  f.hub.rewritten.add("final-1..int-1");
  assert.deepEqual(run(f, state, rules(), { write: false }).rows, []);
  assert.equal(f.merges.length, 0);
  // The push answer was lost: the branch is there, the head isn't recorded.
  state.syncs = { sdk: { n: 1, into: "int-1", base: "final-1" } };
  f.hub.branches.set(branch, "sync-1");
  const { row } = run(f, state);
  assert.equal(row.kind, "checks");
  assert.equal(f.merges.length, 0);
  assert.equal(state.syncs.sdk.head, "sync-1");
  // A read-only pass neither opens nor merges the sync PR.
  const g = forge(),
    later = journal();
  g.hub.branches.set(branch, "sync-1");
  later.syncs = {
    sdk: { n: 1, into: "int-1", base: "final-1", head: "sync-1" },
  };
  assert.equal(run(g, later, rules(), { write: false }).row.kind, "dispatch");
  assert.equal(g.opened.length, 0);
  run(g, later);
  g.sync().missing = [];
  assert.equal(run(g, later, rules(), { write: false }).row.kind, "landing");
  assert.deepEqual(g.landed, []);
});

test("a moved sync head and a refused merge or PR give no merge", () => {
  const f = forge(),
    state = journal();
  run(f, state);
  Object.assign(f.sync(), { missing: [], head: "other" });
  assert.equal(run(f, state).row.kind, "conflict");
  f.sync().head = "sync-1";
  f.hub.merge = () => {
    throw new GitHubHttpError(
      405,
      "Required status check is expected (HTTP 405)",
    );
  };
  const { row } = run(f, state);
  assert.deepEqual(
    [row.kind, row.next],
    [
      "configuration",
      `GitHub refused to merge https://github.com/${slug}/pull/40: Required status check is expected (HTTP 405)`,
    ],
  );
  const g = forge();
  const api = g.hub.api.bind(g.hub);
  g.hub.api = <T>(endpoint: string, method = "GET", body?: unknown): T => {
    if (method === "POST")
      throw new GitHubHttpError(422, "Validation Failed (HTTP 422)");
    return api<T>(endpoint, method, body);
  };
  assert.equal(run(g, journal()).row.kind, "configuration");
});

test("syncMerge merges with --no-ff in a clone, pushes without force, and pushes nothing on a conflict", () => {
  const root = mkdtempSync(join(tmpdir(), "avoozl-sync-test-")),
    work = join(root, "work"),
    bare = join(root, "team", "sdk.git"),
    saved = { ...process.env };
  try {
    git(root, ["init", "--quiet", work]);
    git(root, ["init", "--quiet", "--bare", bare]);
    const commit = (file: string, text: string, ...parents: string[]) => {
      writeFileSync(join(work, file), text);
      git(work, ["add", file]);
      const tree = git(work, ["write-tree"]).trim();
      return git(work, [
        "-c",
        "user.name=Test",
        "-c",
        "user.email=test@example.invalid",
        "commit-tree",
        tree,
        ...parents.flatMap((p) => ["-p", p]),
        "-m",
        file,
      ]).trim();
    };
    const base = commit("a.txt", "a\n"),
      task = commit("b.txt", "task\n", base);
    git(work, ["read-tree", base]);
    const final = commit("c.txt", "final\n", base);
    git(work, ["read-tree", base]);
    const clash = commit("b.txt", "other\n", base);
    git(work, [
      "push",
      "--quiet",
      bare,
      `${task}:refs/heads/develop`,
      `${final}:refs/heads/main`,
      `${clash}:refs/heads/clash`,
    ]);
    Object.assign(process.env, {
      GIT_CONFIG_COUNT: "1",
      GIT_CONFIG_KEY_0: `url.file://${root}/.insteadOf`,
      GIT_CONFIG_VALUE_0: "https://github.com/",
    });
    const hub = new GitHub();
    const merged = hub.syncMerge(
      "team/sdk",
      { branch: "develop", sha: task },
      { branch: "main", sha: final },
      branch,
      "Sync main into develop",
      "driver",
    )!;
    assert.equal(
      git(bare, ["rev-parse", `refs/heads/${branch}`]).trim(),
      merged,
    );
    assert.equal(
      git(bare, ["show", "-s", "--format=%P", merged]).trim(),
      `${task} ${final}`,
    );
    assert.equal(
      hub.syncMerge(
        "team/sdk",
        { branch: "develop", sha: task },
        { branch: "clash", sha: clash },
        "avoozl-sync/sdk/2",
        "Sync clash into develop",
        "driver",
      ),
      null,
    );
    assert.throws(() =>
      git(bare, ["rev-parse", "--verify", "refs/heads/avoozl-sync/sdk/2"]),
    );
    // Without force, a push onto another commit is refused.
    assert.throws(
      () =>
        hub.syncMerge(
          "team/sdk",
          { branch: "clash", sha: clash },
          { branch: "main", sha: final },
          branch,
          "Sync main into clash",
          "driver",
        ),
      /rejected|non-fast-forward|fetch first/,
    );
  } finally {
    for (const key of [
      "GIT_CONFIG_COUNT",
      "GIT_CONFIG_KEY_0",
      "GIT_CONFIG_VALUE_0",
    ])
      if (saved[key] === undefined) delete process.env[key];
      else process.env[key] = saved[key];
    rmSync(root, { recursive: true, force: true });
  }
});
