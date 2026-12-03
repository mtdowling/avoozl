import { test } from "node:test";
import assert from "node:assert/strict";
import { GitHub, type PullFact } from "../src/github.ts";
import { runPass } from "../src/pass.ts";
import { progressPR } from "../src/progress.ts";
import { policy } from "../src/policy.ts";
import {
  nextBranchUpdates,
  type UpdateCandidate,
} from "../src/branch-updates.ts";
import type { Journal } from "../src/state.ts";
import { branch, now, pull, settings, setup, slug } from "./epic-fixtures.ts";

// BU6: design's PR #11 is up to date and waits only on `test`, and main's
// rules require `test`.
function armed(over: Record<string, unknown> = {}) {
  const { c, hub } = setup();
  c.policy = policy({
    ...settings,
    tasks: {},
    repositories: { sdk: { ...settings.repositories.sdk, ...over } },
  });
  hub.rules = { checks: ["test"], approvals: 0 };
  runPass(c, true);
  const pr = pull("design", { missing: ["test"] });
  hub.pulls.set(branch("design"), pr);
  return { c, hub, pr };
}
// GitHub merges the head once its checks pass, between passes.
function autoMerge(pr: PullFact) {
  Object.assign(pr, {
    missing: [],
    merged: now,
    contained: true,
    commit: "landed-" + pr.head,
    open: false,
    autoMerge: false,
    merger: { login: "driver", type: "User" },
  });
}

test("BU6.1, BU6.4, BU6.5: an up-to-date head waiting only on checks gets auto-merge pinned to that head, and its merge is verified after GitHub lands it", () => {
  const { c, hub, pr } = armed();
  let merges = 0;
  hub.merge = () => void merges++;
  const row = runPass(c, true).rows[0];
  assert.equal(row.phase.kind, "checks");
  assert.match(row.phase.next, /GitHub merges it once they pass/);
  assert.deepEqual(hub.autoMerges, ["arm PR_design head-design"]);
  assert.deepEqual(c.ledger.read().state.tasks.design.attempt?.armed, {
    head: "head-design",
    id: "PR_design",
    at: now,
  });
  // A second pass on the same head makes no second call.
  runPass(c, true);
  assert.equal(hub.autoMerges.length, 1);
  autoMerge(pr);
  const done = runPass(c, true).rows[0];
  assert.equal(done.phase.kind, "done");
  assert.equal(done.artifact?.commit, "landed-head-design");
  assert.equal(merges, 0);
  assert.equal(hub.autoMerges.length, 1);
  assert.equal(c.ledger.read().state.tasks.design.attempt?.armed, undefined);
});

test("BU6.2: auto-merge waits for rules that require every check and approval the policy requires, and the pass merges instead", () => {
  for (const [rules, over] of [
    [null, {}],
    [{ checks: ["lint"], approvals: 0 }, {}],
    [{ checks: ["test"], approvals: 0 }, { reviews: 1 }],
    [{ checks: ["test"], approvals: 1 }, { reviewers: ["alice"] }],
  ] as const) {
    const { c, hub, pr } = armed(over);
    hub.rules = rules && {
      checks: [...rules.checks],
      approvals: rules.approvals,
    };
    runPass(c, true);
    assert.deepEqual(hub.autoMerges, []);
    pr.missing = [];
    runPass(c, true);
    assert.equal(pr.commit, "landed-head-design");
  }
  // Rules requiring a stale-dismissing approval cover a one-review policy.
  const { c, hub } = armed({ reviews: 1 });
  hub.rules = { checks: ["test"], approvals: 1 };
  runPass(c, true);
  assert.equal(hub.autoMerges.length, 1);
});

test("BU7.1, BU6.4: a review fix round, a steer and a stopped spec each turn auto-merge off", () => {
  let { c, hub, pr } = armed();
  runPass(c, true);
  Object.assign(pr, {
    changes: true,
    sources: [
      { kind: "review", name: "alice", head: pr.head, url: `${pr.url}#r1` },
    ],
  });
  assert.equal(runPass(c, true).rows[0].phase.kind, "repair");
  assert.deepEqual(hub.autoMerges, [
    "arm PR_design head-design",
    "disarm PR_design",
  ]);
  assert.equal(c.ledger.read().state.tasks.design.attempt?.armed, undefined);

  ({ c, hub, pr } = armed());
  runPass(c, true);
  hub.post(11, "/avoozl steer design\nKeep one decoder.", "alice");
  assert.equal(runPass(c, true).rows[0].phase.kind, "repair");
  assert.equal(hub.autoMerges.at(-1), "disarm PR_design");

  ({ c, hub, pr } = armed());
  runPass(c, true);
  hub.tickets[0].labels = [{ name: "avoozl:stopped" }];
  assert.equal(runPass(c, true).rows[0].phase.kind, "paused");
  assert.equal(hub.autoMerges.at(-1), "disarm PR_design");
  // A person who turned auto-merge off on the armed head isn't overruled.
  ({ c, hub, pr } = armed());
  runPass(c, true);
  pr.autoMerge = false;
  runPass(c, true);
  assert.equal(hub.autoMerges.length, 1);
});

test("BU7.2: an armed PR keeps auto-merge through GitHub's update of its branch", () => {
  const { c, hub, pr } = armed();
  const updates: number[] = [];
  hub.updateBranch = (_r, n) => void updates.push(n);
  runPass(c, true);
  Object.assign(pr, {
    incorporated: false,
    behind: true,
    baseHead: "moved",
    mergeable: true,
    pending: [],
  });
  assert.equal(runPass(c, true).rows[0].phase.kind, "base-update");
  assert.deepEqual(updates, [11]);
  assert.deepEqual(hub.autoMerges, ["arm PR_design head-design"]);
});

// BU8: generate (#12) and fixtures (#13) both fall behind main.
function line(p = { ...settings, tasks: {} }) {
  const { c, hub } = setup();
  c.policy = p;
  hub.rules = { checks: ["test"], approvals: 0 };
  const updates: number[] = [];
  hub.updateBranch = (_r, n) => void updates.push(n);
  runPass(c, true);
  const design = pull("design");
  hub.pulls.set(branch("design"), design);
  runPass(c, true);
  assert.equal(runPass(c, true).assignments.length, 2);
  const behind = (n: number, id: string) =>
    pull(id, {
      number: n,
      url: `https://github.com/${slug}/pull/${n}`,
      incorporated: false,
      behind: true,
      baseHead: "moved",
      mergeable: true,
      pending: [],
    });
  const generate = behind(12, "generate"),
    fixtures = behind(13, "fixtures");
  hub.pulls.set(branch("generate"), generate);
  hub.pulls.set(branch("fixtures"), fixtures);
  return { c, hub, updates, generate, fixtures };
}
const kinds = (c: Parameters<typeof runPass>[0]) =>
  Object.fromEntries(
    runPass(c, true).rows.map((r) => [r.task, r.phase.kind]),
  ) as Record<string, string>;

test("GP9.1: Actions gets behind task PRs in landing order, including a human landing, and the driver releases its line", () => {
  const p = policy({
    ...settings,
    repositories: { sdk: { ...settings.repositories.sdk, method: "squash" } },
    tasks: { generate: { landing: "human" } },
  });
  const { c, hub, generate, fixtures, updates } = line(p);
  c.policy = { ...p, workflowBranchUpdates: ["sdk"] };
  // A behind PR on a branch no task claims is never a candidate.
  hub.pulls.set("feature/unrelated", { ...generate, number: 5, id: "PR_x" });
  const plan = () => {
    const candidates: UpdateCandidate[] = [];
    runPass(
      {
        ...c,
        session: undefined,
        worker: undefined,
        onUpdateCandidate: (item) => candidates.push(item),
      },
      false,
    );
    return nextBranchUpdates(candidates, slug).map((u) => u.number);
  };
  runPass(c, true);
  assert.deepEqual(updates, []);
  assert.deepEqual(plan(), [12]);
  generate.missing = ["avoozl/gate"];
  assert.deepEqual(plan(), [12]);
  generate.failed = ["avoozl/gate"];
  assert.deepEqual(plan(), [12]);
  Object.assign(generate, {
    behind: false,
    incorporated: true,
    missing: ["test"],
    failed: [],
  });
  assert.deepEqual(plan(), []);
  // CI on the workflow's new head holds the line until the host confirms it.
  const snap = c.ledger.read();
  const state = structuredClone(snap.state);
  Object.assign(state.tasks.generate.attempt!, {
    host: "remote",
    published: {
      number: generate.number,
      repo: slug,
      branch: branch("generate"),
      head: "before-update",
    },
  });
  c.ledger.save(snap, state, "base");
  assert.deepEqual(plan(), []);
  generate.failed = ["test"];
  assert.deepEqual(plan(), [13]);
  fixtures.mergeable = false;
  assert.deepEqual(plan(), []);
});

test("BU8.1, BU8.3: only the first behind PR in landing order is updated, and the next shows queued naming it until it lands", () => {
  const { c, hub, updates, generate, fixtures } = line();
  const first = runPass(c, true);
  assert.deepEqual(
    first.rows.map((r) => r.task),
    ["design", "generate", "fixtures", "release"],
  );
  assert.deepEqual(updates, [12]);
  const waiting = first.rows.find((r) => r.task === "fixtures")!;
  assert.equal(waiting.phase.kind, "queued");
  assert.match(waiting.phase.next, /Waiting for .*\/pull\/12 to land/);
  // The update under way still holds the line.
  assert.equal(kinds(c).fixtures, "queued");
  // GitHub merged the base into #12; it waits on checks with auto-merge.
  Object.assign(generate, {
    head: "merged-generate",
    incorporated: true,
    behind: false,
    missing: ["test"],
  });
  assert.equal(kinds(c).fixtures, "queued");
  assert.deepEqual(updates, [12]);
  assert.deepEqual(hub.autoMerges, ["arm PR_generate merged-generate"]);
  autoMerge(generate);
  const after = kinds(c);
  assert.equal(after.generate, "done");
  assert.equal(after.fixtures, "base-update");
  assert.deepEqual(updates, [12, 13]);
  assert.equal(fixtures.merged, null);
});

test("BU8.2: the next behind PR is updated once the one ahead drops out", () => {
  const { c, updates, generate } = line();
  runPass(c, true);
  Object.assign(generate, {
    head: "merged-generate",
    incorporated: true,
    behind: false,
    failed: ["test"],
  });
  const after = kinds(c);
  assert.equal(after.generate, "repair");
  assert.equal(after.fixtures, "base-update");
  assert.deepEqual(updates, [12, 13]);
});

test("BU8.2, BU8.4: a pass queues the progress PR behind each task PR that holds its line, and updates it once both land", () => {
  const { c, hub, updates, generate, fixtures } = line({
    ...settings,
    tasks: {},
    progress: "pull",
  });
  const tracked = "avoozl-progress/mapping/0123456789abcdef",
    progress = pull("progress", {
      number: 7,
      id: "PR_7",
      url: `https://github.com/${slug}/pull/7`,
      head: "progress-head",
      incorporated: false,
      behind: true,
      pending: [],
    });
  hub.commits.set("progress-head", {
    sha: "progress-head",
    tree: { sha: "tree" },
    parents: [{ sha: "base" }],
    message: "",
  });
  hub.pulls.set(tracked, progress);
  const list = hub.list.bind(hub);
  hub.list = (<T>(endpoint: string): T[] =>
    endpoint.includes("/pulls?")
      ? ([
          {
            number: 7,
            head: {
              ref: tracked,
              sha: "progress-head",
              repo: { full_name: slug },
            },
            base: { ref: "main" },
            state: "open",
            merged_at: null,
            html_url: progress.url,
          },
        ] as T[])
      : list<T>(endpoint)) as typeof hub.list;
  const snap = c.ledger.read(),
    state = structuredClone(snap.state);
  state.progress = { branch: tracked, head: "progress-head", requested: true };
  c.ledger.save(snap, state, "base");
  c.edits = () => [
    { path: "specs/mapping.md", mode: "100644", content: "ticked" },
  ];
  const wait = () => {
    const r = runPass(c, true).progress as { wait?: string; next?: string };
    return [r.wait, r.next?.match(/pull\/\d+/)?.[0]];
  };
  assert.deepEqual(wait(), ["queued", "pull/12"]);
  assert.deepEqual(updates, [12]);
  // #12 waits only on checks after GitHub's update; it still holds the line.
  Object.assign(generate, {
    head: "merged-generate",
    incorporated: true,
    behind: false,
    missing: ["test"],
  });
  assert.deepEqual(wait(), ["queued", "pull/12"]);
  autoMerge(generate);
  assert.deepEqual(wait(), ["queued", "pull/13"]);
  assert.deepEqual(updates, [12, 13]);
  Object.assign(fixtures, {
    head: "merged-fixtures",
    incorporated: true,
    behind: false,
  });
  autoMerge(fixtures);
  wait();
  assert.deepEqual(updates, [12, 13, 7]);
});

test("BU8.4: the progress PR is updated only when no task PR holds its line, and waits on checks with auto-merge", () => {
  const calls: string[] = [];
  let fact: Partial<PullFact> = { behind: true };
  const hub = {
    list: () => [
      {
        number: 7,
        head: { ref: "avoozl-progress/ship/x", repo: { full_name: "o/r" } },
        base: { ref: "main" },
        state: "open",
        merged_at: null,
        html_url: "https://github.com/o/r/pull/7",
      },
    ],
    commit: () => ({ parents: [{ sha: "tip" }] }),
    observe: () => ({
      ...pull("progress", { number: 7, id: "PR_7", pending: [] }),
      ...fact,
    }),
    strictBase: () => true,
    updateBranch: () => calls.push("update"),
    armMerge: (_d: unknown, p: PullFact) => calls.push(`arm ${p.head}`),
    disarmMerge: (id: string) => calls.push(`disarm ${id}`),
    merge: () => calls.push("merge"),
  } as unknown as GitHub;
  const dest = policy({
      specsPath: "specs",
      specsBranch: "main",
      runner: "driver",
      repositories: {
        self: { repository: "o/r", base: "main", checks: ["test"], reviews: 0 },
      },
    }).repositories.self,
    s = {
      epic: "ship",
      progress: {
        branch: "avoozl-progress/ship/x",
        head: "h",
        requested: true,
      },
    } as Journal;
  const run = (ahead?: string) =>
    progressPR(hub, "o/r", "main", "tip", s, [], true, () => {}, {
      dest: { ...dest, landing: "auto" },
      auto: true,
      ahead,
      cover: () => true,
    });
  assert.equal(
    (run("https://github.com/o/r/pull/12") as { wait: string }).wait,
    "queued",
  );
  assert.deepEqual(calls, []);
  run();
  assert.deepEqual(calls, ["update"]);
  fact = { missing: ["test"] };
  assert.match((run() as { next: string }).next, /GitHub merges/);
  assert.deepEqual(calls, ["update", "arm head-progress"]);
  assert.equal(s.progress?.armed, "head-progress");
  fact = { missing: ["test"], autoMerge: true, changes: true };
  run();
  assert.equal(calls.at(-1), "disarm PR_7");
  assert.equal(s.progress?.armed, undefined);
});

test("BU6.2, BU6.6: the real GitHub layer reads required checks and stale-dismissing approvals, and arms and disarms auto-merge through its API", () => {
  const hub = new GitHub(),
    sent: { endpoint: string; method: string; input: unknown }[] = [];
  hub.optional = <T>() =>
    ({
      required_status_checks: { contexts: ["lint"], checks: [] },
      required_pull_request_reviews: {
        required_approving_review_count: 2,
        dismiss_stale_reviews: false,
      },
    }) as T;
  hub.list = <T>() =>
    [
      {
        type: "required_status_checks",
        parameters: { required_status_checks: [{ context: "test" }] },
      },
      {
        type: "pull_request",
        parameters: {
          required_approving_review_count: 1,
          dismiss_stale_reviews_on_push: true,
        },
      },
    ] as T[];
  assert.deepEqual(hub.branchRules(slug, "main"), {
    checks: ["lint", "test"],
    approvals: 1,
  });
  hub.api = <T>(endpoint: string, method = "GET", input?: unknown): T => {
    sent.push({ endpoint, method, input });
    return { data: {} } as T;
  };
  const d = policy({ ...settings, tasks: {} }).repositories.sdk;
  hub.armMerge(
    { ...d, method: "squash" },
    pull("design", { number: 34, id: "PR_34" }),
  );
  const body = sent[0].input as {
    query: string;
    variables: Record<string, string>;
  };
  assert.equal(sent[0].endpoint, "graphql");
  assert.match(body.query, /enablePullRequestAutoMerge/);
  assert.deepEqual(body.variables, {
    id: "PR_34",
    head: "head-design",
    method: "SQUASH",
    title: "Map design (#34)",
  });
  hub.disarmMerge("PR_34");
  const off = sent[1].input as typeof body;
  assert.equal(sent.length, 2);
  assert.equal(sent[1].endpoint, "graphql");
  assert.match(off.query, /disablePullRequestAutoMerge/);
  assert.deepEqual(off.variables, { id: "PR_34" });
});

test("BU7.3: a PR that closed, merged or had auto-merge turned off gets no disarm call", () => {
  for (const end of [
    { open: false },
    { open: false, merged: now, merger: { login: "alice", type: "User" } },
    { autoMerge: false },
  ]) {
    const { c, hub, pr } = armed();
    runPass(c, true);
    Object.assign(pr, end);
    for (let i = 0; i < 2; i++) runPass(c, true);
    assert.deepEqual(hub.autoMerges, ["arm PR_design head-design"]);
  }
});

test("BU7.1, BU6.4: a steering round turns auto-merge off and keeps it off until the worker pushes", () => {
  const { c, hub, pr } = armed();
  runPass(c, true);
  assert.deepEqual(hub.autoMerges, ["arm PR_design head-design"]);
  hub.post(11, "/avoozl steer design\nKeep one decoder.", "alice");
  for (let i = 0; i < 2; i++)
    assert.equal(runPass(c, true).rows[0].phase.kind, "repair");
  assert.deepEqual(hub.autoMerges, [
    "arm PR_design head-design",
    "disarm PR_design",
  ]);
  pr.head = "head-design-2";
  assert.equal(runPass(c, true).rows[0].phase.kind, "checks");
  assert.equal(hub.autoMerges.at(-1), "arm PR_design head-design-2");
});
