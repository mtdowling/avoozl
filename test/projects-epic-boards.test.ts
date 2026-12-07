import test from "node:test";
import assert from "node:assert/strict";
import { GitHubHttpError } from "../src/github.ts";
import { handoff } from "../src/handoff.ts";
import { runPass, type Context } from "../src/pass.ts";
import { policy } from "../src/policy.ts";
import { Ledger } from "../src/state.ts";
import { Forge, settings, setup, slug } from "./epic-fixtures.ts";

const shared = "https://github.com/users/alice/projects/4",
  team = "https://github.com/orgs/acme-labs/projects/12",
  copy = "https://github.com/users/alice/projects/5";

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
        { id: "PVT_4", number: 4, title: "Avoozl", url: shared, public: false },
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
  /** Makes the named operation fail with the error, once. */
  failing?: [string, Error];
  /** When set, a visibility write succeeds but changes nothing. */
  ignoreVisibility = false;
  override api<T>(endpoint: string, method = "GET", input?: unknown): T {
    if (endpoint === `repos/${slug}`)
      return { private: this.secret, default_branch: "main" } as T;
    const body = input as {
      query: string;
      variables: Record<string, string | number>;
    };
    if (endpoint !== "graphql" || !/project/i.test(body?.query ?? ""))
      return super.api(endpoint, method, input);
    const matched =
      /(copyProjectV2|updateProjectV2\(|EpicBoard|BoardVisibility)/.exec(
        body.query,
      );
    // Item sync's reads are tested in projects-sync.test.ts: here no board
    // has its fields, so sync writes nothing.
    if (!matched) return { data: { owner: { projectV2: null } } } as T;
    const op = matched[1].replace("(", ""),
      v = body.variables;
    this.calls.push([op, v]);
    if (this.failing?.[0] === op) {
      const [, e] = this.failing;
      delete this.failing;
      throw e;
    }
    const all = Object.values(this.owners).flatMap((o) => o.boards),
      find = (login: unknown, number: unknown) =>
        this.owners[login as string]?.boards.find((b) => b.number === number);
    if (op === "BoardVisibility") {
      const b = find(v.l0, v.n0);
      // As live GitHub: a missing or hidden board fails the whole request.
      if (!b)
        throw Error(
          `GraphQL: Could not resolve to a ProjectV2 with the number ${v.n0}.`,
        );
      return {
        data: { b0: { projectV2: { id: b.id, public: b.public } } },
      } as T;
    }
    if (op === "EpicBoard") {
      const o = this.owners[v.login];
      return {
        data: {
          repositoryOwner: o && {
            id: o.id,
            projectV2: find(v.login, v.number) ?? null,
            projectsV2: {
              nodes: o.boards.filter((b) =>
                b.title.includes(v.title as string),
              ),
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
          title: v.title as string,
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
    if (!this.ignoreVisibility) b.public = v.public as unknown as boolean;
    return {
      data: { updateProjectV2: { projectV2: { id: b.id, public: b.public } } },
    } as T;
  }
  board(url: string) {
    return Object.values(this.owners)
      .flatMap((o) => o.boards)
      .find((b) => b.url === url)!;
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
const recorded = (c: Context) => c.ledger.read().state.epicBoard;
const ops = (hub: Boards) => hub.calls.map(([op]) => op);
/** The pass's public-board Needs you row, if it has one. */
const row = (report: ReturnType<typeof runPass>) =>
  report.waits.find((w) => w.task === "projects board")?.notice &&
  report.waits.find((w) => w.task === "projects board")!.phase.next;
const created = ["EpicBoard", "copyProjectV2", "updateProjectV2"];

test("PJ2.5: a new epic's board copies the shared board, takes the board visibility and is recorded", () => {
  const { c, hub } = boards(),
    report = runPass(c, true);
  assert.deepEqual(ops(hub), created);
  const [, read] = hub.calls[0],
    [, copied] = hub.calls[1],
    [, shown] = hub.calls[2];
  assert.deepEqual(read, { login: "alice", number: 4, title: "mapping" });
  // The shared board's owner owns the copy, titled after the epic.
  assert.deepEqual(copied, {
    project: "PVT_4",
    owner: "U_alice",
    title: "mapping",
  });
  assert.deepEqual(shown, { project: "PVT_5", public: true });
  assert.equal(hub.board(copy).public, true);
  assert.equal(recorded(c), copy);
  assert.equal(c.ledger.read().state.epicBoardUnset, undefined);
  // The URL rides in the epic's state comment on its spec issue.
  const [comment] = hub.stateComments(hub.tickets[0].number);
  assert.ok(comment.body.includes(copy));
  assert.deepEqual(
    report.actions.filter((a) => a.includes("board")),
    [
      `Created the board ${copy} for mapping`,
      `Set the board ${copy} to public`,
    ],
  );
});

test("PJ2.5: a second pass on the same epic creates no board and makes no Projects call", () => {
  for (const secret of [false, true]) {
    const { c, hub } = boards();
    hub.secret = secret;
    runPass(c, true);
    hub.calls = [];
    runPass(c, true);
    assert.deepEqual(hub.calls, [], secret ? "private" : "public");
    assert.equal(hub.owners.alice.boards.length, 2);
  }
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
  assert.deepEqual(ops(hub), ["EpicBoard"]);
  assert.equal(recorded(c), url);
  assert.ok(report.actions.includes(`Recorded the board ${url} for mapping`));
  // Its visibility is the owner's: Avoozl changes no board it didn't make.
  assert.equal(hub.board(url).public, false);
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
  assert.deepEqual(ops(hub), created);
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
  read.hub.secret = true;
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
    hub.secret = true;
    runPass(c, true);
    assert.deepEqual(hub.calls, [], `a ${change} epic`);
    assert.equal(recorded(c), undefined);
  }
  // The same steps with no change create the board.
  const { c, hub } = boards({ board: shared, epicBoards: false });
  runPass(c, true);
  turnOn(c);
  runPass(c, true);
  assert.deepEqual(ops(hub), created);
});

test("PJ1.4: a private tracker's epic board is created private, under the shared board's owner", () => {
  const { c, hub } = boards({ board: team });
  hub.secret = true;
  const report = runPass(c, true),
    url = "https://github.com/orgs/acme-labs/projects/13";
  assert.deepEqual(hub.calls, [
    ["BoardVisibility", { l0: "acme-labs", n0: 12 }],
    ["EpicBoard", { login: "acme-labs", number: 12, title: "mapping" }],
    ["copyProjectV2", { project: "PVT_12", owner: "O_acme", title: "mapping" }],
    ["updateProjectV2", { project: "PVT_13", public: false }],
  ]);
  assert.equal(recorded(c), url);
  assert.ok(report.actions.includes(`Set the board ${url} to private`));
  assert.equal(row(report), undefined);
});

test("PJ1.4: a public tracker's epic board is created public even from a private shared board", () => {
  const { c, hub } = boards({ board: team });
  runPass(c, true);
  assert.deepEqual(hub.calls[2], [
    "updateProjectV2",
    { project: "PVT_13", public: true },
  ]);
  assert.equal(
    hub.board("https://github.com/orgs/acme-labs/projects/13").public,
    true,
  );
});

test("PJ1.5: a public shared board in a private tracker gets no write and one Needs you row", () => {
  const { c, hub } = boards();
  hub.secret = true;
  hub.board(shared).public = true;
  const first = runPass(c, true),
    second = runPass(c, true);
  // Only reads: no copy, no visibility write.
  assert.deepEqual(ops(hub), ["BoardVisibility", "BoardVisibility"]);
  assert.equal(recorded(c), undefined);
  for (const r of [first, second])
    assert.match(row(r)!, /alice\/projects\/4 is public/);
  assert.equal(hub.notices.length, 1);
  assert.ok(
    hub.notices[0].body.includes(
      `- projects board: configuration. ${shared} is public`,
    ),
  );
  // Once the board is private the row clears and the copy is made.
  hub.board(shared).public = false;
  const third = runPass(c, true);
  assert.equal(row(third), undefined);
  assert.equal(recorded(c), copy);
  assert.ok(
    hub.notices[0].body.includes("All observed incidents have cleared."),
  );
});

test("PJ1.5: a public policy board with epicBoards false, or a public epics board, raises the row on every pass", () => {
  for (const [projects, url] of [
    [{ board: shared, epicBoards: false }, shared],
    [{ board: shared, epics: { mapping: team } }, team],
  ] as const) {
    const { c, hub } = boards(projects);
    hub.secret = true;
    hub.board(url).public = true;
    for (let pass = 0; pass < 2; pass++)
      assert.match(row(runPass(c, true))!, new RegExp(`^${url} is public`));
    assert.equal(hub.notices.length, 1);
    // Only reads; the private shared board is read once.
    assert.ok(ops(hub).every((o) => o === "BoardVisibility"));
    assert.equal(recorded(c), undefined);
  }
});

test("PJ1.5: a found public board in a private tracker keeps its Needs you row while it stays public", () => {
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
  const first = runPass(c, true),
    second = runPass(c, true);
  assert.equal(recorded(c), url);
  for (const r of [first, second])
    assert.match(row(r)!, new RegExp(`^${url} is public`));
  assert.equal(hub.notices.length, 1);
  // The person makes it private: the next read clears the row.
  hub.board(url).public = false;
  assert.equal(row(runPass(c, true)), undefined);
  hub.calls = [];
  runPass(c, true);
  assert.deepEqual(hub.calls, [], "a board that read private isn't read again");
});

test("PJ1.5: an unreadable epics board hides no other board's row", () => {
  const gone = "https://github.com/orgs/acme-labs/projects/99",
    { c, hub } = boards({ board: shared, epics: { mapping: gone } });
  hub.secret = true;
  hub.board(shared).public = true;
  for (let pass = 0; pass < 2; pass++) {
    const report = runPass(c, true);
    assert.match(row(report)!, new RegExp(`^${shared} is public`));
    assert.ok(
      report.actions.includes(
        `GitHub refused to read the board ${gone}: GraphQL: Could not resolve to a ProjectV2 with the number 99.`,
      ),
    );
  }
  // The unreadable board is read again on each pass; the public one too.
  assert.deepEqual(
    hub.calls.map(([, v]) => v.n0),
    [4, 99, 4, 99],
  );
  assert.equal(hub.notices.length, 1);
});

test("PJ1.5: a private tracker copies no shared board it couldn't read", () => {
  const { c, hub } = boards();
  hub.secret = true;
  hub.failing = ["BoardVisibility", Error("GraphQL: Something went wrong")];
  const report = runPass(c, true);
  assert.deepEqual(ops(hub), ["BoardVisibility"]);
  assert.equal(recorded(c), undefined);
  assert.equal(row(report), undefined);
  // It reads private on the next pass and the copy is made.
  runPass(c, true);
  assert.equal(recorded(c), copy);
  // Any other error on the read still stops the pass.
  const other = boards();
  other.hub.secret = true;
  other.hub.failing = ["BoardVisibility", Error("socket hang up")];
  assert.throws(() => runPass(other.c, true), /socket hang up/);
});

test("PJ1.5: the row clears once the tracker turns public", () => {
  const { c, hub } = boards({ board: shared, epicBoards: false });
  hub.secret = true;
  hub.board(shared).public = true;
  assert.ok(row(runPass(c, true)));
  hub.secret = false;
  hub.calls = [];
  assert.equal(row(runPass(c, true)), undefined);
  assert.deepEqual(hub.calls, []);
});

test("PJ1.5: a public shared board in a public tracker raises no row", () => {
  const { c, hub } = boards();
  hub.board(shared).public = true;
  const report = runPass(c, true);
  assert.equal(row(report), undefined);
  assert.equal(hub.notices.length, 0);
  assert.equal(recorded(c), copy);
});

test("PJ2.5: a failed visibility write is retried until GitHub reports the board visibility", () => {
  for (const failure of ["error", "ignored"] as const) {
    const { c, hub } = boards();
    if (failure === "error")
      hub.failing = ["updateProjectV2", Error("GraphQL: Something went wrong")];
    else hub.ignoreVisibility = true;
    runPass(c, true);
    // The copy is recorded at once, so no second board is made.
    assert.equal(recorded(c), copy);
    assert.equal(c.ledger.read().state.epicBoardUnset, true, failure);
    assert.equal(hub.board(copy).public, false);
    hub.ignoreVisibility = false;
    hub.calls = [];
    const report = runPass(c, true);
    assert.deepEqual(ops(hub), ["BoardVisibility", "updateProjectV2"]);
    assert.equal(hub.board(copy).public, true);
    assert.equal(c.ledger.read().state.epicBoardUnset, undefined);
    assert.ok(report.actions.includes(`Set the board ${copy} to public`));
    assert.equal(hub.owners.alice.boards.length, 2);
    hub.calls = [];
    runPass(c, true);
    assert.deepEqual(hub.calls, []);
  }
  // A copy that already reads at the board visibility needs no write.
  const { c, hub } = boards();
  hub.failing = ["updateProjectV2", Error("GraphQL: Something went wrong")];
  runPass(c, true);
  hub.board(copy).public = true;
  hub.calls = [];
  runPass(c, true);
  assert.deepEqual(ops(hub), ["BoardVisibility"]);
  assert.equal(c.ledger.read().state.epicBoardUnset, undefined);
});

test("PJ2.6: a copy is saved before its visibility write, so a crash there keeps it", () => {
  const { c, hub } = boards();
  hub.failing = ["updateProjectV2", Error("socket hang up")];
  assert.throws(() => runPass(c, true), /socket hang up/);
  const saved = c.ledger.read().state;
  assert.equal(saved.epicBoard, copy);
  assert.equal(saved.epicBoardUnset, true);
});

/** An epic whose copy was recorded, lost its visibility write, then deleted. */
function deletedCopy() {
  const { c, hub } = boards();
  hub.failing = ["updateProjectV2", Error("socket hang up")];
  assert.throws(() => runPass(c, true), /socket hang up/);
  hub.owners.alice.boards = hub.owners.alice.boards.filter(
    (b) => b.url !== copy,
  );
  hub.calls = [];
  return { c, hub };
}

test("PJ2.5: an epics entry stops the retry on a deleted copy", () => {
  const { c, hub } = deletedCopy();
  c.policy = {
    ...c.policy,
    projects: projectsOf({ board: shared, epics: { mapping: team } }),
  };
  for (let pass = 0; pass < 2; pass++) {
    const report = runPass(c, true);
    assert.ok(!hub.calls.some(([, v]) => v.n0 === 5), "reads no old board");
    assert.ok(!report.actions.some((a) => a.includes("refused")));
  }
});

test("PJ2.6: a deleted copy is forgotten instead of failing each pass", () => {
  const { c, hub } = deletedCopy();
  const report = runPass(c, true);
  assert.deepEqual(ops(hub), ["BoardVisibility"]);
  assert.ok(report.actions.includes(`Forgot the deleted board ${copy}`));
  const state = c.ledger.read().state;
  assert.equal(state.epicBoard, undefined);
  assert.equal(state.epicBoardUnset, undefined);
});

test("PJ2.5: a shared board GitHub doesn't have gets no copy", () => {
  const { c, hub } = boards({
    board: "https://github.com/users/alice/projects/7",
  });
  const report = runPass(c, true);
  assert.deepEqual(ops(hub), ["EpicBoard"]);
  assert.equal(recorded(c), undefined);
  assert.ok(
    report.actions.includes(
      "GitHub has no board https://github.com/users/alice/projects/7 to copy.",
    ),
  );
});

test("PJ2.5: a Projects error leaves the pass going; other errors stop it", () => {
  for (const op of ["EpicBoard", "copyProjectV2"]) {
    const { c, hub } = boards();
    hub.failing = [op, Error("GraphQL: Resource not accessible")];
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
  refused.hub.failing = [
    "EpicBoard",
    new GitHubHttpError(403, "Forbidden (HTTP 403)"),
  ];
  assert.ok(
    runPass(refused.c, true).actions.includes(
      "GitHub refused the board for mapping: Forbidden (HTTP 403)",
    ),
  );
  assert.equal(recorded(refused.c), undefined);
  const { c, hub } = boards();
  hub.failing = ["EpicBoard", Error("socket hang up")];
  assert.throws(() => runPass(c, true), /socket hang up/);
});
