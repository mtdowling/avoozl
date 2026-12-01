import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import { select } from "../../../scripts/test/select-tests.ts";

test("a docs or spec change runs only the tests that read repository docs", () => {
  for (const file of [
    "docs/overview.md",
    ".kiro/specs/x/tasks.md",
    ".kiro/skills/x/SKILL.md",
    "specs/x/x.md",
  ]) {
    const s = select([file]);
    assert.equal(s.full, false, file);
    assert.equal(s.specLint, true, file);
    assert.ok(s.node.includes("src/app/test/no-sage.test.ts"), file);
    assert.ok(s.node.length < 10, file);
    assert.equal(s.ui, false, file);
  }
});

test("anything unclassified, a package or CI file, an unnamed helper, or the selector runs everything", () => {
  for (const f of [
    "package.json",
    ".github/workflows/test.yml",
    // Built, so this file does not name them itself.
    `src/app/test/${"unnamed"}-helper.ts`,
    "scripts/test/select-tests.ts",
    "scripts/test/run-tests.ts",
    "something-new/file.txt",
    `src/${"no"}-schema.json`,
  ])
    assert.equal(select([f]).full, true, f);
  assert.equal(select([]).full, true);
});

test("a test helper or a data file under src runs the tests that import or name it", () => {
  // Nearby inputs: the config schema, read by path, and a helper imported
  // by many tests; a name inside a longer file name does not count.
  for (const file of [
    "src/avoozl-config.schema.json",
    "src/app/test/temporary.ts",
  ]) {
    const s = select([file]);
    assert.equal(s.full, false, file);
    assert.ok(s.node.length > 0 && s.node.length < s.nodeTotal, file);
  }
  assert.equal(select([`src/${"no"}-schema.json`]).full, true);
});

test("a source change runs the tests that run it and the page tests, not the whole suite", () => {
  const s = select(["src/app/executors/process.ts"]);
  assert.equal(s.full, false);
  assert.equal(s.ui, true);
  assert.ok(s.node.length > 0 && s.node.length < s.nodeTotal);
});

test("a changed test file runs itself", () => {
  const s = select(["src/app/test/select-tests.test.ts"]);
  assert.deepEqual(s.node, ["src/app/test/select-tests.test.ts"]);
});

test("the test map names only test files that exist", () => {
  const map = JSON.parse(
    fs.readFileSync("scripts/test/test-map.json", "utf8"),
  ).files;
  for (const tests of Object.values(map) as string[][])
    for (const t of tests) assert.ok(fs.existsSync(t), t);
});

test("a page source change runs the class check against Kiro Crew's stylesheet", () => {
  const s = select(["hosts/kirocrew/ui/src/Badge.tsx"]);
  assert.equal(s.ui, true);
  assert.ok(s.uiFiles.includes("hosts/kirocrew/ui/test/host-classes.test.ts"));
});
