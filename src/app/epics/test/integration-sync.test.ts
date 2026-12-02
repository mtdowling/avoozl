import { defaultJob, fixedCredentials } from "../../test/github-credentials.ts";
// rc-16.4: the scheduled merge of the default branch into an epic's
// integration branch (RC16.6, design D21), with a fake GitHub that models the
// branch. Nothing here reaches the network.
import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import { GitHubClient } from "../../github/github.ts";
import { syncNeedsYou, syncStep, syncTargets } from "../integration-sync.ts";
import { fixture } from "../../test/fixtures.ts";
import { factsFiles } from "../../test/spec-fixture.ts";
import type { Store } from "../../store/store.ts";
import {
  compared,
  recordMerge,
  type BranchSides,
  type Merge,
} from "./branch-fake.ts";

// The fake GitHub's state.
interface Fake extends BranchSides {
  missing: boolean;
}

const REPO = "example/code";
const BRANCH = "rewrite/x";
const DAY = 24 * 60 * 60 * 1000;
const T0 = Date.parse("2026-11-14T00:00:00Z");
const policy = {
  mode: "single-repo",
  repositories: { [REPO]: { baseBranch: "main" } },
};

// `fresh`: commits on main the branch lacks. `own`: commits on the branch main
// lacks. `conflict`: the merge cannot be made. `mainFiles` / `branchFiles`:
// files each side changed. The only write the fake has is mergeBranch.
function fake(state: Partial<Fake> = {}) {
  const s: Fake = {
    fresh: 0,
    own: 0,
    conflict: false,
    missing: false,
    mainFiles: [],
    branchFiles: [],
    ...state,
  };
  const github = {
    s,
    reads: 0,
    merges: [] as Merge[],
    available: () => true,
    repository: async () => ({ default_branch: "main" }),
    compareCommits: async (_repo: string, base: string, head: string) => {
      github.reads++;
      if (s.missing) throw Object.assign(Error("Not Found"), { status: 404 });
      return compared(s, BRANCH, base, head);
    },
    mergeBranch: async (_repo: string, input: Merge) => {
      recordMerge(github.merges, s, input);
      if (!s.fresh) return null;
      s.fresh = 0;
      s.own++;
      return { sha: "merge-commit" };
    },
  };
  return github;
}

const target = (extra: Record<string, unknown> = {}) => ({
  spec: "rewrite",
  repository: REPO,
  branch: BRANCH,
  sync: "weekly",
  ...extra,
});
const run = (
  store: Store,
  github: ReturnType<typeof fake>,
  targets = [target()],
  now = T0,
) => syncStep(store, github, targets, { policy, now });

test("a branch behind main gets one merge commit through GitHub's merge call", async (t) => {
  const { store } = fixture(t),
    github = fake({ fresh: 3 }),
    step = await run(store, github);
  assert.deepEqual(github.merges, [
    { base: BRANCH, head: "main", message: `Merge main into ${BRANCH}` },
  ]);
  assert.equal(github.s.fresh, 0);
  assert.deepEqual(step.errors, []);
  assert.deepEqual(syncNeedsYou(store), []);
});

test("a diverged branch is merged the same way", async (t) => {
  const { store } = fixture(t),
    github = fake({ fresh: 2, own: 5 });
  await run(store, github);
  assert.equal(github.merges.length, 1);
  assert.equal(github.s.own, 6);
});

test("an up to date branch and a branch only ahead of main are not merged", async (t) => {
  for (const state of [{}, { own: 4 }]) {
    const { store } = fixture(t),
      github = fake(state);
    await run(store, github);
    assert.deepEqual(github.merges, [], JSON.stringify(state));
    assert.ok(github.reads > 0);
  }
});

test("a conflict leaves the branch unchanged and raises one row naming the files", async (t) => {
  const { store } = fixture(t),
    github = fake({
      fresh: 2,
      own: 1,
      conflict: true,
      mainFiles: ["a.js", "b.js"],
      branchFiles: ["b.js", "c.js"],
    }),
    before = structuredClone(github.s);
  const first = await run(store, github);
  assert.deepEqual(github.s, before);
  const rows = syncNeedsYou(store);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].id, `integration-conflict:${REPO}@${BRANCH}`);
  assert.match(rows[0].detail, /b\.js/);
  assert.doesNotMatch(rows[0].detail, /a\.js|c\.js/);
  assert.equal(first.notify.length, 1);
  // The next tick reads the branch but neither merges again nor notifies again.
  const second = await run(store, github, [target()], T0 + 5 * 60 * 1000);
  assert.equal(github.merges.length, 1);
  assert.deepEqual(second.notify, []);
  assert.equal(syncNeedsYou(store).length, 1);
});

test("the row clears when a person has merged main into the branch", async (t) => {
  const { store } = fixture(t),
    github = fake({ fresh: 2, conflict: true });
  await run(store, github);
  assert.equal(syncNeedsYou(store).length, 1);
  github.s.fresh = 0;
  await run(store, github, [target()], T0 + 5 * 60 * 1000);
  assert.deepEqual(syncNeedsYou(store), []);
  assert.equal(github.merges.length, 1);
});

test("the schedule: weekly by default, daily on request, off never", async (t) => {
  const { store } = fixture(t),
    github = fake({ fresh: 1 });
  await run(store, github);
  assert.equal(github.merges.length, 1);
  github.s.fresh = 1;
  await run(store, github, [target()], T0 + 6 * DAY);
  assert.equal(github.merges.length, 1);
  await run(store, github, [target()], T0 + 7 * DAY);
  assert.equal(github.merges.length, 2);
  github.s.fresh = 1;
  await run(store, github, [target({ sync: "daily" })], T0 + 7 * DAY + DAY / 2);
  assert.equal(github.merges.length, 2);
  await run(store, github, [target({ sync: "daily" })], T0 + 8 * DAY);
  assert.equal(github.merges.length, 3);
  const off = fake({ fresh: 1 }),
    other = fixture(t).store;
  await run(other, off, [target({ sync: "off" })]);
  assert.equal(off.reads, 0);
  assert.deepEqual(off.merges, []);
});

test("a missing branch is reported once, not merged, and read again on the next tick", async (t) => {
  const { store } = fixture(t),
    github = fake({ fresh: 1, missing: true }),
    first = await run(store, github);
  assert.deepEqual(github.merges, []);
  assert.equal(first.errors.length, 1);
  assert.match(first.errors[0], new RegExp(BRANCH));
  const again = await run(store, github, [target()], T0 + 5 * 60 * 1000);
  assert.equal(github.reads, 2);
  assert.deepEqual(again.errors, []);
  github.s.missing = false;
  await run(store, github, [target()], T0 + 10 * 60 * 1000);
  assert.equal(github.merges.length, 1);
});

test("a branch named as the default branch is never merged into itself", async (t) => {
  const { store } = fixture(t),
    github = fake({ fresh: 1 }),
    step = await run(store, github, [target({ branch: "main" })]);
  assert.deepEqual(github.merges, []);
  assert.equal(github.reads, 0);
  assert.equal(step.errors.length, 1);
});

test("an unreadable GitHub leaves the standing row and merges nothing", async (t) => {
  const { store } = fixture(t),
    github = fake({ fresh: 1, conflict: true });
  await run(store, github);
  github.compareCommits = async () => {
    throw Error("offline");
  };
  const step = await run(store, github, [target()], T0 + 5 * 60 * 1000);
  assert.equal(github.merges.length, 1);
  assert.equal(syncNeedsYou(store).length, 1);
  assert.match(step.errors[0], /offline/);
});

function plan(
  store: Store,
  spec: string,
  manifest: Parameters<typeof factsFiles>[0],
  extra = {},
) {
  store.put("approvals", {
    id: `approval-${spec}`,
    planId: spec,
    hash: "h",
    files: factsFiles(manifest),
  });
  store.put("plans", {
    id: spec,
    spec,
    approvalId: `approval-${spec}`,
    ...extra,
  });
}
const leaf = (repository?: string) => ({
  kind: "leaf",
  ...(repository ? { repository } : {}),
});

test("the real client merges with POST /merges and compares with a slash in the branch", async () => {
  const seen: [string | undefined, string, unknown][] = [];
  const client = defaultJob(
    "integration",
    new GitHubClient({
      credentials: fixedCredentials("t"),
      apiUrl: "https://api.example.test",
      fetch: async (url, init) => {
        const u = new URL(url);
        seen.push([init?.method, u.pathname, init?.body]);
        return u.pathname.endsWith("/merges")
          ? new Response("", { status: 200 })
          : new Response(JSON.stringify({ ahead_by: 0 }), { status: 200 });
      },
    }),
  );
  await client.compareCommits(REPO, BRANCH, "main");
  assert.equal(
    await client.mergeBranch(REPO, {
      base: BRANCH,
      head: "main",
      message: "m",
    }),
    null,
  );
  assert.deepEqual(seen[0].slice(0, 2), [
    "GET",
    `/repos/${REPO}/compare/rewrite/x...main`,
  ]);
  assert.deepEqual(seen[1].slice(0, 2), ["POST", `/repos/${REPO}/merges`]);
  assert.deepEqual(JSON.parse(String(seen[1][2])), {
    base: BRANCH,
    head: "main",
    commit_message: "m",
  });
});

test("the sync code has no way to rewrite history", () => {
  const text = fs.readFileSync(
    new URL("../integration-sync.ts", import.meta.url),
    "utf8",
  );
  assert.doesNotMatch(text, /force|rebase|--amend|reset|\+refs/i);
  for (const method of [
    "updateRef",
    "deleteBranch",
    "createBranch",
    "putFile",
    "commitFiles",
  ])
    assert.ok(!text.includes(method), method);
});

test("a branch a person already merged takes no more syncs", async (t) => {
  const { store } = fixture(t),
    github = fake({ fresh: 3 });
  store.setMeta("integrationHeads", {
    entries: {
      [`${REPO}@${BRANCH}`]: {
        merged: { pr: 7, url: null, at: "2026-11-14T00:00:00Z" },
      },
    },
    landing: {},
  });
  await run(store, github);
  assert.deepEqual(github.merges, []);
  assert.equal(github.reads, 0);
});
