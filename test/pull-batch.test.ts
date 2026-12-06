import { test } from "node:test";
import assert from "node:assert/strict";
import { Worker } from "node:worker_threads";
import type { ApiRequest, ApiResponse } from "../src/github-api.ts";
import { GitHub } from "../src/github.ts";
import { exchange } from "../src/github-http.ts";
import { policy, type CheckSource } from "../src/policy.ts";
import { restAnswers, type PullNode } from "../src/pull-batch.ts";

const repo = "org/sdk",
  head = "h".repeat(40);
const bot = (login: string) => ({ __typename: "Bot", login });
const user = (login: string) => ({ __typename: "User", login });
type Run = PullNode["commits"]["nodes"][0]["commit"]["checkSuites"]["nodes"][0];
type Context = NonNullable<
  PullNode["commits"]["nodes"][0]["commit"]["status"]
>["contexts"][0];
function run(name: string, i = 1): Run["checkRuns"]["nodes"][0] {
  return {
    databaseId: i,
    name,
    status: "COMPLETED",
    conclusion: "SUCCESS",
    startedAt: "2026-12-03T10:00:00Z",
    completedAt: "2026-12-03T10:05:00Z",
  };
}
function status(context: string, creator: string, createdAt: string): Context {
  return {
    context,
    state: "SUCCESS",
    description: null,
    createdAt,
    targetUrl: "https://ci.example/1",
    creator: creator.endsWith("[bot]")
      ? bot(creator.slice(0, -5))
      : user(creator),
  };
}
function node(o: {
  number?: number;
  runs?: Run[];
  contexts?: Context[];
  mergeable?: PullNode["mergeable"];
  moreReviews?: boolean;
}): PullNode {
  return {
    id: "PR_1",
    number: o.number ?? 7,
    title: "Add a widget",
    url: `https://github.com/${repo}/pull/${o.number ?? 7}`,
    body: "Closes #3",
    isDraft: false,
    createdAt: "2026-12-03T09:00:00Z",
    mergeable: o.mergeable ?? "MERGEABLE",
    autoMergeRequest: null,
    mergeQueueEntry: null,
    headRefName: "avoozl/widget/w-1",
    headRefOid: head,
    headRepository: { nameWithOwner: repo },
    baseRefName: "main",
    baseRepository: { nameWithOwner: repo },
    author: bot("avoozl-gate"),
    reviewRequests: {
      pageInfo: { hasNextPage: false },
      nodes: [{ requestedReviewer: user("lang") }, { requestedReviewer: {} }],
    },
    reviews: {
      pageInfo: { hasNextPage: !!o.moreReviews },
      nodes: [
        {
          databaseId: 5,
          state: "APPROVED",
          submittedAt: "2026-12-03T10:06:00Z",
          author: user("lang"),
          commit: { oid: head },
        },
      ],
    },
    commits: {
      nodes: [
        {
          commit: {
            oid: head,
            status: { contexts: o.contexts ?? [] },
            checkSuites: {
              pageInfo: { hasNextPage: false },
              nodes: o.runs ?? [],
            },
          },
        },
      ],
    },
  };
}
const suite = (app: number, ...runs: Run["checkRuns"]["nodes"]): Run => ({
  app: { databaseId: app },
  checkRuns: { pageInfo: { hasNextPage: false }, nodes: runs },
});

test("the open PR query answers REST reads in REST's shapes", () => {
  const answers = new Map(
    restAnswers(
      repo,
      [
        node({
          runs: [suite(15368, run("test"))],
          contexts: [status("ci/x", "ci-bot[bot]", "2026-12-03T10:01:00Z")],
        }),
      ],
      [],
    ),
  );
  const pull = answers.get(`repos/${repo}/pulls/7`) as Record<string, unknown>;
  assert.equal(pull.state, "open");
  // GraphQL names an App's bot without the [bot] REST adds.
  assert.deepEqual(pull.user, { login: "avoozl-gate[bot]" });
  assert.deepEqual(pull.head, {
    ref: "avoozl/widget/w-1",
    sha: head,
    repo: { full_name: repo },
  });
  assert.deepEqual(pull.requested_reviewers, [{ login: "lang" }]);
  assert.equal(pull.mergeable, true);
  assert.deepEqual(
    answers.get(`repos/${repo}/pulls?state=open&per_page=100&page=1`),
    [pull],
  );
  assert.deepEqual(
    answers.get(`repos/${repo}/pulls?state=open&base=main&per_page=100&page=1`),
    [pull],
  );
  assert.deepEqual(
    answers.get(`repos/${repo}/pulls/7/reviews?per_page=100&page=1`),
    [
      {
        id: 5,
        user: { login: "lang" },
        state: "APPROVED",
        commit_id: head,
        submitted_at: "2026-12-03T10:06:00Z",
      },
    ],
  );
  assert.deepEqual(
    answers.get(
      `repos/${repo}/commits/${head}/check-runs?filter=latest&per_page=100&page=1`,
    ),
    {
      total_count: 1,
      check_runs: [
        {
          id: 1,
          name: "test",
          head_sha: head,
          status: "completed",
          conclusion: "success",
          started_at: "2026-12-03T10:00:00Z",
          completed_at: "2026-12-03T10:05:00Z",
          app: { id: 15368 },
        },
      ],
    },
  );
  assert.deepEqual(
    answers.get(`repos/${repo}/commits/${head}/statuses?per_page=100&page=1`),
    [
      {
        context: "ci/x",
        state: "success",
        description: null,
        created_at: "2026-12-03T10:01:00Z",
        target_url: "https://ci.example/1",
        creator: { login: "ci-bot[bot]" },
      },
    ],
  );
});

test("the open PR query pages at 100 and leaves incomplete or stale reads to REST", () => {
  const runs = Array.from({ length: 100 }, (_, i) => run(`t${i}`, i + 1));
  const answers = new Map(
    restAnswers(
      repo,
      [
        node({
          runs: [suite(1, ...runs)],
          mergeable: "UNKNOWN",
          moreReviews: true,
          contexts: [{ ...status("lint", "x", "t"), state: "EXPECTED" }],
        }),
      ],
      [],
    ),
  );
  const checks = `repos/${repo}/commits/${head}/check-runs?filter=latest`;
  assert.equal(
    (
      answers.get(`${checks}&per_page=100&page=1`) as {
        check_runs: unknown[];
      }
    ).check_runs.length,
    100,
  );
  assert.deepEqual(
    (answers.get(`${checks}&per_page=100&page=2`) as { check_runs: unknown[] })
      .check_runs,
    [],
  );
  // A stale mergeable state and a second page of reviews read REST.
  assert.equal(answers.has(`repos/${repo}/pulls/7`), false);
  assert.equal(
    answers.has(`repos/${repo}/pulls/7/reviews?per_page=100&page=1`),
    false,
  );
  // REST has no status for a context a ruleset only expects.
  assert.deepEqual(
    answers.get(`repos/${repo}/commits/${head}/statuses?per_page=100&page=1`),
    [],
  );
});

const ok = (body: unknown): ApiResponse => ({
  status: 200,
  headers: new Map(),
  text: JSON.stringify(body),
});
/** A GitHub whose open PR query answers `pull` and whose REST reads `rest` answers. */
class Batch extends GitHub {
  sent: string[] = [];
  pull: PullNode;
  rest: Record<string, unknown>;
  constructor(pull: PullNode, rest: Record<string, unknown> = {}) {
    super();
    this.pull = pull;
    this.rest = rest;
  }
  override login() {
    return "driver";
  }
  override exchange(requests: ApiRequest[]) {
    return requests.map((r) => {
      this.sent.push(r.endpoint);
      if (r.endpoint === "graphql")
        return ok({
          data: {
            repository: {
              pullRequests: {
                pageInfo: { hasNextPage: false, endCursor: null },
                nodes: [this.pull],
              },
            },
          },
        });
      const path = r.endpoint.split("?")[0];
      if (path in this.rest) return ok(this.rest[path]);
      return { status: 404, headers: new Map(), text: "{}" };
    });
  }
}
const destination = (checkSources: Record<string, CheckSource>) =>
  policy({
    specsBranch: "main",
    repositories: {
      sdk: {
        repository: repo,
        base: "main",
        checks: ["test", "ci/x"],
        checkSources,
      },
    },
  }).repositories.sdk;

test("GP4.1: batched answers keep producer checks as strict as REST", () => {
  const sources = { test: { app: 15368 }, "ci/x": { creator: "ci-bot[bot]" } },
    d = destination(sources);
  // The check run comes from another App; the newest ci/x status is
  // mallory's, and only REST's full history holds the older one from the
  // named bot.
  const pull = node({
    runs: [suite(999, run("test"))],
    contexts: [status("ci/x", "mallory", "2026-12-03T10:02:00Z")],
  });
  const history = [
    {
      context: "ci/x",
      state: "success",
      created_at: "2026-12-03T10:02:00Z",
      creator: { login: "mallory" },
    },
    {
      context: "ci/x",
      state: "success",
      created_at: "2026-12-03T10:01:00Z",
      creator: { login: "ci-bot[bot]" },
    },
  ];
  const rest = {
    [`repos/${repo}/commits/${head}/check-runs`]: {
      total_count: 1,
      check_runs: [
        {
          ...run("test"),
          id: 1,
          head_sha: head,
          status: "completed",
          conclusion: "success",
          app: { id: 999 },
        },
      ],
    },
    [`repos/${repo}/commits/${head}/statuses`]: history,
  };
  const batched = new Batch(pull, rest).snapshot();
  batched.openPulls(repo, [sources]);
  batched.sent.length = 0;
  const fromBatch = batched.checks(d, head, "", null);
  // The check run answered from the query; the statuses had to read REST.
  assert.deepEqual(batched.sent, [
    `repos/${repo}/commits/${head}/statuses?per_page=100&page=1`,
  ]);
  const fromRest = new Batch(pull, rest).checks(d, head, "", null);
  assert.deepEqual(fromBatch.missing, ["test"]);
  assert.deepEqual(fromBatch.missing, fromRest.missing);
  assert.deepEqual(fromBatch.failed, fromRest.failed);
  // With the named App's run and the named bot's newest status, the query
  // alone admits both.
  const good = new Batch(
    node({
      runs: [suite(15368, run("test"))],
      contexts: [status("ci/x", "ci-bot[bot]", "2026-12-03T10:03:00Z")],
    }),
  ).snapshot();
  good.openPulls(repo, [sources]);
  good.sent.length = 0;
  assert.deepEqual(good.checks(d, head, "", null).missing, []);
  assert.deepEqual(good.sent, []);
});

test("a snapshot prefetches lists side by side and answers each failure once", () => {
  const hub = new Batch(node({}), { "repos/org/sdk/issues/1/comments": [] });
  let batches = 0;
  const exchange = hub.exchange.bind(hub);
  hub.exchange = (requests) => (batches++, exchange(requests));
  // Outside a snapshot, nothing is read ahead.
  hub.prefetch(["repos/org/sdk/issues/1/comments"]);
  assert.equal(batches, 0);
  const snap = hub.snapshot();
  snap.prefetch([
    "repos/org/sdk/issues/1/comments",
    "repos/org/sdk/issues/2/comments",
  ]);
  assert.equal(batches, 1);
  assert.equal(snap.sent.length, 2);
  assert.deepEqual(snap.list("repos/org/sdk/issues/1/comments"), []);
  assert.equal(
    snap.optional("repos/org/sdk/issues/2/comments?per_page=100&page=1"),
    null,
  );
  assert.equal(batches, 1);
  // The failure answered once, so the next read asks GitHub again.
  assert.throws(() => snap.list("repos/org/sdk/issues/2/comments"), /HTTP 404/);
  assert.equal(batches, 2);
});

test("the in-process client answers a batch in order, a few at a time", async () => {
  // The server runs on its own thread, since exchange blocks this one.
  const server = new Worker(
    `const http = require("node:http"), { parentPort } = require("node:worker_threads");
    let open = 0, most = 0;
    const s = http.createServer((req, res) => {
      most = Math.max(most, ++open);
      setTimeout(() => {
        open--;
        res.setHeader("etag", '"' + req.url + '"');
        res.end(JSON.stringify({ url: req.url, most, auth: req.headers.authorization }));
      }, 30);
    }).listen(0, "127.0.0.1", () => parentPort.postMessage(s.address().port));`,
    { eval: true },
  );
  const port = await new Promise<number>((resolve) =>
    server.once("message", resolve),
  );
  try {
    const sent = Array.from({ length: 8 }, (_, i) => ({
      method: "GET",
      url: `http://127.0.0.1:${port}/${i}`,
      headers: { authorization: "Bearer t" },
    }));
    const got = exchange(
      [...sent, { method: "GET", url: "http://127.0.0.1:1/", headers: {} }],
      3,
    );
    const bodies = got.slice(0, 8).map((r) => {
      assert.ok("status" in r && r.status === 200);
      assert.ok(
        r.headers.some(
          ([k, v]) => k === "etag" && v === `"${JSON.parse(r.text).url}"`,
        ),
      );
      return JSON.parse(r.text);
    });
    assert.deepEqual(
      bodies.map((b) => b.url),
      sent.map((_, i) => `/${i}`),
    );
    assert.ok(bodies.every((b) => b.auth === "Bearer t"));
    assert.ok(Math.max(...bodies.map((b) => b.most)) <= 3);
    assert.ok(Math.max(...bodies.map((b) => b.most)) > 1);
    assert.ok("error" in got[8]);
  } finally {
    await server.terminate();
  }
});

test("MQ3.6: the open PR query carries each PR's merge queue entry", () => {
  const entry = { position: 1, state: "QUEUED" },
    answers = new Map(
      restAnswers(
        repo,
        [node({}), { ...node({ number: 8 }), mergeQueueEntry: entry }],
        [],
      ),
    );
  const read = (n: number) =>
    (answers.get(`repos/${repo}/pulls/${n}`) as Record<string, unknown>)
      .merge_queue_entry;
  assert.equal(read(7), null);
  assert.deepEqual(read(8), entry);
});
