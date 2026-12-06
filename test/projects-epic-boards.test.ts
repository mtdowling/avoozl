import test from "node:test";
import assert from "node:assert/strict";
import { GitHubHttpError } from "../src/github.ts";
import { handoff } from "../src/handoff.ts";
import { runPass, type Context } from "../src/pass.ts";
import { policy } from "../src/policy.ts";
import { Ledger } from "../src/state.ts";
import { Forge, settings, setup, slug } from "./epic-fixtures.ts";

const shared = "https://github.com/users/alice/projects/4",
  team = "https://github.com/orgs/acme-labs/projects/12";

interface Project {
  id: string;
  number: number;
  title: string;
  url: string;
  public: boolean;
}
/** A fake GitHub with Projects boards, recording each Projects call. */
class Boards extends Forge {
  /** Whether the tracker repository is private. */
  secret = false;
  owners: Record<string, { id: string; boards: Project[] }> = {
    alice: {
      id: "U_alice",
      boards: [
        {
          id: "PVT_4",
          number: 4,
          title: "Avoozl",
          url: shared,
          public: false,
        },
      ],
    },
    "acme-labs": {
      id: "O_acme",
      boards: [
        { id: "PVT_12", number: 12, title: "Team", url: team, public: false },
      ],
    },
  };
  /** Each Projects request's operation and variables, in order. */
  calls: [string, Record<string, unknown>][] = [];
  /** When set, the next Projects request fails with this error. */
  fail?: Error;
  override api<T>(endpoint: string, method = "GET", input?: unknown): T {
    if (endpoint === `repos/${slug}`)
      return { private: this.secret, default_branch: "main" } as T;
    const body = input as { query: string; variables: Record<string, string> };
    if (endpoint !== "graphql" || !/project/i.test(body?.query ?? ""))
      return super.api(endpoint, method, input);
    const op = /(copyProjectV2|updateProjectV2|repositoryOwner)/.exec(
        body.query,
      )![1],
      v = body.variables;
    this.calls.push([op, v]);
    if (this.fail) {
      const e = this.fail;
      delete this.fail;
      throw e;
    }
    const all = Object.entries(this.owners).flatMap(([login, o]) =>
      o.boards.map((b) => ({ ...b, login, owner: o.id })),
    );
    if (op === "repositoryOwner") {
      const o = this.owners[v.login];
      return {
        data: {
          repositoryOwner: o && {
            id: o.id,
            projectV2: o.boards.find((b) => b.number === +v.number) ?? null,
            projectsV2: {
              nodes: o.boards.filter((b) => b.title.includes(v.title)),
            },
          },
        },
      } as T;
    }
    if (op === "copyProjectV2") {
      const [login, o] = Object.entries(this.owners).find(
          ([, o]) => o.id === v.owner,
        )!,
        from = all.find((b) => b.id === v.project)!,
        number = Math.max(...o.boards.map((b) => b.number)) + 1,
        made = {
          id: `PVT_${number}`,
          number,
          title: v.title,
          url: from.url.replace(
            /[^/]+\/projects\/\d+$/,
            `${login}/projects/${number}`,
          ),
          public: false,
        };
      o.boards.push(made);
      return { data: { copyProjectV2: { projectV2: made } } } as T;
    }
    const b = all.find((b) => b.id === v.project)!;
    for (const o of Object.values(this.owners))
      for (const x of o.boards)
        if (x.id === b.id) x.public = v.public as unknown as boolean;
    return { data: { updateProjectV2: { projectV2: { id: b.id } } } } as T;
  }
  board(url: string) {
    return Object.values(this.owners)
      .flatMap((o) => o.boards)
      .find((b) => b.url === url);
  }
}

/** The fixture epic on a tracker whose policy holds `projects`. */
function boards(projects: Record<string, unknown> = { board: shared }) {
  const hub = new Boards(),
    c: Context = {
      ...setup().c,
      hub,
      ledger: new Ledger(hub, slug, "mapping"),
      policy: { ...settings, projects: projectsOf(projects) },
    };
  return { c, hub };
}
const projectsOf = (projects: Record<string, unknown>) =>
  policy({
    specsPath: "specs",
    specsBranch: "main",
    repositories: { sdk: { repository: slug, base: "main", checks: ["test"] } },
    projects,
  }).projects;
/** Turns epic boards on for later passes. */
const turnOn = (c: Context) => {
  c.policy = { ...c.policy, projects: projectsOf({ board: shared }) };
};
const recorded = (c: ReturnType<typeof boards>["c"]) =>
  c.ledger.read().state.epicBoard;
const ops = (hub: Boards) => hub.calls.map(([op]) => op);

test("PJ2.5: a new epic's board copies the shared board, takes the board visibility and is recorded", () => {
  const { c, hub } = boards(),
    report = runPass(c, true);
  assert.deepEqual(ops(hub), [
    "repositoryOwner",
    "copyProjectV2",
    "updateProjectV2",
  ]);
  const [, read] = hub.calls[0],
    [, copy] = hub.calls[1],
    [, shown] = hub.calls[2];
  assert.deepEqual(read, { login: "alice", number: 4, title: "mapping" });
  // The shared board's owner owns the copy, titled after the epic.
  assert.deepEqual(copy, {
    project: "PVT_4",
    owner: "U_alice",
    title: "mapping",
  });
  assert.deepEqual(shown, { project: "PVT_5", public: true });
  const url = "https://github.com/users/alice/projects/5";
  assert.equal(hub.board(url)?.public, true);
  assert.equal(recorded(c), url);
  // The URL rides in the epic's state comment on its spec issue.
  const [comment] = hub.stateComments(hub.tickets[0].number);
  assert.ok(comment.body.includes(url));
  assert.ok(
    report.actions.includes(`Created the public board ${url} for mapping`),
  );
});

test("PJ2.5: a second pass on the same epic creates no board and makes no Projects call", () => {
  const { c, hub } = boards();
  runPass(c, true);
  hub.calls = [];
  runPass(c, true);
  assert.deepEqual(hub.calls, []);
  assert.equal(hub.owners.alice.boards.length, 2);
});

test("PJ2.6: a board titled exactly after the epic is recorded and none is created", () => {
  const { c, hub } = boards(),
    url = "https://github.com/users/alice/projects/9";
  hub.owners.alice.boards.push(
    {
      id: "PVT_8",
      number: 8,
      title: "mapping-old",
      url: "https://github.com/users/alice/projects/8",
      public: false,
    },
    { id: "PVT_9", number: 9, title: "mapping", url, public: false },
  );
  const report = runPass(c, true);
  assert.deepEqual(ops(hub), ["repositoryOwner"]);
  assert.equal(recorded(c), url);
  assert.ok(report.actions.includes(`Recorded the board ${url} for mapping`));
  // Its visibility is the owner's: Avoozl changes no board it didn't make.
  assert.equal(hub.board(url)?.public, false);
});

test("PJ2.6: a board whose title only holds the epic's name isn't the epic's", () => {
  const { c, hub } = boards();
  hub.owners.alice.boards.push({
    id: "PVT_8",
    number: 8,
    title: "mapping-old",
    url: "https://github.com/users/alice/projects/8",
    public: false,
  });
  runPass(c, true);
  assert.deepEqual(ops(hub), [
    "repositoryOwner",
    "copyProjectV2",
    "updateProjectV2",
  ]);
  assert.equal(recorded(c), "https://github.com/users/alice/projects/9");
});

test("PJ2.5: epicBoards false, or an epic the policy names, gets no created board", () => {
  for (const projects of [
    { board: shared, epicBoards: false },
    { board: shared, epics: { mapping: team } },
  ]) {
    const { c, hub } = boards(projects);
    runPass(c, true);
    runPass(c, true);
    assert.deepEqual(hub.calls, []);
    assert.equal(recorded(c), undefined);
  }
});

test("PJ4.5: a paused, stopped, closed or read-only epic makes no Projects call and creates no board", () => {
  const read = boards();
  runPass(read.c, false);
  assert.deepEqual(read.hub.calls, [], "a read-only pass");
  // Each other epic opens its spec issue with epic boards off, then
  // changes, then runs with them on.
  for (const change of ["pause", "label", "closed"] as const) {
    const { c, hub } = boards({ board: shared, epicBoards: false });
    runPass(c, true);
    const issue = hub.tickets[0];
    if (change === "pause") handoff(c, "pause");
    else if (change === "label") issue.labels.push({ name: "spec:paused" });
    else Object.assign(issue, { state: "closed", state_reason: "not_planned" });
    turnOn(c);
    runPass(c, true);
    assert.deepEqual(hub.calls, [], `a ${change} epic`);
    assert.equal(recorded(c), undefined);
  }
  // The same steps with no change create the board.
  const { c, hub } = boards({ board: shared, epicBoards: false });
  runPass(c, true);
  turnOn(c);
  runPass(c, true);
  assert.equal(hub.calls.length, 3);
});

test("PJ1.4: a private tracker's epic board is created private, under the shared board's owner", () => {
  const { c, hub } = boards({ board: team });
  hub.secret = true;
  const report = runPass(c, true),
    url = "https://github.com/orgs/acme-labs/projects/13";
  assert.deepEqual(hub.calls.slice(1), [
    ["copyProjectV2", { project: "PVT_12", owner: "O_acme", title: "mapping" }],
    ["updateProjectV2", { project: "PVT_13", public: false }],
  ]);
  assert.equal(recorded(c), url);
  assert.ok(
    report.actions.includes(`Created the private board ${url} for mapping`),
  );
});

test("PJ1.4: a public tracker's epic board is created public even from a private shared board", () => {
  const { c, hub } = boards({ board: team });
  runPass(c, true);
  assert.deepEqual(hub.calls[2], [
    "updateProjectV2",
    { project: "PVT_13", public: true },
  ]);
  assert.equal(
    hub.board("https://github.com/orgs/acme-labs/projects/13")?.public,
    true,
  );
});

test("PJ1.5: a public shared board in a private tracker gets no write and one Needs you row", () => {
  const { c, hub } = boards();
  hub.secret = true;
  hub.owners.alice.boards[0].public = true;
  runPass(c, true);
  runPass(c, true);
  assert.deepEqual(ops(hub), ["repositoryOwner", "repositoryOwner"]);
  assert.equal(recorded(c), undefined);
  assert.equal(hub.notices.length, 1);
  assert.ok(
    hub.notices[0].body.includes(
      `- projects board: configuration. ${shared} is public`,
    ),
  );
});

test("PJ1.5: a found public board in a private tracker is recorded with a Needs you row", () => {
  const { c, hub } = boards(),
    url = "https://github.com/users/alice/projects/9";
  hub.secret = true;
  hub.owners.alice.boards.push({
    id: "PVT_9",
    number: 9,
    title: "mapping",
    url,
    public: true,
  });
  runPass(c, true);
  assert.deepEqual(ops(hub), ["repositoryOwner"]);
  assert.equal(recorded(c), url);
  assert.equal(hub.notices.length, 1);
  assert.ok(hub.notices[0].body.includes(`${url} is public`));
});

test("PJ1.5: a public shared board in a public tracker raises no row", () => {
  const { c, hub } = boards();
  hub.owners.alice.boards[0].public = true;
  runPass(c, true);
  assert.equal(hub.notices.length, 0);
  assert.equal(recorded(c), "https://github.com/users/alice/projects/5");
});

test("PJ2.5: a shared board GitHub doesn't have gets no copy", () => {
  const { c, hub } = boards({
    board: "https://github.com/users/alice/projects/7",
  });
  const report = runPass(c, true);
  assert.deepEqual(ops(hub), ["repositoryOwner"]);
  assert.equal(recorded(c), undefined);
  assert.ok(
    report.actions.includes(
      "GitHub has no board https://github.com/users/alice/projects/7 to copy.",
    ),
  );
});

test("PJ2.5: a Projects error leaves the pass going and the board unrecorded; other errors stop it", () => {
  for (const at of [1, 2]) {
    const { c, hub } = boards();
    // Fails the copy, or the visibility write after it.
    let left = at;
    const api = hub.api.bind(hub);
    hub.api = <T>(endpoint: string, method?: string, input?: unknown): T => {
      if (
        endpoint === "graphql" &&
        /mutation/.test(JSON.stringify(input)) &&
        !--left
      )
        hub.fail = Error("GraphQL: Resource not accessible");
      return api<T>(endpoint, method, input);
    };
    const report = runPass(c, true);
    assert.equal(recorded(c), undefined);
    assert.ok(
      report.actions.includes(
        "GitHub refused the board for mapping: GraphQL: Resource not accessible",
      ),
    );
    assert.equal(hub.tickets.length, 1, "the spec issue opened");
    assert.ok(c.ledger.read().state.activatedAt, "the pass saved its state");
    assert.ok(report.assignments.length, "the pass still claimed a task");
  }
  // An HTTP refusal of the read is a Projects error too.
  const refused = boards();
  refused.hub.fail = new GitHubHttpError(403, "Forbidden (HTTP 403)");
  assert.ok(
    runPass(refused.c, true).actions.includes(
      "GitHub refused the board for mapping: Forbidden (HTTP 403)",
    ),
  );
  assert.equal(recorded(refused.c), undefined);
  const { c, hub } = boards();
  hub.fail = Error("socket hang up");
  assert.throws(() => runPass(c, true), /socket hang up/);
});
