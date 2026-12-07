import { createHash } from "node:crypto";
import { parseSpec } from "./spec/parse.ts";
import { specItems } from "./spec/items.ts";
import {
  placeFor,
  readFolders,
  specName,
  type SpecFolder,
} from "./spec/folders.ts";
import { specsPath } from "./spec/specs-path.ts";
import { linkedReader, nextLeaves, waitsOf } from "./spec/order.ts";
import { specTasks } from "./spec/spec-tasks.ts";
import { branchDiagnostics } from "./branch.ts";
import { chainLengths } from "./spec/ranking.ts";
import type { Clause } from "./spec/spec-refs.ts";

export type Diagnostic = {
  spec: string;
  file: string;
  line: number;
  code: string;
  message: string;
};
export interface Leaf {
  id: string;
  spec: string;
  key?: string;
  title: string;
  acceptance: string[];
  requires: string[];
  manual: boolean;
  checked: boolean;
  /** MQ24.2: the nearest (**PARALLEL**) group and the child the task sits under. */
  lane?: { group: string; child: string };
  /** PJ10.3: the innermost group that lists the task. */
  group?: string;
  repo?: string;
  linked?: string;
  // The specs an authoring task writes.
  authors?: string[];
  // Where it writes them, relative to the specs path (SF5.1).
  writes?: string[];
}
export interface Plan {
  name: string;
  tasks: Leaf[];
  specs: string[];
  parents: Record<string, string[]>;
  diagnostics: Diagnostic[];
  // Each spec's clauses that no task cites, whether or not it requires
  // coverage (CC2.1).
  uncovered: Record<string, Clause[]>;
  // MT1.2: each leaf's next sibling leaf in an untagged list.
  next: Record<string, string>;
}
export const hash = (text: string) =>
  createHash("sha256").update(text).digest("hex");
// Only a parsed task's checkbox may change without changing its authority.
export function revision(spec: SpecFolder) {
  const tasks = specTasks(spec.files, spec.flat);
  const lines = new Set(
    specItems(spec.name, tasks?.text ?? "").map((i) => i.line),
  );
  return hash(
    JSON.stringify([
      Boolean(spec.flat),
      ...Object.keys(spec.files)
        .sort()
        .map((file) => [
          file,
          file === tasks?.file
            ? spec.files[file]
                .split("\n")
                .map((row, i) =>
                  lines.has(i + 1)
                    ? row.replace(/^(\s*[-*+] \[)[xX~-]\]/, "$1 ]")
                    : row,
                )
                .join("\n")
            : spec.files[file],
        ]),
    ]),
  );
}
export function draft(root: string, name: string) {
  return compile(specName(name), readFolders(root));
}
export type Chain = { length: number; tasks: string[] };
// The longest prerequisite path from each task that requires none, with
// every task counted as open.
export function chains(plan: Plan): Chain[] {
  const edges = plan.tasks.flatMap((t) =>
      t.requires.map((from) => ({ from, to: t.id })),
    ),
    below = chainLengths(edges, () => true),
    next = Map.groupBy(edges, (e) => e.from);
  return plan.tasks
    .filter((t) => !t.requires.length)
    .map((t) => {
      const tasks = [t.id];
      for (let at = t.id; below(at); ) {
        const step = next.get(at)?.find((e) => below(e.to) === below(at) - 1);
        if (!step) break;
        tasks.push((at = step.to));
      }
      return { length: tasks.length, tasks };
    });
}
// `draft` with the layout checks of `avoozl validate`: each spec of the plan
// names a category and sits in the folder its category and ticks select.
// `chains` reports long prerequisite paths without failing.
export function validate(
  root: string,
  name: string,
): Plan & { chains: Chain[] } {
  const folders = readFolders(root),
    plan = compile(specName(name), folders),
    links = linkedReader(folders),
    prefix = specsPath(root);
  for (const f of folders) {
    const task = specTasks(f.files, f.flat);
    if (!plan.specs.includes(f.name) || !task) continue;
    const { items, category } = parseSpec({ ...f, linked: links }),
      at = (code: string, message: string) =>
        plan.diagnostics.push({
          spec: f.name,
          file: task.file,
          line: 1,
          code,
          message,
        });
    const expected = placeFor(f, category, items);
    if (!expected)
      at(
        "spec.category-missing",
        `Give ${f.name} a category in its front matter, such as category: Delivery.`,
      );
    else if (f.places?.[0] !== expected)
      at("spec.misplaced", `Move ${f.name} to ${prefix}/${expected}.`);
  }
  plan.diagnostics.push(...branchDiagnostics(root, plan));
  return Object.assign(plan, { chains: chains(plan) });
}
export function epicRoots(folders: SpecFolder[]) {
  const links = linkedReader(folders);
  return folders
    .filter((f) => links.read(f.name)?.trim() && !links.parents(f.name).length)
    .map((f) => f.name)
    .sort();
}
export function compile(name: string, folders: SpecFolder[]): Plan {
  const byName = new Map(folders.map((f) => [f.name, f]));
  const links = linkedReader(folders),
    diagnostics: Diagnostic[] = [],
    tasks: Leaf[] = [],
    specs: string[] = [],
    parents: Record<string, string[]> = {},
    uncovered: Record<string, Clause[]> = {};
  const owners = new Map<string, string[]>();
  for (const f of folders)
    for (const item of specItems(f.name, links.read(f.name) ?? ""))
      if (item.key)
        owners.set(item.key, [...(owners.get(item.key) ?? []), f.name]);
  function visit(n: string, ancestors: string[]) {
    if (ancestors.includes(n)) {
      diagnostics.push({
        spec: n,
        file: n,
        line: 1,
        code: "link.cycle",
        message: `Cyclic spec link through ${[...ancestors, n].join(" / ")}.`,
      });
      return;
    }
    if (specs.includes(n)) return;
    specs.push(n);
    parents[n] = ancestors;
    const folder = byName.get(n) ?? { name: n, exists: false, files: {} };
    const parsed = parseSpec({ ...folder, linked: links });
    uncovered[n] = parsed.uncovered;
    const file = specTasks(folder.files, folder.flat)?.file ?? n;
    if ((folder.places?.length ?? 0) > 1)
      diagnostics.push({
        spec: n,
        file,
        line: 1,
        code: "spec.duplicate",
        message: `Spec ${n} exists at ${folder.places!.join(" and ")}. Keep one.`,
      });
    for (const d of parsed.diagnostics)
      diagnostics.push({
        spec: n,
        file: d.file,
        line: d.line,
        code: d.code,
        message: d.message,
      });
    for (const item of parsed.items) {
      if (item.key && new Set(owners.get(item.key)).size > 1)
        diagnostics.push({
          spec: n,
          file,
          line: item.line,
          code: "task.duplicate-id",
          message: `${item.key} also occurs in ${owners
            .get(item.key)
            ?.filter((o) => o !== n)
            .join(", ")}.`,
        });
      // Only worker leaves become raw Git branch and lease components.
      if (
        item.key &&
        /\.\.|\.$|\.lock$/.test(item.key) &&
        parsed.leaves.some((leaf) => leaf.id === item.id && !leaf.manual)
      )
        diagnostics.push({
          spec: n,
          file,
          line: item.line,
          code: "claim.invalid-id",
          message: `Worker ID ${item.key} cannot name a Git claim branch. Remove consecutive dots, a trailing dot or the .lock suffix.`,
        });
      if (item.spec) {
        if (byName.has(item.spec)) visit(item.spec, [...ancestors, n]);
        else if (item.id)
          tasks.push({
            id: item.id,
            spec: n,
            title: item.text ?? item.title,
            acceptance: [],
            manual: false,
            checked: false,
            requires: [],
            linked: item.spec,
          });
      }
    }
    for (const leaf of parsed.leaves)
      tasks.push({ ...leaf, spec: n, requires: [] });
  }
  if (links.parents(name).length)
    diagnostics.push({
      spec: name,
      file: name,
      line: 1,
      code: "epic.parent",
      message: `Run the parent epic ${links
        .parents(name)
        .map((p) => p.name)
        .join(", ")} so its prerequisites and approval apply.`,
    });
  visit(specName(name), []);
  // The root's expanded tree includes every nested sibling and phase edge.
  const edges = waitsOf(name, links.read(name) ?? "", links);
  for (const task of tasks)
    task.requires = edges.filter((e) => e.to === task.id).map((e) => e.from);
  return {
    name,
    tasks,
    specs,
    parents,
    diagnostics,
    uncovered,
    next: nextLeaves(name, links.read(name) ?? "", links),
  };
}
