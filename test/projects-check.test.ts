import { test } from "node:test";
import assert from "node:assert/strict";
import {
  compare,
  parseArgs,
  report,
  type Stored,
} from "../scripts/projects-check.ts";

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
});
