import test, { type TestContext } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { GitHub } from "../src/github.ts";
import type { ApiRequest, ApiResponse } from "../src/github-api.ts";
import { PollCache } from "../src/poll-cache.ts";
import {
  projectsSetup,
  recordedBoards,
  storedRows,
  type StoredRow,
  type ProjectsOptions,
  type ProjectsDeps,
} from "../src/projects-setup.ts";
import { policy } from "../src/policy.ts";
import { Ledger, type Journal } from "../src/state.ts";
import { Forge, markdown, now, slug, specRepo } from "./epic-fixtures.ts";

// PJ6, §D7: `avoozl projects setup` against a fake GitHub that holds one
// tracker, its destination and the boards its policy names.
const tracker = "acme/tracker",
  shared = "https://github.com/users/alice/projects/4",
  epicUrl = "https://github.com/orgs/acme/projects/9";

type Field = {
  id: string;
  databaseId: number;
  name: string;
  dataType: string;
  isIssueField?: boolean;
  options?: { id: string; name: string; color: string; description: string }[];
};
type Board = {
  owner: string;
  id: string;
  title: string;
  public: boolean;
  items: number;
  fields: Field[];
  views: string[];
  workflows: Record<string, boolean>;
};
const option = (id: string, name: string) => ({
  id,
  name,
  color: "GRAY",
  description: "",
});
/** A board that needs nothing: every field, option and view, workflows off. */
const ready = (over: Partial<Board> = {}): Board => ({
  owner: "alice",
  id: "PVT_4",
  title: "Tracker",
  public: true,
  items: 3,
  fields: [
    { id: "F_title", databaseId: 1, name: "Title", dataType: "TITLE" },
    {
      id: "F_status",
      databaseId: 2,
      name: "Status",
      dataType: "SINGLE_SELECT",
      isIssueField: false,
      options: [
        option("o1", "Todo"),
        option("o2", "In progress"),
        option("o3", "In review"),
        option("o4", "Blocked"),
        option("o5", "Done"),
      ],
    },
    { id: "F_progress", databaseId: 3, name: "Progress", dataType: "TEXT" },
    { id: "F_epic", databaseId: 4, name: "Epic", dataType: "TEXT" },
    { id: "F_task", databaseId: 5, name: "Task", dataType: "TEXT" },
    { id: "F_group", databaseId: 6, name: "Group", dataType: "TEXT" },
    { id: "F_waits", databaseId: 7, name: "Waits on", dataType: "TEXT" },
    { id: "F_pr", databaseId: 8, name: "PR", dataType: "TEXT" },
  ],
  views: ["Specs", "Tasks", "Plan"],
  workflows: {
    "Item added to project": false,
    "Item closed": false,
    "Pull request merged": false,
    "Auto-add sub-issues to project": true,
  },
  ...over,
});
/** project 3 as GitHub made it: other options, no Epic, two workflows on. */
const fresh = (): Board =>
  ready({
    public: false,
    fields: [
      {
        id: "F_status",
        databaseId: 2,
        name: "Status",
        dataType: "SINGLE_SELECT",
        isIssueField: true,
        options: [
          option("o1", "Ready"),
          option("o2", "In Progress"),
          option("o3", "Done"),
        ],
      },
      { id: "F_progress", databaseId: 3, name: "Progress", dataType: "TEXT" },
    ],
    views: [],
    workflows: { "Item closed": true, "Pull request merged": false },
  });

const policyOf = (projects?: unknown, destinations = ["acme/sdk"]) =>
  Buffer.from(
    JSON.stringify({
      specsPath: "specs",
      repositories: Object.fromEntries(
        destinations.map((repository) => [
          repository.split("/")[1],
          { repository, base: "main", checks: ["test"] },
        ]),
      ),
      ...(projects ? { projects } : {}),
    }),
  ).toString("base64");

/** A fake GitHub that answers from its fields and records each request. */
class Fake extends GitHub {
  sent: ApiRequest[] = [];
  scopeHeader: string | undefined = "repo, project, workflow";
  trackerPrivate = false;
  sdkPrivate = false;
  policy = policyOf({ board: shared });
  boards = new Map<string, Board>([["alice/4", ready()]]);
  /** PJ11.7: the board items by ID; an ID not here reads as deleted. */
  items = new Map<string, { isArchived: boolean }>();
  /** The error type a deleted item's read gets. */
  missing = "NOT_FOUND";
  created = 0;
  constructor(cache: string) {
    super(new PollCache(cache));
  }
  /** Each request that changes GitHub. */
  get writes() {
    return this.sent.filter(
      (r) =>
        r.method !== "GET" &&
        !(
          r.endpoint === "graphql" &&
          !/^\s*mutation/.test((r.body as { query: string }).query)
        ),
    );
  }
  /** Each request that reads or writes GitHub Projects. */
  get projectCalls() {
    return this.sent.filter((r) =>
      /project/i.test(r.endpoint + JSON.stringify(r.body ?? "")),
    );
  }
  override exchange(requests: ApiRequest[]): ApiResponse[] {
    this.sent.push(...requests);
    return requests.map((r) => {
      const [status, value, headers] = this.answer(r);
      return {
        status,
        headers: new Map(Object.entries(headers ?? {})),
        text: JSON.stringify(value),
      };
    });
  }
  private answer(r: ApiRequest): [number, unknown, Record<string, string>?] {
    const e = r.endpoint;
    if (e === "user")
      return [
        200,
        { login: "driver" },
        this.scopeHeader === undefined
          ? {}
          : { "x-oauth-scopes": this.scopeHeader },
      ];
    if (e === `repos/${tracker}`)
      return [200, { default_branch: "main", private: this.trackerPrivate }];
    if (e === "repos/acme/sdk") return [200, { private: this.sdkPrivate }];
    if (e.startsWith(`repos/${tracker}/contents/.github/avoozl-toolkit.json`))
      return [200, { content: this.policy, encoding: "base64" }];
    const views = /^(users|orgs)\/([^/]+)\/projectsV2\/(\d+)\/views$/.exec(e);
    if (views) {
      this.boards
        .get(`${views[2]}/${views[3]}`)!
        .views.push((r.body as { name: string }).name);
      return [201, {}];
    }
    if (e !== "graphql") return [404, { message: "Not Found" }];
    const { query, variables: v } = r.body as {
      query: string;
      variables: Record<string, any>;
    };
    const byId = (id: string) =>
      [...this.boards.values()].find((b) => b.id === id)!;
    const data = (value: unknown): [number, unknown] => [200, { data: value }];
    if (query.includes("createProjectV2Field")) {
      const b = byId(v.input.projectId),
        f: Field = {
          id: `F_${v.input.name}`,
          databaseId: 100 + b.fields.length,
          name: v.input.name,
          dataType: v.input.dataType,
          options: v.input.singleSelectOptions?.map((o: object, i: number) => ({
            id: `n${i}`,
            ...o,
          })),
        };
      b.fields.push(f);
      return data({ createProjectV2Field: { projectV2Field: f } });
    }
    if (query.includes("updateProjectV2Field")) {
      for (const b of this.boards.values())
        for (const f of b.fields) if (f.id === v.field) f.options = v.options;
      return data({ updateProjectV2Field: {} });
    }
    if (query.includes("createProjectV2(")) {
      this.created++;
      this.boards.set(`${v.owner}/7`, {
        ...ready({ owner: v.owner, id: "PVT_new", title: v.title }),
        public: false,
      });
      return data({
        createProjectV2: {
          projectV2: {
            id: "PVT_new",
            url: `https://github.com/orgs/${v.owner}/projects/7`,
          },
        },
      });
    }
    if (query.includes("updateProjectV2(")) {
      byId(v.id).public = v.public;
      return data({ updateProjectV2: { projectV2: { public: v.public } } });
    }
    if (query.includes("projectV2(number")) {
      const b = this.boards.get(`${v.login}/${v.number}`);
      if (!b)
        return data({ repositoryOwner: { login: v.login, projectV2: null } });
      return data({
        repositoryOwner: {
          login: v.login,
          projectV2: {
            id: b.id,
            title: b.title,
            public: b.public,
            items: { totalCount: b.items },
            fields: { nodes: [...b.fields, {}] },
            views: { nodes: b.views.map((name) => ({ name })) },
            workflows: {
              nodes: Object.entries(b.workflows).map(([name, enabled]) => ({
                name,
                enabled,
              })),
            },
          },
        },
      });
    }
    if (query.includes("nodes(ids")) {
      const nodes = (v.ids as string[]).map((id) =>
          this.items.has(id) ? { id, ...this.items.get(id) } : null,
        ),
        gone = nodes.flatMap((n, i) => (n ? [] : [i]));
      return [
        200,
        {
          data: { nodes },
          ...(gone.length && {
            errors: gone.map((i) => ({
              type: this.missing,
              path: ["nodes", i],
              message: `Could not resolve to a node with the global id of '${v.ids[i]}'.`,
            })),
          }),
        },
      ];
    }
    if (query.includes("repositoryOwner(login"))
      return data({
        repositoryOwner: { id: v.login, login: v.login },
      });
    return [400, { message: `Unexpected query ${query}` }];
  }
}

function fake(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), "avoozl-projects-setup-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return new Fake(dir);
}

async function run(
  hub: Fake,
  o: Partial<ProjectsOptions> = {},
  d: Partial<ProjectsDeps> = {},
) {
  const lines: string[] = [],
    asked: string[] = [];
  const code = await projectsSetup(
    { repo: tracker, ...o },
    {
      hub,
      log: (l) => lines.push(l),
      terminal: false,
      ask: async (q) => {
        asked.push(q);
        return true;
      },
      recorded: () => [],
      rows: () => [],
      drop: () => assert.fail("no stored row to drop"),
      ...d,
    },
  );
  return { code, out: lines.join("\n"), lines, asked };
}

test("PJ6.1: setup reports a board's owner, visibility, items, missing fields and options, issue status sync and workflows", async (t) => {
  const hub = fake(t);
  hub.boards.set("alice/4", fresh());
  const { code, out } = await run(hub);
  assert.match(out, /projects\/4: owner alice, private, 3 items\./);
  // PJ3.5: "In Progress" matches "In progress" ignoring case.
  assert.match(
    out,
    /Missing: field Epic; field Task; field Group; field Waits on; field PR; Status options Todo, In review, Blocked\./,
  );
  assert.match(out, /Status syncs with issue statuses\./);
  assert.match(
    out,
    /Workflows on that set Status or close an issue: Item closed\./,
  );
  assert.equal(code, 1);
});

test("PJ6.2: without the project scope setup names it and makes no other call", async (t) => {
  const hub = fake(t);
  hub.scopeHeader = "repo, read:project, workflow";
  const { code, out } = await run(hub);
  assert.equal(code, 1);
  assert.match(out, /project scope/);
  assert.match(out, /gh auth refresh -s project/);
  assert.deepEqual(
    hub.sent.map((r) => r.endpoint),
    ["user"],
  );
  // A token GitHub names no scopes for goes on to read the board.
  const other = fake(t);
  other.scopeHeader = undefined;
  assert.equal((await run(other)).code, 0);
  assert.ok(other.projectCalls.length);
});

test("PJ6.6: without a terminal setup changes nothing and prints the command", async (t) => {
  const hub = fake(t);
  hub.boards.set("alice/4", fresh());
  // --yes skips only the question, never the terminal.
  const { code, out, asked } = await run(hub, { yes: true, create: "acme" });
  assert.equal(code, 1);
  assert.deepEqual(hub.writes, []);
  assert.deepEqual(asked, []);
  assert.match(out, /Would create a public board "tracker" owned by acme\./);
  assert.match(out, /Would add the text field Epic to alice's board/);
  assert.match(
    out,
    /Without a terminal setup changes nothing\. Run it in a terminal: avoozl projects setup --repo acme\/tracker --create acme$/,
  );
});

test("PJ6.4, PJ6.5, PJ6.6: setup asks before each change, naming the owner, board and change", async (t) => {
  const hub = fake(t);
  hub.boards.set("alice/4", { ...fresh(), workflows: {} });
  hub.boards.get("alice/4")!.fields[0].isIssueField = false;
  const { code, asked } = await run(hub, {}, { terminal: true });
  const where = `alice's board "Tracker" (${shared})`;
  assert.deepEqual(asked, [
    `Add the Status options Todo, In review, Blocked to ${where}? [y/N] `,
    `Add the text field Epic to ${where}? [y/N] `,
    `Add the text field Task to ${where}? [y/N] `,
    `Add the text field Group to ${where}? [y/N] `,
    `Add the text field Waits on to ${where}? [y/N] `,
    `Add the text field PR to ${where}? [y/N] `,
    `Add the view Specs, a table of issues, to ${where}? [y/N] `,
    `Add the view Tasks, a board of task rows with Status columns, to ${where}? [y/N] `,
    `Add the view Plan, a table of task rows grouped by Group, to ${where}? [y/N] `,
    `Make ${where} public, as acme/tracker is? [y/N] `,
  ]);
  const b = hub.boards.get("alice/4")!;
  // §D2: each existing option goes back with its ID, so items keep values.
  assert.deepEqual(
    b.fields[0].options?.map((o) => [o.id, o.name]),
    [
      ["o1", "Ready"],
      ["o2", "In Progress"],
      ["o3", "Done"],
      [undefined, "Todo"],
      [undefined, "In review"],
      [undefined, "Blocked"],
    ],
  );
  for (const name of ["Epic", "Task", "Group", "Waits on", "PR"])
    assert.equal(b.fields.find((f) => f.name === name)?.dataType, "TEXT");
  assert.deepEqual(b.views, ["Specs", "Tasks", "Plan"]);
  const view = (name: string) =>
    hub.sent.find((r) => (r.body as { name?: string })?.name === name)!;
  assert.equal(view("Tasks").endpoint, "users/alice/projectsV2/4/views");
  // PJ13.2: Status columns, and the Group field setup just added.
  assert.deepEqual(view("Tasks").body, {
    name: "Tasks",
    filter: "has:Task",
    layout: "board",
    vertical_group_by: [2],
  });
  assert.deepEqual(view("Plan").body, {
    name: "Plan",
    filter: "has:Task",
    layout: "table",
    group_by: [b.fields.find((f) => f.name === "Group")!.databaseId],
  });
  assert.equal(b.public, true);
  assert.equal(code, 0);
});

test("PJ6.6: a declined question changes nothing, and --yes skips the question", async (t) => {
  const hub = fake(t);
  hub.boards.set("alice/4", { ...fresh(), workflows: {} });
  const no = await run(hub, {}, { terminal: true, ask: async () => false });
  assert.deepEqual(hub.writes, []);
  assert.match(no.out, /Left as it is: add the text field Epic/);
  assert.equal(no.code, 1);
  const again = fake(t);
  again.boards.set("alice/4", { ...fresh(), workflows: {} });
  const yes = await run(again, { yes: true }, { terminal: true });
  assert.deepEqual(yes.asked, []);
  assert.equal(again.writes.length, 10);
});

test("PJ6.3: --create asks, then creates the board, sets its visibility and prints the policy line", async (t) => {
  for (const secret of [false, true]) {
    const hub = fake(t);
    hub.trackerPrivate = secret;
    hub.policy = policyOf();
    const visibility = secret ? "private" : "public";
    const { code, out, asked } = await run(
      hub,
      { create: "acme" },
      { terminal: true },
    );
    // The create step sets visibility itself: PJ6.5 asks no second question.
    assert.deepEqual(asked, [
      `Create a ${visibility} board "tracker" owned by acme? [y/N] `,
    ]);
    assert.equal(hub.created, 1);
    assert.equal(hub.boards.get("acme/7")!.public, !secret);
    assert.match(
      out,
      /Add this to acme\/tracker's \.github\/avoozl-toolkit\.json: "projects": \{ "board": "https:\/\/github\.com\/orgs\/acme\/projects\/7" \}/,
    );
    // Setup then checks the new board, and never edits the policy.
    assert.match(out, /projects\/7: owner acme/);
    assert.ok(
      !hub.sent.some(
        (r) => r.endpoint.includes("/contents/") && r.method !== "GET",
      ),
    );
    assert.equal(code, 0);
  }
  const hub = fake(t);
  hub.policy = policyOf();
  const declined = await run(
    hub,
    { create: "acme" },
    { terminal: true, ask: async () => false },
  );
  assert.equal(hub.created, 0);
  assert.deepEqual(hub.writes, []);
  assert.equal(declined.code, 1);
});

test("PJ6.7: a workflow that is on prints the clicks and exits 1", async (t) => {
  const clean = fake(t);
  // Auto-add sub-issues sets no Status and closes nothing (§D2).
  const ok = await run(clean);
  assert.equal(ok.code, 0);
  assert.doesNotMatch(ok.out, /Turn off/);
  assert.deepEqual(clean.writes, []);

  const hub = fake(t);
  hub.boards.get("alice/4")!.workflows["Pull request merged"] = true;
  hub.boards.get("alice/4")!.workflows["Item closed"] = true;
  const on = await run(hub);
  assert.equal(on.code, 1);
  assert.match(
    on.out,
    new RegExp(
      `Turn off these workflows: open ${shared}, click the menu in the top right, click Workflows, then open each of Item closed, Pull request merged and switch it off\\.`,
    ),
  );

  const synced = fake(t);
  synced.boards.get("alice/4")!.fields[1].isIssueField = true;
  const sync = await run(synced);
  assert.equal(sync.code, 1);
  assert.match(
    sync.out,
    /Turn off issue status sync: .* under Statuses open Sync with issue status and switch it off\./,
  );
});

test("PJ6.8: setup warns of a public board with private items and of a nearly full board", async (t) => {
  const hub = fake(t);
  hub.sdkPrivate = true;
  hub.boards.get("alice/4")!.items = 45001;
  const { out } = await run(hub);
  assert.match(
    out,
    /Warning: this board is public and would hold items from the private acme\/sdk\./,
  );
  assert.match(out, /Warning: this board holds 45001 items/);
  const quiet = fake(t);
  assert.doesNotMatch((await run(quiet)).out, /Warning/);
});

test("PJ6.1: setup reads each policy board and recorded epic board once", async (t) => {
  const hub = fake(t);
  hub.policy = policyOf({ board: shared, epics: { mapping: epicUrl } });
  hub.boards.set("acme/9", ready({ owner: "acme", id: "PVT_9" }));
  hub.boards.set("acme/11", ready({ owner: "acme", id: "PVT_11" }));
  const recorded = "https://github.com/orgs/acme/projects/11";
  const { out, code } = await run(
    hub,
    {},
    { recorded: () => [recorded, shared] },
  );
  for (const url of [shared, epicUrl, recorded])
    assert.equal(out.split(`${url}: owner`).length, 2, url);
  assert.equal(code, 0);
});

test("PJ6.4: a field of the wrong type is reported, not added", async (t) => {
  const hub = fake(t);
  hub.boards.get("alice/4")!.fields[3].dataType = "SINGLE_SELECT";
  const { out, code } = await run(hub, {}, { terminal: true });
  assert.match(out, /Epic is a SINGLE_SELECT field/);
  assert.deepEqual(hub.writes, []);
  assert.equal(code, 1);
  // A text Status gets no options.
  const text = fake(t),
    status = text.boards.get("alice/4")!.fields[1];
  status.dataType = "TEXT";
  status.options = undefined;
  const again = await run(text, {}, { terminal: true });
  assert.match(again.out, /Status is a TEXT field/);
  assert.deepEqual(text.writes, []);
});

test("PJ13.2: the Plan view waits for a Group field, and Tasks for Status", async (t) => {
  const hub = fake(t),
    b = hub.boards.get("alice/4")!;
  b.fields = b.fields.filter((f) => f.name !== "Group");
  b.views = ["Specs", "Tasks"];
  const { out, code } = await run(
    hub,
    {},
    { terminal: true, ask: async (q) => !q.includes("Group") },
  );
  assert.match(out, /The view Plan needs a text Group field, so setup didn't/);
  assert.deepEqual(hub.writes, []);
  assert.equal(code, 1);
  const none = fake(t),
    c = none.boards.get("alice/4")!;
  c.fields = c.fields.filter((f) => f.name !== "Status");
  c.views = ["Specs", "Plan"];
  const again = await run(
    none,
    {},
    { terminal: true, ask: async (q) => !q.includes("Status") },
  );
  assert.match(again.out, /The view Tasks needs a Status field, so setup/);
  assert.deepEqual(none.writes, []);
});

test("PJ13.1: setup reports and offers each task row field a board lacks", async (t) => {
  const rows = ["Task", "Group", "Waits on", "PR"];
  for (const name of rows) {
    const hub = fake(t);
    hub.boards.set(
      "alice/4",
      quiet({ fields: ready().fields.filter((f) => f.name !== name) }),
    );
    const { out, asked, code } = await run(hub, {}, { terminal: true });
    assert.match(out, new RegExp(`Missing: field ${name}\\.`));
    assert.deepEqual(asked, [
      `Add the text field ${name} to alice's board "Tracker" (${shared})? [y/N] `,
    ]);
    assert.equal(code, 0);
    // Declining a field a pass writes exits 1.
    const no = fake(t);
    no.boards.set(
      "alice/4",
      quiet({ fields: ready().fields.filter((f) => f.name !== name) }),
    );
    assert.equal(
      (await run(no, {}, { terminal: true, ask: async () => false })).code,
      1,
    );
  }
});

test("PJ13.2: setup offers Tasks and Plan on the shared board and each epic board, and a same-named view counts", async (t) => {
  const hub = fake(t),
    recorded = "https://github.com/orgs/acme/projects/11";
  hub.boards.set("alice/4", quiet({ views: ["Specs", "TASKS"] }));
  hub.boards.set(
    "acme/11",
    quiet({ owner: "acme", id: "PVT_11", title: "mapping", views: ["specs"] }),
  );
  const { asked, code } = await run(
    hub,
    {},
    { terminal: true, recorded: () => [recorded] },
  );
  assert.deepEqual(
    asked.map((q) => q.replace(/,.*? to /, " to ")),
    [
      `Add the view Plan to alice's board "Tracker" (${shared})? [y/N] `,
      `Add the view Tasks to acme's board "mapping" (${recorded})? [y/N] `,
      `Add the view Plan to acme's board "mapping" (${recorded})? [y/N] `,
    ],
  );
  assert.equal(
    hub.writes.filter((r) => r.endpoint === "orgs/acme/projectsV2/11/views")
      .length,
    2,
  );
  assert.equal(code, 0);
});

test("PJ1.2: a tracker without projects makes no Projects call in setup", async (t) => {
  const hub = fake(t);
  hub.policy = policyOf();
  const { code, out } = await run(hub, {}, { terminal: true });
  assert.equal(code, 0);
  assert.match(out, /has no projects/);
  assert.deepEqual(hub.projectCalls, []);
});

/** A board that needs only what `over` takes away, with no workflow on. */
const quiet = (over: Partial<Board> = {}) => ready({ workflows: {}, ...over });

test("PJ6.5, PJ6.8: a private board setup would make public warns of private items", async (t) => {
  const hub = fake(t);
  hub.sdkPrivate = true;
  hub.boards.set("alice/4", quiet({ public: false }));
  const { out, asked } = await run(hub, {}, { terminal: true });
  assert.match(
    out,
    /Warning: this board would be made public and would hold items from the private acme\/sdk\./,
  );
  assert.equal(asked.length, 1);
  assert.equal(hub.boards.get("alice/4")!.public, true);
  // A private board of a private tracker stays private and warns of nothing.
  const secret = fake(t);
  secret.trackerPrivate = secret.sdkPrivate = true;
  secret.boards.set("alice/4", quiet({ public: false }));
  assert.doesNotMatch((await run(secret)).out, /Warning/);
});

test("PJ6.8: a private tracker's public board warns, naming the tracker once", async (t) => {
  const hub = fake(t);
  hub.trackerPrivate = true;
  // The tracker is also a destination; it is named once.
  hub.policy = policyOf({ board: shared }, ["acme/sdk", tracker]);
  const { out } = await run(hub);
  assert.match(
    out,
    /Warning: this board is public and would hold items from the private acme\/tracker\.\n/,
  );
  // A destination this login can't read counts as private.
  const unread = fake(t);
  unread.policy = policyOf({ board: shared }, ["acme/sdk", "acme/hidden"]);
  assert.match(
    (await run(unread)).out,
    /Warning: this board is public and would hold items from the private acme\/hidden\./,
  );
});

test("PJ3.5: field names match ignoring case", async (t) => {
  const hub = fake(t),
    b = quiet();
  b.fields[3].name = "epic";
  b.fields[1].name = "STATUS";
  hub.boards.set("alice/4", b);
  const { out, code } = await run(hub, {}, { terminal: true });
  assert.match(out, /Missing: nothing\./);
  assert.deepEqual(hub.writes, []);
  assert.equal(code, 0);
});

test("PJ6.4: a text Status lists no missing options", async (t) => {
  const hub = fake(t),
    b = quiet();
  b.fields[1].dataType = "TEXT";
  b.fields[1].options = undefined;
  hub.boards.set("alice/4", b);
  assert.match((await run(hub)).out, /Missing: nothing\./);
});

test("PJ6.4, PJ6.5: declining a change a pass needs exits 1, a view doesn't", async (t) => {
  const cases: [string, Partial<Board>, RegExp][] = [
    [
      "Status field",
      { fields: ready().fields.filter((f) => f.name !== "Status") },
      /field Status/,
    ],
    [
      "Status options",
      {
        fields: ready().fields.map((f) =>
          f.name === "Status" ? { ...f, options: f.options!.slice(0, 2) } : f,
        ),
      },
      /Status options/,
    ],
    ["visibility", { public: false }, /^Make /],
  ];
  for (const [name, over, question] of cases) {
    const hub = fake(t);
    hub.boards.set("alice/4", quiet(over));
    const { code } = await run(
      hub,
      {},
      { terminal: true, ask: async (q) => !question.test(q) },
    );
    assert.equal(code, 1, name);
  }
  const hub = fake(t);
  hub.boards.set("alice/4", quiet({ views: [] }));
  const views = await run(hub, {}, { terminal: true, ask: async () => false });
  assert.equal(views.code, 0);
});

test("PJ6.6: a change held for a terminal exits 1", async (t) => {
  const hub = fake(t);
  hub.boards.set("alice/4", quiet({ views: ["Tasks", "Plan"] }));
  const { code, out } = await run(hub);
  assert.match(out, /Would add the view Specs/);
  assert.equal(code, 1);
});

test("PJ6.1: a board setup can't read stops setup, naming it", async (t) => {
  const hub = fake(t);
  hub.boards.clear();
  await assert.rejects(
    run(hub),
    new RegExp(`Could not read the board ${shared}\\.`),
  );
});

test("PJ6.1: recordedBoards reads each tracked epic's recorded board", (t) => {
  const { root, commit } = specRepo(t, "projects-setup"),
    forge = new Forge();
  forge.branches.set("main", commit(markdown));
  forge.mergedPull = (_r, sha) => ({
    sha,
    at: now,
    number: 93,
    merger: { login: "repo-maintainer", type: "User" },
    head: sha,
    commits: 1,
  });
  const epics: string[] = [];
  t.mock.method(Ledger.prototype, "read", function (this: Ledger) {
    epics.push(this.epic);
    return {
      sha: null,
      state: { epic: this.epic, epicBoard: epicUrl } as Journal,
    };
  });
  const p = policy({
    specsPath: "specs",
    specsBranch: "main",
    repositories: {
      sdk: { repository: slug, base: "main", checks: ["test"] },
    },
  });
  assert.deepEqual(recordedBoards(root, slug, forge)(p), [epicUrl]);
  assert.ok(epics.includes("mapping"));
  // A board the policy names for the epic replaces the recorded one.
  const named = policy({
    specsPath: "specs",
    specsBranch: "main",
    repositories: {
      sdk: { repository: slug, base: "main", checks: ["test"] },
    },
    projects: { board: shared, epics: { mapping: shared } },
  });
  assert.deepEqual(recordedBoards(root, slug, forge)(named), []);
});

const row = (task: string, item: string, board = shared): StoredRow => ({
  epic: "mapping",
  task,
  board,
  item,
});

test("PJ11.7: setup reports deleted and archived task rows, asks, then drops the deleted ones", async (t) => {
  const hub = fake(t),
    stored = [
      row("live", "I_live"),
      row("gone", "I_gone"),
      row("shelved", "I_shelved"),
      row("other", "I_other", epicUrl),
    ];
  hub.items.set("I_live", { isArchived: false });
  hub.items.set("I_shelved", { isArchived: true });
  const dropped: StoredRow[][] = [];
  const { out, asked, code } = await run(
    hub,
    {},
    {
      terminal: true,
      rows: () => stored,
      drop: (gone) => dropped.push(gone),
    },
  );
  assert.match(
    out,
    /Task rows: 3 stored; deleted: gone \(mapping\); archived: shelved \(mapping\)\./,
  );
  assert.deepEqual(asked, [
    `Drop the stored rows of the deleted task rows gone (mapping) on alice's board "Tracker" (${shared}), so the next pass adds them? [y/N] `,
  ]);
  // Only the deleted row drops: an archived row stays stored (PJ11.6).
  assert.deepEqual(dropped, [[row("gone", "I_gone")]]);
  // A row stored for another board is read only with that board.
  const read = hub.sent.filter((r) =>
    JSON.stringify(r.body ?? "").includes("nodes(ids"),
  );
  assert.deepEqual(
    read.map((r) => (r.body as { variables: { ids: string[] } }).variables.ids),
    [["I_live", "I_gone", "I_shelved"]],
  );
  assert.deepEqual(hub.writes, []);
  assert.equal(code, 0);
});

test("PJ11.7, PJ6.6: a declined or terminal-less drop keeps the stored rows and exits 1", async (t) => {
  for (const d of [
    { terminal: true, ask: async () => false },
    { terminal: false },
  ]) {
    const hub = fake(t);
    const { out, code } = await run(
      hub,
      {},
      {
        ...d,
        rows: () => [row("gone", "I_gone")],
      },
    );
    assert.match(out, /deleted: gone \(mapping\)/);
    assert.match(out, /(Would|Left as it is:) drop the stored rows/);
    assert.equal(code, 1);
  }
  // A board that lost no row asks nothing and exits 0.
  const hub = fake(t);
  hub.items.set("I_live", { isArchived: true });
  const kept = await run(hub, {}, { rows: () => [row("live", "I_live")] });
  assert.match(kept.out, /deleted: none; archived: live \(mapping\)/);
  assert.equal(kept.code, 0);
});

test("PJ11.7: an error other than a missing item stops setup", async (t) => {
  const hub = fake(t);
  hub.missing = "FORBIDDEN";
  await assert.rejects(
    run(hub, {}, { terminal: true, rows: () => [row("gone", "I_gone")] }),
    /Could not resolve to a node/,
  );
});

test("PJ11.7: setup reads stored rows 100 to a request", async (t) => {
  const hub = fake(t),
    stored = Array.from({ length: 101 }, (_, i) => row(`t${i}`, `I_${i}`));
  for (const r of stored) hub.items.set(r.item, { isArchived: false });
  const { out, code } = await run(hub, {}, { rows: () => stored });
  assert.match(out, /Task rows: 101 stored; deleted: none; archived: none\./);
  assert.deepEqual(
    hub.sent
      .filter((r) => JSON.stringify(r.body ?? "").includes("nodes(ids"))
      .map(
        (r) =>
          (r.body as { variables: { ids: string[] } }).variables.ids.length,
      ),
    [100, 1],
  );
  assert.equal(code, 0);
});

test("PJ11.7: storedRows lists each task's rows and drops only rows still stored, one save per epic", (t) => {
  const { root, commit } = specRepo(t, "projects-setup-rows"),
    forge = new Forge();
  forge.branches.set("main", commit(markdown));
  forge.mergedPull = (_r, sha) => ({
    sha,
    at: now,
    number: 93,
    merger: { login: "repo-maintainer", type: "User" },
    head: sha,
    commits: 1,
  });
  const stateOf = (epic: string) =>
    ({
      epic,
      tasks: {
        a: {
          rows: {
            [epicUrl]: { item: "I_a", title: "A", body: "", values: {} },
          },
        },
        b: {
          rows: {
            [epicUrl]: { item: "I_b", title: "B", body: "", values: {} },
            [shared]: { item: "I_b2", title: "B", body: "", values: {} },
          },
        },
        c: {},
      },
    }) as unknown as Journal;
  let live = stateOf("mapping");
  t.mock.method(Ledger.prototype, "read", function (this: Ledger) {
    return {
      sha: "s",
      state: this.epic === "mapping" ? live : stateOf(this.epic),
    };
  });
  const saved: Journal[] = [];
  t.mock.method(Ledger.prototype, "save", (_s: unknown, state: Journal) => {
    saved.push(state);
    return { sha: "t", state };
  });
  const p = policy({
      specsPath: "specs",
      specsBranch: "main",
      repositories: {
        sdk: { repository: slug, base: "main", checks: ["test"] },
      },
      projects: { board: shared },
    }),
    s = storedRows(root, slug, forge),
    rows = s.rows(p).filter((r) => r.epic === "mapping");
  assert.deepEqual(rows, [
    { epic: "mapping", task: "a", board: epicUrl, item: "I_a" },
    { epic: "mapping", task: "b", board: epicUrl, item: "I_b" },
    { epic: "mapping", task: "b", board: shared, item: "I_b2" },
  ]);
  // A pass replaced b's row on the epic board since setup read it.
  live = stateOf("mapping");
  live.tasks.b.rows![epicUrl].item = "I_new";
  s.drop([rows[0], rows[1]]);
  assert.equal(saved.length, 1);
  assert.equal(saved[0].tasks.a.rows, undefined);
  assert.deepEqual(Object.keys(saved[0].tasks.b.rows!), [epicUrl, shared]);
  assert.equal(saved[0].tasks.b.rows![epicUrl].item, "I_new");
  // Nothing left to drop saves nothing.
  s.drop([rows[1]]);
  assert.equal(saved.length, 1);
});

test("the CLI takes --create and --yes only with projects setup", () => {
  const cli = fileURLToPath(new URL("../src/cli.ts", import.meta.url)),
    call = (...args: string[]) =>
      spawnSync(process.execPath, [cli, ...args], { encoding: "utf8" });
  for (const [args, message] of [
    [["status", "x", "--create", "acme"], /Use --create with projects setup/],
    [["projects", "--repo", tracker], /Give projects setup one --repo/],
    [["projects", "setup"], /Give projects setup one --repo/],
    [
      ["projects", "setup", "--repo", tracker, "--create", "a/b"],
      /Give --create a user or organization login/,
    ],
    [["projects", "setup", "--repo", tracker, "--key", "k"], /gate setup/],
  ] as const) {
    const r = call(...args);
    assert.equal(r.status, 1);
    assert.match(r.stderr, message);
  }
});
