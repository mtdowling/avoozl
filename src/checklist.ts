import { splitRefs } from "./spec/spec-refs.ts";

// IS4: the spec issue body carries one checklist line per task between these
// markers. Text outside them, including the spec marker line, is kept as is.
const OPEN = "<!-- avoozl-checklist -->",
  CLOSE = "<!-- /avoozl-checklist -->",
  REGION = /<!-- avoozl-checklist -->[\s\S]*?<!-- \/avoozl-checklist -->/;

export interface ChecklistTask {
  id: string;
  title: string;
  done: boolean;
  holder?: string;
  pull?: string;
}

/** A PR URL as `#N` in the tracker, or `owner/repo#N` elsewhere. */
export function pullRef(tracker: string, url?: string) {
  const m =
    url && /^https:\/\/github\.com\/([^/]+\/[^/]+)\/pull\/(\d+)$/.exec(url);
  if (!m) return undefined;
  return m[1].toLowerCase() === tracker.toLowerCase()
    ? `#${m[2]}`
    : `${m[1]}#${m[2]}`;
}

function line(t: ChecklistTask) {
  const claimed = !t.done && t.holder ? `, claimed by @${t.holder}` : "",
    pull = t.pull ? ` (${t.pull})` : "";
  return `- [${t.done ? "x" : " "}] \`${t.id}\` ${splitRefs(t.title).title}${claimed}${pull}`;
}

/** The body with its checklist region replaced, or appended when missing. */
export function withChecklist(body: string, tasks: ChecklistTask[]) {
  const region = [OPEN, ...tasks.map(line), CLOSE].join("\n");
  if (REGION.test(body)) return body.replace(REGION, () => region);
  return body.trim() ? `${body.replace(/\s+$/, "")}\n\n${region}` : region;
}
