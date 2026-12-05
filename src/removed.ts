import { claims, releaseClaim, type Comment } from "./claims.ts";
import { GitHubHttpError, type GitHub } from "./github.ts";
import { owns } from "./identity.ts";
import type { Context } from "./pass.ts";
import type { Plan } from "./plan.ts";
import { target, type Destination, type Policy } from "./policy.ts";
import { parseState, pullInto, type Journal, type Snapshot } from "./state.ts";
/** RC2.3: a task a revision removed that Avoozl still holds a claim or state for. */
export interface Removed {
  task: string;
  spec: string;
  claim: { generation: number; login: string; released: boolean } | null;
  branch: string | null;
  pull: string | null;
  /** RC2.2: its branch moved past the start, or an open PR has it as head. */
  work: boolean;
}
/**
 * RC2.1-RC2.5, RC5.2: the removed tasks of the specs still in the epic,
 * found from the state and spec issue comments the ledger read. Each with a
 * branch costs one branch read and shares one open PR read per destination.
 */
export function removedTasks(
  hub: GitHub,
  repo: string,
  policy: Policy,
  plan: Plan,
  state: Journal,
  snap: Pick<Snapshot, "comments" | "threads">,
  pulls: (d: Destination) => ReturnType<GitHub["taskPulls"]>,
): Removed[] {
  const inPlan = new Set(plan.tasks.map((t) => t.id)),
    found = new Map<string, string>();
  const add = (task: unknown, spec: string) => {
    if (typeof task === "string" && !inPlan.has(task) && !found.has(task))
      found.set(task, spec);
  };
  // A stored state belongs to the spec whose state comment holds it.
  for (const [key, c] of Object.entries(snap.comments ?? {})) {
    const r =
      key.startsWith("spec:") &&
      parseState<{ spec: string; tasks: object }>(c.body);
    if (r && plan.specs.includes(r.spec))
      for (const id of Object.keys(r.tasks ?? {})) add(id, r.spec);
  }
  const threads = new Map<string, { number: number; thread: Comment[] }>();
  for (const spec of plan.specs) {
    const number = state.specIssues[spec]?.number,
      thread = number ? snap.threads?.[number] : undefined;
    if (!number || !thread) continue;
    threads.set(spec, { number, thread });
    for (const c of thread)
      for (const kind of ["claim", "release"])
        if (c.body.includes(`<!-- avoozl:${kind} `))
          add(parseState<{ task?: unknown }>(c.body, kind)?.task, spec);
  }
  const out: Removed[] = [];
  for (const [task, spec] of found) {
    const rec = state.tasks[task];
    // RC2.5: a verified landing stays as stored.
    if (rec?.finished) continue;
    const site = threads.get(spec),
      held = site
        ? claims(hub, repo, { specIssue: site.number, task }, site.thread)
            .current
        : undefined,
      live = held && !held.released ? held : undefined;
    if (!rec && !live) continue;
    const a = rec?.attempt?.assignment,
      branch = a?.branch ?? live?.branch ?? null,
      start = a?.start ?? live?.start;
    let work = false,
      pull: string | null = null;
    if (branch) {
      const dest = a?.destination ?? only(policy, task);
      if (dest) {
        const head = hub.ref(dest.repository, branch);
        // ES3.4: an early start's PR targets the prerequisite's branch.
        pull =
          pulls(pullInto(dest, a)).find(
            (p) =>
              p.branch === branch &&
              p.repo.toLowerCase() ===
                (
                  rec?.attempt?.published?.repo ?? dest.repository
                ).toLowerCase(),
          )?.url ?? null;
        work = !!pull || (!!head && !!start && head !== start);
      }
    }
    out.push({
      task,
      spec,
      claim: held
        ? {
            generation: held.generation,
            login: held.login,
            released: held.released,
          }
        : null,
      branch,
      pull,
      work,
    });
  }
  return out.sort((x, y) => (x.task < y.task ? -1 : 1));
}
// A claim with no stored attempt names no destination, so it is found only
// where the policy has one.
function only(policy: Policy, task: string) {
  try {
    return target(policy, task);
  } catch {
    return undefined;
  }
}
/**
 * RC3.1-RC3.3, RC4.1-RC4.3, §D3, §D4: with `release`, drops a removed
 * task's stored state and releases its claim with reason `removed`.
 * Without it, keeps the claim, branch and PR, and once per task turns off
 * the auto-merge Avoozl armed. Either way a running worker is told to stop
 * once, by the pass that controls it. `save` keeps the state before any
 * other write, so a retry sends nothing twice. Returns the actions taken.
 */
export function settleRemoved(
  c: Context,
  state: Journal,
  r: Removed,
  release: boolean,
  save: () => void,
) {
  const actions: string[] = [],
    rec = state.tasks[r.task],
    at = rec?.attempt,
    remote = at?.host === "remote" && !!c.worker && !!at.run,
    controls =
      !!at &&
      (remote ||
        owns(c, at) ||
        (at.host === "adopted" &&
          (!c.session || c.land === r.task || c.land === "*")));
  const first = !!at && !rec.removed && (release || controls),
    armed = !release && first ? at.armed : undefined;
  if (release) delete state.tasks[r.task];
  else if (first) {
    rec.removed = c.now;
    delete at.armed;
  }
  if (release || first) save();
  if (first && at.ack) {
    if (remote) {
      c.worker!.call("stop", at.assignment, at.run, undefined, undefined, {
        reason: "removed",
      });
      actions.push(`Requested stop for ${r.task}`);
    } else if (at.host === "local")
      actions.push(
        `Tell session ${at.session} to stop its worker on ${r.task}, which a revision removed.`,
      );
  }
  // shortcut: only the auto-merge Avoozl armed is turned off; read the PR
  // when a person's own auto-merge on a removed task's PR must go too.
  if (armed)
    try {
      c.hub.disarmMerge(armed.id);
      actions.push(`Turned off auto-merge for ${r.task}`);
    } catch (e) {
      if (!(e instanceof GitHubHttpError)) throw e;
      actions.push(
        `GitHub refused to turn off auto-merge for ${r.task}: ${e.message}`,
      );
    }
  const specIssue = state.specIssues[r.spec]?.number;
  if (release && specIssue && r.claim && !r.claim.released)
    releaseClaim(
      c.hub,
      c.repo,
      { specIssue, task: r.task },
      r.claim,
      "removed",
    );
  if (release) actions.push(`Released ${r.task}, which a revision removed`);
  return actions;
}
/** RC2.4: the `conflict` wait's next step for a removed task with work. */
export const removedNotice = (r: Removed) =>
  `${r.task} was removed from ${r.spec}, but ${r.branch} has work${r.pull ? ` in ${r.pull}` : ""}. A person decides whether to keep it; Avoozl changes neither the branch nor the PR.`;
