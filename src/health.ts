import type { Journal, Phase, TaskState } from "./state.ts";
import { generationOf } from "./claims.ts";
import { requiredChecks, type Policy } from "./policy.ts";
const minute = 60000;
// IS2.3: an unattended epic writes its heartbeat at most once an hour, and
// monitor alerts after two hours without one.
export const heartbeatMinutes = 60;
const prWaits = new Set(["checks", "base-update", "repair", "landing"]);
// IS2.2: the next check time derives from the pass time, so a row reports
// it and the stored phase leaves it out. IS3.2: so do the owner and next
// step, which a pass rebuilds and which can carry runner or error text.
export type Scheduled = Phase & { owner: string; next: string; until: string };
export function unscheduled({
  until: _until,
  owner: _owner,
  next: _next,
  ...p
}: Scheduled): Phase {
  return p;
}
export function phase(
  existing: Phase | undefined,
  kind: string,
  owner: string,
  next: string,
  now: string,
  interval: number,
  head?: string,
  observed?: string,
): Scheduled {
  const same = existing?.kind === kind && existing?.head === head;
  const since = same ? existing.since : (observed ?? now);
  return {
    kind,
    owner,
    next,
    since,
    prWaitSince: prWaits.has(kind) ? (existing?.prWaitSince ?? now) : undefined,
    head,
    last: observed ?? (same ? existing.last : since),
    until: new Date(Date.parse(now) + interval * minute).toISOString(),
  };
}
export const minutes = (from: string, to: string) =>
  Math.max(0, Date.parse(to) - Date.parse(from)) / minute;
export function alarm(p: Phase, now: string, policy: Policy) {
  const age = minutes(p.since, now);
  const stalled = 30 + policy.sweepMinutes;
  if (
    p.prWaitSince &&
    Date.parse(p.prWaitSince) < Date.parse(p.since) &&
    minutes(p.prWaitSince, now) >= stalled
  )
    return `PR stalled across phase or head changes since ${p.prWaitSince}`;
  switch (p.kind) {
    case "ready":
    case "dispatch-unknown":
      return age >= 20 ? `${p.kind} overdue` : null;
    case "checks":
    case "base-update":
    case "repair":
    case "landing":
    case "claim":
      return age >= stalled ? `${p.kind} stalled` : null;
    case "human-host":
    case "human-review":
    case "manual":
    case "human-merge":
      return age >= policy.reminderMinutes
        ? `${p.kind} reminder ${Math.floor(age / policy.reminderMinutes)}`
        : null;
    case "running":
      return age >= Math.max(30, 3 * policy.sweepMinutes)
        ? "worker progress needs inspection"
        : null;
    case "conflict":
    case "repair-failed":
    case "review-cap":
    case "configuration":
    case "policy":
      return p.kind;
    default:
      return null;
  }
}
export function recordPhase(t: TaskState, p: Scheduled, now: string) {
  const old = t.phase;
  if (old && (old.kind !== p.kind || old.head !== p.head)) {
    const end = new Date(
      Math.max(
        Date.parse(old.since),
        Math.min(Date.parse(now), Date.parse(p.since)),
      ),
    ).toISOString();
    (t.history ??= []).push({ kind: old.kind, since: old.since, end });
    if (old.kind.startsWith("human") || old.kind === "manual")
      t.humanMs = (t.humanMs ?? 0) + minutes(old.since, end) * minute;
  }
  t.phase = unscheduled(p);
}

export function heartbeat(
  last: string | undefined,
  now: string,
  policy: Pick<Policy, "unattended">,
  active = true,
  started?: string,
) {
  const since = last ?? started;
  const missed = since
    ? Math.floor(minutes(since, now) / heartbeatMinutes)
    : null;
  return {
    active: active && policy.unattended,
    missed,
    overdue: active && policy.unattended && (missed === null || missed >= 2),
    last: last ?? null,
  };
}
function quantile(sorted: number[], q: number) {
  if (!sorted.length) return null;
  const i = (sorted.length - 1) * q;
  return (
    sorted[Math.floor(i)] +
    (sorted[Math.ceil(i)] - sorted[Math.floor(i)]) * (i % 1)
  );
}
function waitSummary(tasks: TaskState[]) {
  const summarize = (duration: (task: TaskState) => number | null) => {
    const values = tasks
      .map(duration)
      .filter((n): n is number => n !== null)
      .sort((a, b) => a - b);
    return { samples: values.length, medianMinutes: quantile(values, 0.5) };
  };
  const observed = (kind: string) =>
    summarize((task) => {
      const phases = task.history?.filter((p) => p.kind === kind);
      return phases?.length
        ? phases.reduce((n, p) => n + minutes(p.since, p.end), 0)
        : null;
    });
  return {
    landings: tasks.length,
    firstLanding: tasks[0]?.finished?.at ?? null,
    lastLanding: tasks.at(-1)?.finished?.at ?? null,
    readyToDispatch: summarize((task) => {
      const sent =
        task.firstDispatch ??
        (task.attempt && generationOf(task.attempt.assignment) === 1
          ? task.attempt.requested
          : undefined);
      return task.ready && sent ? minutes(task.ready, sent) : null;
    }),
    checks: observed("checks"),
    review: observed("human-review"),
  };
}
function machineTimes(tasks: TaskState[]) {
  return tasks
    .map((t) =>
      Math.max(
        0,
        minutes(t.ready!, t.finished!.at) - (t.humanMs ?? 0) / minute,
      ),
    )
    .sort((a, b) => a - b);
}
export function performance(s: Journal, policy: Policy) {
  const rows = Object.values(s.tasks)
      .filter((t) => t.ready && t.finished && t.attempt)
      .sort((a, b) => a.finished!.at.localeCompare(b.finished!.at)),
    groups = Map.groupBy(rows, (t) => {
      const d = t.attempt!.assignment.destination;
      return JSON.stringify([
        d.repository.toLowerCase(),
        d.base,
        requiredChecks(d).sort(),
        d.reviews,
        [...d.reviewers].sort(),
        Object.entries(d.reviewRoles)
          .sort()
          .map(([role, names]) => [role, [...names].sort()]),
        d.landing,
      ]);
    });
  return [...groups.values()].map((all) => {
    const d = all[0].attempt!.assignment.destination;
    const recent = all.slice(-10),
      previous = all.slice(-20, -10),
      machine = machineTimes(recent),
      median = quantile(machine, 0.5)!;
    const baseline =
      policy.baselineMinutes !== undefined
        ? { source: "policy", minutes: policy.baselineMinutes }
        : previous.length === 10
          ? {
              source: "previous window",
              minutes: quantile(machineTimes(previous), 0.5)!,
            }
          : null;
    const waits = recent
      .flatMap((t) =>
        (t.history ?? [])
          .filter((w) => !w.kind.startsWith("human") && w.kind !== "manual")
          .map((w) => ({
            task: t.finished!.task,
            phase: w.kind,
            minutes: minutes(w.since, w.end),
          })),
      )
      .sort((a, b) => b.minutes - a.minutes);
    return {
      cohort: `${d.repository}:${d.base}:${requiredChecks(d).join(",")}:${d.reviews}`,
      reviewPolicy: {
        reviewers: d.reviewers,
        roles: d.reviewRoles,
        landing: d.landing,
      },
      samples: recent.length,
      waitWindows: {
        recent: waitSummary(recent),
        previous: waitSummary(previous),
      },
      baseline,
      longestWait: waits[0] ?? null,
      machineMedianMinutes: median,
      machineP90Minutes: quantile(machine, 0.9),
      endToEndMedianMinutes: quantile(
        recent
          .map((t) => minutes(t.ready!, t.finished!.at))
          .sort((a, b) => a - b),
        0.5,
      ),
      humanMinutes: recent.reduce((n, t) => n + (t.humanMs ?? 0) / minute, 0),
      firstPassRate:
        recent.filter((t) => !t.attempt!.repair).length / recent.length,
      investigate:
        recent.length === 10 &&
        baseline !== null &&
        median > 2 * baseline.minutes &&
        (baseline.source === "policy" ||
          median - baseline.minutes >= policy.sweepMinutes),
    };
  });
}
export function performanceNotices(groups: ReturnType<typeof performance>) {
  return groups
    .filter((p) => p.investigate)
    .map((p) => {
      const wait = p.longestWait;
      return `Investigate ${p.cohort}. Machine median ${p.machineMedianMinutes} minutes over ${p.samples} tasks, compared with ${p.baseline!.minutes} minutes (${p.baseline!.source}). Longest observed wait: ${wait ? `${wait.task} ${wait.phase} (${wait.minutes} minutes)` : "unknown"}.`;
    });
}
