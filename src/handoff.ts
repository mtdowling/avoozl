import { authorize, owns } from "./identity.ts";
import { claims, releaseClaim } from "./claims.ts";
import { type Context } from "./pass.ts";
import { target } from "./policy.ts";
import { branchName } from "./branch.ts";
import { refreshChecklist } from "./checklist.ts";
import type { GitHub } from "./github.ts";
import { removedTasks } from "./removed.ts";
export function handoff(
  c: Context,
  mode: "inspect" | "pause" | "resume" | "release" | "refresh",
) {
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
      const specIssue = issues.find((i) => i.spec === t.spec)?.number,
        site = specIssue && { specIssue, task: t.id, issue };
      let claim = site ? claims(c.hub, c.repo, site).current : undefined;
      if (
        mode === "release" &&
        site &&
        attempt?.claim &&
        owns(c, attempt) &&
        claim?.id === attempt.claim &&
        !claim.released
      ) {
        releaseClaim(c.hub, c.repo, site, claim);
        claim = { ...claim, released: true };
      }
      const active = !!claim && !claim.released,
        ours = !!claim && !!attempt?.claim && claim.id === attempt.claim;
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
  if (mode === "resume") {
    if (!state.paused) throw Error("The epic is already enabled.");
    if (
      c.plan.diagnostics.length ||
      c.plan.specs.some((n) => !c.approvals[n]) ||
      issues.some((i) => !i.ready) ||
      tasks.some((t) => t.foreign)
    )
      throw Error(
        "Verify merged specs, stop labels and foreign claims before resuming.",
      );
    for (const t of tasks)
      if (
        t.claim?.released &&
        state.tasks[t.task]?.attempt &&
        !state.tasks[t.task].finished
      )
        delete state.tasks[t.task].attempt;
    state.paused = false;
    c.ledger.save(snapshot, state, c.tip, specs);
  }
  // RC2.3: one open PR read per destination base.
  const pulls = new Map<string, ReturnType<GitHub["taskPulls"]>>();
  const removed = removedTasks(
    c.hub,
    c.repo,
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
  return {
    epic: c.plan.name,
    paused: state.paused ?? false,
    issues,
    tasks,
    removed,
    ...(mode === "refresh" ? { refreshed } : {}),
  };
}
