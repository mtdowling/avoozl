import { test } from "node:test";
import assert from "node:assert/strict";
import { parseArgs } from "../scripts/projects-proof.ts";
import {
  type RawAnswer,
  type RowsDeps,
  rowsProof,
} from "../scripts/projects-rows-proof.ts";

type Item = {
  id: string;
  type: string;
  archived: boolean;
  project: string;
  draft?: { id: string; title: string; body: string };
  issue?: { id: string; url: string };
  values: Record<string, string>;
};

/**
 * A fake GitHub that keeps boards and their items, answers each call the
 * rows proof makes, and records every call in `events`, sleeps included.
 * A write to a missing item fails alone, as GitHub's partial answers do.
 */
function fake({
  isPrivate = true,
  addLimit = Infinity,
  noDelete = false,
} = {}) {
  const events: {
      kind: string;
      endpoint?: string;
      query?: string;
      vars?: any;
      ms?: number;
    }[] = [],
    items = new Map<string, Item>(),
    created = new Set<string>(),
    fields = ["Status", "Epic", "Task", "Group", "Waits on", "PR"].map(
      (name, i) => ({
        id: `F${i}`,
        databaseId: i + 1,
        name,
        ...(name === "Status"
          ? {
              options: ["Todo", "In progress", "Done"].map((n) => ({
                id: `O-${n}`,
                name: n,
              })),
            }
          : {}),
      }),
    ),
    views: { number: number; filter: string }[] = [];
  let n = 0,
    adds = 0;
  const make = (prefix: string) => {
    const id = `${prefix}${++n}`;
    created.add(id);
    return id;
  };
  const str = (s: string, key: string) => {
    const m = new RegExp(`${key}: ("(?:[^"\\\\]|\\\\.)*")`).exec(s);
    return m ? (JSON.parse(m[1]) as string) : undefined;
  };
  const node = (i: Item) => ({
    id: i.id,
    type: i.type,
    isArchived: i.archived,
    content: i.draft
      ? { __typename: "DraftIssue", ...i.draft }
      : i.issue
        ? { __typename: "Issue", ...i.issue }
        : null,
    fieldValues: {
      nodes: Object.entries(i.values).map(([name, v]) =>
        name === "Status"
          ? { name: v, field: { name } }
          : { text: v, field: { name } },
      ),
    },
  });
  // One aliased mutation; returns its answer or throws its error.
  const one = (op: string, args: string) => {
    if (op === "addProjectV2DraftIssue") {
      if (++adds > addLimit)
        throw Error("You have exceeded a secondary rate limit.");
      const id = make("PVTI_"),
        draft = {
          id: make("DI_"),
          title: str(args, "title") ?? "",
          body: str(args, "body") ?? "",
        };
      items.set(id, {
        id,
        type: "DRAFT_ISSUE",
        archived: false,
        project: str(args, "projectId") ?? "",
        draft,
        values: {},
      });
      return { projectItem: { id, content: { id: draft.id } } };
    }
    if (op === "createProjectV2Field") return { clientMutationId: null };
    const item = items.get(str(args, "itemId") ?? "");
    if (!item)
      throw Object.assign(
        Error("Could not resolve to a node with the global id."),
        { type: "NOT_FOUND" },
      );
    // As GitHub answered live on 2026-12-07.
    if (item.archived)
      throw Error("The item is archived and cannot be updated");
    const field = fields.find((f) => f.id === str(args, "fieldId")) as {
      name: string;
    };
    if (op === "clearProjectV2ItemFieldValue") delete item.values[field.name];
    else {
      const option = str(args, "singleSelectOptionId"),
        text = str(args, "text");
      if (text === "") throw Error("A text value can't be empty.");
      item.values[field.name] = option ? option.slice(2) : (text as string);
    }
    return { projectV2Item: { id: item.id } };
  };
  const graphql = (query: string, v: any): RawAnswer => {
    if (/m\d+: /.test(query)) {
      const data: Record<string, unknown> = {},
        errors: RawAnswer["errors"] = [];
      for (const line of query.split("\n")) {
        const m = /m(\d+): (\w+)\((.*)$/.exec(line);
        if (!m) continue;
        try {
          data[`m${m[1]}`] = one(m[2], m[3]);
        } catch (e) {
          data[`m${m[1]}`] = null;
          errors.push({
            message: (e as Error).message,
            type: (e as { type?: string }).type,
            path: [`m${m[1]}`],
          });
        }
      }
      return errors.length ? { data, errors } : { data };
    }
    if (query.includes("repositoryOwner(login:"))
      return {
        data: {
          repositoryOwner: { __typename: "User", id: "U1", login: "alice" },
        },
      };
    if (query.includes("repository(owner:"))
      return { data: { repository: { id: "R1", isPrivate } } };
    if (query.includes("rateLimit"))
      return { data: { rateLimit: { used: 0 } } };
    if (query.includes("createProjectV2("))
      return {
        data: {
          createProjectV2: {
            projectV2: {
              id: make("PVT_"),
              number: 7,
              url: "https://github.com/users/alice/projects/7",
            },
          },
        },
      };
    if (query.includes("copyProjectV2("))
      return {
        data: {
          copyProjectV2: {
            projectV2: {
              id: make("PVT_"),
              url: "https://github.com/users/alice/projects/8",
            },
          },
        },
      };
    if (noDelete && query.includes("deleteIssue("))
      return {
        data: { deleteIssue: null },
        errors: [{ message: "Must have admin rights." }],
      };
    if (
      /updateProjectV2\(|deleteProjectV2\(|deleteIssue\(|closeIssue\(/.test(
        query,
      )
    )
      return { data: {} };
    if (query.includes("updateProjectV2DraftIssue(")) {
      const i = [...items.values()].find((x) => x.draft?.id === v.d);
      if (!i?.draft)
        return {
          data: { updateProjectV2DraftIssue: null },
          errors: [{ message: "Not a draft." }],
        };
      i.draft.title = /title: "([^"]*)"/.exec(query)?.[1] ?? i.draft.title;
      i.draft.body = /body: "([^"]*)"/.exec(query)?.[1] ?? i.draft.body;
      return {
        data: { updateProjectV2DraftIssue: { draftIssue: { id: v.d } } },
      };
    }
    if (query.includes("archiveProjectV2Item(")) {
      (items.get(v.i) as Item).archived = true;
      return { data: {} };
    }
    if (query.includes("deleteProjectV2Item(")) {
      items.delete(v.i);
      return { data: { deleteProjectV2Item: { deletedItemId: v.i } } };
    }
    if (query.includes("convertProjectV2DraftIssueItemToIssue(")) {
      const i = items.get(v.i) as Item;
      i.type = "ISSUE";
      i.draft = undefined;
      i.issue = {
        id: make("I_"),
        url: "https://github.com/alice/scratch/issues/9",
      };
      return {
        data: {
          convertProjectV2DraftIssueItemToIssue: {
            item: { id: i.id, content: i.issue },
          },
        },
      };
    }
    if (query.includes("fields(first: 50)"))
      return { data: { node: { fields: { nodes: fields } } } };
    if (query.includes("timelineItems"))
      return { data: { node: { timelineItems: { nodes: [] } } } };
    if (query.includes("items(first: 50")) {
      const list = [...items.values()].filter(
        (i) =>
          i.project === v.id &&
          (v.s ? true : !i.archived) &&
          (v.q === "has:Task" ? i.values.Task !== undefined : true),
      );
      const from = v.after ? Number(v.after) : 0,
        nodes = list.slice(from, from + 50);
      return {
        data: {
          node: {
            items: {
              pageInfo: {
                hasNextPage: from + 50 < list.length,
                endCursor: String(from + 50),
              },
              nodes: nodes.map((i) => ({
                id: i.id,
                type: i.type,
                fieldValueByName:
                  i.values.Task === undefined ? null : { text: i.values.Task },
              })),
            },
          },
        },
      };
    }
    if (query.includes("on ProjectV2Item {")) {
      const i = items.get(v.id);
      return { data: { node: i ? node(i) : null } };
    }
    throw Error(`Unexpected query: ${query}`);
  };
  const raw = (query: string, vars: any = {}) => {
    events.push({ kind: "graphql", query, vars });
    return graphql(query, vars);
  };
  const call = (endpoint: string, method = "GET", body?: any) => {
    if (endpoint === "graphql") {
      const r = raw(body.query, body.variables);
      if (r.errors?.length) throw Error(`GraphQL: ${r.errors[0].message}`);
      return { data: r.data };
    }
    events.push({ kind: "rest", endpoint, vars: { method, body } });
    if (method === "POST" && endpoint.endsWith("/views")) {
      views.push({ number: views.length + 1, filter: body.filter });
      return { number: views.length };
    }
    if (/\/views\/\d+\/items/.test(endpoint))
      return [...items.values()].filter(
        (i) =>
          !i.archived &&
          i.values.Task !== undefined &&
          i.project.startsWith("PVT_"),
      );
    throw Error(`Unexpected call: ${method} ${endpoint}`);
  };
  return { raw, call, events, created };
}

function deps(f: ReturnType<typeof fake>, answers: string[], terminal = true) {
  const lines: string[] = [];
  const d: RowsDeps = {
    call: f.call,
    raw: f.raw,
    log: (line) => lines.push(line),
    terminal,
    ask: async () => answers.shift() ?? "",
    sleep: async (ms) => {
      f.events.push({ kind: "sleep", ms });
    },
    stamp: "20260101000000",
  };
  return { d, lines };
}
const isWrite = (e: { kind: string; query?: string; vars?: any }) =>
  (e.kind === "graphql" && /^\s*mutation/.test(e.query ?? "")) ||
  (e.kind === "rest" && e.vars.method !== "GET");

test("rows proof reads its flags", () => {
  assert.deepEqual(parseArgs(["--rows", "--owner", "alice"]), {
    rows: true,
    owner: "alice",
  });
  assert.deepEqual(
    parseArgs(["--owner", "alice", "--rows", "--repo", "alice/scratch"]),
    {
      rows: true,
      owner: "alice",
      repo: "alice/scratch",
    },
  );
  assert.throws(
    () => parseArgs(["--rows", "--owner", "a", "--other", "a/b#1"]),
    /Usage/,
  );
  assert.throws(() => parseArgs(["--rows"]), /--owner/);
});

test("rows proof without a terminal changes nothing", async () => {
  const f = fake(),
    { d, lines } = deps(f, [], false);
  assert.deepEqual(await rowsProof({ rows: true, owner: "alice" }, d), []);
  assert.deepEqual(f.events.filter(isWrite), []);
  assert.match(
    lines.join("\n"),
    /node scripts\/projects-proof\.ts --rows --owner alice/,
  );
});

test("rows proof asks first and stops on no", async () => {
  const f = fake(),
    { d, lines } = deps(f, ["n"]);
  assert.deepEqual(
    await rowsProof({ rows: true, owner: "alice", repo: "alice/scratch" }, d),
    [],
  );
  assert.deepEqual(f.events.filter(isWrite), []);
  assert.deepEqual(lines, ["Nothing created."]);
});

test("rows proof refuses a public repository", async () => {
  const f = fake({ isPrivate: false }),
    { d } = deps(f, ["y"]);
  await assert.rejects(
    rowsProof({ rows: true, owner: "alice", repo: "alice/scratch" }, d),
    /is public/,
  );
  assert.deepEqual(f.events.filter(isWrite), []);
});

test("rows proof answers each PJ14.1 question and deletes only what it made", async () => {
  const f = fake(),
    { d, lines } = deps(f, ["y"]);
  const answers = await rowsProof(
    { rows: true, owner: "alice", repo: "alice/scratch" },
    d,
  );
  assert.deepEqual(
    answers.map((a) => [a.question, a.ok]),
    [
      ["20 aliased draft adds in one request", true],
      ["Content limit over five requests of 20 adds a second apart", true],
      ["A draft takes Status and text values", true],
      ['Text value ""', true],
      ["clearProjectV2ItemFieldValue clears a text value", true],
      ["updateProjectV2DraftIssue changes a title and a body", true],
      ["A field write to an archived item", true],
      ["A write to a deleted item, with two others in the request", true],
      ["A draft's Task value in a paged item list", true],
      ["has:Task in items(query:)", true],
      ["has:Task in a view", true],
      ["A converted draft's item", true],
      ["A link in a draft's body adds a timeline event", true],
      ["A copy made with includeDraftIssues: false", true],
    ],
  );
  const writes = f.events.filter(isWrite);
  // PJ11.2: a second's sleep before every mutation request but the first.
  const mutations = f.events.filter((e) => isWrite(e) && e.kind === "graphql");
  for (let i = 1; i < mutations.length; i++) {
    const at = f.events.indexOf(mutations[i]),
      prev = f.events.indexOf(mutations[i - 1]);
    assert.ok(
      f.events
        .slice(prev, at)
        .some((e) => e.kind === "sleep" && (e.ms ?? 0) >= 1000),
      `no pause before ${mutations[i].query?.slice(0, 60)}`,
    );
  }
  // Twenty adds to a request, five requests.
  const adds = mutations.filter((e) =>
    /m19: addProjectV2DraftIssue/.test(e.query ?? ""),
  );
  assert.equal(adds.length, 5);
  assert.doesNotMatch(adds[0].query ?? "", /m20:/);
  // Each delete names something this run made, and the board is kept.
  const deletes = writes.filter((e) =>
    e.kind === "rest"
      ? e.vars.method === "DELETE"
      : /\b(delete|remove)\w*\(input/i.test(e.query ?? ""),
  );
  assert.deepEqual(
    deletes.map((e) => /(\w+)\(input/.exec(e.query ?? "")?.[1]),
    ["deleteProjectV2Item", "deleteProjectV2", "deleteIssue"],
  );
  // PVT_1 is the board, the first thing the run makes.
  for (const e of deletes)
    for (const id of Object.values(e.vars))
      assert.ok(f.created.has(id as string), `deleted ${id}`);
  assert.notEqual(deletes[1].vars.id, "PVT_1", "the board is deleted");
  for (const e of writes) assert.doesNotMatch(e.query ?? "", /public: true/);
  const out = lines.join("\n");
  assert.match(
    out,
    /^Board: https:\/\/github\.com\/users\/alice\/projects\/7$/m,
  );
  assert.match(
    out,
    /Board \(private, kept\): https:\/\/github\.com\/users\/alice\/projects\/7$/,
  );
  assert.match(out, /matches \| A write to a deleted item.*NOT_FOUND at m0/);
});

test("rows proof without --repo skips the issue checks and touches no repository", async () => {
  const f = fake(),
    { d } = deps(f, ["y"]);
  const answers = await rowsProof({ rows: true, owner: "alice" }, d);
  assert.deepEqual(
    answers.filter((a) => !a.ok).map((a) => [a.question, a.live]),
    [
      ["A converted draft's item", "skipped: pass --repo OWNER/SCRATCH"],
      [
        "A link in a draft's body adds a timeline event",
        "skipped: pass --repo OWNER/SCRATCH",
      ],
    ],
  );
  assert.ok(
    !f.events.some((e) =>
      /convertProjectV2|deleteIssue|repository\(owner/.test(e.query ?? ""),
    ),
  );
});

test("rows proof stops adding at a limit, deletes its copy and closes an issue it can't delete", async () => {
  const f = fake({ addLimit: 30, noDelete: true }),
    { d, lines } = deps(f, ["y"]);
  const answers = await rowsProof(
    { rows: true, owner: "alice", repo: "alice/scratch" },
    d,
  );
  const limit = answers.find((a) => a.question.startsWith("Content limit"));
  assert.equal(limit?.ok, false);
  assert.match(
    limit?.live ?? "",
    /30 drafts in 2 requests \(20, 10\); stopped: You have exceeded/,
  );
  assert.match(lines.join("\n"), /^Copy deleted\.$/m);
  assert.match(
    lines.join("\n"),
    /^Converted issue closed, since deleting was refused \(Must have admin rights\.\)/m,
  );
});
