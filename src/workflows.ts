// Small readers for GitHub Actions workflow files. They read the shapes
// Avoozl's own templates and common workflows use, not all of YAML.

const strip = (l: string) => l.replace(/(^|\s+)#.*$/, "").trimEnd();
const unquote = (s: string) => s.trim().replace(/^(["'])(.*)\1$/, "$2");
/** `[a, 'b']` or a lone scalar, as a list. */
const items = (v: string) =>
  v
    .replace(/^\[|]$/g, "")
    .split(",")
    .map(unquote)
    .filter(Boolean);
/** The `types` of a flow value such as `{ types: [a, b] }`. */
const flowTypes = (v: string) => {
  const m = /types\s*:\s*(\[[^\]]*]|[^,}]+)/.exec(v);
  return m ? items(m[1]) : [];
};
/** The entries of a flow mapping, split at its top-level commas. */
function entries(v: string) {
  const out: string[] = [];
  let depth = 0,
    start = 1;
  for (let i = 1; i < v.length - 1; i++) {
    if ("[{".includes(v[i])) depth++;
    else if ("]}".includes(v[i])) depth--;
    else if (v[i] === "," && !depth) {
      out.push(v.slice(start, i));
      start = i + 1;
    }
  }
  out.push(v.slice(start, v.length - 1));
  return out.filter((e) => e.trim());
}

/**
 * The text after the top-level `key:`, quoted or not, and the lines nested
 * under it, without comments or blank lines; null when there is no `key`.
 */
function block(yaml: string, key: string) {
  const lines = yaml.split("\n").map(strip);
  const head = new RegExp(`^(["']?)${key}\\1\\s*:(?:\\s+(.*))?$`);
  const i = lines.findIndex((l) => head.test(l));
  if (i < 0) return null;
  const body: string[] = [];
  for (const l of lines.slice(i + 1)) {
    if (!l.trim()) continue;
    // A block sequence may sit at the key's own indent.
    if (!l.startsWith(" ") && !l.startsWith("- ")) break;
    body.push(l);
  }
  return { value: head.exec(lines[i])![2] ?? "", body };
}

export type Triggers = Record<string, string[]>;
/**
 * The `on:` events of a workflow with their activity types; [] means all.
 * It reads a scalar (`on: push`), a flow list or mapping, and a block
 * mapping or sequence at any indent.
 */
export function triggers(yaml: string): Triggers {
  const out: Triggers = {},
    on = block(yaml, "on");
  if (!on) return out;
  const v = on.value;
  if (v.startsWith("{"))
    for (const e of entries(v)) {
      const at = e.indexOf(":");
      out[unquote(at < 0 ? e : e.slice(0, at))] =
        at < 0 ? [] : flowTypes(e.slice(at + 1));
    }
  else if (v) for (const e of items(v)) out[e] = [];
  let indent = -1,
    event = "",
    inTypes = false;
  for (const l of on.body) {
    const depth = l.length - l.trimStart().length,
      item = /^ *- +(.+)$/.exec(l),
      m = /^ *(["']?)([\w-]+)\1\s*:\s*(.*)$/.exec(l);
    if (indent < 0) indent = depth;
    if (depth === indent) {
      event = item ? unquote(item[1]) : m ? m[2] : "";
      if (event) out[event] = m?.[3].startsWith("{") ? flowTypes(m[3]) : [];
      inTypes = false;
    } else if (depth > indent && event) {
      if (m?.[2] === "types") {
        inTypes = !m[3];
        if (m[3]) out[event] = items(m[3]);
      } else if (m) inTypes = false;
      else if (item && inTypes) out[event].push(unquote(item[1]));
    }
  }
  return out;
}

/** Each job's check name: its `name:`, or its id when it has none. */
function jobNames(yaml: string) {
  const names: string[] = [];
  let indent = -1,
    inner = -1;
  for (const l of block(yaml, "jobs")?.body ?? []) {
    const m = /^( +)([\w-]+):\s*(.*?)\s*$/.exec(l);
    if (!m) continue;
    const depth = m[1].length;
    if (indent < 0) indent = depth;
    if (depth === indent) {
      names.push(m[2]);
      inner = -1;
    } else if (depth > indent) {
      if (inner < 0) inner = depth;
      // Only the job's own key counts, not a step's or an input's `name:`.
      if (depth === inner && m[2] === "name" && m[3])
        names[names.length - 1] = m[3].replace(/^(["'])(.*)\1$/, "$2");
    }
  }
  return names;
}

/**
 * Whether one of `yaml`'s jobs can report the check `check`. A matrix job
 * reports `name (values)` and a reusable workflow `name / job`; a name
 * built from an expression reports one of its quoted strings, or its text
 * around the expressions.
 * shortcut: reads names, not job graphs or matrices; upgrade to a YAML parser
 * if a workflow names its checks in a shape this misses.
 */
export function reports(yaml: string, check: string) {
  return jobNames(yaml).some((name) => {
    if (!name.includes("${{"))
      return (
        check === name ||
        check.startsWith(`${name} (`) ||
        check.startsWith(`${name} / `)
      );
    const quoted = [...name.matchAll(/\$\{\{(.*?)\}\}/g)].flatMap((e) =>
      [...e[1].matchAll(/'([^']*)'/g)].map((q) => q[1]),
    );
    const text = name.replace(/\$\{\{.*?\}\}/g, "\0");
    const pattern = text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    return (
      quoted.includes(check) ||
      (text.replace(/\0/g, "").trim() !== "" &&
        new RegExp(`^${pattern.replace(/\0/g, ".*")}$`).test(check))
    );
  });
}
