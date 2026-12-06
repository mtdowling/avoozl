import { authorize, owns } from "./identity.ts";
import {
  attemptClaim,
  ClaimRefs,
  moveLive,
  released,
  storedGeneration,
  type LiveClaim,
} from "./claims.ts";
import { type Context } from "./pass.ts";
import { target } from "./policy.ts";
import { branchName } from "./branch.ts";
import { refreshChecklist } from "./checklist.ts";
import type { GitHub } from "./github.ts";
import { removedTasks, settleRemoved } from "./removed.ts";
const same = (a: string, b?: string) =>
  !!b && a.toLowerCase() === b.toLowerCase();
export function handoff(
  c: Context,
  mode: "inspect" | "pause" | "resume" | "release" | "refresh" | "prune",
  names: string[] = [],
) {
  if (names.length && mode !== "prune")
    throw Error("Name tasks only with --prune.");
  const snapshot = c.ledger.read(),
    state = structuredClone(snapshot.state),
    specs = Object.fromEntries(c.plan.tasks.map((t) => [t.id, t.spec]));
  if (mode !== "inspect") authorize(c);
  if (mode === "pause") {
    state.paused = true;
    for (const p of [
      ...Object.values(state.tasks).map((t) => t.phase),
      ...Object.values(state.finalWaits ?? {}),
    ])
      if (p) delete p.prWaitSince;
    c.ledger.save(snapshot, state, c.tip, specs);
  }
  if (mode === "release" && (!state.paused || !c.session))
    throw Error("Pause the epic and specify the releasing session.");
  const refreshed: number[] = [];
  // IS5.10: one read of the tracker's claim refs.
  const refs = new ClaimRefs(c.hub, c.repo),
    drop: LiveClaim[] = [];
  // IS9.5: a paused epic gets no writing pass, so a resume or a release
  // moves its live claim comments to claim refs before reading claims.
  let moved = false;
  if (mode === "resume" || mode === "release")
    for (const t of c.plan.tasks)
      if (moveLive(c.hub, c.repo, refs, t.spec, state.tasks[t.id]))
        moved = true;
  const issues = c.plan.specs.map((spec) => {
    const i = c.hub.trackingIssue(
      c.repo,
      `<!-- avoozl-spec:${spec} -->`,
      state.specIssues[spec]?.number,
    );
    const owners = i?.assignees.map((a) => a.login) ?? [];
    const stopped = !!i && c.hub.stopped(i);
    // RC1.2-RC1.4: a refresh edits a changed checklist and writes nothing
    // else. It reads no PR, so its lines keep the PRs they show.
    if (mode === "refresh" && i && !stopped) {
      const body = refreshChecklist(
        i.body ?? "",
        c.plan,
        spec,
        state,
        c.repo,
        (id) => !!state.tasks[id]?.finished,
      );
      if (body !== i.body) {
        c.hub.updateIssue(c.repo, i.number, { body });
        refreshed.push(i.number);
      }
    }
    return {
      spec,
      number: i?.number,
      owners,
      stopped,
      ready: !stopped,
    };
  });
  const tasks = c.plan.tasks
    .filter((t) => !t.linked)
    .map((t) => {
      const dest = target(c.policy, t.id, t.repo),
        attempt = state.tasks[t.id]?.attempt,
        branch =
          attempt?.assignment.branch ??
          branchName(dest, t.spec, t.key ?? t.id, c.login),
        head = c.hub.ref(dest.repository, branch),
        issue = state.tasks[t.id]?.issue;
      const rec = state.tasks[t.id];
      let claim = refs.current(t.spec, t.id, rec).current;
      // IS5.3: a release records the claim on the state, then deletes its ref.
      if (
        mode === "release" &&
        attempt?.claimSha &&
        owns(c, attempt) &&
        claim?.sha === attempt.claimSha
      ) {
        rec!.released = released(claim, undefined, c.now);
        drop.push(...refs.of(t.spec, t.id).filter((l) => l.sha === claim!.sha));
        claim = { ...claim, released: true };
      }
      const active = !!claim && !claim.released,
        ours = !!claim && !!attempt?.claimSha && claim.sha === attempt.claimSha;
      return {
        task: t.id,
        spec: t.spec,
        approval: c.approvals[t.spec],
        destination: dest,
        branch,
        head,
        claim: claim
          ? {
              generation: claim.generation,
              login: claim.login,
              released: claim.released,
            }
          : null,
        session: attempt?.session ?? null,
        actor: attempt ? (attempt.actor ?? c.policy.runner) : null,
        run: attempt?.run ?? null,
        verified: state.tasks[t.id]?.finished ?? null,
        next: active
          ? ours
            ? "Current holder must finish or explicitly release."
            : "Wait for the other holder to release."
          : "Eligible for handoff after verifying the owner.",
        // A verified landing's leftover claim holds nothing to hand off.
        foreign: !!active && !ours && !state.tasks[t.id]?.finished,
      };
    });
  // A resume saves its moved claims with the rest of its state below.
  if (drop.length || (moved && mode === "release")) {
    c.ledger.save(snapshot, state, c.tip, specs);
    for (const l of drop) refs.remove(l);
  }
  if (mode === "resume") {
    if (!state.paused) throw Error("The epic is already enabled.");
    if (
      c.plan.diagnostics.length ||
      c.plan.specs.some((n) => !c.approvals[n]) ||
      issues.some((i) => !i.ready) ||
      tasks.some((t) => t.foreign)
    )
      throw Error(
        "Verify merged specs, paused labels and foreign claims before resuming.",
      );
    for (const t of tasks) {
      const rec = state.tasks[t.task],
        at = rec?.attempt;
      if (!t.claim?.released || !at || rec.finished) continue;
      // IS5.9: a claim whose ref vanished counts past its generation too.
      const gen = storedGeneration(at);
      if (gen > (rec.released?.generation ?? 0))
        rec.released = released(attemptClaim(at), "vanished", c.now);
      delete rec.attempt;
    }
    state.paused = false;
    c.ledger.save(snapshot, state, c.tip, specs);
  }
  // RC2.3: one open PR read per destination base.
  const pulls = new Map<string, ReturnType<GitHub["taskPulls"]>>();
  const removed = removedTasks(
    c.hub,
    refs,
    c.policy,
    c.plan,
    state,
    snapshot,
    (d) => {
      const key = `${d.repository}:${d.base}`.toLowerCase();
      if (!pulls.has(key)) pulls.set(key, c.hub.taskPulls(d));
      return pulls.get(key)!;
    },
  );
  // RC3.4, RC4.3-RC4.4: a prune releases removed tasks with no work, or
  // each named one with or without work, and leaves the pause as it was.
  const pruned: string[] = [],
    actions: string[] = [];
  if (mode === "prune") {
    if (names.length && (!c.session || same(c.login, c.policy.runner)))
      throw Error("Only a person's session prunes a removed task by name.");
    for (const n of names)
      if (c.plan.tasks.some((t) => t.id === n))
        throw Error(`${n} is still in the plan.`);
      else if (!removed.some((r) => r.task === n))
        throw Error(`${n} isn't a removed task.`);
    let snap = snapshot;
    for (const r of removed)
      if (names.length ? names.includes(r.task) : !r.work) {
        actions.push(
          ...settleRemoved(c, refs, state, r, true, () => {
            snap = c.ledger.save(snap, state, c.tip, specs);
          }),
        );
        pruned.push(r.task);
      }
  }
  return {
    epic: c.plan.name,
    paused: state.paused ?? false,
    issues,
    tasks,
    removed: removed.filter((r) => !pruned.includes(r.task)),
    ...(mode === "refresh" ? { refreshed } : {}),
    ...(mode === "prune" ? { pruned, actions } : {}),
  };
}
