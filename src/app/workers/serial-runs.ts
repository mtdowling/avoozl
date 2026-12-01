// Serial runs (workflow rule 23): one worker session works a run of tasks
// that one lease names, finishes each member as one commit holding its tick,
// and reports each member. The lease's `Member:` blocks (claims.ts) are the
// run; the claims cache holds them.
import { statusComplete } from "../../query.ts";
import {
  cachedOwnClaims,
  claimOf,
  leaseTextChanged,
  taskOfRef,
  type LeaseMember,
} from "./claims.ts";
import type { Store } from "../store/store.ts";

// A task as a run reads it: its ID and the spec it is in.
export type RunTask = { id: string; planId?: string };
type RepositoryRef = { github?: string | null; root?: string | null };

// A claim, as far as a run reads it.
export interface RunClaim {
  repository: string;
  spec: string;
  task: string;
  lease?: { members?: LeaseMember[] } | null;
}

// The task as the spec writes its ID (the lease's name for it).
export const written = (task: RunTask) =>
  task.planId && task.id.startsWith(`${task.planId}.`)
    ? task.id.slice(task.planId.length + 1)
    : task.id;

const writtenClaim = (claim: { spec: string; task: string }) =>
  written({ id: claim.task, planId: claim.spec });

// The later members of the run this runner holds for `task`, in order.
export const runMembers = (
  store: Pick<Store, "getMeta">,
  repository: RepositoryRef | null | undefined,
  task: RunTask,
) =>
  (repository?.github &&
    claimOf(store, repository.github, task.id)?.lease?.members) ||
  [];

// The claim whose run `id` (as the spec writes it) belongs to: as its first
// member, or as a later one.
export function runClaim(
  store: Pick<Store, "getMeta">,
  id: string,
): RunClaim | null {
  const claims: RunClaim[] = cachedOwnClaims(store);
  return (
    claims.find(
      (claim) =>
        claim.lease?.members?.length &&
        (writtenClaim(claim) === id ||
          claim.lease.members.some((m) => m.id === id)),
    ) ?? null
  );
}

// The first member's task and the later ones' IDs as the store holds them,
// which a landing entry names (rule 23.13).
export const runTaskIds = (
  store: Pick<Store, "getMeta">,
  repository: RepositoryRef | null | undefined,
  task: RunTask,
) => [
  task.id,
  ...runMembers(store, repository, task).map((member) =>
    taskOfRef(task.planId ?? task.id, member.id),
  ),
];

// The first member of the run that a task belongs to as a later member, or
// the task itself when it is no later member (rule 23.16).
export function runLead<T extends RunTask>(
  store: Pick<Store, "getMeta" | "read">,
  task: T,
) {
  const claim = runClaim(store, written(task));
  if (
    !claim ||
    claim.spec !== (task.planId ?? task.id) ||
    claim.task === task.id
  )
    return task;
  return store.read().tasks.find((t) => t.id === claim.task) ?? task;
}

// The first later member that holds its run (rules 23.6 and 23.7), as the
// reason a person reads, or null: its text changed since the lease recorded
// it, it was ticked on the done branch outside the run, or it holds its own
// claim branch.
export function memberHold(
  members: {
    id: string;
    changed: boolean;
    ticked: boolean;
    claimed: boolean;
  }[],
) {
  for (const member of members) {
    if (member.changed)
      return `the text of ${member.id} changed since the run was claimed`;
    if (member.ticked)
      return `${member.id} was ticked on the done branch outside the run`;
    if (member.claimed) return `${member.id} holds its own claim branch`;
  }
  return null;
}

// Why a run may not land, or null (rules 23.6 and 23.7): a member whose text
// changed since the lease recorded it (15.10), a member ticked on the done
// branch outside the run, or a member that holds its own claim branch. One
// reason, for the one Needs you row.
export function runHold(
  store: Pick<Store, "getMeta" | "read">,
  repository: RepositoryRef | null | undefined,
  task: RunTask & { title?: string; acceptance?: unknown },
) {
  const claim = repository?.github
    ? claimOf(store, repository.github, task.id)
    : null;
  const members = claim?.lease?.members;
  if (!claim || !members?.length) return null;
  const data = store.read(),
    spec = task.planId ?? task.id,
    now = data.tasks.find((t) => t.id === task.id) ?? task;
  if (leaseTextChanged(claim.lease, now))
    return `the text of ${written(task)} changed since the run was claimed`;
  return memberHold(
    members.map((member) => {
      const current = data.tasks.find(
        (t) => t.id === taskOfRef(spec, member.id),
      );
      return {
        id: member.id,
        changed:
          !current ||
          leaseTextChanged({ task: member.task, done: member.done }, current),
        ticked: Boolean(current && statusComplete(data, current.status)),
        claimed: Boolean(
          current &&
            repository?.github &&
            claimOf(store, repository.github, current.id),
        ),
      };
    }),
  );
}

// What the worker has reported done in one attempt of a run: each member's
// commit and time, in order. A new attempt starts a new list.
export interface RunProgress {
  done: { id: string; commit: string; at: string }[];
}
export const progressKey = (taskId: string, attempt: number) =>
  `serial-run:${taskId}:${attempt}`;
export const runProgress = (
  store: Pick<Store, "getMeta">,
  taskId: string,
  attempt: number,
) =>
  store.getMeta<RunProgress>(progressKey(taskId, attempt)) ?? {
    done: [],
  };

// When an attempt's time box starts (rule 23.9): its start, or the newest
// member's done report.
export function boxStart(
  store: Pick<Store, "getMeta">,
  binding: { taskId: string; attempt: number; boundAt: string },
) {
  const at = runProgress(store, binding.taskId, binding.attempt).done.at(
    -1,
  )?.at;
  return Math.max(Date.parse(binding.boundAt), at ? Date.parse(at) : 0);
}

// The run a task starts, for the views: its members in order and how many
// the worker has reported done in its attempt, or null.
export function runView(
  store: Pick<Store, "getMeta">,
  task: RunTask,
  attempt = 1,
) {
  const claim = cachedOwnClaims(store).find(
    (c: RunClaim) =>
      c.task === task.id &&
      c.spec === (task.planId ?? task.id) &&
      c.lease?.members?.length,
  );
  if (!claim?.lease?.members) return null;
  const reported = new Set(
      runProgress(store, task.id, attempt).done.map((d) => d.id),
    ),
    ids = [written(task), ...claim.lease.members.map((m) => m.id)];
  return {
    members: ids.map((id) => ({ id, done: reported.has(id) })),
    done: reported.size,
  };
}

// The part of a worker brief that names the run (rule 23.9): every member in
// order with its done bullets, and the command that reports each one.
export function runNotes(
  task: RunTask & { title?: string; acceptance?: unknown },
  members: LeaseMember[],
  report: (id: string) => string,
) {
  if (!members.length) return [];
  const bullets = (done: unknown[]) =>
    done.map((bullet) => `   - ${String(bullet)}`);
  const all = [
    {
      id: written(task),
      task: task.title || task.id,
      done: Array.isArray(task.acceptance) ? task.acceptance : [],
    },
    ...members,
  ];
  return [
    `This task starts a serial run of ${all.length} tasks. Work them in this order in one worktree. Finish each one as one commit that also ticks its box in the spec's task list, then report it before you start the next. Do not report a task whose commit lacks its tick.`,
    ...all.flatMap((member, index) => [
      `${index + 1}. ${member.id}: ${member.task}`,
      ...bullets(member.done),
      `   Report: ${report(member.id)}`,
    ]),
  ];
}
