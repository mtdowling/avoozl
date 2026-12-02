import { LETTERED, NUMBERED, splitRefs, TASK_ID } from "./spec-refs.ts";
const FENCE = /^\s*(```|~~~)/;
const CHECKBOX = /^\s*[-*+] \[([ xX~-])\]\*?[ \t]+(.*)$/;
export interface SpecItem {
  key: string | null;
  id: string | null;
  title: string;
  refs?: { requirements: string[]; design: string[] };
  // The lease records the task text after the ID, including refs and tags.
  // `title` drops the refs for display.
  text?: string;
  line: number;
  tagBeforeRefs?: boolean;
  mark: string;
  parent: Omit<SpecItem, "mark" | "parent"> | null;
  spec?: string | null;
}
// Checklist items outside code fences, with their tasks.md line. An item
// indented under another is its child, as Kiro nests sub-tasks: `parent` is
// the nearest item above it with less indent, or null.
export function specItems(name: string, text: string): SpecItem[] {
  const items: SpecItem[] = [],
    open: { indent: number; item: Omit<SpecItem, "mark" | "parent"> }[] = [];
  let fenced = false;
  text.split("\n").forEach((raw, index) => {
    if (FENCE.test(raw)) fenced = !fenced;
    if (fenced) return;
    const match = raw.replace(/\r$/, "").match(CHECKBOX);
    if (!match) return;
    const mark = match[1].toLowerCase(),
      text = match[2].trim(),
      // Only a leading code span can supply the task ID.
      quoted = /^`([^`\s]+)`(?:\s+|$)(.*)$/.exec(text),
      token = quoted && TASK_ID.test(quoted[1]) ? quoted[1] : null,
      rest = token ? (quoted?.[2] ?? "") : text,
      line = index + 1,
      {
        title,
        tagBeforeRefs,
        ...refs
      }: ReturnType<typeof splitRefs> & {
        tagBeforeRefs?: boolean;
      } = splitRefs(rest),
      indent = (/^\s*/.exec(raw)?.[0] ?? "").length;
    while (open.length && open[open.length - 1].indent >= indent) open.pop();
    const parent = open[open.length - 1]?.item ?? null,
      // Numbers and lettered items are namespaced by the spec.
      item: Omit<SpecItem, "mark" | "parent"> = !token
        ? { key: null, id: null, title: text, line }
        : {
            key: token,
            id:
              NUMBERED.test(token) || LETTERED.test(token)
                ? `${name}.${token}`
                : token,
            title,
            text: rest.trim(),
            refs,
            line,
            ...(tagBeforeRefs ? { tagBeforeRefs } : {}),
          };
    items.push({ ...item, mark, parent });
    open.push({ indent, item });
  });
  return items;
}

// Use the heading line as the phase key so repeated titles stay separate.
export function headingPhases(text: string) {
  const phases = new Map<number, number>();
  let heading: number | undefined;
  let fenced = false;
  for (const [index, row] of text.split("\n").entries()) {
    if (FENCE.test(row)) {
      fenced = !fenced;
      continue;
    }
    if (fenced) continue;
    if (/^#\s/.test(row)) heading = undefined;
    if (/^#{2,6}\s/.test(row)) heading = index + 1;
    if (heading !== undefined) phases.set(index + 1, heading);
  }
  return phases;
}
