import assert from "node:assert/strict";
import {
  mkdtempSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { activity } from "../src/activity.ts";
import { GitHub } from "../src/github.ts";
import { newestLease } from "../src/claims.ts";
import { hash } from "../src/plan.ts";
import { PollCache, RateLimited } from "../src/poll-cache.ts";
import { policy } from "../src/policy.ts";

function fixture(t: TestContext) {
  const root = mkdtempSync(join(tmpdir(), "avoozl-poll-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  return () => {
    const hub = new GitHub(new PollCache(root));
    hub.login = () => "maintainer";
    return hub;
  };
}
function http(status: number, headers: Record<string, string>, body?: unknown) {
  return [
    `HTTP/2.0 ${status} test`,
    ...Object.entries(headers).map(([k, v]) => `${k}: ${v}`),
    "",
    body === undefined ? "" : JSON.stringify(body),
  ].join("\r\n");
}
function failed(response: string) {
  return Object.assign(Error("gh: HTTP error"), { response });
}

test("five-minute sweeps preserve explicit tracker schedules", () => {
  const config = {
    specsBranch: "main",
    repositories: {
      sdk: { repository: "org/sdk", base: "main", checks: ["test"] },
    },
  };
  assert.equal(policy(config).sweepMinutes, 5);
  assert.equal(policy({ ...config, sweepMinutes: 12 }).sweepMinutes, 12);
});

test("each page revalidates across processes and credentials before using cached data", (t) => {
  const fresh = fixture(t),
    a = fresh(),
    b = fresh();
  let changed = false;
  const firstPage = Array.from({ length: 100 }, (_, i) => i);
  a.gh = (args) => {
    assert.ok(args.includes("--include"));
    assert.ok(!args.includes("-H"));
    return args.includes("rows?per_page=100&page=1")
      ? http(200, { ETag: 'W/"one"' }, firstPage)
      : http(200, { ETag: '"two"' }, [100]);
  };
  assert.equal(a.list("rows").length, 101);
  b.gh = (args) => {
    if (args.includes("rows?per_page=100&page=1")) {
      assert.ok(args.includes('If-None-Match: W/"one"'));
      throw failed(http(304, {})); // gh exits 1 for 304
    }
    assert.ok(args.includes('If-None-Match: "two"'));
    changed = true;
    return http(200, { etag: '"three"' }, [101]);
  };
  assert.equal(b.list("rows").at(-1), 101);
  assert.ok(changed);
  b.login = () => "other";
  b.gh = (args) => {
    assert.ok(!args.includes("-H"));
    throw failed(http(403, {}, { message: "Forbidden" }));
  };
  assert.throws(() => b.list("rows"), /gh: HTTP error/);
  a.gh = (args) => {
    assert.ok(!args.includes("-H"));
    return http(204, {});
  };
  assert.equal(a.api("rows?per_page=100&page=1", "PATCH", {}), null);
});

test("rate limits stop all processes and writes until the later deadline", (t) => {
  const fresh = fixture(t),
    a = fresh(),
    b = fresh();
  const now = Date.parse("2026-01-01T00:00:00Z");
  t.mock.timers.enable({ apis: ["Date"], now });
  const retry = now + 120000;
  a.gh = () => {
    throw failed(
      http(
        403,
        {
          "Retry-After": "30",
          "X-RateLimit-Remaining": "0",
          "X-RateLimit-Reset": String(retry / 1000),
        },
        { message: "API rate limit exceeded" },
      ),
    );
  };
  const until = (deadline: number) => (e: unknown) =>
    e instanceof RateLimited && e.retryAt === new Date(deadline).toISOString();
  assert.throws(() => a.api("a"), until(retry));
  b.gh = () => assert.fail("a sleeping watch contacted GitHub");
  assert.throws(() => b.api("different-repo", "POST", {}), until(retry));
  t.mock.timers.tick(120000);
  b.gh = () =>
    http(
      200,
      {
        "X-RateLimit-Remaining": "0",
        "X-RateLimit-Reset": String((retry + 60000) / 1000),
      },
      { number: 1 },
    );
  assert.deepEqual(b.api("issues", "POST", {}), { number: 1 });
  assert.throws(() => a.api("a"), until(retry + 60000));
});

test("optional reads distinguish an HTTP 404 from an error message quoting one", (t) => {
  const hub = fixture(t)();
  hub.gh = () => {
    throw failed(http(404, {}));
  };
  assert.equal(hub.optional("missing"), null);
  hub.gh = () => {
    throw Object.assign(Error("proxy failed after HTTP 404"), {
      response: http(502, {}),
    });
  };
  assert.throws(() => hub.optional("unavailable"), /proxy failed/);
});

test("a full set of matching lease refs needs only one request", (t) => {
  const hub = fixture(t)();
  const prefix = "avoozl-lease/sdk/task/";
  let reads = 0;
  hub.gh = (args) => {
    assert.equal(++reads, 1);
    assert.ok(args.includes(`repos/org/sdk/git/matching-refs/heads/${prefix}`));
    return http(
      200,
      {},
      Array.from({ length: 100 }, (_, i) => ({
        ref: `refs/heads/${prefix}${i + 1}`,
        object: { sha: `commit-${i + 1}` },
      })),
    );
  };
  assert.equal(newestLease(hub, "org/sdk", prefix)?.generation, 100);
});

test("secondary limits without a reset back off across repeated sweeps", (t) => {
  const fresh = fixture(t),
    hub = fresh(),
    now = Date.now();
  t.mock.timers.enable({ apis: ["Date"], now });
  hub.gh = () => {
    throw failed(
      http(403, {}, { message: "You have exceeded a secondary rate limit" }),
    );
  };
  assert.throws(() => hub.api("a"), RateLimited);
  t.mock.timers.tick(60000);
  assert.throws(
    () => hub.api("a"),
    (e: unknown) =>
      e instanceof RateLimited && Date.parse(e.retryAt) === now + 180000,
  );
});

test("a GraphQL secondary limit with HTTP 200 defers the REST watch", (t) => {
  const fresh = fixture(t);
  const hub = fresh();
  hub.gh = () => {
    const message = "You have exceeded a secondary rate limit";
    throw Object.assign(Error(`gh: ${message}`), {
      response: http(200, {}, { errors: [{ message }] }),
    });
  };
  assert.throws(() => hub.api("graphql", "POST", {}), RateLimited);
  const next = fresh();
  next.gh = () => assert.fail("REST read during a cooldown");
  assert.throws(() => next.api("repos/org/sdk"), RateLimited);
});

test("activity replays new issues and edited tracking and PR conversations after a partial read", (t) => {
  const fresh = fixture(t),
    hub = fresh(),
    repo = "org/sdk",
    start = 1700000000000;
  const issue = (n: number, at: number) => ({
    number: n,
    title: `Issue ${n}`,
    labels: [{ name: "sdk" }],
    body: "Related to #7",
    html_url: `https://github.com/org/sdk/issues/${n}`,
    created_at: new Date(at).toISOString(),
  });
  const comment = (url: string, body: string) => ({
    html_url: url,
    user: { login: "dev" },
    body,
  });
  const entries = new Map<string, unknown[]>([
    ["issues/7/comments", [comment("issue-comment", "before")]],
    ["issues/18/comments", []],
    ["pulls/18/reviews", [comment("review", "review")]],
    ["pulls/18/comments", [comment("inline", "line")]],
  ]);
  let history: unknown[] = [
    issue(3, start),
    issue(2, start),
    issue(1, start - 1000),
  ];
  let unavailable = false;
  hub.api = <T>(path: string) => {
    const [resource, qs] = path.slice(`repos/${repo}/`.length).split("?");
    if (resource === "issues") {
      if (unavailable) throw Error("read interrupted");
      const page = Number(new URLSearchParams(qs).get("page"));
      return history.slice((page - 1) * 100, page * 100) as T;
    }
    assert.ok(entries.has(resource));
    return entries.get(resource) as T;
  };
  const poll = (cursor?: string) => activity(hub, repo, [7], [18], cursor);
  const baseline = poll();
  assert.equal(baseline.changes.length, 3);
  assert.deepEqual(baseline.openedIssues, []);
  assert.deepEqual(poll(baseline.cursor).changes, []);
  entries.set("issues/7/comments", [
    comment("issue-comment", "edited"),
    comment("reply", "new question"),
  ]);
  entries.set("pulls/18/comments", [comment("inline", "fixed")]);
  const sameSecond = issue(4, start),
    pull = {
      ...issue(5, start + 1000),
      pull_request: { html_url: "https://github.com/org/sdk/pull/5" },
    },
    newer = Array.from({ length: 102 }, (_, i) => issue(109 - i, start + 2000));
  history = [...newer, pull, sameSecond, ...history];
  unavailable = true;
  assert.throws(() => poll(baseline.cursor), /read interrupted/);
  unavailable = false;
  const next = poll(baseline.cursor);
  assert.deepEqual(
    next.changes.map((v) => v.body),
    ["edited", "new question", "fixed"],
  );
  assert.deepEqual(
    next.openedIssues.map((v) => v.number),
    [...newer.map((v) => v.number), 4],
  );
  assert.deepEqual(poll(baseline.cursor), next);
  assert.deepEqual(
    next.openedPulls.map(({ number, url }) => [number, url]),
    [[5, pull.pull_request.html_url]],
  );
  assert.deepEqual(poll(next.cursor), {
    cursor: next.cursor,
    resynced: false,
    changes: [],
    openedIssues: [],
    openedPulls: [],
  });
});

test("overlapping discussion pages deliver each change once and preserve idle cursors", (t) => {
  const hub = fixture(t)();
  const comments = Array.from({ length: 101 }, (_, i) => ({
    html_url: `https://github.com/org/sdk/issues/1#issuecomment-${i}`,
    user: { login: "dev" },
    body: `Comment ${i}`,
  }));
  // The same entry straddles two pages when the collection changes mid-read.
  comments.splice(100, 0, comments[99]);
  let state = "PENDING";
  hub.api = <T>(endpoint: string) => {
    const url = new URL(endpoint, "https://api.github.com");
    if (url.pathname.endsWith("/issues/1/comments")) {
      const page = Number(url.searchParams.get("page"));
      return comments.slice((page - 1) * 100, page * 100) as T;
    }
    if (url.pathname.endsWith("/reviews"))
      return [{ html_url: "review", user: null, body: "Review", state }] as T;
    return [] as T;
  };
  const poll = (cursor?: string) => activity(hub, "org/sdk", [1], [1], cursor);
  const initial = poll();
  assert.equal(initial.changes.length, 101);
  const path = join(
    hub.pollCache.directory,
    hash(`activity ${initial.cursor}`),
  );
  const recent = new Date(Date.now() - 5000);
  utimesSync(path, recent, recent);
  const stat = statSync(path);
  comments.reverse();
  const idle = poll(initial.cursor);
  assert.equal(idle.cursor, initial.cursor);
  assert.deepEqual(idle.changes, []);
  assert.equal(statSync(path).mtimeMs, stat.mtimeMs);
  comments.at(-1)!.body = "Edited on the last page";
  state = "APPROVED";
  assert.deepEqual(
    poll(idle.cursor).changes.map((v) => v.body),
    ["Edited on the last page", "Review"],
  );
  writeFileSync(path, "{");
  const recovered = poll(initial.cursor);
  assert.equal(recovered.resynced, true);
  assert.equal(recovered.changes.length, 102);
});

test("a sub-issue is created with its parent in one write, and a link is one write", (t) => {
  const hub = fixture(t)();
  const calls: { args: string[]; input: unknown }[] = [];
  hub.gh = (args, input) => {
    calls.push({ args, input });
    if (args.includes("repos/org/sdk"))
      return http(200, {}, { node_id: "R_repo" });
    if (args.includes("graphql"))
      return http(
        200,
        {},
        {
          data: {
            createIssue: {
              issue: { number: 9, databaseId: 90, url: "issues/9" },
            },
          },
        },
      );
    return http(201, {}, {});
  };
  const parent = {
    number: 3,
    node_id: "I_parent",
    body: "",
    state: "open",
    user: { login: "maintainer" },
    assignees: [],
    labels: [],
    html_url: "issues/3",
  };
  assert.deepEqual(hub.openSubIssue("org/sdk", parent, "Task", "Part of #3."), {
    number: 9,
    id: 90,
    html_url: "issues/9",
  });
  const writes = calls.filter((c) => c.args.includes("POST"));
  assert.equal(writes.length, 1);
  assert.deepEqual((writes[0].input as { variables: unknown }).variables, {
    repositoryId: "R_repo",
    parentIssueId: "I_parent",
    title: "Task",
    body: "(from Avoozl bot)\n\nPart of #3.",
  });
  calls.length = 0;
  hub.linkSubIssue("org/sdk", 3, 90);
  assert.deepEqual(calls, [
    {
      args: [
        "api",
        "--include",
        "-X",
        "POST",
        "repos/org/sdk/issues/3/sub_issues",
        "--input",
        "-",
      ],
      input: { sub_issue_id: 90 },
    },
  ]);
});
