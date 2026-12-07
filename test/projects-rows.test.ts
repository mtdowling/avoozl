import test from "node:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { GitHub } from "../src/github.ts";
import { PollCache } from "../src/poll-cache.ts";
import assert from "node:assert/strict";
import type { Context } from "../src/pass.ts";
import { policy } from "../src/policy.ts";
import {
  keepItems,
  rowBody,
  rowTitle,
  type TaskRow,
} from "../src/projects-sync.ts";
import {
  atMinute,
  branch,
  revise,
  settings,
  setup,
  slug,
} from "./epic-fixtures.ts";
import { claimed, body, leaf, spec as setSpec } from "./set-fixtures.ts";
import { linked, StackForge, url } from "./stack-fixtures.ts";
import {
  Boards,
  EPIC,
  SHARED,
  fields,
  fixture,
  landed,
  open,
  pr11,
  spec,
} from "./projects-fixtures.ts";

const projects = { board: SHARED, epics: { mapping: EPIC }, epicBoards: false },
  synced = () => policy({ ...settings, tasks: {}, projects });
/** The fixture epic, whose own board is EPIC. */
const epic = () => fixture({ mapping: EPIC });
/** The calls on one board, by its number. */
const on = (calls: string[], board: string) =>
  calls.filter((x) => x.split(" ")[1] === board);
const rowOf = (c: Context, task: string) =>
  c.ledger.read().state.tasks[task]?.rows?.[EPIC];
/** Forgets every stored task row, as a lost state would. */
function forget(c: Context) {
  const snap = c.ledger.read();
  for (const t of Object.values(snap.state.tasks)) delete t.rows;
  c.ledger.save(snap, snap.state, "base");
}
const mutations = (hub: Boards) =>
  hub.calls.filter((x) => !["read", "prs", "list"].includes(x.kind));

test("PJ9.1, PJ9.2: a row's title drops refs and tags, and neither title nor body mentions anyone", () => {
  assert.equal(
    rowTitle("Ping @alice about the `x` map [PJ1.1, PJ1.2] (§D2) (**MANUAL**)"),
    "Ping @\u200balice about the `x` map",
  );
  assert.equal(rowTitle("Build it (**PARALLEL**)"), "Build it");
  const text = rowBody("design", spec, pr11);
  assert.equal(text, `Task \`design\` of ${spec}.\n\nPR: ${pr11}`);
  assert.doesNotMatch(rowBody("@team", spec), /@\w/);
});

test("§D10, PJ11.2: a new epic of 20 tasks gets 20 drafts in one request and its values in five, each mutation request a second after the last", () => {
  const lines: string[] = [];
  for (let g = 1; g <= 5; g++) {
    lines.push(`- [ ] \`g${g}\` Group ${g} (**PARALLEL**)`);
    for (let k = 1; k <= 4; k++) {
      const n = (g - 1) * 4 + k;
      lines.push(`  - [ ] \`t${n}\` Task ${n}`, `    - t${n} works.`);
    }
  }
  const hub = new Boards(),
    { c } = setup(setSpec(lines), hub);
  c.policy = synced();
  const waits = c.plan.tasks.filter((t) => t.requires.length).length,
    // Status, Epic, Task and Group on each row, Waits on on the rows that
    // wait, and the spec issue's three.
    values = 20 * 4 + waits + 3;
  assert.equal(waits, 16);
  const first = hub.pass(c);
  assert.deepEqual(on(first.calls, "12"), [
    "read 12 1",
    "prs 12 0",
    "add 12 1",
    "draft 12 20",
    "set 12 20",
    "set 12 20",
    "set 12 20",
    "set 12 20",
    `set 12 ${values - 80}`,
  ]);
  const sent = mutations(hub);
  for (let i = 1; i < sent.length; i++)
    assert.ok(sent[i].at - sent[i - 1].at >= 1000, `request ${i}`);
  const t5 = hub.row(EPIC, "t5")!;
  assert.deepEqual(t5.draft, {
    id: t5.draft!.id,
    title: "Task 5",
    body: `Task \`t5\` of ${spec}.`,
  });
  assert.deepEqual(Object.fromEntries(t5.values), {
    Status: "Todo",
    Epic: "mapping",
    Task: "t5",
    Group: "g2",
    "Waits on": "t1, t2, t3, t4",
  });
  assert.equal(hub.row(EPIC, "t1")!.values.get("Status"), "In Progress");
  assert.equal(rowOf(c, "t5")?.item, t5.id);
  assert.equal(rowOf(c, "t5")?.draft, t5.draft!.id);
  // The shared board holds only the spec issue.
  assert.equal(hub.of(SHARED).items.size, 1);
  assert.ok([...hub.of(SHARED).items.values()].every((i) => !i.draft));
  // PJ4.4: the same rows make no Projects call.
  assert.deepEqual(hub.pass(c).calls, []);
});

test("PJ9.3: with epicBoards false and no epic board, no pass adds a draft", () => {
  const { c, hub } = fixture();
  hub.pass(c);
  hub.pulls.set(branch("design"), open());
  hub.pass(c);
  for (const b of hub.boards.values())
    assert.ok(
      [...b.items.values()].every((i) => !i.draft),
      b.url,
    );
});

test("a claim writes the row's Status, a PR its PR and body in one request, and no PR item", () => {
  const { c, hub } = epic();
  c.only = ["release"];
  hub.pass(c);
  assert.equal(hub.row(EPIC, "design")!.values.get("Status"), "Todo");
  delete c.only;
  // The row's Status and the spec issue's.
  assert.deepEqual(on(hub.pass(c).calls, "12"), ["read 12 0", "set 12 2"]);
  assert.equal(hub.row(EPIC, "design")!.values.get("Status"), "In Progress");
  hub.pulls.set(branch("design"), open({ draft: true }));
  assert.deepEqual(on(hub.pass(c).calls, "12"), ["read 12 0", "edit+set 12 2"]);
  const row = hub.row(EPIC, "design")!;
  assert.equal(row.values.get("PR"), pr11);
  assert.equal(row.draft!.body, `Task \`design\` of ${spec}.\n\nPR: ${pr11}`);
  // PJ12.1: no board gets the PR.
  assert.equal(hub.shown(EPIC, pr11), undefined);
  assert.equal(hub.shown(SHARED, pr11), undefined);
  // Its checks run: one write.
  hub.pulls.set(branch("design"), open());
  assert.deepEqual(on(hub.pass(c).calls, "12"), ["read 12 0", "set 12 1"]);
  assert.equal(row.values.get("Status"), "In review");
});

test("PJ10.4: a landing drops its ID from Waits on, and the last one clears it", () => {
  const { c, hub } = epic();
  hub.pass(c);
  const release = () => hub.row(EPIC, "release")!.values.get("Waits on");
  assert.equal(release(), "generate, fixtures");
  assert.equal(hub.row(EPIC, "generate")!.values.get("Waits on"), "design");
  hub.pulls.set(branch("design"), landed());
  hub.pass(c);
  assert.equal(hub.row(EPIC, "generate")!.values.has("Waits on"), false);
  assert.equal(hub.row(EPIC, "design")!.values.get("Status"), "Done");
  hub.pulls.set(
    branch("generate"),
    landed("generate", { number: 12, url: url(12), commit: "g" }),
  );
  hub.pass(c);
  assert.equal(release(), "fixtures");
  hub.pulls.set(
    branch("fixtures"),
    landed("fixtures", { number: 13, url: url(13), commit: "f" }),
  );
  const last = hub.pass(c);
  assert.equal(release(), undefined);
  assert.ok(last.calls.some((x) => x.startsWith("clear")));
});

test("MT9.1: each row of a set shows the set's PR, and a dropped member's PR is cleared", () => {
  const three = ["p-read", "p-report", "p-name"],
    hub = new Boards(),
    { c, pr } = claimed(
      three.flatMap((id) => leaf(id)),
      synced(),
      hub,
    );
  pr.body = body(three);
  hub.pass(c);
  for (const id of three)
    assert.equal(hub.row(EPIC, id)!.values.get("PR"), pr.url, id);
  pr.body = body(["p-read", "p-report"]);
  const drop = hub.pass({ ...c, now: atMinute(2) });
  assert.ok(drop.calls.some((x) => x.includes("clear")));
  assert.equal(hub.row(EPIC, "p-name")!.values.has("PR"), false);
  assert.equal(hub.row(EPIC, "p-report")!.values.get("PR"), pr.url);
});

/** A stack forge whose GraphQL Projects calls go to a Boards fake. */
class StackBoards extends StackForge {
  projects = new Boards();
  override api<T>(endpoint: string, method = "GET", input?: unknown): T {
    const query = (input as { query?: string } | undefined)?.query ?? "";
    return endpoint === `repos/${slug}` ||
      (endpoint === "graphql" && /projectV2|ProjectV2|EpicBoard/.test(query))
      ? this.projects.api<T>(endpoint, method, input)
      : super.api<T>(endpoint, method, input);
  }
  override openIssue(...args: Parameters<StackForge["openIssue"]>) {
    const t = super.openIssue(...args);
    t.html_url = `https://github.com/${slug}/issues/${t.number}`;
    return t;
  }
}

test("SK3: a stacked task's row is In progress, waits on the task below and shows its own PR", () => {
  const hub = new StackBoards(),
    { c } = linked({}, {}, hub);
  c.policy = { ...c.policy, projects };
  hub.projects.pass({ ...c, hub });
  const row = hub.projects.row(EPIC, "generate")!;
  assert.deepEqual(
    [
      row.values.get("Status"),
      row.values.get("Waits on"),
      row.values.get("PR"),
    ],
    ["In Progress", "design", url(12)],
  );
});

test("PJ3.1: a row kind PJ3.1 doesn't name writes no Status", () => {
  const hub = new Boards(),
    stored: TaskRow = {
      item: "I1",
      draft: "D1",
      title: "Design",
      body: "b",
      values: { Status: "Todo", Task: "design" },
    },
    records = { [EPIC]: { swept: atMinute(0) } };
  keepItems(hub, [EPIC], [], records, atMinute(0), true, {
    board: EPIC,
    epic: "mapping",
    wanted: [
      {
        task: "design",
        title: "Design",
        body: "b",
        values: { Task: "design" },
        row: stored,
        keep: () => assert.fail("no write"),
      },
    ],
    pulls: [],
    named: new Set(),
  });
  assert.deepEqual(hub.calls, []);
});

test("PJ11.3: a revision adds a row for a new task and renames a changed title", () => {
  const { c, hub } = epic();
  c.only = ["release"];
  hub.pass(c);
  const added = revise(c, (t) =>
    t.replace(
      "- [ ] `release`",
      "- [ ] `docs` Write docs\n  - Docs exist.\n- [ ] `release`",
    ),
  );
  assert.ok(on(hub.pass(added).calls, "12").includes("draft 12 1"));
  assert.equal(hub.row(EPIC, "docs")!.draft!.title, "Write docs");
  const renamed = revise(c, (t) =>
    t.replace("Write fixtures", "Write the fixtures"),
  );
  const calls = on(hub.pass(renamed).calls, "12");
  assert.ok(!calls.some((x) => x.startsWith("draft")), calls.join());
  assert.equal(
    hub.calls.filter((x) => x.kind.includes("edit")).length,
    1,
    calls.join(),
  );
  assert.equal(hub.row(EPIC, "fixtures")!.draft!.title, "Write the fixtures");
});

test("PJ11.3, PJ11.8: a removed task's row is archived before its state goes", () => {
  const { c, hub } = epic();
  c.only = ["design"];
  hub.pass(c);
  const item = hub.row(EPIC, "release")!;
  const removed = revise(c, (t) =>
    t.replace(/- \[ \] `release`[^\n]*\n[^\n]*/, ""),
  );
  hub.pass(removed);
  assert.equal(item.archived, true);
  // The row is dropped, and the task's state waits one pass to go.
  const kept = c.ledger.read().state.tasks.release;
  assert.ok(kept && !kept.rows);
  hub.pass(removed);
  assert.equal(c.ledger.read().state.tasks.release, undefined);
  assert.equal(
    mutations(hub).filter((x) => x.kind.includes("archive")).length,
    0,
  );
});

test("PJ11.3: a removed task with work keeps its state, and its row is archived and dropped", () => {
  const { c, hub } = epic();
  hub.pass(c);
  hub.pulls.set(branch("design"), open());
  hub.pass(c);
  const item = hub.row(EPIC, "design")!;
  const removed = revise(c, (t) =>
    t.replace(/- \[ \] `design`[^\n]*\n[^\n]*\n/, ""),
  );
  const r = hub.pass(removed);
  assert.ok(
    r.report.actions.some((a) =>
      a.includes("design, which a revision removed"),
    ),
  );
  assert.equal(item.archived, true);
  const rec = c.ledger.read().state.tasks.design;
  assert.ok(rec?.attempt && !rec.rows);
});

test("PJ11.4: a lost state adopts its drafts, archived ones included, and adds none", () => {
  const { c, hub } = epic();
  c.only = ["release"];
  hub.pass(c);
  const before = new Map(
    ["design", "generate", "fixtures", "release"].map((id) => [
      id,
      hub.row(EPIC, id)!.id,
    ]),
  );
  hub.row(EPIC, "fixtures")!.archived = true;
  forget(c);
  const again = hub.pass(c);
  assert.ok(
    !again.calls.some((x) => x.startsWith("draft")),
    again.calls.join(),
  );
  assert.equal(hub.of(EPIC).items.size, 5);
  for (const [id, item] of before) assert.equal(rowOf(c, id)?.item, item, id);
  assert.equal(rowOf(c, "fixtures")?.archived, true);
  // The archived row gets no write and stays archived.
  assert.ok(hub.calls.every((x) => !x.items.includes(before.get("fixtures")!)));
  assert.equal(hub.row(EPIC, "fixtures")!.archived, true);
});

test("PJ11.4: another epic's row with the same Task is not adopted", () => {
  const { c, hub } = epic(),
    other = hub.draft(EPIC, "Their design", { Task: "design", Epic: "union" });
  c.only = ["release"];
  const first = hub.pass(c);
  assert.ok(first.calls.includes("draft 12 4"));
  assert.notEqual(rowOf(c, "design")?.item, other.id);
  assert.equal(other.values.get("Epic"), "union");
  assert.ok(hub.calls.every((x) => !x.items.includes(other.id)));
});

test("PJ11.4: a row another task's stored row names is not adopted", () => {
  const { c, hub } = epic();
  c.only = ["release"];
  hub.pass(c);
  // A person deletes design's row and types design into generate's Task.
  hub.of(EPIC).items.delete(hub.row(EPIC, "design")!.id);
  const theirs = hub.row(EPIC, "generate")!;
  theirs.values.set("Task", "design");
  const snap = c.ledger.read();
  delete snap.state.tasks.design.rows;
  c.ledger.save(snap, snap.state, "base");
  const again = hub.pass(c);
  assert.ok(again.calls.includes("draft 12 1"), again.calls.join());
  assert.notEqual(rowOf(c, "design")?.item, theirs.id);
});

test("PJ9.3: an epic whose board is the shared board gets no task rows", () => {
  const { c, hub } = fixture({ mapping: SHARED });
  hub.pass(c);
  assert.ok([...hub.of(SHARED).items.values()].every((i) => !i.draft));
});

test("PJ11.9: a draft add request in which one add fails stores the others, and the next pass adds only that one", () => {
  const { c, hub } = epic();
  c.only = ["release"];
  hub.refuse = (name, m) =>
    name === "addProjectV2DraftIssue" && m.title === "Write fixtures"
      ? { message: "Something went wrong." }
      : undefined;
  const first = hub.pass(c);
  assert.ok(first.calls.includes("draft 12 4"));
  for (const id of ["design", "generate", "release"])
    assert.ok(rowOf(c, id), id);
  assert.equal(rowOf(c, "fixtures"), undefined);
  assert.match(first.report.warnings![0].detail, /Something went wrong/);
  delete hub.refuse;
  c.now = atMinute(60);
  const next = hub.pass(c);
  assert.deepEqual(
    next.calls.filter((x) => x.startsWith("draft")),
    ["draft 12 1"],
  );
  assert.equal(
    [...hub.of(EPIC).items.values()].filter((i) => i.draft).length,
    4,
  );
  assert.ok(rowOf(c, "fixtures"));
});

test("PJ11.5: a deleted row's stored row is dropped, and the pass after the board's rest adds it again", () => {
  const { c, hub } = epic();
  c.only = ["release"];
  hub.pass(c);
  hub.of(EPIC).items.delete(hub.row(EPIC, "design")!.id);
  delete c.only;
  const claim = hub.pass(c);
  assert.equal(rowOf(c, "design"), undefined);
  // The spec issue's write in the same request still landed.
  assert.equal(hub.shown(EPIC, spec)?.Status, "In Progress");
  assert.ok(claim.report.warnings!.some((w) => w.detail.includes(EPIC)));
  c.now = atMinute(30);
  assert.deepEqual(on(hub.pass(c).calls, "12"), []);
  c.now = atMinute(60);
  const back = hub.pass(c);
  assert.ok(back.calls.includes("draft 12 1"), back.calls.join());
  assert.equal(hub.row(EPIC, "design")!.values.get("Status"), "In Progress");
});

test("PJ11.6: a row a person archived gets no write, stays archived, and gets no new row", () => {
  const { c, hub } = epic();
  c.only = ["release"];
  hub.pass(c);
  const item = hub.row(EPIC, "design")!;
  item.archived = true;
  delete c.only;
  const claim = hub.pass(c);
  // GitHub's refusal is no failed board.
  assert.deepEqual(claim.report.warnings, []);
  assert.equal(rowOf(c, "design")?.archived, true);
  hub.pulls.set(branch("design"), open());
  hub.pass(c);
  assert.equal(item.archived, true);
  assert.equal(item.values.get("Status"), "Todo");
  assert.ok(!hub.calls.some((x) => x.items.includes(item.id)));
  assert.equal(
    [...hub.of(EPIC).items.values()].filter(
      (i) => i.values.get("Task") === "design",
    ).length,
    1,
  );
});

test("PJ11.10: a converted row gets its fields and no draft update", () => {
  const { c, hub } = epic();
  c.only = ["release"];
  hub.pass(c);
  delete c.only;
  hub.pass(c);
  const item = hub.row(EPIC, "design")!;
  delete item.draft;
  item.type = "ISSUE";
  hub.pulls.set(branch("design"), open());
  const r = hub.pass(c);
  assert.deepEqual(r.report.warnings, []);
  assert.equal(item.values.get("PR"), pr11);
  assert.equal(rowOf(c, "design")?.draft, undefined);
  // A title change later sends no draft update.
  const renamed = revise(c, (t) =>
    t.replace("Define union mapping", "Define the union mapping"),
  );
  hub.pass(renamed);
  assert.ok(!hub.calls.some((x) => x.kind.includes("edit")));
  assert.equal(item.values.get("Status"), "In review");
});

test("PJ12.2: each stored task PR item is archived once and never written again", () => {
  const { c, hub } = epic();
  hub.pass(c);
  const items: Record<string, { item: string; values: object }> = {};
  for (const url of [SHARED, EPIC]) {
    const b = hub.of(url),
      id = `I:${b.id}:N:${pr11}`;
    b.items.set(id, {
      id,
      content: pr11,
      type: "PULL_REQUEST",
      archived: false,
      values: new Map([["Status", "In review"]]),
    });
    items[url] = { item: id, values: { Status: "In review" } };
  }
  const snap = c.ledger.read();
  snap.state.tasks.design.projects = {
    pull: pr11,
    boards: items as never,
  };
  c.ledger.save(snap, snap.state, "base");
  const r = hub.pass(c);
  assert.ok(r.calls.includes("archive 4 1"), r.calls.join());
  assert.ok(r.calls.includes("archive 12 1"), r.calls.join());
  for (const url of [SHARED, EPIC])
    assert.equal(hub.of(url).items.get(items[url].item)!.archived, true);
  assert.equal(c.ledger.read().state.tasks.design.projects, undefined);
  hub.pulls.set(branch("design"), landed());
  hub.pass(c);
  hub.pass(c);
  const archived = Object.values(items).map((i) => i.item);
  assert.ok(hub.calls.every((x) => !x.items.some((i) => archived.includes(i))));
});

test("PJ12.3: the shared board's PR items that a task names are archived from one is:pr read", () => {
  const { c, hub } = fixture(),
    pr12 = url(12),
    other = url(99);
  hub.pass(c);
  const b = hub.of(SHARED),
    put = (u: string) => {
      const id = `I:${b.id}:N:${u}`;
      b.items.set(id, {
        id,
        content: u,
        type: "PULL_REQUEST",
        archived: false,
        values: new Map(),
      });
      return b.items.get(id)!;
    },
    old = put(pr11),
    current = put(pr12),
    theirs = put(other);
  // A state a pass saved before this change: its board unswept, and a PR
  // that replaced #11.
  const snap = c.ledger.read();
  delete snap.state.boards![SHARED].swept;
  snap.state.tasks.design.projects = {
    pull: pr12,
    boards: {},
    replaced: [pr11],
  };
  c.ledger.save(snap, snap.state, "base");
  const r = hub.pass(c);
  assert.deepEqual(r.calls, ["read 4 0", "prs 4 0", "archive 4 2"]);
  assert.equal(old.archived, true);
  assert.equal(current.archived, true);
  assert.equal(theirs.archived, false);
  assert.ok(c.ledger.read().state.boards![SHARED].swept);
  assert.deepEqual(hub.pass(c).calls, []);
});

test("PJ10.7: a board without Task gets no row and a warning; one without Group gets rows and a warning", () => {
  const { c, hub } = epic();
  hub.board(
    EPIC,
    fields().filter((f) => f.name !== "Task"),
  );
  c.only = ["release"];
  const none = hub.pass(c);
  assert.ok(!none.calls.some((x) => x.startsWith("draft")));
  assert.ok(
    none.report.warnings!.some(
      (w) =>
        w.detail ===
        `${EPIC} lacks Task, so Avoozl adds no task row to it. Run avoozl projects setup to add it.`,
    ),
  );
  assert.deepEqual(hub.pass(c).calls, []);
  const { c: c2, hub: hub2 } = epic();
  hub2.board(
    EPIC,
    fields().filter((f) => f.name !== "Group"),
  );
  c2.only = ["release"];
  const some = hub2.pass(c2);
  assert.ok(some.calls.includes("draft 12 4"));
  assert.equal(hub2.row(EPIC, "generate")!.values.has("Group"), false);
  assert.ok(
    some.report.warnings!.some((w) =>
      w.detail.startsWith(`${EPIC} lacks Group, so Avoozl skips`),
    ),
  );
});

test("IS11.2: a landed task's short form keeps its row", () => {
  const { c, hub } = epic();
  hub.pass(c);
  hub.pulls.set(branch("design"), landed());
  hub.pass(c);
  const rec = c.ledger.read().state.tasks.design;
  assert.ok(rec.finished);
  assert.equal(rec.rows?.[EPIC]?.values.Status, "Done");
  assert.deepEqual(hub.pass(c).calls, []);
});

test("PJ9.4, PJ1.5: a private tracker adds no draft to a public epic board", () => {
  const { c, hub } = epic();
  hub.secret = true;
  hub.publics.add(EPIC);
  const r = hub.pass(c);
  assert.ok(!r.calls.some((x) => x.startsWith("draft")));
  assert.equal(
    r.report.waits.filter((w) => w.task === "projects board").length,
    1,
  );
});

test("PJ11.9: a GraphQL answer with errors keeps its data and each error's path", (t) => {
  const root = mkdtempSync(join(tmpdir(), "avoozl-rows-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const hub = new GitHub(new PollCache(root)),
    answer = {
      data: { m0: null, m1: { projectV2Item: { id: "I2" } } },
      errors: [{ type: "NOT_FOUND", path: ["m0"], message: "Gone." }],
    };
  hub.exchange = (requests) =>
    requests.map(() => ({
      status: 200,
      headers: new Map(),
      text: JSON.stringify(answer),
    }));
  const e = (() => {
    try {
      hub.api("graphql", "POST", { query: "mutation { x }" });
    } catch (e) {
      return e as Error & typeof answer;
    }
  })()!;
  assert.equal(e.message, "GraphQL: Gone.");
  // A plain Error, so callers that turn one into an HTTP error still do.
  assert.equal(e.constructor, Error);
  assert.deepEqual(e.data, answer.data);
  assert.deepEqual(e.errors, answer.errors);
});

// PJ11.4, PJ10: every way a row can hold a value its task no longer has.
// An adopted row starts with the values its board shows; a stored row
// with the values a pass last wrote. Either way a pass sets or clears each
// one that differs.

/** The fixture with its rows on EPIC and the stored rows forgotten. */
function lost() {
  const { c, hub } = epic();
  c.only = ["release"];
  hub.pass(c);
  forget(c);
  return { c, hub };
}

test("PJ10.4, PJ11.4: an adopted row's Waits on is cleared once its prerequisite lands", () => {
  const { c, hub } = epic();
  hub.pass(c);
  assert.equal(hub.row(EPIC, "generate")!.values.get("Waits on"), "design");
  forget(c);
  hub.pulls.set(branch("design"), landed());
  hub.pass(c);
  assert.equal(hub.row(EPIC, "generate")!.values.has("Waits on"), false);
  assert.equal(rowOf(c, "generate")?.values["Waits on"], undefined);
});

test("PJ10.5, PJ11.4: an adopted row's PR is cleared when its task has none", () => {
  const { c, hub } = lost();
  hub.row(EPIC, "design")!.values.set("PR", url(9));
  const r = hub.pass(c);
  assert.ok(
    on(r.calls, "12").some((x) => x.includes("clear")),
    r.calls.join(),
  );
  assert.equal(hub.row(EPIC, "design")!.values.has("PR"), false);
});

test("PJ10.3, PJ11.4: an adopted row's Group is cleared when no group lists its task", () => {
  const { c, hub } = lost();
  hub.row(EPIC, "design")!.values.set("Group", "old");
  hub.pass(c);
  assert.equal(hub.row(EPIC, "design")!.values.has("Group"), false);
});

test("PJ3.1, PJ11.4: an adopted row's Status is set again, and a title a person changed is put back", () => {
  const { c, hub } = lost(),
    row = hub.row(EPIC, "release")!;
  row.values.set("Status", "Done");
  row.draft!.title = "Someone's title";
  const r = hub.pass(c);
  assert.deepEqual(on(r.calls, "12"), ["read 12 0", "edit+set 12 2"]);
  assert.equal(row.values.get("Status"), "Todo");
  assert.equal(row.draft!.title, "Authorize release");
});

test("PJ11.4: adopting rows that show the right values writes nothing", () => {
  const { c, hub } = epic();
  hub.pass(c);
  forget(c);
  // Status options match ignoring case, so design's "In Progress" reads as
  // the "In progress" a pass writes.
  assert.equal(hub.row(EPIC, "design")!.values.get("Status"), "In Progress");
  assert.deepEqual(on(hub.pass(c).calls, "12"), ["read 12 0"]);
  assert.deepEqual(hub.pass(c).calls, []);
});

test("PJ11.4, PJ11.10: an adopted converted row gets its fields and no draft update", () => {
  const { c, hub } = lost(),
    item = hub.row(EPIC, "design")!;
  delete item.draft;
  item.type = "ISSUE";
  delete c.only;
  hub.pass(c);
  hub.pulls.set(branch("design"), open());
  hub.pass(c);
  assert.equal(rowOf(c, "design")?.draft, undefined);
  assert.equal(item.values.get("PR"), pr11);
  assert.ok(!hub.calls.some((x) => x.kind.includes("edit")));
});

test("PJ10.3: a stored row's Group is cleared when a revision takes its task out of the group", () => {
  const { c, hub } = epic();
  c.only = ["release"];
  hub.pass(c);
  assert.equal(hub.row(EPIC, "generate")!.values.get("Group"), "build");
  const flat = revise(c, (t) =>
    t
      .replace("- [ ] `build` Build the mapping (**PARALLEL**)\n", "")
      .replace("  - [ ] `generate`", "- [ ] `generate`")
      .replace("    - The generator", "  - The generator")
      .replace("  - [ ] `fixtures`", "- [ ] `fixtures`")
      .replace("    - Fixtures compile", "  - Fixtures compile"),
  );
  assert.equal(
    flat.plan.tasks.find((t) => t.id === "generate")?.group,
    undefined,
  );
  hub.pass(flat);
  for (const id of ["generate", "fixtures"])
    assert.equal(hub.row(EPIC, id)!.values.has("Group"), false, id);
});

test("PJ10.7: a value a board lacked is written once a person adds the field", () => {
  const { c, hub } = epic();
  hub.board(
    EPIC,
    fields().filter((f) => f.name !== "Group"),
  );
  c.only = ["release"];
  hub.pass(c);
  hub.of(EPIC).fields = fields();
  c.now = atMinute(59);
  assert.deepEqual(hub.pass(c).calls, []);
  c.now = atMinute(60);
  hub.pass(c);
  assert.equal(hub.row(EPIC, "generate")!.values.get("Group"), "build");
});

test("PJ4.4, PJ11.6: an archived row whose task changes causes no board read", () => {
  const { c, hub } = epic();
  c.only = ["release"];
  hub.pass(c);
  hub.row(EPIC, "design")!.archived = true;
  delete c.only;
  hub.pass(c);
  assert.equal(rowOf(c, "design")?.archived, true);
  // Only design's row changes, and it is archived.
  hub.pulls.set(branch("design"), open());
  assert.deepEqual(on(hub.pass(c).calls, "12"), []);
});

test("PJ12.3: a PR item a person already archived gets no archive", () => {
  const { c, hub } = fixture();
  hub.pass(c);
  const b = hub.of(SHARED),
    id = `I:${b.id}:N:${pr11}`;
  b.items.set(id, {
    id,
    content: pr11,
    type: "PULL_REQUEST",
    archived: true,
    values: new Map(),
  });
  const snap = c.ledger.read();
  delete snap.state.boards![SHARED].swept;
  snap.state.tasks.design.projects = { pull: pr11, boards: {} };
  c.ledger.save(snap, snap.state, "base");
  // The is:pr read lists the archived item, as a filter may.
  hub.listArchived = true;
  assert.deepEqual(hub.pass(c).calls, ["read 4 0", "prs 4 0"]);
});
