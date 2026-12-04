import assert from "node:assert/strict";
import test from "node:test";
import type { SpecFolder } from "../src/spec/folders.ts";
import { linkedReader } from "../src/spec/order.ts";
import { parseSpec } from "../src/spec/parse.ts";

const uncovered = (folder: SpecFolder, all: SpecFolder[] = [folder]) =>
  parseSpec({ ...folder, linked: linkedReader(all) }).uncovered.map(
    (c) => `${c.file}:${c.line} ${c.kind} ${c.ref}`,
  );

const flat = (name: string, ...rows: string[]): SpecFolder => ({
  name,
  exists: true,
  flat: true,
  files: { [`${name}.md`]: rows.join("\n") + "\n" },
});

const requirements = [
  "## Requirements",
  "### Requirement UM1: Decode",
  "1. Keep the name.",
  "2. Keep the value.",
  "3. Keep the order.",
  "### Requirement UM2: Encode",
  "### Requirement UM3: Log",
  "1. Log the name.",
  "| F1 | A fact |",
  "| F2 | Another fact |",
];

test("a criterion is covered by its ID, its requirement or a containing range", () => {
  const spec = (...refs: string[]) =>
    uncovered(
      flat(
        "um",
        ...requirements,
        "## Tasks",
        ...refs.map((r, i) => `- [ ] \`t${i}\` Work [${r}]\n  - It works.`),
      ),
    );
  assert.deepEqual(spec("UM1.2"), [
    "um.md:3 requirement UM1.1",
    "um.md:5 requirement UM1.3",
    "um.md:6 requirement UM2",
    "um.md:8 requirement UM3.1",
    "um.md:9 requirement F1",
    "um.md:10 requirement F2",
  ]);
  assert.deepEqual(spec("UM1", "UM2"), [
    "um.md:8 requirement UM3.1",
    "um.md:9 requirement F1",
    "um.md:10 requirement F2",
  ]);
  // A range covers the criteria between its ends, and a requirement range
  // passes over the fact rows inside it.
  assert.deepEqual(spec("UM1.1–UM1.3"), [
    "um.md:6 requirement UM2",
    "um.md:8 requirement UM3.1",
    "um.md:9 requirement F1",
    "um.md:10 requirement F2",
  ]);
  assert.deepEqual(spec("UM1 to UM3", "F2"), ["um.md:9 requirement F1"]);
});

test("a design section is covered directly or by a parent, and a fact only by name", () => {
  const spec = (...refs: string[]) =>
    uncovered(
      flat(
        "dz",
        "## Design",
        "### D1 Types",
        "#### D1.1 Names",
        "#### D1.2 Values",
        "### D2 Errors",
        "| F3 | A design fact |",
        "## Tasks",
        ...refs.map((r, i) => `- [ ] \`t${i}\` Work (${r})\n  - It works.`),
      ),
    );
  assert.deepEqual(spec("§D1.1"), [
    "dz.md:2 design §D1",
    "dz.md:4 design §D1.2",
    "dz.md:5 design §D2",
    "dz.md:6 design F3",
  ]);
  assert.deepEqual(spec("§D1", "§D2"), ["dz.md:6 design F3"]);
  assert.deepEqual(spec("§D1–§D2", "F3"), []);
});

test("inclusions and groups cover nothing, and manual leaves do", () => {
  const child = flat(
    "child",
    "## Tasks",
    "- [ ] `c` Child work\n  - It works.",
  );
  const parent = flat(
    "parent",
    ...requirements,
    "## Tasks",
    "- [ ] `group` Group [UM1] (**PARALLEL**)",
    "  - [ ] `a` Leaf [UM2]\n    - It works.",
    "- [ ] `inc` Include the [child](child.md) [UM3]",
    "- [ ] `sign` Sign off [F1, F2] (**MANUAL**)\n  - Signed.",
  );
  assert.deepEqual(uncovered(parent, [parent, child]), [
    "parent.md:3 requirement UM1.1",
    "parent.md:4 requirement UM1.2",
    "parent.md:5 requirement UM1.3",
    "parent.md:8 requirement UM3.1",
  ]);
});

test("a parent's citations don't cover a child's clauses, nor the reverse", () => {
  const reqs = ["## Requirements", "### Requirement R1: Work", "1. Do it."];
  const child = flat(
    "child",
    ...reqs,
    "### Requirement R2: More",
    "## Tasks",
    "- [ ] `c` Child work [R2]\n  - It works.",
  );
  const parent = flat(
    "parent",
    ...reqs,
    "### Requirement R2: More",
    "## Tasks",
    "- [ ] `p` Parent work [R1]\n  - It works.",
    "- [ ] `inc` Include the [child](child.md)",
  );
  const all = [parent, child];
  assert.deepEqual(uncovered(parent, all), ["parent.md:4 requirement R2"]);
  assert.deepEqual(uncovered(child, all), ["child.md:3 requirement R1.1"]);
});

test("a bugfix spec's unchanged behavior clauses count as covered", () => {
  const spec: SpecFolder = {
    name: "fix",
    exists: true,
    files: {
      "bugfix.md": [
        "# Fix",
        "## Defect",
        "### Requirement 1: Crash",
        "1. It MUST not crash.",
        "## Unchanged behavior",
        "### Requirement 2: Keep",
        "1. It MUST keep output.",
        "",
      ].join("\n"),
      "tasks.md": "# Tasks\n- [ ] `f` Fix it\n  - It works.\n",
    },
  };
  assert.deepEqual(uncovered(spec), ["bugfix.md:4 requirement R1.1"]);
});
