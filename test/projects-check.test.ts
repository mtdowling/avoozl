import { test } from "node:test";
import assert from "node:assert/strict";
import {
  compare,
  compareRows,
  liveRows,
  liveStatus,
  parseArgs,
  report,
  reportRows,
  type Stored,
  type StoredTask,
} from "../scripts/projects-check.ts";
import { GitHub } from "../src/github.ts";
import type { ApiRequest } from "../src/github-api.ts";

// PJ8.4: the check compares each stored spec issue item with the board.
const shared = "https://github.com/users/alice/projects/3",
  epic = "https://github.com/users/alice/projects/7",
  stored: Stored[] = [
    {
      spec: "union",
      number: 12,
      boards: {
        [shared]: { item: "I1", values: { Status: "In progress" } },
        [epic]: { item: "I2", values: { Status: "In progress" } },
      },
    },
  ];

function run(live: Record<string, string | null>) {
  const lines: string[] = [];
  return {
    code: report(compare(stored, live), shared, (l) => lines.push(l)),
    lines,
  };
}

test("matching values on the shared and epic boards exit 0", () => {
  const { code, lines } = run({ I1: "In progress", I2: "In progress" });
  assert.equal(code, 0);
  assert.match(
    lines[0],
    /^ok {3}union #12 on .*projects\/3: pass In progress, board In progress$/,
  );
  assert.equal(lines.at(-1), "All 2 items match.");
});

test("a board value that differs exits 1", () => {
  const { code, lines } = run({ I1: "Done", I2: "In progress" });
  assert.equal(code, 1);
  assert.match(lines[0], /^DIFF union #12 .*pass In progress, board Done$/);
  assert.equal(lines.at(-1), "1 of 2 items differ.");
});

test("an item missing from the board exits 1", () => {
  assert.equal(run({ I1: "In progress" }).code, 1);
  assert.equal(run({ I1: null, I2: "In progress" }).code, 1);
});

/** GitHub's `nodes` answer, failing with NOT_FOUND for each ID in `gone`. */
class Board extends GitHub {
  asked: string[][] = [];
  queries: string[] = [];
  gone: Set<string>;
  node: (id: string) => object;
  constructor(
    gone: string[],
    node = (id: string): object => ({
      id,
      fieldValueByName: { name: "In progress" },
    }),
  ) {
    super();
    this.gone = new Set(gone);
    this.node = node;
  }
  override exchange(requests: ApiRequest[]) {
    return requests.map((r) => {
      const body = r.body as { query: string; variables: { ids: string[] } },
        ids = body.variables.ids;
      this.asked.push(ids);
      this.queries.push(body.query);
      const missing = ids.filter((id) => this.gone.has(id)),
        nodes = ids.map((id) => (this.gone.has(id) ? null : this.node(id)));
      return {
        status: 200,
        headers: new Map(),
        text: JSON.stringify({
          data: { nodes },
          ...(missing.length && {
            errors: missing.map((id) => ({
              type: "NOT_FOUND",
              path: ["nodes", ids.indexOf(id)],
              message: `Could not resolve to a node with the global id of '${id}'.`,
            })),
          }),
        }),
      };
    });
  }
}

test("an item gone from its board still prints every row", () => {
  const hub = new Board(["I2"]),
    lines: string[] = [];
  const code = report(
    compare(stored, liveStatus(hub, ["I1", "I2"])),
    shared,
    (l) => lines.push(l),
  );
  assert.equal(code, 1);
  assert.deepEqual(hub.asked, [["I1", "I2"], ["I1"]]);
  assert.match(
    lines[0],
    /^ok {3}union #12 on .*projects\/3: .*board In progress$/,
  );
  assert.match(lines[1], /^DIFF union #12 on .*projects\/7: .*board none$/);
  assert.equal(lines.at(-1), "1 of 2 items differ.");
  // Every item gone sends nothing more.
  assert.deepEqual(liveStatus(new Board(["I1", "I2"]), ["I1", "I2"]), {});
});

test("another GraphQL error still fails the check", () => {
  const hub = new Board([]);
  hub.exchange = () => [
    {
      status: 200,
      headers: new Map(),
      text: '{"errors":[{"message":"Something went wrong"}]}',
    },
  ];
  assert.throws(() => liveStatus(hub, ["I1"]), /Something went wrong/);
});

test("no stored Status on the shared board exits 1", () => {
  const lines: string[] = [];
  const rows = compare(
    [
      {
        spec: "union",
        boards: { [epic]: { item: "I2", values: { Status: "Todo" } } },
      },
    ],
    { I2: "Todo" },
  );
  assert.equal(
    report(rows, shared, (l) => lines.push(l)),
    1,
  );
  assert.match(
    lines.at(-1)!,
    /No pass has set a spec issue's Status on .*projects\/3/,
  );
  assert.equal(
    report([], shared, () => {}),
    1,
  );
});

test("a stored item without a Status differs", () => {
  const rows = compare(
    [
      {
        spec: "s",
        boards: { [shared]: { item: "I1", values: { Epic: "s" } } },
      },
    ],
    { I1: "Todo" },
  );
  assert.equal(rows[0].ok, false);
});

test("arguments", () => {
  assert.equal(parseArgs(["--repo", "alice/tracker"]).repo, "alice/tracker");
  assert.throws(() => parseArgs(["--owner", "x"]), /Usage/);
  assert.throws(() => parseArgs(["--repo"]), /Usage/);
  assert.equal(parseArgs(["--repo", "alice/tracker"]).rows, false);
  const rows = parseArgs(["--rows", "--repo", "alice/tracker", "--root", "."]);
  assert.equal(rows.rows, true);
  assert.equal(rows.repo, "alice/tracker");
  assert.equal(parseArgs(["--repo", "alice/tracker", "--rows"]).rows, true);
});

// PJ15.2: with `--rows`, the check compares each task's stored row with
// its live fields.
const row = (item: string, values: Record<string, string>) => ({
    item,
    draft: `D${item}`,
    title: "t",
    body: "b",
    values: { Epic: "union", ...values },
  }),
  tasks: StoredTask[] = [
    { epic: "union", board: epic, task: "u-ready", row: row("R1", { Status: "Todo", Task: "u-ready" }) },
    {
      epic: "union",
      board: epic,
      task: "u-wait",
      row: row("R2", { Status: "Todo", Task: "u-wait", "Waits on": "u-ready" }),
    },
    {
      epic: "union",
      board: epic,
      task: "u-done",
      row: row("R3", {
        Status: "Done",
        Task: "u-done",
        PR: "https://github.com/alice/tracker/pull/4",
      }),
    },
  ],
  fields: Record<string, Record<string, string | undefined>> = {
    R1: { Status: "Todo", Task: "u-ready" },
    R2: { Status: "Todo", Task: "u-wait", "Waits on": "u-ready" },
    R3: {
      Status: "Done",
      Task: "u-done",
      PR: "https://github.com/alice/tracker/pull/4",
    },
  };

/** A board that answers the row read with `fields`, each gone one NOT_FOUND. */
const rowBoard = (gone: string[] = [], f = fields) =>
  new Board(gone, (id) => {
    const v = f[id] ?? {},
      text = (t?: string) => (t === undefined ? null : { text: t });
    return {
      id,
      status: v.Status === undefined ? null : { name: v.Status },
      task: text(v.Task),
      waits: text(v["Waits on"]),
      pr: text(v.PR),
    };
  });

function runRows(hub: Board, t = tasks) {
  const lines: string[] = [],
    ids = t.flatMap((x) => (x.row ? [x.row.item] : []));
  return {
    code: reportRows(compareRows(t, liveRows(hub, ids)), (l) => lines.push(l)),
    lines,
  };
}

test("task rows that match print each field and exit 0", () => {
  const hub = rowBoard(),
    { code, lines } = runRows(hub);
  assert.equal(code, 0);
  assert.match(hub.queries[0], /fieldValueByName\(name: "Waits on"\)/);
  assert.equal(
    lines[1],
    `ok   union/u-wait on ${epic}: Status pass Todo, board Todo; Task pass u-wait, board u-wait; Waits on pass u-ready, board u-ready; PR pass none, board none`,
  );
  assert.match(lines[2], /PR pass https:\/\/\S+\/pull\/4, board https:\/\/\S+\/pull\/4$/);
  assert.equal(lines.at(-1), "All 3 task rows match.");
});

test("a task row field that differs exits 1", () => {
  for (const field of ["Status", "Task", "Waits on", "PR"]) {
    const { code, lines } = runRows(
      rowBoard([], { ...fields, R2: { ...fields.R2, [field]: "x" } }),
    );
    assert.equal(code, 1, field);
    assert.match(lines[1], new RegExp(`^DIFF union/u-wait .*${field} pass \\S+, board x`));
    assert.equal(lines.at(-1), "1 of 3 tasks differ or have no row.");
  }
  // A value the pass cleared but the board still holds differs too.
  assert.equal(
    runRows(rowBoard([], { ...fields, R1: { ...fields.R1, "Waits on": "u-x" } }))
      .code,
    1,
  );
});

test("a task with no stored row exits 1", () => {
  const { code, lines } = runRows(rowBoard(), [
    ...tasks,
    { epic: "union", board: epic, task: "u-new" },
  ]);
  assert.equal(code, 1);
  assert.equal(lines[3], `DIFF union/u-new on ${epic}: no row`);
  assert.equal(lines.at(-1), "1 of 4 tasks differ or have no row.");
});

test("a task row gone from its board is reported, not thrown", () => {
  const hub = rowBoard(["R2"]),
    { code, lines } = runRows(hub);
  assert.equal(code, 1);
  // The real `nodes` read: GitHub's NOT_FOUND names R2, so it asks again.
  assert.deepEqual(hub.asked, [["R1", "R2", "R3"], ["R1", "R3"]]);
  assert.equal(lines[1], `DIFF union/u-wait on ${epic}: row R2 is gone from the board`);
  assert.match(lines[0], /^ok {3}union\/u-ready/);
});

test("an archived task row is shown but not compared", () => {
  const archived = [
    { ...tasks[0], row: { ...tasks[0].row!, archived: true } },
  ];
  const { code, lines } = runRows(rowBoard(["R1"]), archived);
  assert.equal(code, 0);
  assert.equal(
    lines[0],
    `ok   union/u-ready on ${epic}: archived by a person, not written`,
  );
});

test("no stored task row anywhere exits 1", () => {
  const lines: string[] = [];
  assert.equal(
    reportRows(compareRows([{ epic: "union", board: epic, task: "u-ready" }], {}), (l) =>
      lines.push(l),
    ),
    1,
  );
  assert.equal(lines.at(-1), "No pass has stored a task row on an epic board yet.");
  assert.equal(reportRows([], () => {}), 1);
});
