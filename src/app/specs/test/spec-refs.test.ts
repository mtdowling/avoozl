// Task IDs as code spans and the requirement and design refs on a tasks.md
// item (Requirement 115): parsed out of the title, checked against the
// spec's own files, and carried on each proposal.
import assert from "node:assert/strict";
import test from "node:test";
import { Operations } from "../../api/operations.ts";
import { parseSpec, specCategory, specHash, specItems } from "../spec-plans.ts";
import {
  designIds,
  requirementIds,
  splitRefs,
  taskToken,
} from "../spec-refs.ts";
import { fixture } from "../../test/fixtures.ts";
import { legacySpecFiles, writeSpec } from "../../test/spec-fixture.ts";
import {
  found,
  type GraphView,
  type PlanDraft,
  type PlanPreview,
} from "../../test/view-shapes.ts";

const REQUIREMENTS = [
  "# Requirements",
  "",
  "| ID | Fact |",
  "|----|------|",
  "| F13 | A fact |",
  "",
  "## Requirement 1: Load",
  "",
  "#### Acceptance criteria",
  "",
  "1. The loader SHALL read the file.",
  "2. The loader SHALL report a bad key.",
  "2a. A key SHALL be named by its path.",
  "",
  "## Requirement DL2: Open",
  "",
  "1. A link SHALL open the decision.",
  "",
].join("\n");
const DESIGN = [
  "# Design",
  "",
  "## 4. Architecture",
  "",
  "### 4.26 The loader",
  "",
  "## D1. Shape",
  "",
  "```markdown",
  "## 9. Inside a fence",
  "```",
].join("\n");
const spec = (tasks: string) => ({
  name: "config",
  exists: true,
  files: {
    "requirements.md": REQUIREMENTS,
    "design.md": DESIGN,
    "tasks.md": `---\nrepo: app\n---\n# Tasks\n\n${tasks}`,
  },
});
const problems = (parsed: ReturnType<typeof parseSpec>) =>
  parsed.diagnostics
    .filter((d) => d.severity === "error")
    .map((d) => `${d.code} ${d.file}:${d.lineStart} ${d.message}`);

test("a title keeps its text and gives up its trailing refs", () => {
  assert.deepEqual(splitRefs("Open the decision [R1.2, DL2] (§4.26, §D1)"), {
    title: "Open the decision",
    requirements: ["R1.2", "DL2"],
    design: ["§4.26", "§D1"],
  });
  assert.deepEqual(splitRefs("Only design (§D1)"), {
    title: "Only design",
    requirements: [],
    design: ["§D1"],
  });
  // Brackets that are not ref-shaped are title text.
  for (const title of [
    "Retired (lessons store)",
    "Search for `[::]` and `listen(`",
    "No pull-request view (§8). Done",
  ])
    assert.deepEqual(splitRefs(title), {
      title,
      requirements: [],
      design: [],
    });
});

test("a tag ends the title after its refs, and a tag before them is marked", () => {
  assert.deepEqual(splitRefs("Sign off [R1] (§D1) (**MANUAL**)"), {
    title: "Sign off (**MANUAL**)",
    requirements: ["R1"],
    design: ["§D1"],
  });
  assert.deepEqual(splitRefs("Reports (§D2) (**PARALLEL**)"), {
    title: "Reports (**PARALLEL**)",
    requirements: [],
    design: ["§D2"],
  });
  assert.deepEqual(splitRefs("Sign off (**MANUAL**) [R1]"), {
    title: "Sign off (**MANUAL**)",
    requirements: ["R1"],
    design: [],
    tagBeforeRefs: true,
  });
});

test("each kind's IDs come from its own file, with the line they are on", () => {
  const requirements = requirementIds(REQUIREMENTS);
  assert.deepEqual(
    [...requirements.keys()].sort(),
    ["DL2", "DL2.1", "F13", "R1", "R1.1", "R1.2", "R1.2a"].sort(),
  );
  assert.equal(requirements.get("R1.2"), 12);
  const design = designIds(DESIGN);
  assert.deepEqual([...design.keys()], ["§4", "§4.26", "§D1"]);
  assert.equal(design.get("§D1"), 7);
});

test("a task ID is any code-span token, compared exactly; a bare one is no ID", () => {
  const items = specItems(
    "config",
    [
      "- [ ] `load-1` Load [R1.1] (§4.26)",
      "- [ ] `parse` Parse the file",
      "- [ ] `P-4` Upper case",
      "- [ ] `p-4` Lower case",
      "- [ ] `1.1` Numbered",
      "- [ ] load-2 Load more",
      "",
    ].join("\n"),
  );
  assert.deepEqual(
    items.map(({ key, id, title }) => ({ key, id, title })),
    [
      { key: "load-1", id: "load-1", title: "Load" },
      { key: "parse", id: "parse", title: "Parse the file" },
      { key: "P-4", id: "P-4", title: "Upper case" },
      { key: "p-4", id: "p-4", title: "Lower case" },
      { key: "1.1", id: "config.1.1", title: "Numbered" },
      { key: null, id: null, title: "load-2 Load more" },
    ],
  );
  // Refs are cut from the title for display; the task text keeps them.
  assert.equal(items[0].text, "Load [R1.1] (§4.26)");
  assert.deepEqual(items[0].refs, {
    requirements: ["R1.1"],
    design: ["§4.26"],
  });
  // Avoozl's writers write every ID as a code span (Task format v1 2.1).
  assert.equal(taskToken("load-1"), "`load-1`");
  assert.equal(taskToken("1.2"), "`1.2`");
  const parsed = parseSpec(spec("- [ ] load-2 Load more\n  - It loads\n"));
  assert.deepEqual(
    parsed.diagnostics.map((d) => [d.code, d.message]),
    [["task.missing-id", 'Write task ID "load-2" as a code span: `load-2`.']],
  );
});

test("every ref must exist in the spec, and lint names the ref, file and line", () => {
  const parsed = parseSpec(
    spec(
      [
        "- [ ] `ok-1` Fine [R1, R1.2a, DL2.1, F13, R1.1–R1.2] (§4.26, §D1)",
        "  - Fine",
        "- [ ] `bad-1` Broken [R9, DL2.4, R1.1–R1.7] (§4.99, §9)",
        "  - Broken",
        "- [ ] `bad-2` Wrong form [DL2 step 3] (D1)",
        "  - Wrong",
      ].join("\n"),
    ),
  );
  assert.deepEqual(problems(parsed), [
    'task.ref-unknown tasks.md:8 Task "bad-1" names requirement R9, which requirements.md does not define.',
    'task.ref-unknown tasks.md:8 Task "bad-1" names requirement DL2.4, which requirements.md does not define.',
    'task.ref-unknown tasks.md:8 Task "bad-1" names requirement R1.7, which requirements.md does not define.',
    'task.ref-unknown tasks.md:8 Task "bad-1" names design §4.99, which design.md does not define.',
    'task.ref-unknown tasks.md:8 Task "bad-1" names design §9, which design.md does not define.',
    'task.ref-form tasks.md:10 Task "bad-2" names requirement ref "DL2 step 3". Write a requirement as R12 or R12.3 (DL2 or DL2.3 where its heading is Requirement DL2), or a fact as F13.',
    'task.ref-form tasks.md:10 Task "bad-2" names design ref "D1". Write a design section as § and its heading\'s number, such as §4.26 or §D1, or a fact as F13.',
  ]);
  // Each diagnostic has its own ID, so none hides another.
  assert.equal(
    new Set(parsed.diagnostics.map((d) => d.id)).size,
    parsed.diagnostics.length,
  );
  const ok = found(parsed.proposals.find((p) => p.id === "ok-1"));
  assert.equal(ok.title, "Fine");
  assert.deepEqual(ok.refs, [
    { kind: "requirement", ref: "R1", file: "requirements.md", line: 7 },
    { kind: "requirement", ref: "R1.2a", file: "requirements.md", line: 13 },
    { kind: "requirement", ref: "DL2.1", file: "requirements.md", line: 17 },
    { kind: "requirement", ref: "F13", file: "requirements.md", line: 5 },
    {
      kind: "requirement",
      ref: "R1.1–R1.2",
      file: "requirements.md",
      line: 11,
    },
    { kind: "design", ref: "§4.26", file: "design.md", line: 5 },
    { kind: "design", ref: "§D1", file: "design.md", line: 7 },
  ]);
});

test("a ref is checked only when its file exists, and names a missing file", () => {
  const tasks = [
      "- [ ] `ok-1` Fine [R1] (§D1)",
      "  - Fine",
      "- [ ] `bad-1` Broken [R9] (§9)",
      "  - Broken",
    ].join("\n"),
    full = spec(tasks),
    only = (drop: string[]) => ({
      ...full,
      files: Object.fromEntries(
        Object.entries(full.files).filter(([file]) => !drop.includes(file)),
      ),
    });
  // With both files, refs resolve against them.
  assert.deepEqual(
    problems(parseSpec(full)).map((line) => line.split(" ")[0]),
    ["task.ref-unknown", "task.ref-unknown"],
  );
  // With no requirements file, every requirement ref names the missing file.
  assert.deepEqual(problems(parseSpec(only(["requirements.md"]))), [
    'task.ref-file-missing tasks.md:6 Task "ok-1" names requirement ref "R1", but this spec has no requirements.md or bugfix.md. Add the file or remove the ref.',
    'task.ref-file-missing tasks.md:8 Task "bad-1" names requirement ref "R9", but this spec has no requirements.md or bugfix.md. Add the file or remove the ref.',
    'task.ref-unknown tasks.md:8 Task "bad-1" names design §9, which design.md does not define.',
  ]);
  assert.deepEqual(problems(parseSpec(only(["design.md"]))), [
    'task.ref-file-missing tasks.md:6 Task "ok-1" names design ref "§D1", but this spec has no design.md. Add the file or remove the ref.',
    'task.ref-unknown tasks.md:8 Task "bad-1" names requirement R9, which requirements.md does not define.',
    'task.ref-file-missing tasks.md:8 Task "bad-1" names design ref "§9", but this spec has no design.md. Add the file or remove the ref.',
  ]);
  // A tasks.md-only spec with no refs lints clean.
  assert.deepEqual(
    problems(
      parseSpec({
        ...only(["requirements.md", "design.md"]),
        files: {
          "tasks.md": "---\nrepo: app\n---\n- [ ] `a-1` Do it\n  - Done\n",
        },
      }),
    ),
    [],
  );
});

test("single-file refs target their own section and keep original line numbers", () => {
  const lines = [
    "---",
    "repo: app",
    "category: Runtime",
    "---",
    "# Config",
    "",
    "## Requirements",
    "### Requirement 1: Read",
    "",
    "1. The loader reads the file.",
    "| F13 | Requirement fact |",
    "",
    "## Design",
    "### D1. Loader",
    "| F13 | Design fact |",
    "",
    "## Tasks",
    "- [ ] `read-1` Read [R1.1, F13] (§D1, F13)",
    "  - The loader reads the file.",
    "",
    "## Notes",
    "### Requirement 2: A note",
    "### D2. A note",
  ];
  for (const file of ["config.md", "requirements.md", "design.md"]) {
    const text = lines.join("\n");
    const files = { [file]: text };
    const config = { name: "config", exists: true, files };
    const parsed = parseSpec(config);
    assert.deepEqual(problems(parsed), []);
    assert.equal(specCategory(files), "Runtime");
    assert.deepEqual(parsed.proposals[0].refs, [
      { kind: "requirement", ref: "R1.1", file, line: 10 },
      { kind: "requirement", ref: "F13", file, line: 11 },
      { kind: "design", ref: "§D1", file, line: 14 },
      { kind: "design", ref: "F13", file, line: 15 },
    ]);
    const invalid = text.replace("[R1.1, F13] (§D1, F13)", "[R2] (§D2)");
    assert.deepEqual(
      parseSpec({ ...config, files: { [file]: invalid } }).diagnostics.map(
        ({ code }) => code,
      ),
      ["task.ref-unknown", "task.ref-unknown"],
    );
  }
});

test("refs and the ID's form are part of the revision hash", () => {
  const files = (line: string) => spec(`${line}\n  - Fine\n`).files;
  const base = specHash(files("- [ ] `ok-1` Fine [R1] (§D1)"));
  assert.notEqual(specHash(files("- [ ] `ok-1` Fine [R1.1] (§D1)")), base);
  assert.notEqual(specHash(files("- [ ] `ok-1` Fine [R1]")), base);
  assert.notEqual(specHash(files("- [ ] ok-1 Fine [R1] (§D1)")), base);
});

test("approval puts a task's refs on it, and graph.view shows them", async (t) => {
  const { root, store } = fixture(t),
    ops = new Operations(store, { workspaceRoot: root }),
    legacy = legacySpecFiles();
  writeSpec(root, "config", {
    "requirements.md": REQUIREMENTS,
    "design.md": DESIGN,
    "tasks.md": legacy["tasks.md"].replace(
      "`1.2` Validate loaded config",
      "`1.2` Validate loaded config [R1.2] (§D1)",
    ),
  });
  const plan = await ops.execute<PlanDraft>("plan.create", { spec: "config" }),
    preview = await ops.execute<PlanPreview>("plan.preview", { id: "config" });
  await ops.execute("plan.approve", {
    id: "config",
    expectedHash: plan.hash,
    expectedRevision: preview.expectedRevision,
  });
  const refs = [
    { kind: "requirement", ref: "R1.2", file: "requirements.md", line: 12 },
    { kind: "design", ref: "§D1", file: "design.md", line: 7 },
  ];
  const task = found(store.read().tasks.find((row) => row.id === "config.1.2"));
  assert.equal(task.title, "Validate loaded config");
  assert.deepEqual(task.refs, refs);
  const graph = await ops.execute<GraphView>("graph.view", {});
  assert.deepEqual(
    found(graph.tasks.find((row) => row.id === "config.1.2")).refs,
    refs,
  );
  assert.deepEqual(
    found(graph.tasks.find((row) => row.id === "config.1.1")).refs,
    [],
  );
});
