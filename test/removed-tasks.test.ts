import { test } from "node:test";
import assert from "node:assert/strict";
import { compile, revision } from "../src/plan.ts";
import { runPass, type Context } from "../src/pass.ts";
import { handoff } from "../src/handoff.ts";
import { removedTasks } from "../src/removed.ts";
import { claims, releaseClaim } from "../src/claims.ts";
import { atMinute, branch, now, pull, setup, slug } from "./epic-fixtures.ts";

// §D6: `fixtures` and `cache` are claimed, then a revision renames
// `fixtures` to `samples` and removes `cache`.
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
      "- [ ] `build` Build the mapping (**PARALLEL**)",
      ...tasks,
    ].join("\n"),
  },
});
const before = spec([
    "  - [ ] `fixtures` Write fixtures",
    "    - Fixtures compile.",
    "  - [ ] `cache` Cache unions",
    "    - It caches.",
  ]),
  after = spec([
    "  - [ ] `samples` Write samples",
    "    - Samples compile.",
    "  - [ ] `docs` Document unions",
    "    - The docs build.",
  ]);

function revised(work: boolean) {
  const { c, hub } = setup(before);
  const claimed = runPass(c, true)
    .assignments.map((a) => a.task)
    .sort();
  assert.deepEqual(claimed, ["cache", "fixtures"]);
  const pr = pull("cache", { url: `https://github.com/${slug}/pull/34` });
  if (work) {
    hub.branches.set(branch("cache"), pr.head);
    hub.open = [
      {
        number: 34,
        url: pr.url,
        repo: slug,
        branch: branch("cache"),
        head: pr.head,
        author: "driver",
      },
    ];
  }
  const later: Context = {
    ...c,
    now: atMinute(6),
    plan: compile("mapping", [after]),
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
  return { c: later, hub, pr };
}

test("RC2.1-RC2.3: handoff --json lists each removed task's spec, claim, branch, PR and work", () => {
  const { c, pr } = revised(true);
  assert.deepEqual(handoff(c, "inspect").removed, [
    {
      task: "cache",
      spec: "mapping",
      claim: { generation: 1, login: "driver", released: false },
      branch: branch("cache"),
      pull: pr.url,
      work: true,
    },
    {
      task: "fixtures",
      spec: "mapping",
      claim: { generation: 1, login: "driver", released: false },
      branch: branch("fixtures"),
      pull: null,
      work: false,
    },
  ]);
  // The plan's own tasks are never listed.
  assert.ok(!handoff(c, "inspect").removed.some((r) => r.task === "samples"));
});

test("RC2.4: a pass reports a removed task with an open PR as one conflict wait", () => {
  const { c, pr } = revised(true);
  for (const write of [false, true]) {
    const waits = runPass(c, write).waits.filter((w) =>
      ["cache", "fixtures"].includes(w.task),
    );
    assert.equal(waits.length, 1);
    const [w] = waits;
    assert.equal(w.task, "cache");
    assert.equal(w.phase.kind, "conflict");
    assert.match(w.phase.next, /^cache was removed from mapping/);
    assert.ok(w.phase.next.includes(branch("cache")));
    assert.ok(w.phase.next.includes(pr.url));
  }
});

test("RC2.2: a removed task's branch commits count as work with no PR", () => {
  const { c, hub } = revised(false);
  hub.branches.set(branch("fixtures"), "pushed");
  const listed = handoff(c, "inspect").removed;
  assert.deepEqual(
    listed.map((r) => [r.task, r.work, r.pull]),
    [
      ["cache", false, null],
      ["fixtures", true, null],
    ],
  );
  const [w] = runPass(c, false).waits.filter((x) => x.task === "fixtures");
  assert.equal(w.phase.kind, "conflict");
  assert.ok(w.phase.next.includes(branch("fixtures")));
});

test("RC2.5: a removed task with a verified landing isn't listed or reported", () => {
  const { c, hub } = revised(true);
  const snap = c.ledger.read(),
    state = structuredClone(snap.state);
  state.tasks.cache.finished = {
    task: "cache",
    repository: slug,
    head: "head-cache",
    commit: "landed-cache",
    url: `https://github.com/${slug}/pull/34`,
    at: now,
    checks: [],
    reviews: [],
  };
  c.ledger.save(snap, state, c.tip);
  const before = JSON.stringify(hub.comments);
  assert.deepEqual(
    handoff(c, "inspect").removed.map((r) => r.task),
    ["fixtures"],
  );
  assert.ok(!runPass(c, false).waits.some((w) => w.task === "cache"));
  // The landing stays as stored.
  assert.equal(JSON.stringify(hub.comments), before);
  assert.equal(
    c.ledger.read().state.tasks.cache.finished?.commit,
    "landed-cache",
  );
});

test("RC2.1: an unreleased claim with no stored state counts, a released one doesn't", () => {
  const { c, hub } = revised(false);
  const snap = c.ledger.read(),
    state = structuredClone(snap.state);
  delete state.tasks.cache;
  delete state.tasks.fixtures;
  c.ledger.save(snap, state, c.tip);
  const fixtures = claims(hub, slug, { specIssue: 1, task: "fixtures" })
    .current!;
  releaseClaim(hub, slug, { specIssue: 1, task: "fixtures" }, fixtures);
  assert.deepEqual(handoff(c, "inspect").removed, [
    {
      task: "cache",
      spec: "mapping",
      claim: { generation: 1, login: "driver", released: false },
      branch: branch("cache"),
      pull: null,
      work: false,
    },
  ]);
});

test("RC5.2: finding removed tasks reads no comment and one branch per task", () => {
  const { c, hub } = revised(true);
  const snap = c.ledger.read();
  const calls: string[] = [],
    list = hub.list.bind(hub),
    ref = hub.ref.bind(hub);
  hub.list = <T>(endpoint: string) => (calls.push(endpoint), list<T>(endpoint));
  hub.ref = (repo: string, name: string) => (
    calls.push(`ref ${name}`), ref(repo, name)
  );
  let pullReads = 0;
  const found = removedTasks(
    hub,
    slug,
    c.policy,
    c.plan,
    snap.state,
    snap,
    () => (pullReads++, hub.taskPulls()),
  );
  assert.equal(found.length, 2);
  assert.deepEqual(
    calls.filter((x) => x.includes("/comments")),
    [],
  );
  assert.deepEqual(calls.sort(), [
    `ref ${branch("cache")}`,
    `ref ${branch("fixtures")}`,
  ]);
  assert.equal(pullReads, 2);
});
