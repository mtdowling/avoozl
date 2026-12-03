import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test, { type TestContext } from "node:test";
import { compile, draft, validate } from "../src/plan.ts";
import { checkboxEdits } from "../src/progress.ts";
import { Source } from "../src/source.ts";
import { categoryFolder } from "../src/spec/folders.ts";

const spec = (category: string | null, mark = " ", id = "work") =>
  [
    ...(category === null ? [] : ["---", `category: ${category}`, "---"]),
    "## Tasks",
    `- [${mark}] \`${id}\` Do the work`,
    "  - It works.",
    "",
  ].join("\n");

function checkout(t: TestContext, files: Record<string, string>) {
  const root = mkdtempSync(join(tmpdir(), "avoozl-folders-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  writeFileSync(
    join(root, ".avoozl.json"),
    JSON.stringify({ specs: { path: "specs" } }),
  );
  for (const [file, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, "specs", file)), { recursive: true });
    writeFileSync(join(root, "specs", file), text);
  }
  return root;
}
const codes = (root: string, name: string) =>
  validate(root, name).diagnostics.map((d) => [d.code, d.message]);

test("specs in todo and done folders load under their names", (t) => {
  const root = checkout(t, {
    "todo/delivery/base-updates.md": spec("Delivery"),
    "done/review/review-lenses/requirements.md": "# Lenses\n",
    "done/review/review-lenses/tasks.md": spec("Review", "x", "lens"),
  });
  assert.deepEqual(codes(root, "base-updates"), []);
  assert.deepEqual(codes(root, "review-lenses"), []);
  assert.deepEqual(
    draft(root, "review-lenses").tasks.map((t) => [t.id, t.spec]),
    [["lens", "review-lenses"]],
  );
});

test("a category names its folder", () => {
  assert.equal(categoryFolder("Release Notes"), "release-notes");
  assert.equal(categoryFolder("  SDK / Runtime!! "), "sdk-runtime");
});

test("validate refuses a spec with no category", (t) => {
  const root = checkout(t, { "todo/delivery/base-updates.md": spec(null) });
  assert.deepEqual(
    codes(root, "base-updates").map(([code]) => code),
    ["spec.category-missing"],
  );
});

test("a misplaced spec still loads and reports its expected path", (t) => {
  const root = checkout(t, {
    "todo/delivery/finished.md": spec("Delivery", "x", "a"),
    "top.md": spec("Delivery", " ", "b"),
    "loose/tasks.md": spec("Delivery", " ", "c"),
    "todo/review/wrong.md": spec("Release Notes", " ", "d"),
    "done/delivery/open/tasks.md": spec("Delivery", " ", "e"),
  });
  const expected: Record<string, string> = {
    finished: "specs/done/delivery/finished.md",
    top: "specs/todo/delivery/top.md",
    loose: "specs/todo/delivery/loose/",
    wrong: "specs/todo/release-notes/wrong.md",
    open: "specs/todo/delivery/open/",
  };
  for (const [name, place] of Object.entries(expected)) {
    assert.deepEqual(draft(root, name).diagnostics, []);
    assert.deepEqual(codes(root, name), [
      ["spec.misplaced", `Move ${name} to ${place}.`],
    ]);
  }
});

test("two specs with one name are refused", (t) => {
  const root = checkout(t, {
    "todo/delivery/base-updates.md": spec("Delivery"),
    "todo/review/base-updates.md": spec("Review", " ", "other"),
  });
  assert.deepEqual(
    draft(root, "base-updates").diagnostics.map((d) => [d.code, d.message]),
    [
      [
        "spec.duplicate",
        "Spec base-updates exists at todo/delivery/base-updates.md and todo/review/base-updates.md. Keep one.",
      ],
    ],
  );
});

test("links, progress edits and Git reads follow a spec's folder", (t) => {
  const root = checkout(t, {
    "todo/delivery/parent.md": [
      "---",
      "category: Delivery",
      "---",
      "## Tasks",
      "- [ ] `child-group` Run [the child](../../done/review/child/tasks.md)",
      "",
    ].join("\n"),
    "done/review/child/tasks.md": spec("Review"),
  });
  const plan = draft(root, "parent");
  assert.deepEqual(plan.diagnostics, []);
  assert.deepEqual(plan.specs, ["parent", "child"]);
  const run = (...args: string[]) =>
    execFileSync("git", ["-C", root, ...args], { encoding: "utf8" });
  run("init", "-q");
  run("add", "specs");
  run(
    "-c",
    "user.name=Test",
    "-c",
    "user.email=test@example.invalid",
    "commit",
    "-qm",
    "Add specs",
  );
  const folders = new Source(root, "specs").folders("HEAD");
  assert.deepEqual(
    [...folders.values()].map((f) => [f.name, f.dir, f.flat]),
    [
      ["child", "done/review", false],
      ["parent", "todo/delivery", true],
    ],
  );
  assert.deepEqual(
    compile("parent", [...folders.values()]).tasks.map((t) => t.id),
    ["work"],
  );
  assert.deepEqual(
    checkboxEdits(
      folders,
      plan,
      new Set(["work"]),
      "specs",
      () => "100644",
    ).map((e) => e.path),
    ["specs/todo/delivery/parent.md", "specs/done/review/child/tasks.md"],
  );
});
