// Small readers for GitHub Actions workflow files. They read the shapes
// Avoozl's own templates and common workflows use, not all of YAML.

/** The lines under the top-level `key:`, without comments or blank lines. */
function* block(yaml: string, key: string) {
  const lines = yaml.split("\n");
  for (
    let i = lines.findIndex((l) => l.trimEnd() === `${key}:`) + 1;
    i > 0;
    i++
  ) {
    if (i >= lines.length) return;
    const l = lines[i].replace(/\s+#.*$/, "");
    if (!l.trim() || l.trimStart().startsWith("#")) continue;
    if (!l.startsWith(" ")) return;
    yield l;
  }
}

export type Triggers = Record<string, string[]>;
/** The `on:` events of a workflow with their activity types; [] means all. */
export function triggers(yaml: string): Triggers {
  const out: Triggers = {};
  let event = "",
    inTypes = false;
  for (const l of block(yaml, "on")) {
    const m = /^( +)([\w-]+):\s*(.*)$/.exec(l),
      item = /^ +- +(.+)$/.exec(l);
    if (m && m[1].length === 2) {
      event = m[2];
      out[event] = [];
      inTypes = false;
    } else if (m && m[2] === "types") {
      inTypes = !m[3];
      if (m[3])
        out[event] = m[3]
          .replace(/^\[|]$/g, "")
          .split(",")
          .map((s) => s.trim())
          .filter(Boolean);
    } else if (m) inTypes = false;
    else if (item && inTypes) out[event].push(item[1].trim());
  }
  return out;
}

/** Each job's check name: its `name:`, or its id when it has none. */
function jobNames(yaml: string) {
  const names: string[] = [];
  let indent = -1,
    inner = -1;
  for (const l of block(yaml, "jobs")) {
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
