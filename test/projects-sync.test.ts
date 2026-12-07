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

import { Boards, EPIC, SHARED, fields, fixture } from "./projects-fixtures.ts";
const spec = `https://github.com/${slug}/issues/1`,
  pr11 = `https://github.com/${slug}/pull/11`;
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

test("a task row's Status follows its row kind", () => {
  const cases: [string, string | undefined][] = [
    ["ready", "Todo"],
    ["prerequisites", "Todo"],
    ["approval", "Todo"],
    ["manual", "Todo"],
    ["claim", "In progress"],
    ["running", "In progress"],
    ["dispatch", "In progress"],
    ["dispatch-unknown", "In progress"],
    ["repair", "In progress"],
    ["stacked", "In progress"],
    ["checks", "In review"],
    ["base-update", "In review"],
    ["queued", "In review"],
    ["merge-queue", "In review"],
    ["landing", "In review"],
    ["review", "In review"],
    ["human-review", "In review"],
    ["human-merge", "In review"],
    ["conflict", "Blocked"],
    ["configuration", "Blocked"],
    ["held", "Blocked"],
    ["human-host", "Blocked"],
    ["repair-failed", "Blocked"],
    ["review-cap", "Blocked"],
    ["policy", "Blocked"],
    ["paused", "Blocked"],
    // PJ3.1: a kind the clause doesn't name gets no Status.
    ["queue-full", undefined],
    ["done", undefined],
  ];
  for (const [kind, status] of cases)
    assert.equal(taskStatus(kind, false, false), status, kind);
  assert.equal(taskStatus("checks", true, false), "Blocked");
  assert.equal(taskStatus("conflict", false, true), "Done");
  assert.equal(taskStatus("checks", false, false, true), "In progress");
  assert.equal(taskStatus("ready", false, false, true), "In progress");
  // A draft PR in a conflict row is Blocked.
  assert.equal(taskStatus("conflict", false, false, true), "Blocked");
});

test("a first claim adds the spec issue as Todo, then moves it to In progress", () => {
  const { c, hub } = fixture();
  // No task is claimed while the pass advances only the manual release.
  c.only = ["release"];
  assert.deepEqual(hub.pass(c).calls, [
    "read 4 1",
    "prs 4 0",
    "add 4 1",
    "set 4 3",
  ]);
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
  // PJ12.1, PJ9.3: a task PR goes on no board, and the shared board gets
  // no task row.
  hub.pulls.set(branch("design"), open({ draft: true }));
  assert.deepEqual(hub.pass(c).calls, []);
  assert.equal(hub.shown(SHARED, pr11), undefined);
  assert.ok([...hub.of(SHARED).items.values()].every((i) => !i.draft));
});

test("a landing advances the spec issue's Progress", () => {
  const { c, hub } = fixture();
  hub.pass(c);
  hub.pulls.set(branch("design"), landed());
  const land = hub.pass(c);
  assert.equal(land.report.rows[0].phase.kind, "done");
  assert.deepEqual(land.calls, ["read 4 0", "set 4 1"]);
  assert.deepEqual(hub.shown(SHARED, spec), {
    Status: "In Progress",
    progress: "1/4",
    Epic: "mapping",
  });
  assert.deepEqual(hub.pass(c).calls, []);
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
  hub.pulls.set(branch("design"), landed());
  assert.deepEqual(hub.pass(c).calls, [
    "read 4 0",
    "set 4 1",
    "read 12 0",
    // §D10: the spec's Progress and the task rows' changes, in one request.
    "clear+edit+set 12 8",
  ]);
  assert.deepEqual(hub.shown(SHARED, spec), hub.shown(EPIC, spec));
  assert.equal(hub.shown(EPIC, spec)?.progress, "1/4");
  assert.equal(hub.shown(EPIC, pr11), undefined);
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
  assert.deepEqual(first.calls, ["read 4 1", "prs 4 0", "add 4 1"]);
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
  // A landing, within the hour, reads the board and writes the spec's Epic.
  hub.pulls.set(branch("design"), landed());
  const fixed = hub.pass(c);
  assert.deepEqual(fixed.calls, ["read 4 0", "set 4 2"]);
  assert.deepEqual(fixed.report.warnings, []);
  assert.deepEqual(hub.shown(SHARED, spec), {
    Status: "In Progress",
    progress: "1/4",
    Epic: "mapping",
  });
});

test("PJ1.5: a private tracker writes no item to a public board, only to one that read private", () => {
  const { c, hub } = fixture({ mapping: EPIC });
  hub.secret = true;
  hub.publics.add(SHARED);
  c.only = ["release"];
  const first = hub.pass(c);
  // Only the private epics board gets the spec issue and the task rows.
  assert.ok(first.calls.every((x) => x.split(" ")[1] === "12"));
  assert.ok(first.calls.includes("add 12 1"));
  assert.ok(first.calls.includes("draft 12 4"));
  assert.equal(hub.shown(EPIC, spec)?.Status, "Todo");
  assert.equal(hub.shown(SHARED, spec), undefined);
  assert.match(
    first.report.waits.find((w) => w.task === "projects board")!.phase.next,
    /alice\/projects\/4 is public/,
  );
  // Once the shared board is private, it gets the item too.
  hub.publics.delete(SHARED);
  assert.deepEqual(hub.pass(c).calls, [
    "read 4 1",
    "prs 4 0",
    "add 4 1",
    "set 4 3",
  ]);
  assert.equal(hub.shown(SHARED, spec)?.Status, "Todo");
});

test("PJ1.5: a private tracker writes no item to a board whose visibility it couldn't read", () => {
  const { c, hub } = fixture({ mapping: EPIC });
  hub.secret = true;
  hub.unreadable.add(EPIC);
  c.only = ["release"];
  assert.deepEqual(hub.pass(c).calls, [
    "read 4 1",
    "prs 4 0",
    "add 4 1",
    "set 4 3",
  ]);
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
  const before = c.ledger.read().state.specIssues.mapping.projects;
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
  assert.deepEqual(c.ledger.read().state.specIssues.mapping.projects, before);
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
  assert.deepEqual(retried.calls, ["read 4 0", "set 4 1"]);
  assert.deepEqual(retried.report.warnings, []);
  assert.deepEqual(c.ledger.read().state.boards, {
    [SHARED]: { checked: atMinute(60), swept: atMinute(0) },
  });
  assert.equal(hub.shown(SHARED, spec)?.progress, "1/4");
});

test("a read-only pass, a paused pass and a paused spec make no Projects call", () => {
  const { c, hub } = fixture({ mapping: EPIC });
  hub.pass(c);
  hub.pulls.set(branch("design"), open());
  assert.deepEqual(hub.pass(c, false).calls, []);
  const snap = c.ledger.read();
  c.ledger.save(snap, { ...snap.state, paused: true }, "base");
  assert.deepEqual(hub.pass(c).calls, []);
  const paused = c.ledger.read();
  c.ledger.save(paused, { ...paused.state, paused: false }, "base");
  hub.tickets[0].labels.push({ name: hub.labels.paused });
  assert.deepEqual(hub.pass(c).calls, []);
  assert.equal(hub.row(EPIC, "design")?.values.get("PR"), undefined);
  hub.tickets[0].labels = hub.tickets[0].labels.filter(
    (l) => l.name !== hub.labels.paused,
  );
  // Unpaused, the row gets its PR.
  assert.deepEqual(hub.pass(c).calls, ["read 12 0", "edit+set 12 3"]);
  assert.equal(hub.row(EPIC, "design")?.values.get("PR"), pr11);
});

test("a paused spec's items and rows stay off a board new to it", () => {
  const { c, hub } = fixture();
  hub.pass(c);
  hub.pulls.set(branch("design"), landed());
  hub.pass(c);
  hub.tickets[0].labels.push({ name: hub.labels.paused });
  c.policy = policy({
    ...settings,
    tasks: {},
    projects: { board: SHARED, epics: { mapping: EPIC }, epicBoards: false },
  });
  assert.deepEqual(hub.pass(c).calls, []);
  assert.equal(hub.of(EPIC).items.size, 0);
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
