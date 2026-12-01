// Order from the list: the one function that derives which
// task waits for which. Siblings run top to bottom; a task with children is a
// group; a group whose title ends with `(**PARALLEL**)` runs its children
// side by side; `##` phases run in order. The ready rule, ranking and lint
// read the waits from here.
import path from "node:path";
import { headingPhases, specItems } from "./spec-plans.ts";
import { LINK_DEFINITION, SPEC_TEXT, specTasks } from "./spec-tasks.ts";
import { SPEC_NAME } from "./specs-path.ts";
import type { Store } from "../store/store.ts";

// A checklist item, as specItems reads it and the lint marks it.
export interface OrderItem {
  key: string | null;
  id: string | null;
  title?: string;
  line: number;
  mark?: string;
  parent?: { line: number; key?: string | null } | null;
  spec?: string | null;
  tagBeforeRefs?: boolean;
}
// Every spec's links, read once (linkedReader).
export interface LinkedReader {
  read(name: string): string | null;
  flat?(name: string): boolean;
  exists(name: string): boolean;
  linkers(name: string): string[];
  parents(name: string): { name: string; text: string }[];
}
// One node of a task tree: an item, or a group of nodes.
export interface TreeNode {
  item?: OrderItem;
  id?: string | null;
  children: TreeNode[];
  spec?: string | null;
  parallel?: boolean;
}
// One wait: `to` waits for `from`.
export type Wait = { from: string; to: string };
// A list lint finding.
export type OrderProblem = {
  code: string;
  line: number;
  message: string;
  taskId: string | null;
};

const PARALLEL_TAG = "(**PARALLEL**)";
const TAGGED = /\(\*\*PARALLEL\*\*\)$/;

export const isParallel = (title: unknown) =>
  TAGGED.test(String(title ?? "").trim());

// A person's task (§D20): its title ends with `(**MANUAL**)`, before refs.
const MANUAL_TAG = "(**MANUAL**)";
const MANUAL = /\s*\(\*\*MANUAL\*\*\)$/;
export const isManual = (title: unknown) =>
  MANUAL.test(String(title ?? "").trim());
export const withoutManual = (title: unknown) =>
  String(title ?? "")
    .trim()
    .replace(MANUAL, "");

// Linked specs (§D19.2): a task title's Markdown link, inline or
// reference-style, to another spec folder's task file makes the task a spec
// group. `definitions` are the file's `[label]: target` lines.
const INLINE = /\[[^\]]*\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g;
const REFERENCE = /\[([^\]]+)\](?![(:])/g;
const DEFINITION = LINK_DEFINITION;

export function linkDefinitions(text: unknown) {
  const definitions = new Map<string, string>();
  for (const line of String(text ?? "").split("\n")) {
    const match = DEFINITION.exec(line);
    if (match) definitions.set(match[1].toLowerCase(), match[2]);
  }
  return definitions;
}

// The spec a link target names, from the task file of spec `name`, or null.
// The target is the spec's tasks.md or its single file (spec-tasks.mjs).
// shortcut: any Markdown file but Kiro's prose files counts as the single
// file, since the linked folder is not read here; read it if a spec links
// another spec's notes.
function specOfTarget(name: string, target: string, flat: boolean) {
  const file = target.split("#")[0];
  if (!file || file.startsWith("/") || /^[a-z][a-z0-9+.-]*:/i.test(file))
    return null;
  const at = path.posix.normalize(
    path.posix.join(flat ? "S" : `S/${name}`, file),
  );
  const match = /^S\/(?:([^/]+)\/)?([^/]+)\.md$/.exec(at);
  if (!match) return null;
  const [, directory, basename] = match,
    spec = directory ?? basename;
  return spec !== name &&
    SPEC_NAME.test(spec) &&
    (!directory ||
      (SPEC_TEXT.test(`${basename}.md`) && !PROSE.has(`${basename}.md`)))
    ? spec
    : null;
}
const PROSE = new Set(["requirements.md", "bugfix.md", "design.md"]);

// The spec a task title links as a spec group, or null.
export function linkedSpecOf(
  name: string,
  title: unknown,
  definitions: Map<string, string>,
  flat = false,
) {
  const text = String(title ?? "");
  for (const match of text.matchAll(INLINE)) {
    const spec = specOfTarget(name, match[1], flat);
    if (spec) return spec;
  }
  for (const match of text.matchAll(REFERENCE)) {
    const target = definitions.get(match[1].toLowerCase()),
      spec = target && specOfTarget(name, target, flat);
    if (spec) return spec;
  }
  return null;
}

// Whether the item at `line` (1-based) has a plain sub-bullet of its own:
// a task with one is a leaf whatever its title links (§D19.2's
// "Write the spec for [epic context]").
const indentOf = (row: string) => (/^\s*/.exec(row)?.[0] ?? "").length;

function hasBullets(lines: string[], line: number) {
  const indent = indentOf(lines[line - 1] ?? "");
  for (let at = line; at < lines.length; at++) {
    const row = lines[at];
    if (!row.trim()) continue;
    const own = indentOf(row);
    if (own <= indent) return false;
    if (/^\s*[-*+] \[[ xX~-]\]/.test(row)) return false;
    if (/^\s*[-*+] /.test(row)) return true;
  }
  return false;
}

// The spec an item is a spec group for: its title links one and it has no
// plain sub-bullet. Null otherwise.
export function specGroupOf(
  name: string,
  item: { title?: unknown; line: number },
  definitions: Map<string, string>,
  lines: string[],
  flat = false,
) {
  const spec = linkedSpecOf(name, item.title, definitions, flat);
  return spec && !hasBullets(lines, item.line) ? spec : null;
}

// Every spec each spec links, and the specs that link each one, over
// [{name, text}]: what a parse needs to reach into a linked spec and back.
export function linkedReader(
  specs: { name: string; text: string; flat?: boolean }[],
): LinkedReader {
  const texts = new Map(specs.map((spec) => [spec.name, spec.text])),
    groups = new Map<string, string[]>();
  const flatNames = new Set(
    specs.filter((spec) => spec.flat).map((spec) => spec.name),
  );
  for (const { name, text, flat } of specs) {
    const definitions = linkDefinitions(text),
      lines = text.split("\n");
    for (const item of specItems(name, text)) {
      const linked =
        item.key && specGroupOf(name, item, definitions, lines, flat);
      if (linked) groups.set(linked, [...(groups.get(linked) ?? []), name]);
    }
  }
  return {
    read: (name) => texts.get(name) ?? null,
    flat: (name) => flatNames.has(name),
    exists: (name) => texts.has(name),
    // Each parent once per link, so a spec linked twice shows twice.
    linkers: (name) => groups.get(name) ?? [],
    parents: (name) =>
      [...new Set(groups.get(name) ?? [])].map((parent) => ({
        name: parent,
        text: texts.get(parent) ?? "",
      })),
  };
}

// The task tree of one tasks.md: each item with an ID, its children, and
// the phases its top-level items fall under, in file order. With `linked`
// (linkedReader), a spec group's children are its linked spec's phases.
export function taskTree(
  name: string,
  text: string,
  linked: LinkedReader | null = null,
  seen = new Set([name]),
): { nodes: TreeNode[]; phases: TreeNode[][] } {
  const items = (specItems(name, text) as OrderItem[]).filter(
      (item) => item.key,
    ),
    headings = headingPhases(text),
    definitions = linkDefinitions(text),
    lines = text.split("\n"),
    nodes = new Map<number, TreeNode>(),
    phases = new Map<string | null, TreeNode[]>();
  // specItems copies each item, so a parent is found by its line.
  for (const item of items)
    nodes.set(item.line, {
      item,
      id: item.id,
      children: [],
      spec: specGroupOf(name, item, definitions, lines, linked?.flat?.(name)),
    });
  for (const item of items) {
    const node = nodes.get(item.line) as TreeNode,
      parent = item.parent && nodes.get(item.parent.line);
    if (parent) parent.children.push(node);
    else {
      const phase: string | null = headings.get(item.line)?.id ?? null;
      phases.set(phase, [...(phases.get(phase) ?? []), node]);
    }
  }
  // A spec group reaches into its spec; one not there yet stays a leaf, so
  // what follows it waits.
  for (const node of nodes.values()) {
    const spec = node.spec,
      child = spec && !seen.has(spec) && linked?.read(spec);
    if (!spec || !child || node.children.length) continue;
    const tree = taskTree(spec, child, linked, new Set([...seen, spec]));
    node.children = tree.phases.map((list) => groupOf(list));
    node.parallel = false;
  }
  return { nodes: [...nodes.values()], phases: [...phases.values()] };
}

const groupOf = (children: TreeNode[], parallel = false): TreeNode => ({
  children,
  parallel,
});

function first(node: TreeNode): string[] {
  if (!node.children.length) return [String(node.id)];
  if (node.parallel ?? isParallel(node.item?.title))
    return node.children.flatMap(first);
  return first(node.children[0]);
}

function last(node: TreeNode): string[] {
  if (!node.children.length) return [String(node.id)];
  if (node.parallel ?? isParallel(node.item?.title))
    return node.children.flatMap(last);
  return last(node.children[node.children.length - 1]);
}

// The waits of one spec as [{from, to}] between leaves: for each pair of
// neighbors a, b in an untagged list, every leaf in first(b) waits for every
// leaf in last(a). The children of a tagged group are not neighbors.
// With `linked`, the waits reach into linked specs, and a linked spec also
// gets the waits its parents give its first tasks.
export function waitsOf(
  name: string,
  text: string,
  linked: LinkedReader | null = null,
): Wait[] {
  const own = treeWaits(name, text, linked);
  if (!linked) return own;
  const ids = new Set(
      taskTree(name, text, linked).nodes.map((node) => node.id),
    ),
    keys = new Set(own.map(({ from, to }) => `${from}\0${to}`));
  for (const parent of linked.parents(name))
    for (const edge of treeWaits(parent.name, parent.text, linked))
      if (ids.has(edge.to) && !keys.has(`${edge.from}\0${edge.to}`)) {
        keys.add(`${edge.from}\0${edge.to}`);
        own.push(edge);
      }
  return own;
}

function treeWaits(name: string, text: string, linked: LinkedReader | null) {
  const { phases } = taskTree(name, text, linked),
    edges = new Map<string, Wait>(),
    walk = (list: TreeNode[], parallel: boolean) => {
      if (!parallel)
        for (let i = 1; i < list.length; i++)
          // A spec linked twice in one list would wait on itself.
          for (const from of last(list[i - 1]))
            for (const to of first(list[i]))
              if (from !== to) edges.set(`${from}\0${to}`, { from, to });
      for (const node of list)
        if (node.children.length)
          walk(node.children, node.parallel ?? isParallel(node.item?.title));
    };
  // A spec is a group of its phases, each a group of its top-level items.
  walk([groupOf(phases.map((items) => groupOf(items)))], false);
  return [...edges.values()];
}

// A word "parallel" or "manual" in parentheses or bold that is not the one
// tag at the end of the title.
const stray = (word: string) =>
  new RegExp(`\\([^)]*${word}[^)]*\\)|\\*\\*[^*]*${word}[^*]*\\*\\*`, "i");
const STRAY = stray("parallel"),
  STRAY_MANUAL = stray("manual");

// The list's own lint (§D19.3): group.box, parallel.size, parallel.leaf and
// parallel.tag, as {code, line, message, taskId} over specItems.
export function orderProblems(items: OrderItem[]) {
  const keyed = items.filter((item) => item.key),
    children = new Map<number, OrderItem[]>(
      keyed.map((item) => [item.line, []]),
    ),
    problems: OrderProblem[] = [],
    add = (code: string, item: OrderItem, message: string) =>
      problems.push({ code, line: item.line, message, taskId: item.id });
  for (const item of keyed)
    if (item.parent && children.has(item.parent.line))
      children.get(item.parent.line)?.push(item);
  for (const item of keyed) {
    const kids = children.get(item.line) ?? [],
      title = String(item.title ?? "").trim(),
      tagged = isParallel(title);
    if (kids.length) {
      const open = kids.filter((kid) => kid.mark !== "x").length;
      if (item.mark === "x" && open)
        add(
          "group.box",
          item,
          `Group "${item.key}" is ticked while ${open} of its tasks are open. Untick it; its box follows its tasks.`,
        );
      if (item.mark !== "x" && !open)
        add(
          "group.box",
          item,
          `Every task of group "${item.key}" is ticked. Tick the group too; its box follows its tasks.`,
        );
    }
    if (tagged && !kids.length)
      add(
        "parallel.leaf",
        item,
        `Task "${item.key}" has no tasks under it, so ${PARALLEL_TAG} has nothing to run side by side. Remove the tag.`,
      );
    else if (tagged && kids.length < 2)
      add(
        "parallel.size",
        item,
        `Group "${item.key}" runs one task, so ${PARALLEL_TAG} does nothing. Add a task or remove the tag.`,
      );
    const rest = tagged ? title.slice(0, -PARALLEL_TAG.length) : title;
    if (STRAY.test(rest))
      add(
        "parallel.tag",
        item,
        `Write the tag as exactly ${PARALLEL_TAG} at the end of the title of task "${item.key}", after any refs.`,
      );
    const manual = isManual(title);
    // Refs are part of the title, so a tag before them is not at its end
    // (Task format v1 3.5, 4.2).
    if (item.tagBeforeRefs)
      add(
        manual ? "manual.tag" : "parallel.tag",
        item,
        `Move ${manual ? MANUAL_TAG : PARALLEL_TAG} to the very end of the title of task "${item.key}", after its refs.`,
      );
    if (STRAY_MANUAL.test(manual ? withoutManual(title) : title))
      add(
        "manual.tag",
        item,
        `Write the tag as exactly ${MANUAL_TAG} at the end of the title of task "${item.key}", after any refs.`,
      );
    if (manual && kids.length)
      add(
        "manual.group",
        item,
        `Group "${item.key}" cannot be a person's task: put ${MANUAL_TAG} on the tasks under it that a person does.`,
      );
  }
  return problems;
}

// Linked spec lint (§D19.3): link.children, and with `linked` (the other
// specs) link.missing and link.twice, over specItems marked with `spec`.
export function linkProblems(
  items: OrderItem[],
  linked: LinkedReader | null | undefined,
) {
  const keyed = items.filter((item) => item.key),
    problems: OrderProblem[] = [],
    add = (code: string, item: OrderItem, message: string) =>
      problems.push({ code, line: item.line, message, taskId: item.id });
  for (const item of keyed) {
    const spec = item.spec;
    if (!spec) continue;
    if (keyed.some((other) => other.parent?.line === item.line))
      add(
        "link.children",
        item,
        `Task "${item.key}" links spec ${item.spec}, so its tasks come from that spec. Move the tasks under it into ${item.spec}.`,
      );
    if (!linked) continue;
    // A missing spec is fine while an earlier task of the same list, such
    // as the one that writes it, is still open.
    const earlier = keyed.some(
      (other) =>
        other.line < item.line &&
        other.parent?.line === item.parent?.line &&
        other.mark !== "x",
    );
    if (!linked.exists(spec) && !earlier)
      add(
        "link.missing",
        item,
        `Task "${item.key}" links spec ${item.spec}, which has no folder. Write it first, or fix the link.`,
      );
    if (linked.linkers(spec).length > 1)
      add(
        "link.twice",
        item,
        `Spec ${item.spec} is linked as a spec group more than once. Link it from one task.`,
      );
  }
  return problems;
}

// The stored specs as one linked reader, with `current` ({name, files})
// read as given, so a spec group reaches into the spec it links (§D19.2).
export function storedLinks(
  store: Store,
  current: {
    name?: string;
    files?: Record<string, string>;
    flat?: boolean;
  } | null = null,
) {
  const texts = new Map<
    string,
    { name: string; text: string; flat?: boolean }
  >();
  for (const plan of store.list<{
    id: string;
    spec?: string;
    deletedAt?: string;
    flat?: boolean;
    files?: Record<string, string>;
  }>("plans")) {
    const text = specTasks(plan.files ?? {}, plan.flat)?.text;
    if (plan.spec && !plan.deletedAt && text)
      texts.set(plan.spec, { name: plan.spec, text, flat: plan.flat });
  }
  if (current?.name)
    texts.set(current.name, {
      name: current.name,
      text: specTasks(current.files ?? {}, current.flat)?.text ?? "",
      flat: current.flat,
    });
  return linkedReader([...texts.values()]);
}

// Approved spec groups as parent task -> the linked spec's top-level tasks.
// Approval receipts, rather than draft plan files, define the executable
// relationship. This also discovers a child spec approved after its parent.
export function approvedLinkedChildren(store: Store) {
  type Plan = {
    id: string;
    spec?: string;
    approvalId?: string;
    deletedAt?: unknown;
    archivedAt?: unknown;
  };
  type Approval = {
    id: string;
    spec?: string;
    files?: Record<string, string>;
    flat?: boolean;
    mapping?: Record<string, string>;
  };
  const specs = new Map<
    string,
    {
      name: string;
      text: string;
      flat?: boolean;
      mapping: Record<string, string>;
    }
  >();
  for (const plan of store.list<Plan>("plans")) {
    if (!plan.spec || !plan.approvalId || plan.deletedAt || plan.archivedAt)
      continue;
    const approval = store.get<Approval>("approvals", plan.approvalId),
      text = specTasks(approval?.files ?? {}, approval?.flat)?.text;
    if (!approval || approval.spec !== plan.spec || !text || !approval.mapping)
      continue;
    specs.set(plan.spec, {
      name: plan.spec,
      text,
      flat: approval.flat,
      mapping: approval.mapping,
    });
  }
  const children = new Map<string, string[]>();
  for (const parent of specs.values()) {
    const definitions = linkDefinitions(parent.text),
      lines = parent.text.split("\n");
    for (const item of specItems(parent.name, parent.text)) {
      if (!item.key) continue;
      const linked = specGroupOf(
          parent.name,
          item,
          definitions,
          lines,
          parent.flat,
        ),
        child = linked ? specs.get(linked) : undefined,
        parentId = parent.mapping[item.key];
      if (!child || !parentId) continue;
      const taskIds = specItems(child.name, child.text).flatMap((childItem) => {
        const id =
          childItem.key && !childItem.parent
            ? child.mapping[childItem.key]
            : undefined;
        return id ? [id] : [];
      });
      if (taskIds.length) children.set(parentId, taskIds);
    }
  }
  return children;
}
