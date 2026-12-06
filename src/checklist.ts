import { splitRefs } from "./spec/spec-refs.ts";
import type { Plan } from "./plan.ts";
import type { Approval } from "./source.ts";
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
          holder: a?.claimSha || a?.claim || a?.leaseSha ? a.actor : undefined,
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

// IS10: the approved revision sits between these markers. An older body has
// the one-line form instead, which the first rewrite replaces.
const REVISION =
  /<!-- avoozl-revision -->[\s\S]*?<!-- \/avoozl-revision -->|^Approved revision [0-9a-f]+\.$/m;

/** IS10.1, IS10.2: the spec at the approved commit and what approved it. */
export function revisionText(tracker: string, a: Approval) {
  const at = `https://github.com/${tracker}`,
    short = a.sha.slice(0, 12),
    spec = a.path?.replace(/\/$/, ""),
    file = spec
      ? `- Spec: [${spec}](${at}/${a.path!.endsWith("/") ? "tree" : "blob"}/${a.sha}/${spec}) at \`${short}\``
      : `- Spec at \`${short}\``,
    approved = a.pull
      ? `- Approved by #${a.pull}`
      : `- Approved by commit [\`${short}\`](${at}/commit/${a.sha}), pushed with no PR`;
  return `<!-- avoozl-revision -->\n${file}\n${approved}\n<!-- /avoozl-revision -->`;
}

/**
 * IS10.3: `body` with its revision region rewritten, after the marker line
 * when it has none. Text outside the region is kept.
 */
export function withRevision(body: string, tracker: string, a: Approval) {
  const region = revisionText(tracker, a);
  if (REVISION.test(body)) return body.replace(REVISION, () => region);
  const [first, ...rest] = body.split("\n");
  return /^<!-- avoozl-spec:\S+ -->$/.test(first)
    ? [first, "", region, ...rest].join("\n")
    : body.trim()
      ? `${region}\n\n${body}`
      : region;
}

/** The body with its checklist region replaced, or appended when missing. */
export function withChecklist(body: string, tasks: ChecklistTask[]) {
  const region = [OPEN, ...tasks.map(line), CLOSE].join("\n");
  if (REGION.test(body)) return body.replace(REGION, () => region);
  return body.trim() ? `${body.replace(/\s+$/, "")}\n\n${region}` : region;
}
