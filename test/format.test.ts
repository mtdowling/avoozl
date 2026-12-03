import assert from "node:assert/strict";
import {
  mkdirSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { compile, draft, revision } from "../src/plan.ts";

function plan(text: string) {
  return compile("mapping", [
    { name: "mapping", exists: true, files: { "tasks.md": text } },
  ]);
}
for (const [rule, body, code] of [
  ["missing ID", "- [ ] Implement\n  - A test passes", "task.missing-id"],
  [
    "duplicate ID",
    "- [ ] `x` First\n  - One\n- [ ] `x` Second\n  - Two",
    "task.duplicate-id",
  ],
  ["missing criteria", "- [ ] `x` Implement", "done.missing"],
  ["dollar bullet", "- [ ] `x` Implement\n  - $after: y", "facts.removed-key"],
  [
    "group with its own criteria",
    "- [ ] `group` Group\n  - [ ] `leaf` Child\n    - Checked\n  - Group criterion",
    "group.bullets",
  ],
  [
    "manual group",
    "- [ ] `group` Group (**MANUAL**)\n  - [ ] `leaf` Child\n    - Checked",
    "manual.group",
  ],
  [
    "parallel leaf",
    "- [ ] `x` Implement (**PARALLEL**)\n  - Tested",
    "parallel.leaf",
  ],
  [
    "unsupported metadata",
    "---\nkind: epic\n---\n- [ ] `x` Implement\n  - A test passes",
    "facts.front",
  ],
])
  test(`invalid spec reports ${rule} at its source`, () => {
    const diagnostic = plan(body).diagnostics.find((d) => d.code === code);
    assert.ok(diagnostic);
    assert.equal(diagnostic.file, "tasks.md");
    assert.ok(diagnostic.line > 0);
  });
test("an approved assignment retains its full acceptance, ordering and manual gate", () => {
  const body = [
    "---",
    "repo: sdk",
    "category: SDK",
    "---",
    "## Design",
    "- [ ] `mapping-design` Design",
    "  - The mapping round trips",
    "    unknown variants.",
    "## Implementation",
    "- [ ] `implement` Implement (**PARALLEL**)",
    "  - [ ] `model` Generate types",
    "    - The generated type compiles",
    "  - [ ] `fixture` Add fixtures",
    "    - Both cases load",
    "- [ ] `publish` Sign off (**MANUAL**)",
    "  - A maintainer approves publication",
  ].join("\n");
  const result = plan(body);
  assert.deepEqual(result.diagnostics, []);
  assert.equal(result.tasks[0].repo, "sdk");
  assert.deepEqual(result.tasks[0].acceptance, [
    "The mapping round trips unknown variants.",
  ]);
  assert.deepEqual(
    result.tasks.map((t) => [t.id, t.requires, t.manual]),
    [
      ["mapping-design", [], false],
      ["model", ["mapping-design"], false],
      ["fixture", ["mapping-design"], false],
      ["publish", ["model", "fixture"], true],
    ],
  );
});
test("draft reads the same policy path as the runner and excludes symlinks from the approved text", (t) => {
  const root = mkdtempSync(join(tmpdir(), "avoozl-draft-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(join(root, ".github"));
  writeFileSync(
    join(root, ".github", "avoozl-toolkit.json"),
    JSON.stringify({ specsPath: "epics" }),
  );
  writeFileSync(
    join(root, ".avoozl.json"),
    JSON.stringify({ specs: { path: "other" } }),
  );
  mkdirSync(join(root, "epics", "mapping"), { recursive: true });
  const text = "- [ ] `mapping` Define types\n  - The schema validates\n";
  writeFileSync(join(root, "epics", "mapping", "tasks.md"), text);
  writeFileSync(join(root, "outside.md"), "## Tasks\n" + text);
  symlinkSync(
    join(root, "outside.md"),
    join(root, "epics", "mapping", "linked.md"),
  );
  assert.deepEqual(draft(root, "mapping").diagnostics, []);
  const fingerprint = (body: string) =>
    revision({ name: "mapping", exists: true, files: { "tasks.md": body } });
  assert.equal(fingerprint(text), fingerprint(text.replace("[ ]", "[x]")));
  assert.notEqual(
    fingerprint(text),
    fingerprint(text.replace("schema", "package")),
  );
  writeFileSync(join(root, "epics", "mapping.md"), "## Tasks\n" + text);
  assert.deepEqual(
    draft(root, "mapping").diagnostics.map((d) => [d.code, d.message]),
    [
      [
        "spec.duplicate",
        "Spec mapping exists at mapping.md and mapping/. Keep one.",
      ],
    ],
  );
});

test("only an exact task file can supply a group's children", () => {
  const child = {
    name: "runtime",
    exists: true,
    files: {
      "checks.md":
        "## Tasks\n- [ ] `decoder` Implement the decoder\n  - Both variants decode.",
      "notes.md": "# Notes",
    },
  };
  const read = (title: string, extra = "") =>
    compile("mapping", [
      {
        name: "mapping",
        exists: true,
        flat: true,
        files: { "mapping.md": `## Tasks\n- [ ] \`use\` ${title}\n${extra}` },
      },
      child,
    ]);
  for (const title of [
    "Read [notes](runtime/notes.md)",
    "Read [tasks](runtime/tasks.md)",
    "Read [the flat file](runtime.md)",
  ]) {
    const bad = read(title);
    assert.deepEqual(bad.specs, ["mapping"]);
    assert.deepEqual(
      bad.diagnostics.map((d) => [d.line, d.code]),
      [[2, "done.missing"]],
    );
  }
  assert.deepEqual(
    read(
      "Use [runtime][work] and [work][]",
      "\n[work]: runtime/checks.md#tasks",
    ).tasks.map((t) => t.id),
    ["decoder"],
  );
  const ambiguous = read(
    "Use [runtime](runtime/checks.md) and [mapping](mapping.md)",
  );
  assert.deepEqual(ambiguous.specs, ["mapping"]);
  assert.match(ambiguous.diagnostics[0].message, /runtime, mapping/);
  assert.equal(ambiguous.diagnostics[0].code, "link.ambiguous");
  assert.equal(
    read(
      "Read [runtime][work]",
      "\n## Examples\n```markdown\n[work]: runtime/checks.md\n```",
    ).diagnostics[0].code,
    "done.missing",
  );
  assert.deepEqual(
    read("Use [self](mapping.md)")
      .diagnostics.map((d) => d.code)
      .includes("link.cycle"),
    true,
  );
});

test("only worker IDs must also be valid Git claim components", () => {
  for (const key of ["runtime..fix", "runtime.", "runtime.lock"]) {
    const title = `- [ ] \`${key}\` Repair runtime`;
    assert.deepEqual(
      plan(title + "\n  - Tests pass.").diagnostics.map((d) => [
        d.line,
        d.code,
      ]),
      [[1, "claim.invalid-id"]],
    );
    assert.deepEqual(
      plan(title + " (**MANUAL**)\n  - The owner signs off.").diagnostics,
      [],
    );
    assert.deepEqual(
      plan(title + "\n  - [ ] `fix` Repair\n    - Tests pass.").diagnostics,
      [],
    );
  }
});
