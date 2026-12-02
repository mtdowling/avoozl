import type { GitHub } from "./github.ts";
import type { Journal } from "./state.ts";
import type { Report } from "./pass.ts";
import { hash } from "./plan.ts";
export function updateNotices(
  hub: GitHub,
  state: Journal,
  report: Report,
  now: string,
  save: () => void,
) {
  const lines = [...report.rows, ...report.waits]
    .filter((r) => r.notice)
    .map(
      (r) =>
        `- ${r.task}: ${r.notice}. ${r.phase.next} Owner: ${r.phase.owner}. Since ${r.phase.since}.`,
    );
  for (const p of report.performance)
    if (p.investigate)
      lines.push(
        `- Investigate ${p.cohort}. Machine median ${p.machineMedianMinutes} minutes over ${p.samples} tasks. Longest observed wait: ${p.longestWait ? `${p.longestWait.task} ${p.longestWait.phase} (${p.longestWait.minutes} minutes)` : "unknown"}.`,
      );
  const spec = state.specIssues[state.epic];
  if (!spec?.number || (!lines.length && !state.incident)) return;
  const key = `<!-- avoozl-attention:${state.epic} -->`,
    body = [
      key,
      "",
      ...(lines.length ? lines : ["All observed incidents have cleared."]),
    ].join("\n"),
    signature = hash(body);
  if (state.incident === signature) return;
  const path = `repos/${state.tracking}/issues`,
    comments = hub.list<{ id: number; body: string; user: { login: string } }>(
      `${path}/${spec.number}/comments`,
    ),
    comment = comments.find(
      (c) =>
        c.body.split("\n")[0] === key &&
        hub.writer(state.tracking, c.user.login),
    );
  if (comment) {
    if (comment.body !== body)
      hub.api(`${path}/comments/${comment.id}`, "PATCH", { body });
  } else if (state.incident?.startsWith("pending:"))
    throw Error(
      `Inspect the ambiguous incident notification on issue #${spec.number} (reserved ${state.incident.slice(8)}).`,
    );
  else {
    state.incident = `pending:${now}`;
    save();
    hub.api(`${path}/${spec.number}/comments`, "POST", { body });
  }
  state.incident = signature;
  save();
}
