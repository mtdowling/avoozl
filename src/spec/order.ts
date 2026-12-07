// Order from the list: the one function that derives which
// task waits for which. Siblings run top to bottom; a task with children is a
// group; a group whose title ends with `(**PARALLEL**)` runs its children
// side by side; `##` phases run in order. The ready rule, ranking and lint
// read the waits from here.
import path from "node:path";
import { specPlace, type SpecFolder } from "./folders.ts";
import { headingPhases, specItems } from "./items.ts";
import { unfenced } from "./spec-refs.ts";
import { LINK_DEFINITION, specTasks } from "./spec-tasks.ts";

type SpecPlace = NonNullable<ReturnType<typeof specPlace>>;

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
  flat(name: string): boolean;
  taskPath(name: string): string | undefined;
  exists(name: string): boolean;
  linkers(name: string): string[];
  parents(name: string): { name: string; text: string }[];
}
// One node of a task tree: an item, or a group of nodes.
interface TreeNode {
  item?: OrderItem;
  id?: string | null;
  children: TreeNode[];
  spec?: string | null;
  parallel?: boolean;
}
// One wait: `to` waits for `from`.
export type Wait = { from: string; to: string };
// A list lint finding.
type OrderProblem = {
  code: string;
  line: number;
  message: string;
  taskId: string | null;
};

const PARALLEL_TAG = "(**PARALLEL**)";
const TAGGED = /\(\*\*PARALLEL\*\*\)$/;

const isParallel = (title: unknown) => TAGGED.test(String(title ?? "").trim());

// A person's task ends with the manual tag, after any references.
const MANUAL_TAG = "(**MANUAL**)";
const MANUAL = /\s*\(\*\*MANUAL\*\*\)$/;
export const isManual = (title: unknown) =>
  MANUAL.test(String(title ?? "").trim());
const withoutManual = (title: unknown) =>
  String(title ?? "")
    .trim()
    .replace(MANUAL, "");
// MQ11.4: a leaf task that makes CI faster ends with this tag, after any
// references, and a merge queue may jump its PR.
const CI_SPEED_TAG = "(**CI-SPEED**)";
export const isCiSpeed = (title: unknown) =>
  String(title ?? "")
    .trim()
    .endsWith(CI_SPEED_TAG);

// Task titles can link another spec inline or through a `[label]: target`
// definition in the task file.
const TITLE_LINK =
  /(?<!!)\[([^\]]+)\](?:\(<?([^)>\s]+)>?(?:\s+"[^"]*")?\)|\[([^\]]*)\])?/g;

export function linkDefinitions(text: string) {
  const definitions = new Map<string, string>();
  for (const [line] of unfenced(text)) {
    const match = LINK_DEFINITION.exec(line);
    if (match) definitions.set(match[1].toLowerCase(), match[2]);
  }
  return definitions;
}

function specOfTarget(
  name: string,
  target: string,
  flat: boolean,
  taskPath?: LinkedReader["taskPath"],
) {
  const file = target.split("#")[0];
  if (!file || file.startsWith("/") || /^[a-z][a-z0-9+.-]*:/i.test(file))
    return null;
  // A link is relative to the linking spec's own place under the specs path.
  const own = taskPath?.(name),
    relative = path.posix.join(
      own ? path.posix.dirname(own) : flat ? "." : name,
      file,
    ),
    place = specPlace(relative);
  if (!place) return null;
  const known = taskPath?.(place.name);
  // A spec keeps its name across folders, so a link written before a move
  // still finds its task file (SF4).
  if (known !== undefined)
    return path.posix.basename(known) === place.file ? place : null;
  return place.flat || ["tasks.md", `${place.name}.md`].includes(place.file)
    ? place
    : null;
}

const indentOf = (row: string) => (/^\s*/.exec(row)?.[0] ?? "").length;

// An authoring task can link the spec it will write. An acceptance bullet
// keeps it a leaf so its worker can produce that spec.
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

type TitleItem = { title?: string; line: number };

// The specs a task title links, each once.
function titleTargets(
  name: string,
  item: TitleItem,
  definitions: Map<string, string>,
  flat: boolean,
  taskPath?: LinkedReader["taskPath"],
) {
  const targets = new Map<string, SpecPlace>();
  for (const [, label, inline, reference] of (item.title ?? "").matchAll(
    TITLE_LINK,
  )) {
    const target =
      inline ?? definitions.get((reference || label).toLowerCase());
    const place = target && specOfTarget(name, target, flat, taskPath);
    if (place && !targets.has(place.name)) targets.set(place.name, place);
  }
  return [...targets.values()];
}

// A leaf may cite any number of files. Only a group includes their tasks.
export function specGroupTargets(
  name: string,
  item: TitleItem,
  definitions: Map<string, string>,
  lines: string[],
  flat = false,
  taskPath?: LinkedReader["taskPath"],
) {
  return hasBullets(lines, item.line)
    ? []
    : titleTargets(name, item, definitions, flat, taskPath).map((t) => t.name);
}

// The specs a leaf with acceptance bullets writes, each at the place its
// link names under the specs path.
export function authoredSpecs(
  name: string,
  item: TitleItem,
  definitions: Map<string, string>,
  lines: string[],
  flat = false,
  taskPath?: LinkedReader["taskPath"],
) {
  return hasBullets(lines, item.line)
    ? titleTargets(name, item, definitions, flat, taskPath)
    : [];
}

export function linkedReader(folders: SpecFolder[]): LinkedReader {
  const texts = new Map<string, string>(),
    paths = new Map<string, string>(),
    groups = new Map<string, string[]>();
  const taskPath = (name: string) => paths.get(name);
  const flatNames = new Set(folders.filter((f) => f.flat).map((f) => f.name));
  for (const { name, files, flat, dir = "" } of folders) {
    const task = specTasks(files, flat);
    texts.set(name, task?.text ?? "");
    paths.set(
      name,
      task
        ? path.posix.join(dir, flat ? task.file : `${name}/${task.file}`)
        : "",
    );
  }
  for (const [name, text] of texts) {
    const definitions = linkDefinitions(text),
      lines = text.split("\n");
    for (const item of specItems(name, text)) {
      if (!item.key) continue;
      const targets = specGroupTargets(
        name,
        item,
        definitions,
        lines,
        flatNames.has(name),
        taskPath,
      );
      if (targets.length === 1)
        groups.set(targets[0], [...(groups.get(targets[0]) ?? []), name]);
    }
  }
  return {
    read: (name) => texts.get(name) ?? null,
    flat: (name) => flatNames.has(name),
    taskPath,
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
function taskTree(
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
    phases = new Map<number | null, TreeNode[]>();
  // specItems copies each item, so a parent is found by its line.
  for (const item of items) {
    const targets = specGroupTargets(
      name,
      item,
      definitions,
      lines,
      linked?.flat(name),
      linked?.taskPath,
    );
    nodes.set(item.line, {
      item,
      id: item.id,
      children: [],
      spec: targets.length === 1 ? targets[0] : null,
    });
  }
  for (const item of items) {
    const node = nodes.get(item.line) as TreeNode,
      parent = item.parent && nodes.get(item.parent.line);
    if (parent) parent.children.push(node);
    else {
      const phase = headings.get(item.line) ?? null;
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

// MT1.2, MT1.3: each leaf's next sibling in the same untagged list, when
// that sibling is a leaf too: the top-level items of one phase, or the
// children of one group without the parallel tag. A group, an inclusion
// or a phase's end has no entry, and a parallel group's children are not
// siblings.
export function nextLeaves(
  name: string,
  text: string,
  linked: LinkedReader | null = null,
) {
  const next: Record<string, string> = {},
    leaf = (n: TreeNode) => !n.children.length && !n.spec && !!n.id,
    walk = (list: TreeNode[], parallel: boolean) => {
      if (!parallel)
        for (let i = 1; i < list.length; i++)
          if (leaf(list[i - 1]) && leaf(list[i]))
            next[String(list[i - 1].id)] = String(list[i].id);
      for (const node of list)
        if (node.children.length)
          walk(node.children, node.parallel ?? isParallel(node.item?.title));
    };
  for (const list of taskTree(name, text, linked).phases) walk(list, false);
  return next;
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

// Check group progress and the placement of parallel and manual tags.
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
    // References count as title text when checking the final tag position.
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
    if (manual && (kids.length || item.spec))
      add(
        "manual.group",
        item,
        `Group "${item.key}" cannot be a person's task: put ${MANUAL_TAG} on the tasks under it that a person does.`,
      );
    // MQ11.4: only a leaf's PR can jump a merge queue.
    if (isCiSpeed(title) && (kids.length || item.spec))
      add(
        "ci-speed.group",
        item,
        `Group "${item.key}" has no PR of its own: put ${CI_SPEED_TAG} on the tasks under it that make CI faster.`,
      );
  }
  return problems;
}

// Validate spec groups against their children and known links.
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
