import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  rmSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test, { type TestContext } from "node:test";
import { compile, draft, validate } from "../src/plan.ts";
import { checkboxEdits, progressPR, type Edit } from "../src/progress.ts";
import type { GitHub } from "../src/github.ts";
import type { Journal } from "../src/state.ts";
import { mergedEpics, Source } from "../src/source.ts";
import { policy } from "../src/policy.ts";
import { categoryFolder, readFolders } from "../src/spec/folders.ts";
import { runPass } from "../src/pass.ts";
import { setup } from "./epic-fixtures.ts";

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
      tree([
        "specs/todo/delivery/parent.md",
        "specs/done/review/child/tasks.md",
      ]),
    ).map((e) => e.path),
    [
      "specs/todo/delivery/parent.md",
      "specs/done/delivery/parent.md",
      "specs/done/review/child/tasks.md",
    ],
  );
});

// Every blob under `paths`, each with a stand-in SHA.
const tree = (paths: string[]) => (at: string) =>
  paths
    .filter((p) => p === at || p.startsWith(`${at}/`))
    .map((path) => ({ path, mode: "100644", sha: `sha:${path}` }));
function progress(
  t: TestContext,
  files: Record<string, string>,
  ids: string[],
) {
  const folders = readFolders(checkout(t, files));
  return checkboxEdits(
    new Map(folders.map((f) => [f.name, f])),
    compile(folders[0].name, folders),
    new Set(ids),
    "specs",
    tree(Object.keys(files).map((f) => `specs/${f}`)),
  );
}
const two = (first: string, second: string, third = "") =>
  [
    "---",
    "category: Delivery",
    "---",
    "## Tasks",
    `- [${first}] \`one\` Do one`,
    "  - One works.",
    `- [${second}] \`two\` Do two`,
    "  - Two works.",
    ...(third ? [`- [${third}] \`three\` Do three`, "  - Three works."] : []),
    "",
  ].join("\n");

test("ticking a spec's last box moves it to done in the same change", (t) => {
  const edits = progress(t, { "todo/delivery/ship.md": two("x", " ") }, [
    "one",
    "two",
  ]);
  assert.deepEqual(
    edits.map((e) => [e.path, e.sha]),
    [
      ["specs/todo/delivery/ship.md", null],
      ["specs/done/delivery/ship.md", undefined],
    ],
  );
  assert.equal(edits[1].content, two("x", "x"));
  // A spec folder moves whole, and its untouched files keep their blobs.
  const folder = progress(
    t,
    {
      "todo/review/lenses/tasks.md": spec("Review"),
      "todo/review/lenses/design.md": "# Design\n",
    },
    ["work"],
  );
  assert.deepEqual(
    folder.map((e) => [e.path, e.content ?? e.sha]),
    [
      ["specs/todo/review/lenses/tasks.md", null],
      ["specs/done/review/lenses/tasks.md", spec("Review", "x")],
      ["specs/todo/review/lenses/design.md", null],
      [
        "specs/done/review/lenses/design.md",
        "sha:specs/todo/review/lenses/design.md",
      ],
    ],
  );
});

test("a misplaced spec moves to its expected path on the next progress change", (t) => {
  assert.deepEqual(
    progress(t, { "ship.md": two(" ", " ") }, ["one"]).map((e) => e.path),
    ["specs/ship.md", "specs/todo/delivery/ship.md"],
  );
  // With no box to tick there is no progress change, so nothing moves.
  assert.deepEqual(progress(t, { "ship.md": two("x", " ") }, ["one"]), []);
});

test("a done spec that gains an unticked box moves back to todo", (t) => {
  const edits = progress(t, { "done/delivery/ship.md": two("x", " ", " ") }, [
    "one",
    "two",
  ]);
  assert.deepEqual(
    edits.map((e) => e.path),
    ["specs/done/delivery/ship.md", "specs/todo/delivery/ship.md"],
  );
  assert.equal(edits[1].content, two("x", "x", " "));
});

test("a move rides the one progress PR", (t) => {
  const edits = progress(t, { "todo/delivery/ship.md": two("x", " ") }, [
      "one",
      "two",
    ]),
    calls: [string, string, unknown][] = [],
    hub = {
      commit: () => ({ tree: { sha: "base-tree" } }),
      list: () => [],
      api: (path: string, method: string, body: unknown) => {
        calls.push([path, method, body]);
        return { sha: "0123456789abcdef0123", html_url: "https://pr/1" };
      },
      newCommit: () => "progress-commit",
      ref: () => null,
      createRef: () => {},
    } as unknown as GitHub,
    journal = { epic: "ship" } as Journal;
  assert.deepEqual(
    progressPR(hub, "o/r", "main", "tip", journal, edits, true, () => {}),
    { state: "review", url: "https://pr/1" },
  );
  assert.deepEqual(
    calls.map(([path]) => path),
    ["repos/o/r/git/trees", "repos/o/r/pulls"],
  );
  assert.deepEqual(
    (calls[0][2] as { tree: Edit[] }).tree.map((e) => [e.path, e.sha]),
    [
      ["specs/todo/delivery/ship.md", null],
      ["specs/done/delivery/ship.md", undefined],
    ],
  );
});

test("a link still finds a spec that moved between folders", (t) => {
  const root = checkout(t, {
    "todo/delivery/parent.md": [
      "---",
      "category: Delivery",
      "---",
      "## Tasks",
      "- [ ] `child-group` Run [the child](../review/child.md)",
      "",
    ].join("\n"),
    "done/review/child.md": spec("Review", "x"),
  });
  const plan = draft(root, "parent");
  assert.deepEqual(plan.diagnostics, []);
  assert.deepEqual(plan.specs, ["parent", "child"]);
});

test("listing epics reads no done spec but the ones an open spec links", (t) => {
  const files: Record<string, string> = {
    "todo/delivery/parent.md": [
      "---",
      "category: Delivery",
      "---",
      "## Tasks",
      "- [ ] `child-group` Run [the child](../../done/review/child.md)",
      "",
    ].join("\n"),
    "todo/delivery/solo.md": spec("Delivery", " ", "solo-work"),
    "done/review/child.md": spec("Review", "x", "child-work"),
  };
  for (let i = 0; i < 50; i++)
    files[`done/review/old-${i}.md`] = spec("Review", "x", `old-${i}`);
  const root = checkout(t, files);
  const run = (...args: string[]) =>
    execFileSync("git", ["-C", root, ...args], { encoding: "utf8" }).trim();
  run("init", "-q", "-b", "main");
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
  // Drop the 50 finished specs' blobs, so reading any of them fails.
  for (let i = 0; i < 50; i++) {
    const oid = run("rev-parse", `HEAD:specs/done/review/old-${i}.md`);
    unlinkSync(join(root, ".git/objects", oid.slice(0, 2), oid.slice(2)));
  }
  assert.throws(() => new Source(root, "specs").folders("HEAD"));
  // The linked child in done/ still resolves for its open parent.
  const open = [...new Source(root, "specs").open("HEAD").values()];
  assert.deepEqual(open.map((f) => f.name).sort(), ["child", "parent", "solo"]);
  const plan = compile("parent", open);
  assert.deepEqual(plan.diagnostics, []);
  assert.deepEqual(
    plan.tasks.map((t) => t.id),
    ["child-work"],
  );
  const tip = run("rev-parse", "HEAD"),
    hub = {
      ref: () => tip,
      trackingIssue: () => null,
      mergedPull: (_repo: string, sha: string) => ({
        sha,
        number: 1,
        at: "2026-01-01T00:00:00Z",
        merger: { login: "owner", type: "User" },
        commits: 1,
      }),
    } as unknown as GitHub;
  const p = policy({
    specsPath: "specs",
    specsBranch: "main",
    runner: "driver",
    repositories: {
      sdk: { repository: "o/r", base: "main", checks: ["test"], reviews: 0 },
    },
  });
  assert.deepEqual(mergedEpics(root, "o/r", p, hub), ["parent", "solo"]);
});

const authoring = (category: string, link: string) =>
  [
    "---",
    `category: ${category}`,
    "---",
    "# Mapping",
    "## Tasks",
    `- [ ] \`write\` Write the [runtime spec](${link})`,
    "  - A reviewer can read it.",
    "",
  ].join("\n");

test("an authoring task's assignment names the new spec's todo path", () => {
  const writes = (dir: string, category: string, link: string) => {
    const { c } = setup({
      name: "mapping",
      exists: true,
      flat: true,
      dir,
      places: [dir ? `${dir}/mapping.md` : "mapping.md"],
      files: { "mapping.md": authoring(category, link) },
    });
    return runPass(c, true).assignments[0].writes;
  };
  assert.deepEqual(writes("todo/delivery", "Delivery", "runtime.md"), [
    "specs/todo/delivery/runtime.md",
  ]);
  // A spec outside the layout writes in its own category.
  assert.deepEqual(writes("", "Release Notes", "runtime.md"), [
    "specs/todo/release-notes/runtime.md",
  ]);
  // A link into another category, or into a spec folder, keeps that place.
  assert.deepEqual(writes("todo/delivery", "Delivery", "../sdk/runtime.md"), [
    "specs/todo/sdk/runtime.md",
  ]);
  assert.deepEqual(writes("todo/delivery", "Delivery", "runtime/tasks.md"), [
    "specs/todo/delivery/runtime/tasks.md",
  ]);
});

// SF5.2: plain `avoozl validate` checks a draft offline.
test("validate accepts a new spec at its todo path", (t) => {
  const root = checkout(t, {
    "todo/delivery/mapping.md": authoring("Delivery", "runtime.md"),
    "todo/delivery/runtime.md": spec("Delivery", " ", "run"),
  });
  const plan = validate(root, "mapping");
  assert.deepEqual(plan.diagnostics, []);
  assert.deepEqual(plan.tasks[0].writes, ["todo/delivery/runtime.md"]);
  assert.deepEqual(codes(root, "runtime"), []);
});
