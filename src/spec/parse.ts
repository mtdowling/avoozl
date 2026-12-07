import type { Diagnostic, Leaf } from "../plan.ts";
import { authoredPlace, type SpecFolder } from "./folders.ts";
import { type SpecItem, specItems } from "./items.ts";
import {
  authoredSpecs,
  isManual,
  linkDefinitions,
  linkProblems,
  orderProblems,
  specGroupTargets,
  type LinkedReader,
} from "./order.ts";
import {
  refSources,
  resolveRefs,
  uncoveredClauses,
  unfenced,
} from "./spec-refs.ts";
import { specTasks, taskFiles, tasksSection } from "./spec-tasks.ts";

type Finding = Omit<Diagnostic, "spec">;
type ParsedLeaf = Omit<Leaf, "spec" | "requires" | "linked">;
const fence = /^\s*(```|~~~)/;

// Retain the line numbers for diagnostics and checkbox edits. Only the
// metadata fields defined by the task format can influence a draft.
function metadata(rows: string[], file: string, diagnostics: Finding[]) {
  const values = new Map<string, string>();
  if (!/^\uFEFF?---[ \t]*$/.test(rows[0])) return values;
  const end = rows.findIndex(
    (row, i) => i > 0 && /^(---|\.\.\.)[ \t]*$/.test(row),
  );
  if (end < 0) {
    diagnostics.push({
      file,
      line: 1,
      code: "facts.front",
      message: "Close the front matter with --- on its own line.",
    });
    return values;
  }
  for (let i = 1; i < end; i++) {
    const row = rows[i];
    if (!row.trim() || /^\s*#/.test(row)) continue;
    const match = /^(repo|category|coverage):[ \t]*(.*)$/.exec(row);
    const add = (message: string) =>
      diagnostics.push({ file, line: i + 1, code: "facts.front", message });
    if (!match) {
      add("Use only repo, category and coverage in spec front matter.");
      continue;
    }
    const [, key, raw] = match;
    if (values.has(key)) {
      add(`Front matter names ${key} twice.`);
      continue;
    }
    const quoted = /^(["'])(.*)\1(?:\s+#.*)?$/.exec(raw.trim());
    const value = quoted ? quoted[2].trim() : raw.replace(/\s+#.*$/, "").trim();
    if (
      !value ||
      (!quoted && /^[[{|>&*!"']/.test(value)) ||
      (key === "category" && value.length > 160)
    ) {
      add(`Give ${key} a single text value.`);
      continue;
    }
    if (key === "coverage" && value !== "required") {
      add("Set coverage to required or remove it.");
      continue;
    }
    values.set(key, value);
  }
  return values;
}

// Each direct bullet belongs to its nearest checklist item. Continuation
// lines, including fenced examples, remain part of the acceptance criterion.
function bullets(
  rows: string[],
  itemLines: Set<number>,
  file: string,
  diagnostics: Finding[],
) {
  const byLine = new Map<number, { line: number; text: string }[]>();
  let fenced = false;
  const stack: {
    line: number;
    indent: number;
    childIndent?: number;
    bullet?: { line: number; text: string };
  }[] = [];
  for (const [index, row] of rows.entries()) {
    const line = index + 1,
      indent = row.length - row.trimStart().length;
    if (!row.trim()) continue;
    const marker = fence.exec(row);
    if (!fenced) {
      while (stack.length && indent <= stack.at(-1)!.indent) stack.pop();
      if (itemLines.has(line)) {
        stack.push({ line, indent });
        continue;
      }
    }
    const item = stack.at(-1);
    const match = !fenced && /^\s*[-*+]\s+(.*)/.exec(row);
    if (match && match[1].startsWith("$")) {
      diagnostics.push({
        code: "facts.removed-key",
        file,
        line,
        message:
          "Order tasks by the list and write acceptance criteria as plain bullets.",
      });
      if (item) item.bullet = undefined;
      continue;
    }
    if (item) {
      if (
        !fenced &&
        (item.childIndent === undefined || indent <= item.childIndent)
      ) {
        item.childIndent = indent;
        item.bullet = match ? { line, text: match[1].trim() } : undefined;
        if (item.bullet) {
          const entries = byLine.get(item.line) ?? [];
          entries.push(item.bullet);
          byLine.set(item.line, entries);
        }
      } else if (item.bullet) item.bullet.text += " " + row.trim();
    }
    if (marker) fenced = !fenced;
  }
  return byLine;
}

function unchangedClauses(text: string) {
  let inside = false,
    fenced = false;
  const clauses: string[] = [];
  for (const row of text.split("\n")) {
    if (fence.test(row)) {
      fenced = !fenced;
      continue;
    }
    if (fenced) continue;
    const heading = /^#{1,6}\s+(.*)$/.exec(row);
    if (heading) {
      inside = /^unchanged behaviou?r\b/i.test(heading[1]);
      continue;
    }
    const clause = row
      .trim()
      .replace(/^(?:[-*+]\s+)?(?:\d+(?:\.\d+)*\.?\s+)?/, "")
      .trim();
    if (inside && clause) clauses.push(clause);
  }
  return clauses;
}

// The lines under an `Unchanged behavior` heading, up to the next heading
// of the same or a higher level.
function unchangedLines(text: string) {
  const lines = new Set<number>();
  let level = 0;
  for (const [raw, line] of unfenced(text)) {
    const heading = /^(#{1,6})\s+(.*)$/.exec(raw);
    if (heading && (!level || heading[1].length <= level))
      level = /^unchanged behaviou?r\b/i.test(heading[2])
        ? heading[1].length
        : 0;
    else if (level) lines.add(line);
  }
  return lines;
}

/**
 * MQ24.2: the task's nearest `(**PARALLEL**)` ancestor and the child of it
 * the task sits under, which is its lane.
 * shortcut: only groups in the task's own spec count; read the including
 * spec's groups if a spec group under a parallel group ever needs trains.
 */
function laneOf(item: SpecItem, items: SpecItem[]) {
  const at = new Map(items.map((i) => [i.line, i]));
  for (
    let child: SpecItem | undefined = item,
      up = item.parent && at.get(item.parent.line);
    child && up;
    child = up, up = up.parent ? at.get(up.parent.line) : undefined
  )
    if (/\(\*\*PARALLEL\*\*\)$/.test(up.title.trim()) && up.key && child.id)
      return { lane: { group: up.key, child: child.id } };
  return {};
}

export function parseSpec({
  name,
  exists,
  files,
  flat = false,
  linked,
}: SpecFolder & { linked: LinkedReader }) {
  const diagnostics: Finding[] = [],
    leaves: ParsedLeaf[] = [];
  const holders = taskFiles(files, flat),
    task = specTasks(files, flat);
  const file = task?.file ?? (flat ? `${name}.md` : "tasks.md");
  const problem = (code: string, line: number, message: string) =>
    diagnostics.push({ file, line, code, message });
  if (!exists)
    problem("spec.missing-folder", 1, `Spec ${name} does not exist.`);
  else if (!task)
    problem(
      "spec.missing-file",
      1,
      `Add tasks.md or a ## Tasks section to ${name}.`,
    );
  if (holders.length > 1)
    diagnostics.push({
      file: holders[1],
      line: tasksSection(files[holders[1]])?.start ?? 1,
      code: "spec.tasks-twice",
      message: `${holders.join(" and ")} hold task lists. Keep one.`,
    });
  if (
    !flat &&
    files["requirements.md"] !== undefined &&
    files["bugfix.md"] !== undefined
  )
    problem("spec.kind", 1, "Use one requirements or bugfix file for a spec.");
  const text = task?.text ?? "",
    rows = text.split(/\r?\n/),
    items = specItems(name, text);
  if (task && !items.length)
    problem("task.empty", 1, `Give ${name} at least one task.`);
  const facts = metadata(rows, file, diagnostics),
    repo = facts.get("repo"),
    category = facts.get("category"),
    defs = linkDefinitions(text);
  const parents = new Set(items.map((i) => i.parent?.line));
  const acceptance = bullets(
    rows,
    new Set(items.map((i) => i.line)),
    file,
    diagnostics,
  );
  const constraints =
    !flat && files["bugfix.md"] ? unchangedClauses(files["bugfix.md"]) : [];
  const sources = refSources(files, file, flat),
    keys = new Set<string>(),
    cited: NonNullable<(typeof items)[number]["refs"]>[] = [];
  for (const item of items) {
    if (!item.key || !item.id) {
      problem(
        "task.missing-id",
        item.line,
        "Start each task with its ID in backticks.",
      );
      continue;
    }
    if (keys.has(item.key)) {
      problem(
        "task.duplicate-id",
        item.line,
        `Task ID ${item.key} occurs twice.`,
      );
      continue;
    }
    keys.add(item.key);
    if (!item.title || item.title.length > 240)
      problem(
        "task.title",
        item.line,
        `Give ${item.key} a title of 1 to 240 characters.`,
      );
    for (const p of resolveRefs(item, sources).problems)
      problem(p.code, item.line, p.message);
    const targets = specGroupTargets(
      name,
      item,
      defs,
      rows,
      flat,
      linked.taskPath,
    );
    if (targets.length > 1) {
      problem(
        "link.ambiguous",
        item.line,
        `Task ${item.key} includes ${targets.join(", ")}. Give each included spec its own task.`,
      );
      continue;
    }
    item.spec = targets[0] ?? null;
    const own = acceptance.get(item.line) ?? [];
    if (parents.has(item.line) || item.spec) {
      if (own.length)
        problem(
          "group.bullets",
          own[0].line,
          `Move the acceptance criteria of ${item.key} under a leaf.`,
        );
      continue;
    }
    if (item.refs) cited.push(item.refs);
    if (!own.length) {
      problem(
        "done.missing",
        item.line,
        `Give ${item.key} at least one acceptance bullet.`,
      );
      continue;
    }
    const links = authoredSpecs(name, item, defs, rows, flat, linked.taskPath),
      authors = links.map((l) => l.name),
      writes = links.flatMap((l) => authoredPlace(l, category) ?? []);
    leaves.push({
      id: item.id,
      key: item.key,
      title: item.text ?? item.title,
      manual: isManual(item.title),
      checked: item.mark === "x",
      ...(item.parent?.id ? { group: item.parent.id } : {}),
      ...laneOf(item, items),
      repo,
      ...(authors.length ? { authors } : {}),
      ...(writes.length ? { writes } : {}),
      acceptance: constraints.length
        ? [...new Set([...own.map((b) => b.text), ...constraints])]
        : own.map((b) => b.text),
    });
  }
  for (const p of [...orderProblems(items), ...linkProblems(items, linked)])
    problem(p.code, p.line, p.message);
  // Each spec is checked against its own files: an inclusion's child is
  // parsed on its own and its leaves never reach this list.
  const uncovered = uncoveredClauses(
    sources,
    cited,
    sources.requirement.file === "bugfix.md" && files["bugfix.md"]
      ? { file: "bugfix.md", lines: unchangedLines(files["bugfix.md"]) }
      : null,
  );
  // A spec opts in to coverage diagnostics; every spec still lists its gaps.
  if (facts.get("coverage") === "required")
    for (const c of uncovered)
      diagnostics.push({
        file: c.file,
        line: c.line,
        code: "task.ref-uncovered",
        message: `No task cites ${c.ref} at ${c.file}:${c.line}. Cite it from a task or remove it.`,
      });
  return { items, leaves, diagnostics, category, uncovered };
}
