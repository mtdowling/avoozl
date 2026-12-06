import test from "node:test";
import assert from "node:assert/strict";
import { compile } from "../src/plan.ts";
import { policy } from "../src/policy.ts";
import { runPass, type Context } from "../src/pass.ts";
import {
  boardsFor,
  keepItems,
  taskStatus,
  type Wanted,
} from "../src/projects-sync.ts";
import { Ledger } from "../src/state.ts";
import {
  Forge,
  atMinute,
  branch,
  pull,
  settings,
  setup,
  slug,
} from "./epic-fixtures.ts";

const SHARED = "https://github.com/users/alice/projects/4",
  EPIC = "https://github.com/orgs/acme-labs/projects/12";
const spec = `https://github.com/${slug}/issues/1`,
  pr11 = `https://github.com/${slug}/pull/11`;

interface Field {
  id: string;
  name: string;
  dataType: string;
  options?: { id: string; name: string }[];
}
/** A board with GitHub's built-in `Status` and the two text fields sync writes. */
const fields = (): Field[] => [
  { id: "F_title", name: "Title", dataType: "TITLE" },
  {
    id: "F_status",
    name: "Status",
    dataType: "SINGLE_SELECT",
    // PJ3.5: names match ignoring case.
    options: ["Todo", "In Progress", "In review", "Blocked", "Done"].map(
      (name, i) => ({ id: `O_${i}`, name }),
    ),
  },
  { id: "F_progress", name: "progress", dataType: "TEXT" },
  { id: "F_epic", name: "Epic", dataType: "TEXT" },
];
interface Item {
  id: string;
  content: string;
  values: Map<string, string>;
}
interface Call {
  kind: "read" | "add" | "set";
  board: string;
  /** The URLs a read resolves, or the mutations a write sends. */
  size: number;
  items: string[];
}
/** A fake GitHub whose GraphQL endpoint holds two Projects boards. */
class Boards extends Forge {
  boards = new Map<
    string,
    { url: string; id: string; fields: Field[]; items: Map<string, Item> }
  >();
  calls: Call[] = [];
  /** While set, every Projects request fails as GitHub's GraphQL errors do. */
  fail = false;
  /** Whether the tracker repository is private. */
  secret = false;
  /** The board URLs that are public. */
  publics = new Set<string>();
  /** The board URLs whose visibility read GitHub refuses. */
  unreadable = new Set<string>();
  /** The board the shared board's owner has titled after the epic, if any. */
  titled?: string;
  constructor() {
    super();
    this.board(SHARED);
    this.board(EPIC);
  }
  board(url: string, f = fields()) {
    const [, , , , owner, , number] = url.split("/");
    this.boards.set(`${owner}/${number}`, {
      url,
      id: `P_${owner}_${number}`,
      fields: f,
      items: new Map(),
    });
  }
  private byId(id: string) {
    return [...this.boards.values()].find((b) => b.id === id)!;
  }
  override openIssue(...args: Parameters<Forge["openIssue"]>) {
    const t = super.openIssue(...args);
    t.html_url = `https://github.com/${slug}/issues/${t.number}`;
    return t;
  }
  override api<T>(endpoint: string, method = "GET", input?: unknown): T {
    if (endpoint === `repos/${slug}`)
      return { private: this.secret, default_branch: "main" } as T;
    if (endpoint !== "graphql") return super.api<T>(endpoint, method, input);
    const { query, variables: v } = input as {
      query: string;
      variables: Record<string, never>;
    };
    // The epic board's own reads, which these tests don't count.
    if (/query BoardVisibility/.test(query)) {
      const b = this.boards.get(`${v.l0}/${v.n0}`);
      if (!b || this.unreadable.has(b.url))
        throw Error("GraphQL: Could not resolve to a ProjectV2.");
      return {
        data: {
          b0: { projectV2: { id: b.id, public: this.publics.has(b.url) } },
        },
      } as T;
    }
    if (/query EpicBoard/.test(query))
      return {
        data: {
          repositoryOwner: this.titled && {
            id: "U_alice",
            projectV2: { id: "P_alice_4" },
            projectsV2: {
              nodes: [{ url: this.titled, title: "mapping", public: false }],
            },
          },
        },
      } as T;
    const inputs = Object.entries(v).filter(([k]) => /^m\d+$/.test(k)) as [
      string,
      Record<string, string & Record<string, string>>,
    ][];
    if (query.startsWith("query")) {
      const b = this.boards.get(`${v.login}/${v.number}`),
        urls = Object.entries(v).filter(([k]) => /^u\d+$/.test(k));
      this.calls.push({
        kind: "read",
        board: b?.url ?? `${v.login}/${v.number}`,
        size: urls.length,
        items: [],
      });
      if (this.fail) throw Error("GraphQL: Something went wrong.");
      return {
        data: {
          owner: {
            projectV2: b ? { id: b.id, fields: { nodes: b.fields } } : null,
          },
          // A URL GitHub can't resolve, such as a deleted PR, reads as null.
          ...Object.fromEntries(
            urls.map(([k, url]) => [
              `c${k.slice(1)}`,
              (url as string).includes("gone") ? null : { id: `N:${url}` },
            ]),
          ),
        },
      } as T;
    }
    const add = query.includes("addProjectV2ItemById"),
      b = this.byId(inputs[0][1].projectId);
    this.calls.push({
      kind: add ? "add" : "set",
      board: b.url,
      size: inputs.length,
      items: inputs.map(([, m]) => m.itemId ?? m.contentId),
    });
    if (this.fail) throw Error("GraphQL: Something went wrong.");
    assert.ok(inputs.length <= 20, "at most 20 mutations a request");
    const data: Record<string, unknown> = {};
    for (const [k, m] of inputs) {
      if (add) {
        const id = `I:${b.id}:${m.contentId}`;
        if (!b.items.has(id))
          b.items.set(id, {
            id,
            content: m.contentId.slice(2),
            values: new Map(),
          });
        data[k] = { item: { id } };
        continue;
      }
      assert.ok(query.includes("updateProjectV2ItemFieldValue"), query);
      const item = b.items.get(m.itemId)!,
        f = b.fields.find((f) => f.id === m.fieldId)!;
      item.values.set(
        f.name,
        m.value.singleSelectOptionId
          ? f.options!.find((o) => o.id === m.value.singleSelectOptionId)!.name
          : m.value.text,
      );
      data[k] = { projectV2Item: { id: item.id } };
    }
    return { data } as T;
  }
  /** What `board` shows for the issue or PR at `url`, by field name. */
  shown(board: string, url: string) {
    const b = [...this.boards.values()].find((b) => b.url === board)!,
      item = [...b.items.values()].find((i) => i.content === url);
    return item && Object.fromEntries(item.values);
  }
  /** The calls of one pass, as `kind size` lines with the board's number. */
  pass(c: Context, write = true) {
    this.calls = [];
    const report = runPass(c, write);
    return {
      report,
      calls: this.calls.map(
        (x) => `${x.kind} ${x.board.split("/").at(-1)} ${x.size}`,
      ),
    };
  }
}
function fixture(epics: Record<string, string> = {}) {
  const { c } = setup(),
    hub = new Boards();
  c.hub = hub;
  c.ledger = new Ledger(hub, slug, "mapping");
  c.policy = policy({
    ...settings,
    tasks: {},
    projects: { board: SHARED, epics, epicBoards: false },
  });
  return { c, hub };
}
const open = (over = {}) =>
  pull("design", { missing: ["test"], url: pr11, ...over });
const landed = () =>
  open({
    merged: atMinute(0),
    contained: true,
    commit: "m",
    open: false,
    missing: [],
  });

test("a task PR's Status follows its row", () => {
  const cases: [string, string | undefined][] = [
    ["running", "In progress"],
    ["dispatch", "In progress"],
    ["repair", "In progress"],
    ["stacked", "In progress"],
    ["checks", "In review"],
    ["base-update", "In review"],
    ["queued", "In review"],
    ["landing", "In review"],
    ["review", "In review"],
    ["human-review", "In review"],
    ["human-merge", "In review"],
    ["conflict", "Blocked"],
    ["configuration", "Blocked"],
    ["held", "Blocked"],
    ["ready", undefined],
  ];
  for (const [kind, status] of cases)
    assert.equal(taskStatus(kind, false, false), status, kind);
  assert.equal(taskStatus("checks", true, false), "Blocked");
  assert.equal(taskStatus("checks", false, true), "Done");
  assert.equal(taskStatus("checks", false, false, true), "In progress");
  assert.equal(taskStatus("conflict", false, false, true), "Blocked");
});

test("a first claim adds the spec issue as Todo, then moves it to In progress", () => {
  const { c, hub } = fixture();
  // No task is claimed while the pass advances only the manual release.
  c.only = ["release"];
  assert.deepEqual(hub.pass(c).calls, ["read 4 1", "add 4 1", "set 4 3"]);
  assert.deepEqual(hub.shown(SHARED, spec), {
    Status: "Todo",
    progress: "0/4",
    Epic: "mapping",
  });
  // The item ID and values sit in the epic's state comment.
  assert.deepEqual(c.ledger.read().state.specIssues.mapping.projects, {
    [SHARED]: {
      item: `I:P_alice_4:N:${spec}`,
      values: { Status: "Todo", Progress: "0/4", Epic: "mapping" },
    },
  });
  delete c.only;
  const claim = hub.pass(c);
  assert.equal(claim.report.assignments[0].task, "design");
  assert.deepEqual(claim.calls, ["read 4 0", "set 4 1"]);
  assert.equal(hub.shown(SHARED, spec)?.Status, "In Progress");
  // PJ4.4: a second pass with the same rows makes no Projects call.
  assert.deepEqual(hub.pass(c).calls, []);
  // An unchanged item on a board whose other item changes gets no write.
  hub.pulls.set(branch("design"), open({ draft: true }));
  assert.deepEqual(hub.pass(c).calls, ["read 4 1", "add 4 1", "set 4 2"]);
});

test("a task PR is added, moves to In review, then Done as its spec's Progress advances", () => {
  const { c, hub } = fixture();
  hub.pass(c);
  hub.pulls.set(branch("design"), open({ draft: true }));
  assert.deepEqual(hub.pass(c).calls, ["read 4 1", "add 4 1", "set 4 2"]);
  assert.deepEqual(hub.shown(SHARED, pr11), {
    Status: "In Progress",
    Epic: "mapping",
  });
  assert.deepEqual(c.ledger.read().state.tasks.design.projects, {
    pull: pr11,
    boards: {
      [SHARED]: {
        item: `I:P_alice_4:N:${pr11}`,
        values: { Status: "In progress", Epic: "mapping" },
      },
    },
  });
  // The worker marks it ready, and its checks run: one write.
  hub.pulls.set(branch("design"), open());
  const checks = hub.pass(c);
  assert.equal(checks.report.rows[0].phase.kind, "checks");
  assert.deepEqual(checks.calls, ["read 4 0", "set 4 1"]);
  assert.equal(hub.shown(SHARED, pr11)?.Status, "In review");
  assert.deepEqual(hub.pass(c).calls, []);
  hub.pulls.set(branch("design"), landed());
  const land = hub.pass(c);
  assert.equal(land.report.rows[0].phase.kind, "done");
  assert.deepEqual(land.calls, ["read 4 0", "set 4 2"]);
  assert.equal(hub.shown(SHARED, pr11)?.Status, "Done");
  assert.deepEqual(hub.shown(SHARED, spec), {
    Status: "In Progress",
    progress: "1/4",
    Epic: "mapping",
  });
  assert.deepEqual(hub.pass(c).calls, []);
});

test("a rebuilt task PR's old item gets no write", () => {
  const { c, hub } = fixture(),
    pr12 = `https://github.com/${slug}/pull/12`;
  hub.pass(c);
  hub.pulls.set(branch("design"), open());
  hub.pass(c);
  const old = `I:P_alice_4:N:${pr11}`;
  assert.equal(hub.shown(SHARED, pr11)?.Status, "In review");
  // The claim branch's PR closed, and its rebuild on a -2 branch opened.
  hub.pulls.set(branch("design"), open({ open: false }));
  hub.pulls.set(
    `${branch("design")}-2`,
    open({ number: 12, url: pr12, head: "rebuilt" }),
  );
  const rebuilt = hub.pass(c);
  assert.equal(rebuilt.report.rows[0].pullUrl, pr12);
  assert.deepEqual(rebuilt.calls, ["read 4 1", "add 4 1", "set 4 2"]);
  // The rebuild closes unmerged, so the row falls back to #11. Neither
  // PR's item gets a write, and #12 stays the task's stored PR.
  hub.pulls.set(
    `${branch("design")}-2`,
    open({ number: 12, url: pr12, head: "rebuilt", open: false }),
  );
  const closed = hub.pass(c);
  assert.equal(closed.report.rows[0].phase.kind, "conflict");
  assert.equal(closed.report.rows[0].pullUrl, pr11);
  assert.deepEqual(closed.calls, []);
  assert.equal(hub.shown(SHARED, pr11)?.Status, "In review");
  assert.equal(c.ledger.read().state.tasks.design.projects?.pull, pr12);
  // A second rebuild opens and closes. #11 still gets no write.
  const pr13 = `https://github.com/${slug}/pull/13`,
    third = (over = {}) =>
      open({ number: 13, url: pr13, head: "rebuilt-3", ...over });
  hub.pulls.set(`${branch("design")}-3`, third());
  assert.deepEqual(hub.pass(c).calls, ["read 4 1", "add 4 1", "set 4 2"]);
  hub.pulls.set(`${branch("design")}-3`, third({ open: false }));
  assert.equal(hub.pass(c).calls.length, 0);
  assert.ok(hub.calls.every((x) => !x.items.includes(old)));
  assert.deepEqual(c.ledger.read().state.tasks.design.projects?.replaced, [
    pr11,
    pr12,
  ]);
  // The last rebuild merges, and only its item shows Done.
  hub.pulls.set(
    `${branch("design")}-3`,
    third({
      merged: atMinute(0),
      contained: true,
      commit: "m",
      open: false,
      missing: [],
    }),
  );
  assert.deepEqual(hub.pass(c).calls, ["read 4 0", "set 4 2"]);
  assert.equal(hub.shown(SHARED, pr13)?.Status, "Done");
  assert.equal(hub.shown(SHARED, pr12)?.Status, "In review");
  assert.equal(hub.shown(SHARED, pr11)?.Status, "In review");
  assert.ok(hub.calls.every((x) => !x.items.includes(old)));
  assert.equal(c.ledger.read().state.tasks.design.projects?.pull, pr13);
});

test("a released claim leaves its spec issue In progress", () => {
  const { c, hub } = fixture();
  hub.pass(c);
  assert.equal(hub.shown(SHARED, spec)?.Status, "In Progress");
  // A person unassigns the driver, which releases design's claim.
  hub.events.push({
    issue: 1,
    event: "unassigned",
    assignee: { login: "driver" },
    actor: { login: "owner" },
    created_at: atMinute(5),
  });
  hub.tickets[0].assignees = [];
  hub.clock = atMinute(6);
  c.now = atMinute(6);
  const released = hub.pass(c);
  assert.ok(
    released.report.actions.some((a) => a.startsWith("Released design")),
    released.report.actions.join("; "),
  );
  assert.equal(c.ledger.read().state.tasks.design.attempt, undefined);
  assert.deepEqual(released.calls, []);
  assert.equal(hub.shown(SHARED, spec)?.Status, "In Progress");
  assert.equal(c.ledger.read().state.specIssues.mapping.started, true);
});

test("an item on the board and its epic's board gets the same values on both", () => {
  const { c, hub } = fixture({ mapping: EPIC });
  hub.pass(c);
  hub.pulls.set(branch("design"), open());
  assert.deepEqual(hub.pass(c).calls, [
    "read 4 1",
    "add 4 1",
    "set 4 2",
    "read 12 1",
    "add 12 1",
    "set 12 2",
  ]);
  for (const url of [spec, pr11])
    assert.deepEqual(hub.shown(SHARED, url), hub.shown(EPIC, url));
  assert.equal(hub.shown(EPIC, pr11)?.Epic, "mapping");
});

test("a board that lacks a field or option gets the other values and a warning", () => {
  const { c, hub } = fixture(),
    // Progress is a number field here, so sync can't write its text.
    lacking = fields()
      .filter((f) => f.name !== "Epic")
      .map((f) =>
        f.name === "progress"
          ? { ...f, dataType: "NUMBER" }
          : f.name === "Status"
            ? { ...f, options: f.options!.filter((o) => o.name !== "Todo") }
            : f,
      );
  hub.board(SHARED, lacking);
  c.only = ["release"];
  const first = hub.pass(c);
  // Only the spec issue's item is added: it has no value the board holds.
  assert.deepEqual(first.calls, ["read 4 1", "add 4 1"]);
  assert.deepEqual(first.report.warnings, [
    {
      kind: "projects",
      detail: `${SHARED} lacks Status option Todo, Progress, Epic, so Avoozl skips those values. Run avoozl projects setup to add them.`,
    },
  ]);
  // A value the board lacked is no change, so the next pass reads nothing.
  const again = hub.pass(c);
  assert.deepEqual(again.calls, []);
  assert.deepEqual(again.report.warnings, first.report.warnings);
  // A claim changes Status to an option the board has.
  delete c.only;
  assert.deepEqual(hub.pass(c).calls, ["read 4 0", "set 4 1"]);
  assert.deepEqual(hub.shown(SHARED, spec), { Status: "In Progress" });
  // A person adds the fields. The next read writes what was skipped and
  // ends the warning.
  hub.boards.get("alice/4")!.fields = fields();
  // Within an hour of the last read, the board isn't read again.
  c.now = atMinute(59);
  assert.deepEqual(hub.pass(c).calls, []);
  c.now = atMinute(60);
  const fixed = hub.pass(c);
  assert.deepEqual(fixed.calls, ["read 4 0", "set 4 2"]);
  assert.deepEqual(fixed.report.warnings, []);
  assert.deepEqual(hub.pass(c).calls, []);
  assert.deepEqual(hub.shown(SHARED, spec), {
    Status: "In Progress",
    progress: "0/4",
    Epic: "mapping",
  });
});

test("a read for another change writes the values a fixed board gained", () => {
  const { c, hub } = fixture();
  hub.board(
    SHARED,
    fields().filter((f) => f.name !== "Epic"),
  );
  hub.pass(c);
  hub.boards.get("alice/4")!.fields = fields();
  // A new PR, within the hour, reads the board and writes the spec's Epic.
  hub.pulls.set(branch("design"), open());
  const fixed = hub.pass(c);
  assert.deepEqual(fixed.calls, ["read 4 1", "add 4 1", "set 4 3"]);
  assert.deepEqual(fixed.report.warnings, []);
  assert.deepEqual(hub.shown(SHARED, spec), {
    Status: "In Progress",
    progress: "0/4",
    Epic: "mapping",
  });
});

test("PJ1.5: a private tracker writes no item to a public board, only to one that read private", () => {
  const { c, hub } = fixture({ mapping: EPIC });
  hub.secret = true;
  hub.publics.add(SHARED);
  c.only = ["release"];
  const first = hub.pass(c);
  // Only the private epics board gets the spec issue.
  assert.deepEqual(first.calls, ["read 12 1", "add 12 1", "set 12 3"]);
  assert.equal(hub.shown(SHARED, spec), undefined);
  assert.match(
    first.report.waits.find((w) => w.task === "projects board")!.phase.next,
    /alice\/projects\/4 is public/,
  );
  // Once the shared board is private, it gets the item too.
  hub.publics.delete(SHARED);
  assert.deepEqual(hub.pass(c).calls, ["read 4 1", "add 4 1", "set 4 3"]);
  assert.equal(hub.shown(SHARED, spec)?.Status, "Todo");
});

test("PJ1.5: a private tracker writes no item to a board whose visibility it couldn't read", () => {
  const { c, hub } = fixture({ mapping: EPIC });
  hub.secret = true;
  hub.unreadable.add(EPIC);
  c.only = ["release"];
  assert.deepEqual(hub.pass(c).calls, ["read 4 1", "add 4 1", "set 4 3"]);
  assert.equal(hub.shown(EPIC, spec), undefined);
});

test("PJ2.2, PJ2.5: the board a pass records for the epic gets its items", () => {
  const { c, hub } = fixture();
  c.policy = {
    ...c.policy,
    projects: { ...c.policy.projects!, epicBoards: true },
  };
  hub.titled = EPIC;
  c.only = ["release"];
  const first = hub.pass(c);
  assert.ok(
    first.report.actions.includes(`Recorded the board ${EPIC} for mapping`),
  );
  assert.deepEqual(hub.shown(EPIC, spec), hub.shown(SHARED, spec));
  assert.equal(hub.shown(EPIC, spec)?.Status, "Todo");
  assert.ok(first.calls.includes("add 12 1"));
});

test("an epic board that is the shared board is synced once", () => {
  assert.deepEqual(
    boardsFor(
      { board: SHARED, epics: { mapping: SHARED }, epicBoards: true },
      "mapping",
    ),
    [SHARED],
  );
  assert.deepEqual(
    boardsFor(
      { board: SHARED, epics: { other: EPIC }, epicBoards: true },
      "mapping",
    ),
    [SHARED],
  );
});

test("a board GitHub can't find, or a URL it can't resolve, writes nothing there", () => {
  const hub = new Boards(),
    stored = new Map<string, Wanted["items"]>(),
    item = (url: string): Wanted => ({
      url,
      values: { Epic: "mapping" },
      get items() {
        return stored.get(url);
      },
      keep: (items) => stored.set(url, items),
    }),
    wanted = [item(pr11), item(`https://github.com/${slug}/pull/gone`)],
    missing = "https://github.com/users/alice/projects/9";
  const records = {},
    warnings = keepItems(
      hub,
      [missing, SHARED],
      wanted,
      records,
      atMinute(0),
      true,
    );
  assert.deepEqual(
    hub.calls.map((x) => `${x.kind} ${x.size}`),
    ["read 2", "read 2", "add 1", "set 1"],
  );
  assert.deepEqual(warnings, [
    {
      kind: "projects",
      detail: `Projects sync with ${missing} failed: GitHub finds no such project. Avoozl kept its stored values and retries after ${atMinute(60)}.`,
    },
  ]);
  assert.deepEqual(hub.shown(SHARED, pr11), { Epic: "mapping" });
  // PJ4.4: the URL it couldn't resolve causes no read for an hour.
  const later = (minute: number) => {
    hub.calls = [];
    keepItems(hub, [SHARED], wanted, records, atMinute(minute), true);
    return hub.calls.map((x) => `${x.kind} ${x.size}`);
  };
  assert.deepEqual(later(30), []);
  // A read for another change keeps the URL skipped.
  wanted[0].values = { Epic: "union" };
  assert.deepEqual(later(40), ["read 0", "set 1"]);
  assert.deepEqual(later(50), []);
  assert.deepEqual(later(60), []);
  assert.deepEqual(later(100), ["read 1"]);
});

test("a bug in Avoozl stops the pass instead of resting the board", () => {
  const hub = new Boards(),
    wanted: Wanted[] = [
      {
        url: pr11,
        values: { Epic: "mapping" },
        keep: () => {
          throw TypeError("bug");
        },
      },
    ];
  assert.throws(
    () => keepItems(hub, [SHARED], wanted, {}, atMinute(0), true),
    TypeError,
  );
});

test("a Projects error lets the landing go on, warns, and rests the board an hour", () => {
  const { c, hub } = fixture();
  hub.pass(c);
  hub.pulls.set(branch("design"), open());
  hub.pass(c);
  const before = c.ledger.read().state.tasks.design.projects;
  hub.fail = true;
  hub.pulls.set(branch("design"), landed());
  const failed = hub.pass(c);
  assert.equal(failed.report.rows[0].phase.kind, "done");
  assert.ok(c.ledger.read().state.tasks.design.finished);
  assert.deepEqual(failed.calls, ["read 4 0"]);
  const warning = {
    kind: "projects",
    detail: `Projects sync with ${SHARED} failed: GraphQL: Something went wrong. Avoozl kept its stored values and retries after ${atMinute(60)}.`,
  };
  assert.deepEqual(failed.report.warnings, [warning]);
  assert.deepEqual(c.ledger.read().state.tasks.design.projects, before);
  hub.fail = false;
  c.now = atMinute(59);
  const resting = hub.pass(c);
  assert.deepEqual(resting.calls, []);
  assert.deepEqual(resting.report.warnings, [
    {
      kind: "projects",
      detail: `Projects sync with ${SHARED} failed. Avoozl kept its stored values and retries after ${atMinute(60)}.`,
    },
  ]);
  // A read-only pass reports the same warning.
  assert.deepEqual(hub.pass(c, false).report.warnings, resting.report.warnings);
  c.now = atMinute(60);
  const retried = hub.pass(c);
  assert.deepEqual(retried.calls, ["read 4 0", "set 4 2"]);
  assert.deepEqual(retried.report.warnings, []);
  assert.deepEqual(c.ledger.read().state.boards, {
    [SHARED]: { checked: atMinute(60) },
  });
  assert.equal(hub.shown(SHARED, pr11)?.Status, "Done");
});

test("a read-only pass, a paused pass and a paused spec make no Projects call", () => {
  const { c, hub } = fixture();
  hub.pass(c);
  hub.pulls.set(branch("design"), open());
  assert.deepEqual(hub.pass(c, false).calls, []);
  const snap = c.ledger.read();
  c.ledger.save(snap, { ...snap.state, paused: true }, "base");
  assert.deepEqual(hub.pass(c).calls, []);
  const paused = c.ledger.read();
  c.ledger.save(paused, { ...paused.state, paused: false }, "base");
  hub.tickets[0].labels.push({ name: hub.labels.paused });
  // A paused spec's issue and PR stay off even a board new to them.
  const shared = c.policy;
  c.policy = policy({
    ...settings,
    tasks: {},
    projects: { board: SHARED, epics: { mapping: EPIC }, epicBoards: false },
  });
  assert.deepEqual(hub.pass(c).calls, []);
  c.policy = shared;
  assert.equal(hub.shown(SHARED, pr11), undefined);
  hub.tickets[0].labels = hub.tickets[0].labels.filter(
    (l) => l.name !== hub.labels.paused,
  );
  assert.deepEqual(hub.pass(c).calls, ["read 4 1", "add 4 1", "set 4 2"]);
});

test("a paused spec's landed task PR stays off a board new to it", () => {
  const { c, hub } = fixture();
  hub.pass(c);
  hub.pulls.set(branch("design"), landed());
  hub.pass(c);
  assert.equal(hub.shown(SHARED, pr11)?.Status, "Done");
  hub.tickets[0].labels.push({ name: hub.labels.paused });
  c.policy = policy({
    ...settings,
    tasks: {},
    projects: { board: SHARED, epics: { mapping: EPIC }, epicBoards: false },
  });
  assert.deepEqual(hub.pass(c).calls, []);
  assert.equal(hub.shown(EPIC, pr11), undefined);
});

test("a spec issue closed as completed shows Done in the pass that closes it", () => {
  const one = {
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
          "- [ ] `design` Define union mapping",
          "  - Review the mapping.",
        ].join("\n"),
      },
    },
    { c, hub } = fixture();
  c.plan = compile("mapping", [one]);
  hub.pass(c);
  hub.pulls.set(branch("design"), landed());
  const land = hub.pass(c);
  assert.equal(hub.tickets[0].state, "closed");
  assert.ok(land.report.actions.includes("Closed spec issue #1"));
  assert.deepEqual(hub.shown(SHARED, spec), {
    Status: "Done",
    progress: "1/1",
    Epic: "mapping",
  });
});

test("a board's new items and values go in requests of at most 20 mutations", () => {
  const hub = new Boards(),
    stored = new Map<string, Wanted["items"]>(),
    wanted: Wanted[] = Array.from({ length: 25 }, (_, i) => {
      const url = `https://github.com/${slug}/pull/${i + 1}`;
      return {
        url,
        values: { Status: "Done", Epic: "mapping" },
        get items() {
          return stored.get(url);
        },
        keep: (items) => stored.set(url, items),
      };
    });
  const warnings = keepItems(hub, [SHARED], wanted, {}, atMinute(0), true);
  assert.deepEqual(warnings, []);
  assert.deepEqual(
    hub.calls.map((x) => `${x.kind} ${x.size}`),
    ["read 25", "add 20", "add 5", "set 20", "set 20", "set 10"],
  );
  assert.equal(hub.shown(SHARED, wanted[24].url)?.Status, "Done");
  hub.calls = [];
  assert.deepEqual(keepItems(hub, [SHARED], wanted, {}, atMinute(0), true), []);
  assert.deepEqual(hub.calls, []);
});
