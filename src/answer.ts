import { answerThread, type ThreadComment } from "./commands.ts";
import { bind, type Epic, type Evaluation } from "./gate.ts";
import type { Issue } from "./github.ts";

/** The parts of a workflow event payload the answers read. */
export interface Payload {
  issue?: { number: number; body?: string | null };
}
const specOf = (body?: string | null) =>
  /^<!-- avoozl-spec:(\S+) -->$/m.exec(body ?? "")?.[1];

/**
 * GP9.3, GP9.5: the workflow's writes before it evaluates the gate. Each
 * run rereads every thread, so an event whose run was skipped is still
 * answered by the next one.
 */
export function answer(e: Evaluation, payload: Payload) {
  // An event's spec loads even when it has no open PR.
  const spec = specOf(payload.issue?.body);
  if (spec) e.specs.add(spec);
  const epics = e.epics();
  // The gate reports unreadable state, so nothing is answered from it.
  if (epics instanceof Error) return { answers: [], unstopped: [] };
  return { unstopped: unstop(e, epics), answers: commands(e, epics) };
}

/**
 * Spec issues live in the tracker, so only the tracker's own run answers
 * them, and every destination's run answers its task PRs.
 */
const tracks = (e: Evaluation) =>
  e.dest.toLowerCase() === e.g.repo.toLowerCase();

/** GP9.3: answers each command on a spec issue or open task PR once. */
function commands(e: Evaluation, epics: Epic[]) {
  const { hub, policy } = e.g,
    out: ReturnType<typeof answerThread> = [];
  function thread(
    repo: string,
    number: number,
    url: string,
    spec: string,
    epic: Epic,
  ) {
    // Without the App's ID its own answers can't be told apart.
    const app = hub.gateAppId(repo);
    if (app === undefined) return;
    const tasks = epic.report.rows
      .filter((r) => r.spec === spec)
      .map((r) => r.definition);
    out.push(
      ...answerThread(
        hub,
        { repo, number, url, spec, tasks },
        hub.list<ThreadComment>(`repos/${repo}/issues/${number}/comments`),
        {
          runner: policy.runner,
          writer: (r, login) => e.writer(r, login),
          app,
          finished: (task) => !!epic.state.tasks[task]?.finished,
        },
      ),
    );
  }
  if (tracks(e))
    for (const epic of epics)
      for (const i of epic.report.trackingIssues)
        if (i.spec)
          thread(
            e.g.repo,
            i.number,
            `https://github.com/${e.g.repo}/issues/${i.number}`,
            i.spec,
            epic,
          );
  for (const p of e.openPulls()) {
    // ES3.4: a stacked PR's commands count as for any task PR.
    const d = e.destination(p),
      found = d && bind(epics, p, d);
    if (found?.row)
      thread(e.dest, p.number, p.html_url, found.row.spec, found.epic);
  }
  return out;
}

/**
 * GP9.5: removes the paused label from a spec issue when the person who
 * last added it can't write, with one reply. A writer's label stays, and
 * the pass pauses the spec and its child specs, so their task PRs' gates
 * fail in this run.
 */
function unstop(e: Evaluation, epics: Epic[]) {
  if (!tracks(e)) return [];
  const { hub } = e.g,
    repo = e.g.repo,
    removed: number[] = [],
    paused = hub.labels.paused;
  const numbers = new Set(
    epics.flatMap((x) =>
      x.report.trackingIssues.flatMap((i) => (i.spec ? [i.number] : [])),
    ),
  );
  for (const n of numbers) {
    const issue = hub.api<Issue>(`repos/${repo}/issues/${n}`);
    if (!hub.stopped(issue)) continue;
    const by = hub
      .list<{
        event: string;
        label?: { name: string };
        actor: { login: string } | null;
      }>(`repos/${repo}/issues/${n}/events`)
      .filter((x) => x.event === "labeled" && x.label?.name === paused)
      .at(-1)?.actor?.login;
    if (!by || e.writer(repo, by)) continue;
    hub.api(
      `repos/${repo}/issues/${n}/labels/${encodeURIComponent(paused)}`,
      "DELETE",
    );
    hub.api(`repos/${repo}/issues/${n}/comments`, "POST", {
      body: `Avoozl removed \`${paused}\`, because ${by} can't write to this repository. Only a writer can stop a spec.`,
    });
    removed.push(n);
  }
  return removed;
}
