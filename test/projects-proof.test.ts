import { test } from "node:test";
import assert from "node:assert/strict";
import {
  type Call,
  type Deps,
  parseArgs,
  projectsProof,
} from "../scripts/projects-proof.ts";

const options = { owner: "alice", repo: "alice/scratch", other: "bob/lib#3" };

/**
 * A fake GitHub that answers each call the proof makes and records it.
 * With `turnsOff`, sending `Status` options without IDs turns the
 * workflows off, as GitHub does.
 */
function fake(isPrivate = true, turnsOff = true) {
  const calls: { endpoint: string; method?: string; body?: any }[] = [];
  let used = 0,
    off = false;
  const board = (id: string) => ({
    id,
    number: id === "P1" ? 1 : 2,
    title: "t",
    url: `https://github.com/users/alice/projects/${id === "P1" ? 1 : 2}`,
    public: false,
    items: { totalCount: id === "P1" ? 3 : 0 },
    fields: {
      nodes: [
        {
          id: "F1",
          databaseId: 1,
          name: "Status",
          dataType: "SINGLE_SELECT",
          options: ["Todo", "In Progress", "Done"].map((name) => ({
            id: name,
            name,
            color: "GRAY",
            description: "",
          })),
        },
        { id: "F2", databaseId: 2, name: "Progress", dataType: "TEXT" },
        { id: "F3", databaseId: 3, name: "Epic", dataType: "TEXT" },
      ],
    },
    views: {
      nodes: [
        {
          name: "Task PRs",
          layout: "BOARD_LAYOUT",
          groupByFields: { nodes: [{ name: "Epic" }] },
          verticalGroupByFields: { nodes: [{ name: "Status" }] },
        },
      ],
    },
    workflows: {
      nodes: [
        { name: "Item closed", enabled: !off },
        { name: "Pull request merged", enabled: !off },
      ],
    },
  });
  const graphql = (query: string, v: Record<string, any>) => {
    if (query.includes("mutations: __type"))
      return {
        owner: { __typename: "User", id: "U1", login: "alice" },
        repo: {
          id: "R1",
          isPrivate,
          defaultBranchRef: {
            name: "main",
            target: { oid: "c1", tree: { oid: "t1" } },
          },
        },
        mutations: { fields: [{ name: "deleteProjectV2Workflow" }] },
      };
    if (query.includes("copyProjectV2("))
      return {
        copyProjectV2: { projectV2: { ...board("P2"), public: false } },
      };
    if (query.includes("createProjectV2("))
      return {
        createProjectV2: { projectV2: { ...board("P1"), public: false } },
      };
    if (
      query.includes("updateProjectV2Field(") &&
      v.o.some((o: { id?: string }) => !o.id)
    )
      off = turnsOff && !v.o.some((o: { id?: string }) => o.id);
    if (query.includes("addSubIssue"))
      throw Error("GraphQL: Could not resolve to Issue node");
    if (query.includes("rateLimit")) return { rateLimit: { used: used++ } };
    if (query.includes("on ProjectV2Item"))
      return { node: { fieldValueByName: { name: "Todo" } } };
    if (query.includes("on ProjectV2 {")) return { node: board(v.id) };
    if (query.includes("issue(number:"))
      return { repository: { issue: { id: "X1" } } };
    if (query.includes("projectsV2(first: 5"))
      return {
        repositoryOwner: { projectsV2: { nodes: [{ title: v.t }] } },
      };
    const parts = query.match(/m\d+: addProjectV2ItemById/g) ?? [];
    return Object.fromEntries(
      parts.map((_, i) => [`m${i}`, { item: { id: `I${i}` } }]),
    );
  };
  const call: Call = (endpoint, method, body) => {
    calls.push({ endpoint, method, body });
    if (endpoint === "graphql")
      return {
        data: graphql(
          (body as { query: string }).query,
          (body as { variables: Record<string, any> }).variables,
        ),
      };
    if (endpoint.endsWith("/issues"))
      return {
        node_id: "N1",
        html_url: "https://github.com/alice/scratch/issues/1",
      };
    if (endpoint.endsWith("/pulls"))
      return {
        node_id: "PR1",
        html_url: "https://github.com/alice/scratch/pull/2",
      };
    if (endpoint.endsWith("/git/commits")) return { sha: "c2" };
    return {};
  };
  return { call, calls };
}

function deps(call: Call, answers: string[], terminal = true) {
  const lines: string[] = [];
  const d: Deps = {
    call,
    log: (line) => lines.push(line),
    terminal,
    ask: async () => answers.shift() ?? "",
    sleep: async () => {},
    stamp: "20260101000000",
  };
  return { d, lines };
}
const writes = (calls: ReturnType<typeof fake>["calls"]) =>
  calls.filter(
    (c) =>
      c.method !== "GET" &&
      !(c.endpoint === "graphql" && !/^\s*mutation/.test(c.body.query)),
  );

test("projects proof reads its flags", () => {
  assert.deepEqual(parseArgs(["--owner", "alice", "--repo", "alice/scratch"]), {
    owner: "alice",
    repo: "alice/scratch",
    other: undefined,
  });
  assert.throws(() => parseArgs(["--owner", "alice"]), /repository/);
  assert.throws(() => parseArgs(["--board", "x"]), /Usage/);
  assert.throws(
    () => parseArgs(["--owner", "a", "--repo", "a/b", "--other", "a/b"]),
    /--other/,
  );
});

test("projects proof without a terminal changes nothing", async () => {
  const { call, calls } = fake(),
    { d, lines } = deps(call, [], false);
  assert.deepEqual(await projectsProof(options, d), []);
  assert.deepEqual(writes(calls), []);
  assert.match(
    lines.join("\n"),
    /node scripts\/projects-proof\.ts --owner alice/,
  );
});

test("projects proof asks first and stops on no", async () => {
  const { call, calls } = fake(),
    { d, lines } = deps(call, ["n"]);
  assert.deepEqual(await projectsProof(options, d), []);
  assert.deepEqual(writes(calls), []);
  assert.deepEqual(lines, ["Nothing created."]);
});

test("projects proof refuses a public scratch repository", async () => {
  const { call, calls } = fake(false),
    { d } = deps(call, ["y"]);
  await assert.rejects(projectsProof(options, d), /is public/);
  assert.deepEqual(writes(calls), []);
});

test("projects proof answers each question, keeps boards private and deletes nothing", async () => {
  const { call, calls } = fake(),
    { d, lines } = deps(call, ["y", ""]);
  const answers = await projectsProof(options, d);
  assert.deepEqual(
    answers.map((a) => a.question),
    [
      "View by API, grouped by a text field",
      "Workflows on in a new board",
      "Workflow mutations",
      "PR as sub-issue",
      "Board accepts an issue from another owner",
      "20 aliased mutations in one request",
      "Adding a Status option keeps existing values",
      "Visibility after create and after copy",
      "Copy keeps fields and options",
      "Copy keeps views",
      "Copy keeps workflows that are off",
      "Copy holds no items",
      "Find a board by title",
    ],
  );
  const sent = writes(calls);
  assert.ok(sent.length > 0);
  for (const c of sent) {
    assert.notEqual(c.method, "DELETE");
    if (c.endpoint === "graphql") {
      assert.doesNotMatch(c.body.query, /\b(delete|remove|archive)\w*\(/i);
      assert.doesNotMatch(c.body.query, /public: true/);
    }
  }
  assert.equal(
    sent.filter((c) =>
      /updateProjectV2\(input: \{ projectId: \$id, public: false/.test(
        c.body?.query,
      ),
    ).length,
    2,
  );
  const aliased = sent.filter((c) =>
    /m19: updateProjectV2ItemFieldValue/.test(c.body?.query ?? ""),
  );
  assert.equal(aliased.length, 5);
  assert.doesNotMatch(aliased[0].body.query, /m20:/);
  const out = lines.join("\n");
  assert.match(out, /https:\/\/github\.com\/users\/alice\/projects\/1\n/);
  assert.match(out, /https:\/\/github\.com\/users\/alice\/projects\/2$/);
  assert.match(out, /matches \| PR as sub-issue \| refused/);
  assert.equal(
    answers.find((a) => a.question === "Copy keeps workflows that are off")?.ok,
    true,
  );
});

test("projects proof fails the workflow row when no workflow turned off", async () => {
  const { call } = fake(true, false),
    { d } = deps(call, ["y", ""]);
  const row = (await projectsProof(options, d)).find(
    (a) => a.question === "Copy keeps workflows that are off",
  );
  assert.equal(row?.ok, false);
  assert.match(row?.live ?? "", /source off: none/);
});
