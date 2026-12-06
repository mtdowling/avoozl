import assert from "node:assert/strict";
import test from "node:test";
import { runPass } from "../src/pass.ts";
import { policy } from "../src/policy.ts";
import {
  GitHubHttpError,
  type PullFact,
  type PullStack,
} from "../src/github.ts";
import { branch, pull, settings, setup, slug } from "./epic-fixtures.ts";

// SK5, §D5, §D8: design's PR #11 is the bottom of a stack, and generate's
// PR #12 is stacked on it. Both pass their own checks.
const url = (n: number) => `https://github.com/${slug}/pull/${n}`;
const stackOf = (position: number, size: number): PullStack => ({
  number: 7,
  position,
  size,
  base: "main",
});
const row = (r: ReturnType<typeof runPass>, task: string) =>
  r.rows.find((x) => x.task === task)!;

function stack({ gate = true, repo = {}, remote = false } = {}) {
  const { c, hub } = setup();
  if (remote) {
    // Each run names its PR on lookup.
    delete c.session;
    c.worker = {
      call: (operation, a) => ({
        state: "accepted",
        id: `run-${a.task}`,
        ...(operation === "lookup" && hub.pulls.has(branch(a.task))
          ? { pullUrl: hub.pulls.get(branch(a.task))!.url }
          : {}),
      }),
    };
    hub.published = (_d, u) => {
      const p = [...hub.pulls.values()].find((x) => x.url === u)!;
      return { number: p.number, repo: slug, branch: p.branch, head: p.head };
    };
  }
  c.policy = policy({
    ...settings,
    tasks: {},
    repositories: {
      sdk: { ...settings.repositories.sdk, method: "squash", ...repo },
    },
  });
  hub.rules = [{ type: "non_fast_forward" }];
  c.stackTool = () => true;
  runPass(c, true);
  const design = pull("design", {
    number: 11,
    url: url(11),
    base: "main",
    stack: null,
    missing: ["test"],
  });
  hub.pulls.set(branch("design"), design);
  runPass(c, true);
  assert.equal(
    c.ledger.read().state.tasks.generate!.attempt!.assignment.stack?.task,
    "design",
  );
  const pr = pull("generate", {
    number: 12,
    url: url(12),
    base: branch("design"),
    stack: stackOf(2, 2),
    baseHead: design.head,
  });
  hub.pulls.set(branch("generate"), pr);
  Object.assign(design, { missing: [], stack: stackOf(1, 2) });
  hub.gate = gate;
  // SK5.6: no pass merges a stacked PR with `PUT .../merge`.
  const merges: number[] = [];
  hub.merge = (_d, p) => void merges.push(p.number);
  return { c, hub, design, pr, merges };
}

const puts = (hub: ReturnType<typeof stack>["hub"]) =>
  hub.mergeAsync.filter((m) => m.method === "PUT");
const gets = (hub: ReturnType<typeof stack>["hub"]) =>
  hub.mergeAsync.filter((m) => m.method === "GET");

test("SK5.1, SK5.2, SK5.3: with the gate required, one merge-async names the middle PR at its tested head, and the next pass reads its result once", () => {
  const { c, hub, pr, merges } = stack();
  const r = runPass(c, true);
  assert.equal(row(r, "design").phase.kind, "landing");
  assert.equal(row(r, "generate").phase.kind, "landing");
  assert.deepEqual(puts(hub), [
    {
      method: "PUT",
      endpoint: `repos/${slug}/pulls/12/merge-async`,
      input: {
        merge_method: "squash",
        merge_action: "direct_merge",
        sha: pr.head,
      },
    },
  ]);
  assert.deepEqual(c.ledger.read().state.tasks.generate!.attempt!.stackMerge, {
    heads: ["head-design", "head-generate"],
    head: pr.head,
    at: c.now,
    number: 12,
    url: pr.url,
    uuid: "uuid-1",
    state: "pending",
  });
  hub.asyncResults.set("uuid-1", { status: "pending", details: {} });
  const next = runPass(c, true);
  assert.equal(
    row(next, "generate").phase.next,
    `GitHub is merging the stack up to ${pr.url}.`,
  );
  // One request per set of heads, and one result read a pass.
  assert.equal(puts(hub).length, 1);
  assert.deepEqual(
    gets(hub).map((m) => m.endpoint),
    [`repos/${slug}/pulls/12/merge-async/uuid-1`],
  );
  // A read-only pass reads no result and sends no request.
  runPass(c, false);
  assert.equal(hub.mergeAsync.length, 2);
  // SK5.3: `enqueued` is no landing.
  hub.asyncResults.set("uuid-1", { status: "enqueued", details: {} });
  const queued = runPass(c, true);
  assert.equal(row(queued, "generate").phase.kind, "landing");
  assert.equal(c.ledger.read().state.tasks.generate!.finished, undefined);
  assert.equal(puts(hub).length, 1);
  // SK5.6: no `PUT .../merge`, no `bypass_rules`, no auto-merge.
  assert.deepEqual(merges, []);
  assert.deepEqual(hub.autoMerges, []);
  assert.ok(
    hub.mergeAsync.every(
      (m) => !JSON.stringify(m.input ?? {}).includes("bypass"),
    ),
  );
});

test("SK5.1: without the gate, merge-async names only the bottom PR, and the PR above stays stacked", () => {
  const { c, hub, design, merges } = stack({ gate: false });
  const r = runPass(c, true);
  assert.equal(row(r, "design").phase.kind, "landing");
  assert.equal(row(r, "generate").phase.kind, "stacked");
  assert.deepEqual(puts(hub), [
    {
      method: "PUT",
      endpoint: `repos/${slug}/pulls/11/merge-async`,
      input: {
        merge_method: "squash",
        merge_action: "direct_merge",
        sha: design.head,
      },
    },
  ]);
  assert.deepEqual(merges, []);
  assert.deepEqual(hub.autoMerges, []);
});

test("SK5.1: a PR above the bottom that GitHub doesn't show in the stack stays stacked", () => {
  const { c, hub, pr } = stack();
  pr.stack = null;
  assert.equal(row(runPass(c, true), "generate").phase.kind, "stacked");
  assert.equal(puts(hub)[0]?.endpoint, `repos/${slug}/pulls/11/merge-async`);
});

test("SK5.1: a PR above a bottom that isn't landing stays stacked, and nothing merges", () => {
  const { c, hub, design } = stack();
  design.missing = ["test"];
  const r = runPass(c, true);
  assert.equal(row(r, "design").phase.kind, "checks");
  assert.equal(row(r, "generate").phase.kind, "stacked");
  assert.deepEqual(hub.mergeAsync, []);
  // SK5.6: a bottom in a stack waiting on checks gets no auto-merge.
  assert.deepEqual(hub.autoMerges, []);
});

test("SK5.1, SK5.2: a queue base takes the stack with merge_queue and no method", () => {
  const { c, hub, pr } = stack();
  hub.queues.set("main", {
    merge_method: "SQUASH",
    grouping_strategy: "ALLGREEN",
  } as never);
  runPass(c, true);
  assert.deepEqual(
    puts(hub).map((m) => m.input),
    [{ merge_action: "merge_queue", sha: pr.head }],
  );
});

test("SK5.3: a 409 stores the UUID GitHub returns", () => {
  const { c, hub } = stack(),
    api = hub.api.bind(hub);
  hub.api = <T>(endpoint: string, method = "GET", input?: unknown): T => {
    if (method === "PUT" && endpoint.endsWith("/merge-async")) {
      hub.mergeAsync.push({ method, endpoint, input });
      throw new GitHubHttpError(
        409,
        "Conflict (HTTP 409)",
        JSON.stringify({ details: { uuid: "uuid-9" } }),
      );
    }
    return api<T>(endpoint, method, input);
  };
  runPass(c, true);
  const sent = c.ledger.read().state.tasks.generate!.attempt!.stackMerge!;
  assert.equal(sent.uuid, "uuid-9");
  assert.equal(sent.state, "pending");
  hub.asyncResults.set("uuid-9", { status: "pending", details: {} });
  runPass(c, true);
  assert.equal(puts(hub).length, 1);
  assert.deepEqual(
    gets(hub).map((m) => m.endpoint),
    [`repos/${slug}/pulls/12/merge-async/uuid-9`],
  );
});

test("SK5.3: a 404 result leaves the PRs' merge state to their reads, and asks no second time for the same heads", () => {
  const { c, hub, pr } = stack();
  runPass(c, true);
  // GitHub dropped the result; the PR reads show both still open.
  const r = runPass(c, true),
    x = row(r, "generate");
  assert.equal(x.phase.kind, "human-merge");
  assert.equal(
    x.phase.next,
    `GitHub has no result for the merge of the stack up to ${pr.url} at ${pr.head}, which is still open. Push a new head in the stack, or merge it by hand.`,
  );
  assert.equal(
    c.ledger.read().state.tasks.generate!.attempt!.stackMerge!.state,
    "expired",
  );
  runPass(c, true);
  assert.equal(puts(hub).length, 1);
  assert.equal(gets(hub).length, 1);
});

/**
 * GitHub squashed design onto main as `squash-design`, then generate as
 * `squash-generate`, whose first parent is `squash-design` unless `over`
 * says otherwise. Returns the next pass.
 */
function squashed(over: Partial<PullFact> = {}, below: Partial<PullFact> = {}) {
  const s = stack();
  runPass(s.c, true);
  const merged = {
    merged: s.c.now,
    open: false,
    contained: true,
    merger: { login: "driver", type: "User" },
  };
  Object.assign(s.design, merged, { commit: "squash-design" }, below);
  Object.assign(
    s.pr,
    merged,
    {
      commit: "squash-generate",
      base: "main",
      baseHead: "squash-design",
      incorporated: false,
      behind: true,
    },
    over,
  );
  // A head only design's new head contains.
  s.hub.ahead.add("head-design-2");
  return { ...s, r: runPass(s.c, true) };
}

test("SK5.3, SK5.4: a merged stack shows in the PR reads, and two squash commits give two verified landings", () => {
  const { c, r } = squashed();
  assert.equal(row(r, "design").phase.kind, "done");
  assert.equal(row(r, "generate").phase.kind, "done");
  const tasks = c.ledger.read().state.tasks;
  assert.equal(tasks.design!.finished!.commit, "squash-design");
  assert.equal(tasks.generate!.finished!.commit, "squash-generate");
});

const merge = (p: PullFact, commit: string, over: Partial<PullFact> = {}) =>
  Object.assign(p, {
    merged: p.created,
    open: false,
    contained: true,
    commit,
    merger: { login: "driver", type: "User" },
    ...over,
  });

test("SK5.4: on a queue base, every PR the stack merge lands verifies, the bottom included", () => {
  const { c, hub, design, pr } = stack();
  hub.queues.set("main", {
    merge_method: "SQUASH",
    grouping_strategy: "ALLGREEN",
  } as never);
  runPass(c, true);
  assert.equal(puts(hub).length, 1);
  // The queue's merge commits pass the destination's checks.
  for (const sha of ["squash-design", "squash-generate"])
    hub.pushed.set(sha, { failed: [], missing: [] });
  merge(design, "squash-design");
  merge(pr, "squash-generate", {
    base: "main",
    baseHead: "squash-design",
    incorporated: false,
    behind: true,
  });
  const r = runPass(c, true);
  assert.equal(
    row(r, "design").phase.kind,
    "done",
    row(r, "design").phase.next,
  );
  assert.equal(row(r, "generate").phase.kind, "done");
});

test("SK5.4: a PR below read merged one pass before the PR above still vouches for its squash", () => {
  const { c, design, pr } = stack();
  runPass(c, true);
  merge(design, "squash-design");
  const first = runPass(c, true);
  assert.equal(row(first, "design").phase.kind, "done");
  merge(pr, "squash-generate", {
    base: "main",
    baseHead: "squash-design",
    incorporated: false,
    behind: true,
  });
  const r = runPass(c, true);
  assert.equal(
    row(r, "generate").phase.kind,
    "done",
    row(r, "generate").phase.next,
  );
  assert.equal(
    c.ledger.read().state.tasks.generate!.finished!.commit,
    "squash-generate",
  );
});

for (const [why, over, below] of [
  ["whose first parent is no squash of the PR below", { baseHead: "x" }, {}],
  // design landed a fix that generate's head never took in.
  ["whose head misses the PR below's head", {}, { head: "head-design-2" }],
  [
    "whose head has no commit past its claim start",
    { head: "head-design" },
    {},
  ],
] as const)
  test(`SK5.4: a squash ${why} doesn't verify on the head's checks`, () => {
    const { c, r } = squashed(over, below);
    assert.equal(row(r, "design").phase.kind, "done");
    assert.notEqual(row(r, "generate").phase.kind, "done");
    assert.equal(c.ledger.read().state.tasks.generate!.finished, undefined);
  });

test("SK5.3: a failed request shows its message on the named PR's row, and the next waits for a new head", () => {
  const { c, hub, pr } = stack();
  hub.asyncAnswer = {
    status: "failed",
    details: { message: "Stack needs to be rebased" },
  };
  runPass(c, true);
  const r = runPass(c, true),
    x = row(r, "generate");
  assert.equal(x.phase.kind, "human-merge");
  assert.equal(
    x.phase.next,
    `GitHub didn't merge the stack up to ${pr.url} at ${pr.head}: Stack needs to be rebased. Push a new head in the stack, or merge it by hand.`,
  );
  assert.equal(row(r, "design").phase.kind, "landing");
  // Neither the same heads nor the bottom alone are asked again.
  assert.equal(puts(hub).length, 1);
  // A new head in the chain gets a new request.
  pr.head = "head-generate-2";
  hub.asyncAnswer = { status: "pending", details: { uuid: "uuid-2" } };
  runPass(c, true);
  assert.equal(puts(hub).length, 2);
  assert.deepEqual(puts(hub)[1].input, {
    merge_method: "squash",
    merge_action: "direct_merge",
    sha: "head-generate-2",
  });
});

for (const [why, change] of [
  ["moved", { head: "moved" }],
  ["closed", { open: false }],
  ["turned draft", { draft: true }],
  ["failing", { failed: ["test"] }],
] as const)
  test(`SK5.1: a PR ${why} on its fresh read isn't merged`, () => {
    const { c, hub, pr } = stack(),
      observe = hub.observe.bind(hub);
    let reads = 0;
    hub.observe = (...args: Parameters<typeof hub.observe>) => {
      const p = observe(...args);
      if (p === pr && ++reads > 1) return { ...p, ...change } as PullFact;
      return p;
    };
    runPass(c, true);
    assert.deepEqual(puts(hub), []);
  });

test("SK5.1, IS5.4: a claim ref gone below the named PR stops the stack merge", () => {
  const { c, hub } = stack(),
    api = hub.api.bind(hub);
  hub.api = <T>(endpoint: string, method?: string, input?: unknown) => {
    const out = api<T>(endpoint, method, input);
    if (endpoint.includes("/git/matching-refs/avoozl/"))
      hub.dropClaim("design");
    return out;
  };
  runPass(c, true);
  assert.deepEqual(puts(hub), []);
});

test("SK5.1: a spec revision that moves before the request stops the stack merge", () => {
  const { c, hub, pr } = stack(),
    observe = hub.observe.bind(hub);
  hub.observe = (...args: Parameters<typeof hub.observe>) => {
    const p = observe(...args);
    if (p === pr) hub.branches.set("main", "moved");
    return p;
  };
  assert.throws(() => runPass(c, true), /spec revision/);
  assert.deepEqual(puts(hub), []);
});

test("SK5.1: a read-only pass sends no stack merge, and a remote run's PRs merge only from a pass that controls them", () => {
  const { c, hub } = stack();
  assert.equal(row(runPass(c, false), "generate").phase.kind, "landing");
  assert.deepEqual(hub.mergeAsync, []);
  const remote = stack({ remote: true });
  delete remote.c.worker;
  assert.equal(row(runPass(remote.c, true), "generate").phase.kind, "landing");
  assert.deepEqual(puts(remote.hub), []);
  const driven = stack({ remote: true });
  runPass(driven.c, true);
  assert.equal(
    puts(driven.hub)[0]?.endpoint,
    `repos/${slug}/pulls/12/merge-async`,
  );
});

test("SK5.1: a stack lands only on a base with strict checks and a queue rule Avoozl can land through", () => {
  const { c, hub } = stack();
  hub.strictBase = () => false;
  const x = row(runPass(c, true), "design");
  assert.equal(x.phase.kind, "configuration");
  assert.deepEqual(hub.mergeAsync, []);
  const queue = stack();
  queue.hub.queues.set("main", {
    merge_method: "MERGE",
    grouping_strategy: "ALLGREEN",
  } as never);
  assert.equal(row(runPass(queue.c, true), "design").phase.kind, "policy");
  assert.deepEqual(queue.hub.mergeAsync, []);
});

test("SK5.7: a stacked PR merged into the branch below is no landing", () => {
  const { c, pr } = stack();
  Object.assign(pr, {
    merged: c.now,
    open: false,
    contained: true,
    commit: "merged-into-design",
  });
  const x = row(runPass(c, true), "generate");
  assert.equal(x.phase.kind, "conflict");
  assert.equal(
    x.phase.next,
    `${pr.url} merged into ${branch("design")}, not main, so it isn't a landing. Inspect it.`,
  );
  assert.equal(c.ledger.read().state.tasks.generate!.finished, undefined);
});
