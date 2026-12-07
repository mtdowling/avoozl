import {
  GitHubHttpError,
  type GitHub,
  type PullFact,
  type QueueRule,
} from "./github.ts";
import type { Destination, Policy } from "./policy.ts";

/** MQ1.3: the setting a queue rule differs on, or nothing when it can land. */
export function queueMismatch(
  rule: QueueRule,
  d: Pick<Destination, "base" | "method">,
) {
  if (rule.grouping_strategy !== "ALLGREEN")
    return `The merge_queue rule on ${d.base} has grouping_strategy ${rule.grouping_strategy}. Set it to ALLGREEN so every queued commit passes its checks.`;
  if (rule.merge_method.toLowerCase() !== d.method)
    return `The merge_queue rule on ${d.base} has merge_method ${rule.merge_method}, and the destination's method is ${d.method}. Make them match.`;
}

/** GP7.2, MQ4.1: whether the base's rules hold an armed auto-merge. */
export function covered(
  hub: GitHub,
  d: Destination,
  cache = new Map<string, boolean>(),
) {
  const key = `${d.repository}:${d.base}`.toLowerCase();
  if (!cache.has(key)) {
    // MQ4.1: a queue base's rules cover it in place of GP7.1's strict checks.
    // A rule MQ1.3 refuses keeps GP7.1, and the landing's policy row holds it.
    const gate = hub.gateRule(d.repository, d.base),
      queue = gate && hub.queueRule(d.repository, d.base);
    cache.set(
      key,
      !!gate &&
        (queue && !queueMismatch(queue, d)
          ? hub.queueBypassFree(d.repository, d.base)
          : gate === "strict" && hub.strictBase(d.repository, d.base)),
    );
  }
  return cache.get(key)!;
}

/** GP9.1: only opted-in squash destinations hand their line to Actions. */
export function workflowUpdates(
  p: Policy,
  d: Destination,
  from = d.repository,
) {
  return (
    d.method === "squash" &&
    from.toLowerCase() === d.repository.toLowerCase() &&
    p.workflowBranchUpdates?.some((key) => {
      const dest = p.repositories[key];
      return (
        dest.repository.toLowerCase() === d.repository.toLowerCase() &&
        dest.base === d.base
      );
    }) === true
  );
}

export interface BranchUpdate {
  repository: string;
  base: string;
  baseHead: string;
  number: number;
  head: string;
}
export interface UpdateCandidate extends BranchUpdate {
  state: "hold" | "update";
  progress: boolean;
}

/** Called in the pass's delivery order, after it resolves the managed PR. */
export function updateCandidate(
  d: Destination,
  p: PullFact,
  progress: boolean,
): UpdateCandidate | undefined {
  if (
    !p.open ||
    p.draft ||
    p.changes ||
    p.mergeable === false ||
    !p.baseHead ||
    p.failed.some((n) => n !== "avoozl/gate")
  )
    return;
  const ci = (name: string) =>
    name !== "avoozl/gate" && d.checks.includes(name);
  // GitHub answers null while it computes mergeability; the write rechecks.
  if (p.behind && (p.missing.some(ci) || p.pending?.some(ci))) return;
  if (!p.behind && (!p.incorporated || (!p.missing.some(ci) && !p.autoMerge)))
    return;
  return {
    repository: d.repository,
    base: d.base,
    baseHead: p.baseHead,
    number: p.number,
    head: p.head,
    progress,
    state: p.behind ? "update" : "hold",
  };
}

/** A holder in any epic blocks its base. A progress update follows all tasks. */
export function nextBranchUpdates(
  candidates: UpdateCandidate[],
  repository: string,
): BranchUpdate[] {
  const lines = Map.groupBy(
    candidates.filter(
      (c) => c.repository.toLowerCase() === repository.toLowerCase(),
    ),
    (c) => c.base,
  );
  const updates: BranchUpdate[] = [];
  for (const line of lines.values()) {
    if (line.some((c) => c.state === "hold")) continue;
    const { state, progress, ...update } =
      line.find((c) => !c.progress) ?? line[0];
    updates.push(update);
  }
  return updates;
}

const pause = (ms: number) =>
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

/** Check both ends again after the evaluation and pin the write to the head. */
export function applyBranchUpdate(hub: GitHub, u: BranchUpdate, wait = pause) {
  type Ref = { sha: string; ref: string; repo: { full_name: string } | null };
  // A PR's base.sha is the base when its head last moved, so read the branch.
  const baseMoved = () => hub.ref(u.repository, u.base) !== u.baseHead;
  const current = () =>
    hub.api<{
      state: string;
      draft: boolean;
      base: Ref;
      head: Ref;
      mergeable: boolean | null;
    }>(`repos/${u.repository}/pulls/${u.number}`);
  let p = current();
  // GitHub computes mergeability after a base push; give it a few reads.
  for (let read = 1; p.mergeable === null && read < 3; read++) {
    wait(2000);
    p = current();
  }
  if (
    p.state !== "open" ||
    p.draft ||
    p.mergeable === false ||
    p.base.ref !== u.base ||
    p.head.sha !== u.head ||
    p.head.repo?.full_name.toLowerCase() !== u.repository.toLowerCase() ||
    baseMoved()
  )
    return false;
  try {
    hub.updateBranch(u.repository, u.number, u.head);
  } catch (e) {
    if (!(e instanceof GitHubHttpError) || e.status !== 422) throw e;
    const latest = current();
    if (latest.state !== "open" || latest.head.sha !== u.head || baseMoved())
      return false;
    throw e;
  }
  return true;
}
