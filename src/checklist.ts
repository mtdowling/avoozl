import { splitRefs } from "./spec/spec-refs.ts";
import type { Plan } from "./plan.ts";
import type { Journal } from "./state.ts";

// IS4: the spec issue body carries one checklist line per task between these
// markers. Text outside them, including the spec marker line, is kept as is.
const OPEN = "<!-- avoozl-checklist -->",
  CLOSE = "<!-- /avoozl-checklist -->",
  REGION = /<!-- avoozl-checklist -->[\s\S]*?<!-- \/avoozl-checklist -->/,
  SHOWN = /^- \[[ x]\] `([^`]+)` .*\(((?:[\w.-]+\/[\w.-]+)?#\d+)\)$/;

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

/**
 * IS4, RC1.1, RC1.5: `body` with `spec`'s checklist rewritten from the plan
 * and the stored state. Only a task ID the plan has is read, so a removed
 * task's claim shows on no line. Without `live` PR URLs from this pass's
 * reads, a line shows the stored PR, or else the PR it already shows.
 */
export function refreshChecklist(
  body: string,
  plan: Plan,
  spec: string,
  state: Journal,
  tracker: string,
  done: (id: string) => boolean,
  live?: (id: string) => string | undefined,
) {
  const shown = new Map<string, string>();
  if (!live)
    for (const l of REGION.exec(body)?.[0].split(/\r?\n/) ?? []) {
      const m = SHOWN.exec(l);
      if (m) shown.set(m[1], m[2]);
    }
  return withChecklist(
    body,
    plan.tasks
      .filter((t) => t.spec === spec && !t.linked)
      .map((t) => {
        const rec = state.tasks[t.id],
          a = rec?.attempt,
          id = t.key ?? t.id,
          p = a?.published;
        return {
          id,
          title: t.title,
          done: done(t.id),
          holder: a?.claim || a?.leaseSha ? a.actor : undefined,
          pull: live
            ? pullRef(tracker, live(t.id))
            : (pullRef(
                tracker,
                rec?.finished?.url ??
                  (p && `https://github.com/${p.repo}/pull/${p.number}`),
              ) ?? shown.get(id)),
        };
      }),
  );
}

/** The body with its checklist region replaced, or appended when missing. */
export function withChecklist(body: string, tasks: ChecklistTask[]) {
  const region = [OPEN, ...tasks.map(line), CLOSE].join("\n");
  if (REGION.test(body)) return body.replace(REGION, () => region);
  return body.trim() ? `${body.replace(/\s+$/, "")}\n\n${region}` : region;
}
