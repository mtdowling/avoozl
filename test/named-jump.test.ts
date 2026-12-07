import { after, test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { GitHub } from "../src/github.ts";
import type { ApiRequest } from "../src/github-api.ts";
import { JumpRefused, namedJump, type NamedJump } from "../src/named-jump.ts";
import { policy } from "../src/policy.ts";
import { runPass } from "../src/pass.ts";
import { PollCache, RateLimited } from "../src/poll-cache.ts";
import { Ledger, type Journal } from "../src/state.ts";
import {
  branch,
  folder,
  mergeLater,
  openTask,
  pull,
  settings,
  setup,
  slug,
} from "./epic-fixtures.ts";
import { GateForge } from "./gate-fixtures.ts";

const repo = "o/r",
  head = "1".repeat(40),
  base = "b".repeat(40);
type Answer = { status?: number; body: unknown };
// A GitHub that answers each call from `routes` and logs it, so a test
// sees every call the command makes through the real GitHub layer.
// Each Hub keeps its rate limits in its own folder, so a 429 one test
// answers limits only that test's calls.
const caches = mkdtempSync(join(tmpdir(), "avoozl-named-jump-"));
after(() => rmSync(caches, { recursive: true, force: true }));
class Hub extends GitHub {
  constructor() {
    super(new PollCache(mkdtempSync(join(caches, "hub-"))));
  }
  calls: string[] = [];
  posted: unknown[] = [];
  routes = new Map<string, Answer | (() => Answer)>();
  override login() {
    return "me";
  }
  override exchange(requests: ApiRequest[]) {
    return requests.map((r) => {
      const name = label(r);
      this.calls.push(name);
      if (r.method === "POST" && r.endpoint !== "graphql")
        this.posted.push(r.body);
      const route = this.routes.get(name) ?? this.routes.get(bare(name));
      const a = typeof route === "function" ? route() : route;
      if (!a) throw Error(`No answer for ${name}`);
      return {
        status: a.status ?? 200,
        headers: new Map<string, string>(),
        text: JSON.stringify(a.body),
      };
    });
  }
}
// A GraphQL call is named by its field, and a jump enqueue by its `jump`.
function label(r: ApiRequest) {
  if (r.endpoint !== "graphql") return `${r.method} ${r.endpoint}`;
  const { query, variables } = r.body as {
    query: string;
    variables: Record<string, unknown>;
  };
  const field = [
    "enqueuePullRequest",
    "dequeuePullRequest",
    "viewerPermission",
    "mergeQueue",
    "pullRequest",
  ].find((f) => query.includes(f))!;
  return field === "enqueuePullRequest"
    ? `graphql ${field} ${variables.jump ? "jump" : "add"}`
    : `graphql ${field}`;
}
const bare = (name: string) => name.replace(/[?&]per_page=100&page=1$/, "");
const ok = (body: unknown): Answer => ({ body });
const graphqlError = (message: string): Answer => ({
  body: { errors: [{ message }] },
});
const run = (id: number, conclusion: string) => ({
  id,
  name: "test",
  head_sha: "",
  status: "completed",
  conclusion,
  started_at: "2026-01-01T00:00:00Z",
  completed_at: "2026-01-01T00:01:00Z",
});
const destination = {
  repository: repo,
  base: "main",
  checks: ["test"],
  reviews: 0,
  landing: "human",
  method: "squash",
};
const testPolicy = (
  over: Record<string, unknown> = {},
  more = {},
  lenses: Record<string, string> = {},
) =>
  policy({
    ...settings,
    lenses,
    repositories: { ci: { ...destination, ...over }, ...more },
    tasks: {},
  });
// Base main is red on `test`; PR #7, a CI fix, passes it and changes a
// workflow; #41 (built) and #42 wait in the queue.
function world(o: { entries?: unknown[]; pr?: Record<string, unknown> } = {}) {
  const hub = new Hub();
  const r = (name: string, a: Answer | (() => Answer)) =>
    hub.routes.set(name, a);
  r(
    "graphql pullRequest",
    ok({
      data: {
        repository: {
          pullRequest: {
            id: "PR_7",
            url: `https://github.com/${repo}/pull/7`,
            state: "OPEN",
            isDraft: false,
            headRefName: "fix-ci",
            headRefOid: head,
            baseRefName: "main",
            baseRef: { target: { oid: base } },
            ...o.pr,
          },
        },
      },
    }),
  );
  r(
    `GET repos/${repo}/rules/branches/main`,
    ok([
      {
        type: "merge_queue",
        parameters: { merge_method: "SQUASH", grouping_strategy: "ALLGREEN" },
      },
    ]),
  );
  r(`GET repos/${repo}/issues/7/comments`, ok([]));
  r(
    "graphql mergeQueue",
    ok({
      data: {
        repository: {
          mergeQueue: {
            entries: {
              nodes: o.entries ?? [
                entry(41, 1, { headCommit: { oid: "q1" } }),
                entry(42, 2),
              ],
            },
          },
        },
      },
    }),
  );
  r(
    `GET repos/${repo}/commits/${head}/check-runs?filter=latest`,
    ok({ check_runs: [{ ...run(1, "success"), head_sha: head }] }),
  );
  r(`GET repos/${repo}/commits/${head}/statuses`, ok([]));
  r(
    `GET repos/${repo}/commits/${base}/check-runs?filter=latest`,
    ok({ check_runs: [{ ...run(2, "failure"), head_sha: base }] }),
  );
  r(`GET repos/${repo}/commits/${base}/statuses`, ok([]));
  r(`GET repos/${repo}/actions/variables/AVOOZL_APP_ID`, {
    status: 404,
    body: { message: "Not Found" },
  });
  r(
    `GET repos/${repo}/compare/${base}...${head}`,
    ok({
      status: "diverged",
      files: [{ filename: ".github/workflows/ci.yml" }],
    }),
  );
  r(
    "graphql viewerPermission",
    ok({ data: { repository: { viewerPermission: "WRITE" } } }),
  );
  r("graphql enqueuePullRequest jump", ok({ data: {} }));
  r("graphql enqueuePullRequest add", ok({ data: {} }));
  r("graphql dequeuePullRequest", ok({ data: {} }));
  r(`POST repos/${repo}/issues/7/comments`, ok({ id: 1 }));
  return hub;
}
const entry = (n: number, position: number, more = {}) => ({
  position,
  state: "QUEUED",
  jump: false,
  headCommit: null,
  pullRequest: { number: n },
  ...more,
});
const jumpWith = (hub: Hub, over: Partial<NamedJump> = {}) =>
  namedJump({
    hub,
    policy: testPolicy(),
    repository: repo,
    number: 7,
    ...over,
  });
const writes = (hub: Hub) =>
  hub.calls.filter(
    (c) =>
      c.startsWith("POST repos") ||
      c.includes("enqueuePullRequest") ||
      c.includes("dequeuePullRequest"),
  );
// MQ11.7: a refusal names its check, exits through JumpRefused and writes
// nothing.
function refused(hub: Hub, check: string, over: Partial<NamedJump> = {}) {
  assert.throws(
    () => jumpWith(hub, over),
    (e: Error) =>
      e instanceof JumpRefused && e.message.startsWith(`Refused by ${check}:`),
  );
  assert.deepEqual(writes(hub), []);
}
const readsBefore = () => [
  "graphql pullRequest",
  `GET repos/${repo}/rules/branches/main?per_page=100&page=1`,
  `GET repos/${repo}/issues/7/comments?per_page=100&page=1`,
  "graphql mergeQueue",
  `GET repos/${repo}/commits/${head}/check-runs?filter=latest&per_page=100&page=1`,
  `GET repos/${repo}/commits/${head}/statuses?per_page=100&page=1`,
  `GET repos/${repo}/actions/variables/AVOOZL_APP_ID`,
];

test("MQ11.5, MQ11.7, §D7: a CI fix that changes a workflow on a red base jumps under landing: human, with one comment that names the head", () => {
  const hub = world();
  const out = jumpWith(hub);
  const text = `Jumped the main queue: base-red, test fails on bbbbbbb, 2 PRs held, 2 entries passed, 1 rebuilt. Head ${head}.`;
  assert.deepEqual(out, {
    url: `https://github.com/${repo}/pull/7`,
    head,
    reason: "base-red",
    dequeued: false,
    comment: text,
  });
  // §D7: the command's reads, then the base's checks, the compare, the
  // permission, one jump and one comment.
  assert.deepEqual(hub.calls, [
    ...readsBefore(),
    `GET repos/${repo}/commits/${base}/check-runs?filter=latest&per_page=100&page=1`,
    `GET repos/${repo}/commits/${base}/statuses?per_page=100&page=1`,
    `GET repos/${repo}/compare/${base}...${head}`,
    "graphql viewerPermission",
    "graphql enqueuePullRequest jump",
    `POST repos/${repo}/issues/7/comments`,
  ]);
  assert.deepEqual(hub.posted, [{ body: `(from Avoozl bot)\n\n${text}` }]);
});

test("MQ11.1: a head that holds the red base head jumps with no workflow change", () => {
  const hub = world();
  hub.routes.set(
    `GET repos/${repo}/compare/${base}...${head}`,
    ok({ status: "ahead", files: [{ filename: "src/x.ts" }] }),
  );
  assert.equal(jumpWith(hub).reason, "base-red");
});

test("MQ16.1: queueJump off refuses before any read but the PR's, the permission included", () => {
  const hub = world();
  refused(hub, "MQ16.1", { policy: testPolicy({ queueJump: "off" }) });
  assert.deepEqual(hub.calls, ["graphql pullRequest"]);
});

test("MQ12.6: a second run on the same head finds the jump comment and refuses", () => {
  const hub = world();
  jumpWith(hub);
  const again = world();
  again.routes.set(`GET repos/${repo}/issues/7/comments`, ok(hub.posted));
  refused(again, "MQ12.6");
  assert.ok(!again.calls.includes("graphql viewerPermission"));
  // A bot comment for another head, or a person's text, doesn't count.
  for (const body of [
    `(from Avoozl bot)\n\nJumped the main queue: base-red. Head ${"2".repeat(40)}.`,
    `Jumped the main queue: base-red. Head ${head}.`,
  ]) {
    const moved = world();
    moved.routes.set(`GET repos/${repo}/issues/7/comments`, ok([{ body }]));
    assert.equal(jumpWith(moved).reason, "base-red");
  }
});

test("MQ12.1, MQ12.5: an entry that reads jump true refuses the command", () => {
  const hub = world({ entries: [entry(41, 1, { jump: true }), entry(42, 2)] });
  refused(hub, "MQ12.5");
});

test("MQ11.3: an empty queue, or the PR at position 1, refuses", () => {
  refused(world({ entries: [] }), "MQ11.3");
  refused(world({ entries: [entry(7, 1), entry(42, 2)] }), "MQ11.3");
});

test("MQ11.5: a closed PR, a draft, a task's PR or a base with no usable queue refuses", () => {
  refused(world({ pr: { state: "CLOSED" } }), "MQ11.5");
  refused(world({ pr: { state: "MERGED" } }), "MQ11.5");
  refused(world({ pr: { isDraft: true } }), "MQ11.5");
  refused(world({ pr: { headRefName: "avoozl/mapping/design" } }), "MQ11.5");
  refused(world({ pr: { baseRef: null } }), "MQ11.5");
  const plain = world();
  plain.routes.set(`GET repos/${repo}/rules/branches/main`, ok([]));
  refused(plain, "MQ11.5");
  const heads = world();
  heads.routes.set(
    `GET repos/${repo}/rules/branches/main`,
    ok([
      {
        type: "merge_queue",
        parameters: { merge_method: "SQUASH", grouping_strategy: "HEADGREEN" },
      },
    ]),
  );
  refused(heads, "MQ1.3");
});

test("MQ11.5: the destination is the one that takes the PR, or the one --destination names", () => {
  refused(world(), "MQ11.5", {
    policy: testPolicy({ repository: "o/other" }),
  });
  const two = testPolicy({}, { again: { ...destination } });
  refused(world(), "MQ11.5", { policy: two });
  assert.equal(
    jumpWith(world(), { policy: two, destination: "again" }).reason,
    "base-red",
  );
  refused(world(), "MQ11.5", { policy: two, destination: "nope" });
  refused(world(), "MQ11.5", {
    policy: testPolicy({}, { dev: { ...destination, base: "dev" } }),
    destination: "dev",
  });
});

test("MQ12.3: a required check or the gate not passed on the head refuses", () => {
  const failing = world();
  failing.routes.set(
    `GET repos/${repo}/commits/${head}/check-runs?filter=latest`,
    ok({ check_runs: [{ ...run(1, "failure"), head_sha: head }] }),
  );
  refused(failing, "MQ12.3");
  const pending = world();
  pending.routes.set(
    `GET repos/${repo}/commits/${head}/check-runs?filter=latest`,
    ok({ check_runs: [] }),
  );
  refused(pending, "MQ12.3");
  // A base that requires avoozl/gate needs it on the head.
  const gated = (state: string) => {
    const hub = world();
    hub.routes.set(
      `GET repos/${repo}/actions/variables/AVOOZL_APP_ID`,
      ok({ value: "77" }),
    );
    hub.routes.set(
      `GET repos/${repo}/rules/branches/main`,
      ok([
        {
          type: "merge_queue",
          parameters: {
            merge_method: "SQUASH",
            grouping_strategy: "ALLGREEN",
          },
        },
        {
          type: "required_status_checks",
          parameters: {
            required_status_checks: [
              { context: "avoozl/gate", integration_id: 77 },
            ],
          },
        },
      ]),
    );
    hub.routes.set(
      `GET repos/${repo}/commits/${head}/statuses`,
      ok([{ context: "avoozl/gate", state, created_at: "2026-01-01" }]),
    );
    return hub;
  };
  refused(gated("pending"), "MQ12.3");
  assert.equal(jumpWith(gated("success")).reason, "base-red");
});

test("MQ11.5: GitHub having no such PR refuses", () => {
  const hub = world();
  hub.routes.set(
    "graphql pullRequest",
    ok({ data: { repository: { pullRequest: null } } }),
  );
  refused(hub, "MQ11.5");
});

test("MQ11.1, MQ12.3: a lens is no required check of a PR that is no task's PR, and a lens failing on the base isn't red", () => {
  const lensed = testPolicy(
    { lenses: ["adversarial"] },
    {},
    { adversarial: "lenses/adversarial.md" },
  );
  assert.equal(jumpWith(world(), { policy: lensed }).reason, "base-red");
  const hub = world();
  hub.routes.set(
    `GET repos/${repo}/commits/${base}/check-runs?filter=latest`,
    ok({ check_runs: [{ ...run(2, "success"), head_sha: base }] }),
  );
  hub.routes.set(
    `GET repos/${repo}/commits/${base}/statuses`,
    ok([
      {
        context: "avoozl/lens/adversarial",
        state: "failure",
        created_at: "2026-01-01",
      },
    ]),
  );
  refused(hub, "MQ11.1", { policy: lensed });
});

test("MQ11.1: a green base, or a head behind it with no workflow change, refuses", () => {
  const green = world();
  green.routes.set(
    `GET repos/${repo}/commits/${base}/check-runs?filter=latest`,
    ok({ check_runs: [{ ...run(2, "success"), head_sha: base }] }),
  );
  refused(green, "MQ11.1");
  const behind = world();
  behind.routes.set(
    `GET repos/${repo}/compare/${base}...${head}`,
    ok({ status: "diverged", files: [{ filename: "src/x.ts" }] }),
  );
  refused(behind, "MQ11.1");
});

test("MQ14.1: a null viewerPermission refuses, and a queued PR needs ADMIN, then dequeues and jumps", () => {
  const nobody = world();
  nobody.routes.set(
    "graphql viewerPermission",
    ok({ data: { repository: { viewerPermission: null } } }),
  );
  refused(nobody, "MQ14.1");
  const queued = () => world({ entries: [entry(41, 1), entry(7, 2)] });
  refused(queued(), "MQ14.1");
  const admin = queued();
  admin.routes.set(
    "graphql viewerPermission",
    ok({ data: { repository: { viewerPermission: "ADMIN" } } }),
  );
  const out = jumpWith(admin);
  assert.equal(out.dequeued, true);
  assert.deepEqual(writes(admin), [
    "graphql dequeuePullRequest",
    "graphql enqueuePullRequest jump",
    `POST repos/${repo}/issues/7/comments`,
  ]);
  assert.match(out.comment, /1 entry passed, 0 rebuilt\. Head 1{40}\.$/);
});

test("MQ13.2, MQ13.3: a refused jump adds a dequeued PR back once, and a PR outside the queue gets no add and no comment", () => {
  const outside = world();
  outside.routes.set(
    "graphql enqueuePullRequest jump",
    graphqlError("not allowed"),
  );
  assert.throws(() => jumpWith(outside), /refused to jump .*not allowed/);
  assert.deepEqual(writes(outside), ["graphql enqueuePullRequest jump"]);
  // A rate limit on a PR outside the queue reaches the CLI as it is.
  const limitedOutside = world();
  limitedOutside.routes.set("graphql enqueuePullRequest jump", limited);
  assert.throws(() => jumpWith(limitedOutside), RateLimited);
  assert.deepEqual(writes(limitedOutside), ["graphql enqueuePullRequest jump"]);
});

// GitHub's three ways to fail a call: an answer refusing it, a rate limit,
// and a lost answer.
// A 429 goes through the real poll cache, which records the limit in the
// hub's limits folder and throws RateLimited.
const limited: Answer = {
  status: 429,
  body: { message: "You have exceeded a secondary rate limit." },
};
const failures: [string, Answer | (() => Answer), RegExp][] = [
  ["refusal", graphqlError("busy"), /busy/],
  ["rate limit", limited, /GitHub rate limit reached/],
  [
    "lost answer",
    () => {
      throw Error("GitHub could not be reached: socket hang up");
    },
    /socket hang up/,
  ],
];
const limits = (hub: Hub) =>
  readdirSync(join(hub.pollCache.directory, "limits"));
const queuedAdmin = () => {
  const hub = world({ entries: [entry(41, 1), entry(7, 2)] });
  hub.routes.set(
    "graphql viewerPermission",
    ok({ data: { repository: { viewerPermission: "ADMIN" } } }),
  );
  return hub;
};

test("MQ13.3: every failure of the jump after the dequeue adds the PR back once", () => {
  for (const [kind, answer, says] of failures) {
    const hub = queuedAdmin();
    hub.routes.set("graphql enqueuePullRequest jump", answer);
    assert.throws(
      () => jumpWith(hub),
      (e: Error) =>
        says.test(e.message) &&
        /after taking it out: .*GitHub added it back at the back\.$/.test(
          e.message,
        ),
      kind,
    );
    assert.deepEqual(
      writes(hub),
      [
        "graphql dequeuePullRequest",
        "graphql enqueuePullRequest jump",
        "graphql enqueuePullRequest add",
      ],
      kind,
    );
  }
});

test("MQ13.3: every failure of the add back says the PR is out of the queue", () => {
  for (const [kind, answer, says] of failures) {
    const hub = queuedAdmin();
    hub.routes.set("graphql enqueuePullRequest jump", graphqlError("busy"));
    hub.routes.set("graphql enqueuePullRequest add", answer);
    assert.throws(
      () => jumpWith(hub),
      (e: Error) =>
        says.test(e.message.split("Adding it back failed: ")[1] ?? "") &&
        e.message.endsWith(
          `https://github.com/${repo}/pull/7 is out of the main merge queue and needs adding back.`,
        ),
      kind,
    );
    assert.equal(writes(hub).length, 3, kind);
  }
});

test("MQ13.2: every failure of the dequeue makes no jump and says so", () => {
  for (const [kind, answer, says] of failures) {
    const hub = queuedAdmin();
    hub.routes.set("graphql dequeuePullRequest", answer);
    assert.throws(
      () => jumpWith(hub),
      (e: Error) =>
        /out of the main merge queue for a jump/.test(e.message) &&
        says.test(e.message) &&
        // A lost answer may have taken the PR out.
        e.message.includes("Check that it is still in the main merge queue") ===
          (kind === "lost answer"),
      kind,
    );
    assert.deepEqual(writes(hub), ["graphql dequeuePullRequest"], kind);
  }
});

test("MQ13.3: a 429 on the jump records the limit, and the one add back still goes out past it", () => {
  const hub = queuedAdmin();
  hub.routes.set("graphql enqueuePullRequest jump", limited);
  assert.throws(() => jumpWith(hub), /GitHub added it back at the back\.$/);
  assert.deepEqual(writes(hub), [
    "graphql dequeuePullRequest",
    "graphql enqueuePullRequest jump",
    "graphql enqueuePullRequest add",
  ]);
  // The limit file stays, and checkLimit still stops every other call.
  assert.equal(limits(hub).length, 1);
  const sent = hub.calls.length;
  assert.throws(() => hub.viewerPermission(repo), RateLimited);
  assert.equal(hub.calls.length, sent);
  // Under the same limit, a 429 on the add back too says the PR is out.
  const twice = queuedAdmin();
  twice.routes.set("graphql enqueuePullRequest jump", limited);
  twice.routes.set("graphql enqueuePullRequest add", limited);
  assert.throws(
    () => jumpWith(twice),
    /Adding it back failed: GitHub rate limit reached.* is out of the main merge queue and needs adding back\.$/,
  );
  assert.equal(writes(twice).length, 3);
});

test("MQ12.6: a jump whose comment fails says not to jump the head again", () => {
  const hub = world();
  hub.routes.set(`POST repos/${repo}/issues/7/comments`, {
    status: 500,
    body: { message: "oops" },
  });
  assert.throws(
    () => jumpWith(hub),
    /Jumped .* at 1{40}, but the jump comment failed: .*Don't jump this head again\.$/,
  );
});

// MQ11.6: `design` is claimed and in `conflict`; generate, fixtures and
// release wait on it. Spec PR #7 changes the mapping spec.
const specFolder = { ...folder, dir: "todo/delivery" };
const blocked = (
  task: Record<string, unknown> = {},
  tasks: Record<string, unknown> = {},
): Journal =>
  ({
    tasks: {
      design: {
        attempt: { claimSha: "c" },
        phase: { kind: "conflict", since: "", last: "" },
        ...task,
      },
      ...tasks,
    },
  }) as unknown as Journal;
function unblocksWorld(state: Journal) {
  const hub = world({ pr: { headRefName: "spec/mapping-fix" } });
  hub.routes.set(
    `GET repos/${repo}/compare/${base}...${head}`,
    ok({
      status: "ahead",
      files: [{ filename: "specs/todo/delivery/mapping.md" }],
    }),
  );
  const reads: string[] = [];
  return {
    hub,
    reads,
    over: {
      unblocks: {
        task: "design",
        folders: [specFolder],
        state: (epic: string) => {
          reads.push(epic);
          hub.calls.push(`state ${epic}`);
          return state;
        },
      },
    },
  };
}

// IF1.3: the record a real pass stores for a claimed task it holds, here
// `fixtures` once a revision includes the `cache` spec above it.
function heldByPass() {
  const one = (name: string, lines: string[]) => ({
    name,
    exists: true,
    flat: true,
    files: {
      [`${name}.md`]: ["---", "repo: sdk", "---", `# ${name}`, "## Tasks"]
        .concat(lines)
        .join("\n"),
    },
  });
  const fixtures = ["- [ ] `fixtures` Write fixtures", "  - Fixtures compile."];
  const { c } = setup(one("mapping", fixtures)),
    forge = new GateForge();
  Object.assign(c, { hub: forge, ledger: new Ledger(forge, slug, "mapping") });
  c.policy = policy({ ...settings, tasks: {} });
  openTask(c, forge, pull("fixtures", { missing: ["test"] }), false);
  runPass(
    mergeLater(c, [
      one("mapping", [
        "- [ ] `cache` Include the [cache design](cache.md)",
        ...fixtures,
      ]),
      one("cache", ["- [ ] `cache-build` Build the cache", "  - It caches."]),
    ]),
    true,
  );
  const rec = c.ledger.read().state.tasks.fixtures;
  assert.equal(rec.phase?.kind, "prerequisites");
  assert.deepEqual(rec.held?.tasks, ["cache-build"]);
  return rec;
}

test("MQ11.6, §D7: --unblocks on a spec PR for a held task with 3 waiting gives one unblocks jump", () => {
  const { hub, over } = unblocksWorld(blocked({ ...heldByPass() }));
  const out = jumpWith(hub, over);
  assert.equal(out.reason, "unblocks");
  assert.equal(
    out.comment,
    `Jumped the main queue: unblocks, 3 tasks wait on design, 2 entries passed, 1 rebuilt. Head ${head}.`,
  );
  // §D7: no base checks; 1 files read and 1 epic state read.
  assert.deepEqual(hub.calls, [
    ...readsBefore(),
    `GET repos/${repo}/compare/${base}...${head}`,
    "state mapping",
    "graphql viewerPermission",
    "graphql enqueuePullRequest jump",
    `POST repos/${repo}/issues/7/comments`,
  ]);
});

test("MQ11.6: --unblocks counts only waiting tasks that haven't landed, and a set's members", () => {
  // A landed waiting task doesn't count, so 2 fall below 3.
  const landed = unblocksWorld(
    blocked({}, { generate: { finished: { commit: "x" } } }),
  );
  refused(landed.hub, "MQ11.6", landed.over);
  // With fixtures in design's set, release and generate wait: 2.
  const set = unblocksWorld(blocked({ members: ["fixtures"] }));
  refused(set.hub, "MQ11.6", set.over);
  const low = unblocksWorld(blocked());
  refused(low.hub, "MQ11.6", {
    ...low.over,
    policy: testPolicy({ queueJumpUnblocks: 4 }),
  });
});

test("MQ11.6: a ticked task counts as landed, both as the named task and as a waiting one", () => {
  const tick = (id: string) => ({
    ...specFolder,
    files: {
      "mapping.md": folder.files["mapping.md"].replace(
        `- [ ] \`${id}\``,
        `- [x] \`${id}\``,
      ),
    },
  });
  for (const id of ["design", "generate"]) {
    const { hub, over } = unblocksWorld(blocked());
    refused(hub, "MQ11.6", {
      unblocks: { ...over.unblocks, folders: [tick(id)] },
    });
  }
});

test("MQ11.6: a task in two epics refuses", () => {
  const { hub, over } = unblocksWorld(blocked());
  refused(hub, "MQ11.6", {
    unblocks: {
      ...over.unblocks,
      folders: [specFolder, { ...specFolder, name: "copy" }],
    },
  });
});

test("MQ11.3, MQ11.6: --unblocks needs more waiting tasks than entries built ahead", () => {
  const built = { headCommit: { oid: "q" } },
    entries = [entry(41, 1, built), entry(42, 2, built), entry(43, 3, built)];
  const { hub, over } = unblocksWorld(blocked());
  hub.routes.set(
    "graphql mergeQueue",
    ok({
      data: { repository: { mergeQueue: { entries: { nodes: entries } } } },
    }),
  );
  refused(hub, "MQ11.6", over);
});

test("MQ11.6: --unblocks refuses a task that isn't blocked, a stopped, unclaimed or landed task, an unknown task, and a PR that doesn't change its spec", () => {
  const waits = { phase: { kind: "prerequisites", since: "", last: "" } };
  for (const state of [
    blocked({ phase: { kind: "running", since: "", last: "" } }),
    // A row a pass shows while the task waits, with no hold on it, or a
    // hold whose claim gave way.
    blocked(waits),
    blocked({
      ...waits,
      held: { tasks: ["x"], at: "", ended: "2026-01-01T00:00:00Z" },
    }),
    blocked({ stopped: { comment: 1, url: "u", at: "" } }),
    blocked({ attempt: undefined }),
    blocked({ finished: { commit: "x" } }),
  ]) {
    const { hub, over } = unblocksWorld(state);
    refused(hub, "MQ11.6", over);
  }
  for (const kind of ["conflict", "configuration"]) {
    const { hub, over } = unblocksWorld(
      blocked({ phase: { kind, since: "", last: "" } }),
    );
    assert.equal(jumpWith(hub, over).reason, "unblocks", kind);
  }
  const unknown = unblocksWorld(blocked());
  refused(unknown.hub, "MQ11.6", {
    unblocks: { ...unknown.over.unblocks, task: "nope" },
  });
  const other = unblocksWorld(blocked());
  other.hub.routes.set(
    `GET repos/${repo}/compare/${base}...${head}`,
    ok({ status: "ahead", files: [{ filename: "specs/todo/x/other.md" }] }),
  );
  refused(other.hub, "MQ11.6", other.over);
  assert.deepEqual(other.reads, []);
});

// A pass over design's PR, a base-red candidate, with #7 in the queue.
function passWithEntry(jumped: boolean) {
  const { c, hub } = setup(folder);
  c.policy = policy({
    ...settings,
    repositories: {
      sdk: {
        ...settings.repositories.sdk,
        method: "squash",
        landing: "auto",
      },
    },
    tasks: {},
    progress: "pull",
  });
  hub.gate = false;
  hub.strictBase = () => false;
  hub.queues.set("main", {
    merge_method: "SQUASH",
    grouping_strategy: "ALLGREEN",
  });
  runPass(c, true);
  hub.pulls.set(branch("design"), pull("design", { baseHead: "base" }));
  // The base is red and design's head holds it: a base-red candidate.
  hub.pushed.set("base", { failed: ["test"], missing: [] });
  hub.outsiders.set(41, { position: 1, state: "AWAITING_CHECKS", built: true });
  hub.outsiders.set(7, { position: 2, state: "QUEUED", jump: jumped });
  runPass(c, true);
  return hub.queueAdds.filter((a) => a.endsWith("jump"));
}

test("MQ12.5: a pass makes no jump while an entry the command jumped reads jump true", () => {
  assert.deepEqual(passWithEntry(true), []);
  // The same queue with the entry not jumped lets the pass jump.
  assert.equal(passWithEntry(false).length, 1);
});

test("MQ11.5: avoozl queue jump --help lists the command and its flags", () => {
  const cli = fileURLToPath(new URL("../src/cli.ts", import.meta.url));
  const help = execFileSync(process.execPath, [cli, "queue", "--help"], {
    encoding: "utf8",
  });
  assert.match(help, /^avoozl queue jump OWNER\/REPO#PR /);
  for (const flag of ["--destination", "--unblocks", "--repo", "--root"])
    assert.ok(help.includes(flag), flag);
});

test("MQ11.7: a refusal exits with status 1 and names what refused", () => {
  const cli = fileURLToPath(new URL("../src/cli.ts", import.meta.url));
  const r = spawnSync(process.execPath, [cli, "queue", "jump", "7"], {
    encoding: "utf8",
  });
  assert.equal(r.status, 1);
  assert.match(r.stderr, /Name one PR: queue jump OWNER\/REPO#NUMBER\./);
  // --unblocks belongs to queue jump alone.
  const other = spawnSync(
    process.execPath,
    [cli, "status", "x", "--unblocks", "design"],
    { encoding: "utf8" },
  );
  assert.equal(other.status, 1);
  assert.match(other.stderr, /Use --unblocks with queue jump\./);
});
