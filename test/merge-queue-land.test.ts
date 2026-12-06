import { test } from "node:test";
import assert from "node:assert/strict";
import {
  GitHub,
  GitHubHttpError,
  type MergeAsync,
  type PullFact,
} from "../src/github.ts";
import { runPass } from "../src/pass.ts";
import { policy } from "../src/policy.ts";
import { fromRow } from "../src/gate.ts";
import {
  behindPull,
  branch,
  pull,
  restPull,
  settings,
  setup,
  slug,
} from "./epic-fixtures.ts";

// Two tasks that run side by side after design, which has landed.
const parallel = {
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
      "  - [ ] `generate` Generate unions",
      "    - The generator emits a union.",
      "  - [ ] `fixtures` Write fixtures",
      "    - Fixtures compile.",
    ].join("\n"),
  },
};
// MQ3: main lands by squash through a queue that meets MQ1.3.
const squash = (landing = "auto") =>
  policy({
    ...settings,
    repositories: {
      sdk: {
        ...settings.repositories.sdk,
        method: "squash",
        earlyStart: false,
        landing,
      },
    },
    tasks: {},
    progress: "pull",
  });
const allGreen = { merge_method: "SQUASH", grouping_strategy: "ALLGREEN" };
const put = (n = 11) => `repos/${slug}/pulls/${n}/merge-async`;

// design's PR #11 into a queue base whose rules have no strict check, so
// only the queue lets the pass land it. `gate` says whether the rules
// require the App's avoozl/gate.
function queueBase(
  over: Partial<PullFact> = {},
  { gate = false, landing = "auto" } = {},
) {
  const { c, hub } = setup();
  c.policy = squash(landing);
  hub.gate = gate;
  hub.strictBase = () => false;
  hub.queues.set("main", allGreen);
  const updates: number[] = [];
  hub.updateBranch = (_r, n) => void updates.push(n);
  runPass(c, true);
  const pr = pull("design", over);
  hub.pulls.set(branch("design"), pr);
  const design = () => c.ledger.read().state.tasks.design;
  return { c, hub, pr, updates, design };
}
const row = (r: ReturnType<typeof runPass>) =>
  r.rows.find((x) => x.task === "design")!;
const puts = (hub: ReturnType<typeof queueBase>["hub"]) =>
  hub.mergeAsync.filter((m) => m.method === "PUT");
const reads = (hub: ReturnType<typeof queueBase>["hub"]) =>
  hub.mergeAsync.filter((m) => m.method === "GET");

test("MQ3.1, MQ4.1: with the gate required, a behind head waiting on checks gets one auto-merge call and no update", () => {
  const { c, hub, updates } = queueBase(
    behindPull("design", { missing: ["test"], pending: ["test"] }),
    { gate: true },
  );
  for (let i = 0; i < 2; i++) {
    const r = row(runPass(c, true));
    assert.equal(r.phase.kind, "checks");
  }
  assert.deepEqual(hub.autoMerges, ["arm PR_design head-design"]);
  assert.deepEqual(updates, []);
  assert.deepEqual(hub.mergeAsync, []);
});

test("MQ4.1: a queue ruleset with bypass actors covers nothing, so the PR waits on checks unarmed and then gets MQ3.2's request", () => {
  const { c, hub, pr } = queueBase(
    { missing: ["test"], pending: ["test"] },
    { gate: true },
  );
  hub.queueBypass = true;
  assert.equal(row(runPass(c, true)).phase.kind, "checks");
  assert.deepEqual(hub.autoMerges, []);
  pr.missing = [];
  pr.pending = [];
  assert.equal(row(runPass(c, true)).phase.kind, "landing");
  assert.equal(puts(hub).length, 1);
  assert.deepEqual(hub.autoMerges, []);
});

test("MQ3.2, MQ3.3: with no gate required, a landing row gets one merge-async with merge_queue and its head, and nothing else", () => {
  const { c, hub, design } = queueBase();
  hub.asyncResults.set("uuid-1", { status: "pending", details: {} });
  const first = row(runPass(c, true));
  assert.equal(first.phase.kind, "landing");
  assert.deepEqual(puts(hub), [
    {
      method: "PUT",
      endpoint: put(),
      input: { merge_action: "merge_queue", sha: "head-design" },
    },
  ]);
  assert.deepEqual(design().attempt?.enqueue, {
    head: "head-design",
    at: design().attempt!.enqueue!.at,
    number: 11,
    url: `https://github.com/${slug}/pull/11`,
    id: "PR_design",
    uuid: "uuid-1",
    state: "pending",
  });
  for (let i = 0; i < 2; i++)
    assert.match(
      row(runPass(c, true)).phase.next,
      /GitHub is adding .* to the main merge queue/,
    );
  // MQ3.3: one request per head; MQ3.4: one result read a pass.
  assert.equal(puts(hub).length, 1);
  assert.deepEqual(
    reads(hub).map((m) => m.endpoint),
    [`${put()}/uuid-1`, `${put()}/uuid-1`],
  );
  assert.deepEqual(hub.autoMerges, []);
});

test("MQ3.2: GitHub.enqueue sends only merge_action and sha, keeps a 409's pending UUID, and shows a refusal", () => {
  const sent: unknown[] = [];
  const hub = (answer: unknown) => {
    const h = new GitHub();
    h.api = <T>(endpoint: string, method?: string, input?: unknown) => {
      sent.push({ endpoint, method, input });
      if (answer instanceof Error) throw answer;
      return answer as T;
    };
    return h;
  };
  const dest = squash().repositories.sdk,
    pr = pull("design");
  assert.deepEqual(
    hub({ status: "pending", details: { uuid: "u" } }).enqueue(dest, pr),
    { status: "pending", details: { uuid: "u" } },
  );
  assert.deepEqual(sent, [
    {
      endpoint: put(),
      method: "PUT",
      input: { merge_action: "merge_queue", sha: "head-design" },
    },
  ]);
  const body = JSON.stringify({
    status: "pending",
    details: { uuid: "other", message: "pending" },
  });
  assert.deepEqual(
    hub(new GitHubHttpError(409, "Conflict (HTTP 409)", body)).enqueue(
      dest,
      pr,
    ),
    { status: "pending", details: { uuid: "other" } },
  );
  assert.deepEqual(
    hub(new GitHubHttpError(400, "Pull request is a draft (HTTP 400)")).enqueue(
      dest,
      pr,
    ),
    {
      status: "failed",
      details: { message: "Pull request is a draft (HTTP 400)" },
    },
  );
  // A server error says nothing of the request.
  assert.throws(
    () => hub(new GitHubHttpError(502, "Bad Gateway")).enqueue(dest, pr),
    /Bad Gateway/,
  );
});

test("MQ3.4: enqueued doesn't land, and a final result isn't read again", () => {
  const { c, hub, design } = queueBase();
  hub.asyncResults.set("uuid-1", {
    status: "enqueued",
    details: { message: "Added to the merge queue" },
  });
  runPass(c, true);
  for (let i = 0; i < 2; i++) {
    const r = row(runPass(c, true));
    assert.equal(r.phase.kind, "landing");
    assert.match(r.phase.next, /GitHub added .* to the main merge queue/);
  }
  assert.equal(design().finished, undefined);
  assert.equal(design().attempt?.enqueue?.state, "enqueued");
  assert.equal(reads(hub).length, 1);
  assert.equal(puts(hub).length, 1);
});

test("MQ3.4: failed shows GitHub's message on the row on every pass until the head moves, with no second request", () => {
  const { c, hub, design } = queueBase();
  const failed: MergeAsync = {
    status: "failed",
    details: { message: "Required status check test is failing" },
  };
  const message =
    /didn't add .* at head-design to the main merge queue: Required status check test is failing\./;
  hub.asyncResults.set("uuid-1", failed);
  runPass(c, true);
  for (let i = 0; i < 2; i++) {
    const r = row(runPass(c, true));
    assert.equal(r.phase.kind, "human-merge");
    assert.match(r.phase.next, message);
  }
  assert.equal(
    design().attempt?.enqueue?.detail,
    "Required status check test is failing",
  );
  assert.equal(puts(hub).length, 1);
  assert.equal(reads(hub).length, 1);
});

test("MQ3.4: a request GitHub refuses at once keeps its message across passes", () => {
  const { c, hub } = queueBase();
  hub.asyncAnswer = {
    status: "failed",
    details: { message: "Pull request\nis not mergeable" },
  };
  for (let i = 0; i < 2; i++) {
    const r = row(runPass(c, true));
    assert.equal(r.phase.kind, "human-merge");
    // A state comment keeps an ID, so control characters become spaces.
    assert.match(r.phase.next, /merge queue: Pull request is not mergeable\./);
  }
  assert.equal(puts(hub).length, 1);
  assert.deepEqual(reads(hub), []);
});

test("MQ3.4: a failure message past 200 characters is cut so the state saves and the row stays", () => {
  for (const later of [false, true]) {
    const { c, hub, design } = queueBase();
    const long: MergeAsync = {
      status: "failed",
      details: { message: "x".repeat(250) },
    };
    if (later) hub.asyncResults.set("uuid-1", long);
    else hub.asyncAnswer = long;
    if (later) runPass(c, true);
    for (let i = 0; i < 2; i++) {
      const r = row(runPass(c, true));
      assert.equal(r.phase.kind, "human-merge", `later ${later}`);
      assert.match(r.phase.next, /merge queue: x{200}\./);
    }
    assert.equal(design().attempt?.enqueue?.detail, "x".repeat(200));
  }
});

test("MQ3.3: a new head after a failed request gets its own request, and the old failure no longer shows", () => {
  const { c, hub, pr } = queueBase();
  hub.asyncAnswer = { status: "failed", details: { message: "Not ready" } };
  assert.equal(row(runPass(c, true)).phase.kind, "human-merge");
  hub.asyncAnswer = { status: "pending", details: { uuid: "uuid-2" } };
  hub.asyncResults.set("uuid-2", { status: "pending", details: {} });
  pr.head = "head-2";
  const r = row(runPass(c, true));
  assert.equal(r.phase.kind, "landing");
  assert.doesNotMatch(r.phase.next, /Not ready/);
  assert.deepEqual(
    puts(hub).map((m) => (m.input as { sha: string }).sha),
    ["head-design", "head-2"],
  );
});

test("MQ3.4, SK5.3: a result GitHub no longer has reads the PR's own state, once", () => {
  const { c, hub } = queueBase();
  runPass(c, true);
  for (let i = 0; i < 2; i++)
    assert.equal(row(runPass(c, true)).phase.kind, "landing");
  assert.equal(reads(hub).length, 1);
  assert.equal(puts(hub).length, 1);
});

test("MQ3.6: a PR in the queue shows merge-queue with its position and state, and the gate lands it", () => {
  for (const landing of ["auto", "human"]) {
    const { c, hub } = queueBase(
      { queue: { position: 2, state: "AWAITING_CHECKS" } },
      { landing },
    );
    const r = row(runPass(c, true));
    assert.equal(r.phase.kind, "merge-queue");
    assert.match(r.phase.next, /position 2 in the main merge queue/);
    assert.match(r.phase.next, /AWAITING_CHECKS/);
    assert.equal(fromRow(r)[0], "success");
    assert.deepEqual(hub.mergeAsync, []);
  }
});

test("MQ3.1, MQ3.6: a PR that entered the queue on auto-merge keeps it", () => {
  const { c, hub, pr } = queueBase(
    { missing: ["test"], pending: ["test"] },
    { gate: true },
  );
  runPass(c, true);
  Object.assign(pr, {
    missing: [],
    pending: [],
    queue: { position: 1, state: "QUEUED" },
  });
  assert.equal(row(runPass(c, true)).phase.kind, "merge-queue");
  assert.deepEqual(hub.autoMerges, ["arm PR_design head-design"]);
});

test("MQ3.6, §D7: a pass reads each queue base's entries once, for every PR on it, and none on a base with no queue", () => {
  const run = (queue: boolean, over: Partial<PullFact> = {}) => {
    const { c, hub } = setup(parallel);
    c.policy = squash();
    hub.strictBase = () => true;
    if (queue) hub.queues.set("main", allGreen);
    runPass(c, true);
    for (const [id, n] of [
      ["generate", 21],
      ["fixtures", 22],
    ] as const)
      hub.pulls.set(branch(id), pull(id, { number: n, ...over }));
    const reads: string[] = [];
    hub.queueEntries = (repo, base) => (
      reads.push(`${repo}:${base}`),
      new Map([[22, { position: 1, state: "QUEUED" }]])
    );
    const kinds = () =>
      runPass(c, true)
        .rows.filter((r) => r.task !== "design")
        .map((r) => r.phase.kind);
    return { kinds: [kinds(), kinds()], reads };
  };
  // One read a pass covers both PRs, and the next pass reads again.
  assert.deepEqual(run(true), {
    kinds: [
      ["landing", "merge-queue"],
      ["landing", "merge-queue"],
    ],
    reads: [`${slug}:main`, `${slug}:main`],
  });
  // A PR read that holds its entry needs no read.
  assert.deepEqual(run(true, { queue: null }).reads, []);
  assert.deepEqual(run(false).reads, []);
});

test("MQ3.6: GitHub.queueEntries maps the base's queue by PR number in one read", () => {
  const sent: unknown[] = [];
  const h = new GitHub();
  h.api = <T>(endpoint: string, method?: string, input?: unknown) => {
    sent.push({ endpoint, method, input });
    return {
      data: {
        repository: {
          mergeQueue: {
            entries: {
              nodes: [
                { position: 1, state: "MERGEABLE", pullRequest: { number: 4 } },
                { position: 2, state: "QUEUED", pullRequest: { number: 9 } },
                { position: 3, state: "QUEUED", pullRequest: null },
              ],
            },
          },
        },
      },
    } as T;
  };
  assert.deepEqual(
    [...h.queueEntries(slug, "core/dev")],
    [
      [4, { position: 1, state: "MERGEABLE" }],
      [9, { position: 2, state: "QUEUED" }],
    ],
  );
  assert.equal(sent.length, 1);
  assert.deepEqual(
    (sent[0] as { input: { variables: unknown } }).input.variables,
    {
      owner: "test",
      name: "sdk",
      base: "core/dev",
    },
  );
});

test("MQ3.6: a PR read keeps the batched queue entry, and a REST read leaves it unread", () => {
  const observed = (over: Record<string, unknown>) => {
    const h = new GitHub(),
      pr = restPull(over);
    h.api = <T>() => structuredClone(pr) as T;
    h.list = <T>(e: string) => (e.includes("/pulls?") ? [pr] : []) as T[];
    h.ref = () => "base";
    h.writer = () => true;
    h.compare = () => true;
    h.commit = (_r, sha) => ({
      sha,
      message: "",
      tree: { sha: "tree" },
      parents: [{ sha: "base" }],
    });
    return h.observe(squash().repositories.sdk, "work", "start")!;
  };
  const entry = { position: 3, state: "MERGEABLE" };
  assert.deepEqual(observed({ merge_queue_entry: entry }).queue, entry);
  assert.equal(observed({ merge_queue_entry: null }).queue, null);
  assert.equal("queue" in observed({}), false);
});

test("MQ3.1: where the repository allows no auto-merge, a green head gets MQ3.2's request once", () => {
  const { c, hub } = queueBase({}, { gate: true });
  let arms = 0;
  hub.armMerge = () => {
    arms++;
    throw new GitHubHttpError(
      422,
      "Auto merge is not allowed for this repository",
    );
  };
  hub.asyncResults.set("uuid-1", { status: "enqueued", details: {} });
  for (let i = 0; i < 3; i++)
    assert.equal(row(runPass(c, true)).phase.kind, "landing");
  assert.equal(arms, 1);
  assert.equal(puts(hub).length, 1);
});

test("MQ3.5: on landing human no pass adds the PR", () => {
  for (const over of [{}, { missing: ["test"], pending: ["test"] }])
    for (const gate of [false, true]) {
      const { c, hub } = queueBase(over, { gate, landing: "human" });
      for (let i = 0; i < 2; i++) runPass(c, true);
      assert.deepEqual(hub.mergeAsync, []);
      assert.deepEqual(hub.autoMerges, []);
    }
});

test("MQ5.1: a head whose required checks haven't passed gets no request", () => {
  const { c, hub } = queueBase({ missing: ["test"], pending: ["test"] });
  for (let i = 0; i < 2; i++)
    assert.equal(row(runPass(c, true)).phase.kind, "checks");
  assert.deepEqual(hub.mergeAsync, []);
});

test("GP7.1: off a queue base, only a strict gate rule on a strict base covers the destination", () => {
  for (const [gate, strict, armed] of [
    ["strict", true, true],
    ["strict", false, false],
    ["loose", true, false],
  ] as const) {
    const { c, hub } = queueBase(
      { missing: ["test"], pending: ["test"] },
      { gate: true },
    );
    hub.queues.clear();
    hub.gateRule = () => gate;
    hub.strictBase = () => strict;
    runPass(c, true);
    assert.deepEqual(
      hub.autoMerges,
      armed ? ["arm PR_design head-design"] : [],
      `${gate} ${strict}`,
    );
  }
});

test("MQ4.1: the queue's ruleset counts only with no bypass actors, and the gate may come without strict checks", () => {
  const rule = (strict: boolean) => ({
    type: "required_status_checks",
    ruleset_id: 1,
    parameters: {
      strict_required_status_checks_policy: strict,
      required_status_checks: [{ context: "avoozl/gate", integration_id: 9 }],
    },
  });
  const hub = (rules: unknown[], bypass: unknown[] | Error = []) => {
    const h = new GitHub();
    h.list = <T>() => structuredClone(rules) as T[];
    h.optional = <T>(e: string) =>
      (e.includes("AVOOZL_APP_ID") ? { value: "9" } : null) as T;
    h.api = <T>(e: string) => {
      assert.equal(e, `repos/${slug}/rulesets/2?includes_parents=true`);
      if (bypass instanceof Error) throw bypass;
      return { bypass_actors: bypass } as T;
    };
    return h;
  };
  const queue = { type: "merge_queue", ruleset_id: 2, parameters: allGreen };
  assert.equal(hub([rule(true)]).gateRule(slug, "main"), "strict");
  assert.equal(hub([rule(false)]).gateRule(slug, "main"), "loose");
  assert.equal(hub([rule(false)]).gated(slug, "main"), false);
  assert.equal(hub([]).gateRule(slug, "main"), false);
  assert.equal(hub([queue]).queueBypassFree(slug, "main"), true);
  assert.equal(
    hub([queue], [{ actor_type: "RepositoryRole" }]).queueBypassFree(
      slug,
      "main",
    ),
    false,
  );
  assert.equal(
    hub([queue], new GitHubHttpError(404, "Not Found")).queueBypassFree(
      slug,
      "main",
    ),
    false,
  );
  assert.equal(hub([rule(false)]).queueBypassFree(slug, "main"), false);
});
