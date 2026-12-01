import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { withoutFrontMatter } from "../../../front-matter.ts";
import { linkedReader } from "../order.ts";
import { listSpecFolders, parseSpec, readSpecFolder } from "../spec-plans.ts";
import { linkedSource } from "../spec-tasks.ts";

const kit = new URL("../../../../workflow-kit/task-format/", import.meta.url);
interface ExpectedTask {
  kind?: string;
  manual?: boolean;
  acceptance?: string[];
  requires?: string[];
}
interface Finding {
  rule: string;
  at: string;
  mentions?: string[];
}
interface ReaderCase {
  name: string;
  specs: string;
  expect: {
    tasks?: Record<string, ExpectedTask>;
    unblocked?: string[];
    checked?: string[];
    diagnostics: Finding[];
  };
}
const rules: Record<string, string> = {
  "done.missing": "2.4",
  "link.cycle": "6.4",
  "link.ambiguous": "6.4",
  "link.twice": "6.4",
  "link.box": "6.3",
  "task.duplicate-id": "2.2",
};
const cases: ReaderCase[] = JSON.parse(
  fs.readFileSync(new URL("cases.json", kit), "utf8"),
);
for (const entry of cases)
  test(`Task v1: ${entry.name}`, (t) => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "task-format-"));
    t.after(() => fs.rmSync(root, { recursive: true, force: true }));
    fs.cpSync(new URL(entry.specs, kit), path.join(root, "specs"), {
      recursive: true,
    });
    fs.writeFileSync(
      path.join(root, ".avoozl.json"),
      JSON.stringify({ specs: { path: "specs" } }),
    );
    const specs = listSpecFolders(root).map((name) =>
        readSpecFolder(root, name),
      ),
      linked = linkedReader(
        specs.map((s) => linkedSource(s.name, s.files, s.flat, root)),
      );
    const tasks = new Map<string, ExpectedTask>(),
      checked = new Set<string>(),
      findings: { rule: string; at: string; message: string }[] = [];
    const ids = new Map<string, string>();
    for (const spec of specs) {
      // Avoozl reads workflow metadata too. Give its parser the Task v1 portion only.
      const files = Object.fromEntries(
        Object.entries(spec.files).map(([file, text]) => [
          file,
          withoutFrontMatter(text),
        ]),
      );
      const parsed = parseSpec({ ...spec, files, linked });
      for (const item of parsed.items)
        if (item.id && item.key) {
          ids.set(item.id, item.key);
          if (item.mark === "x") checked.add(item.key);
        }
      for (const task of parsed.proposals)
        tasks.set(ids.get(task.id) ?? task.id, {
          kind: task.kind === "package" ? "group" : "leaf",
          manual: task.manual === true,
          requires: task.requires ?? [],
          acceptance: task.acceptance ?? [],
        });
      for (const d of parsed.diagnostics)
        findings.push({
          rule: rules[d.code] ?? d.code,
          at: `${spec.flat ? "" : `${spec.name}/`}${d.file}:${d.lineStart}`,
          message: d.message,
        });
    }
    for (const expected of entry.expect.diagnostics) {
      const index = findings.findIndex(
        (f) =>
          f.rule === expected.rule &&
          f.at === expected.at &&
          (expected.mentions ?? []).every((s) => f.message.includes(s)),
      );
      assert.notEqual(index, -1, JSON.stringify({ expected, findings }));
      findings.splice(index, 1);
    }
    assert.deepEqual(findings, []);
    if (entry.expect.checked)
      assert.deepEqual(checked, new Set(entry.expect.checked));
    const unblocked = new Set<string>();
    for (const [key, task] of tasks) {
      task.requires = (task.requires ?? []).map((r) => ids.get(r) ?? r).sort();
      if (
        task.kind === "leaf" &&
        !checked.has(key) &&
        task.requires.every((r) => checked.has(r))
      )
        unblocked.add(key);
    }
    for (const [key, fields] of Object.entries(entry.expect.tasks ?? {})) {
      const task = tasks.get(key);
      assert.ok(task, key);
      for (const field of Object.keys(fields) as (keyof ExpectedTask)[])
        assert.deepEqual(
          task[field],
          field === "requires" ? fields.requires?.toSorted() : fields[field],
          `${key}.${field}`,
        );
    }
    if (entry.expect.unblocked)
      assert.deepEqual(unblocked, new Set(entry.expect.unblocked));
  });
