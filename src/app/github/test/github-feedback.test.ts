import { defaultJob, fixedCredentials } from "../../test/github-credentials.ts";
// feedbackRead (pf-2.1): one query for the changed pull requests and issues
// of a repository. Fake GraphQL; no network.
import assert from "node:assert/strict";
import test from "node:test";
import { GitHubClient } from "../github.ts";

interface Query {
  query: string;
  variables: Record<string, unknown>;
}

function client(repository: Record<string, unknown>) {
  const queries: Query[] = [],
    github = defaultJob(
      "check-in",
      new GitHubClient({
        credentials: fixedCredentials("test-token"),
        apiUrl: "https://api.example.test",
        fetch: async (_url, options) => {
          queries.push(JSON.parse(String(options?.body)));
          return new Response(JSON.stringify({ data: { repository } }), {
            status: 200,
          });
        },
      }),
    );
  return { github, queries };
}

const author = { __typename: "User", login: "dana" };
const pull = (number: number, threads: unknown[] = []) => ({
  number,
  url: `https://example.test/pull/${number}`,
  updatedAt: "2026-11-25T10:00:00Z",
  headRefOid: `sha${number}`,
  baseRefName: "main",
  timelineItems: {
    nodes: [
      {
        __typename: "PullRequestReview",
        fullDatabaseId: `${number}01`,
        state: "COMMENTED",
        body: "Rename this.",
        url: "u",
        submittedAt: "2026-11-25T09:00:00Z",
        author,
        commit: { oid: `sha${number}` },
      },
      {
        __typename: "IssueComment",
        fullDatabaseId: `${number}02`,
        body: "Looks close.",
        url: "u",
        createdAt: "2026-11-25T09:30:00Z",
        lastEditedAt: "2026-11-25T09:40:00Z",
        author,
      },
    ],
  },
  reviewThreads: { nodes: threads },
});

test("two pull requests and one issue come back from one query", async () => {
  const { github, queries } = client({
      p0: pull(4),
      p1: pull(5),
      i0: {
        number: 9,
        updatedAt: "2026-11-25T10:00:00Z",
        timelineItems: {
          nodes: [
            {
              __typename: "IssueComment",
              fullDatabaseId: "901",
              body: "Please also cover `p-2`.",
              url: "u",
              createdAt: "2026-11-25T09:00:00Z",
              author,
            },
          ],
        },
      },
    }),
    read = await github.feedbackRead("example/code", {
      pulls: [
        { number: 4, since: "2026-11-25T08:00:00Z" },
        { number: 5, since: "2026-11-24T08:00:00Z" },
      ],
      issues: [{ number: 9, since: "2026-11-23T08:00:00Z" }],
    });
  assert.equal(queries.length, 1);
  const [{ query, variables }] = queries;
  assert.match(query, /p0:pullRequest\(number:\$p0\)/);
  assert.match(query, /p1:pullRequest\(number:\$p1\)/);
  assert.match(query, /i0:issue\(number:\$i0\)/);
  assert.match(query, /timelineItems\(since:\$s1,/);
  assert.match(query, /timelineItems\(since:\$t0,/);
  assert.deepEqual(variables, {
    owner: "example",
    repo: "code",
    p0: 4,
    s0: "2026-11-25T08:00:00Z",
    p1: 5,
    s1: "2026-11-24T08:00:00Z",
    i0: 9,
    t0: "2026-11-23T08:00:00Z",
  });
  assert.deepEqual(Object.keys(read.pulls), ["4", "5"]);
  assert.equal(read.pulls[5]?.reviews[0].id, "501");
  assert.equal(read.pulls[5]?.reviews[0].commit, "sha5");
  assert.equal(read.pulls[5]?.comments[0].editedAt, "2026-11-25T09:40:00Z");
  assert.equal(read.pulls[5]?.comments[0].authorType, "User");
  assert.deepEqual(read.issues[9], {
    number: 9,
    updatedAt: "2026-11-25T10:00:00Z",
    comments: [
      {
        id: "901",
        body: "Please also cover `p-2`.",
        url: "u",
        login: "dana",
        authorType: "User",
        editedAt: null,
        minimized: false,
        commit: null,
        at: "2026-11-25T09:00:00Z",
      },
    ],
  });
});

test("a thread comment before since is dropped, and line fields reach the record", async () => {
  const comment = (id: string, publishedAt: string) => ({
      fullDatabaseId: id,
      body: `comment ${id}`,
      url: "u",
      publishedAt,
      author,
      originalCommit: { oid: "old1" },
    }),
    { github } = client({
      p0: pull(4, [
        {
          id: "T1",
          isResolved: false,
          isOutdated: true,
          path: "src/a.ts",
          line: null,
          originalLine: 12,
          comments: {
            nodes: [
              comment("11", "2026-11-25T07:00:00Z"),
              comment("12", "2026-11-25T09:00:00Z"),
            ],
          },
        },
      ]),
    }),
    read = await github.feedbackRead("example/code", {
      pulls: [{ number: 4, since: "2026-11-25T08:00:00Z" }],
    }),
    [thread] = read.pulls[4]?.threads || [];
  assert.equal(thread.outdated, true);
  assert.equal(thread.line, null);
  assert.equal(thread.originalLine, 12);
  assert.equal(thread.path, "src/a.ts");
  assert.deepEqual(
    thread.comments.map((c) => [c.id, c.commit]),
    [["12", "old1"]],
  );
});

test("a source whose updatedAt did not move is not in the query", async () => {
  const { github, queries } = client({ p0: pull(5) }),
    read = await github.feedbackRead("example/code", {
      pulls: [
        {
          number: 4,
          since: null,
          updatedAt: "2026-11-25T10:00:00Z",
          lastRead: "2026-11-25T10:00:00Z",
        },
        {
          number: 5,
          since: null,
          updatedAt: "2026-11-25T10:00:00Z",
          lastRead: "2026-11-25T09:00:00Z",
        },
      ],
      issues: [
        {
          number: 9,
          updatedAt: "2026-11-25T10:00:00Z",
          lastRead: "2026-11-25T10:00:00Z",
        },
      ],
    });
  assert.equal(queries.length, 1);
  assert.doesNotMatch(queries[0].query, /issue\(|p1:/);
  assert.equal(queries[0].variables.p0, 5);
  assert.deepEqual(Object.keys(read.pulls), ["5"]);
  assert.deepEqual(read.issues, {});
  // Nothing moved: no query at all.
  const quiet = client({});
  assert.deepEqual(
    await quiet.github.feedbackRead("example/code", {
      pulls: [{ number: 4, updatedAt: "x", lastRead: "x" }],
    }),
    { pulls: {}, issues: {} },
  );
  assert.equal(quiet.queries.length, 0);
});
