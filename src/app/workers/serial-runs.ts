// Serial runs (workflow rule 23): one worker session works a run of tasks
// that one lease names, finishes each member as one commit holding its tick,
// and reports each member. The lease's `Member:` blocks (claims.ts) are the
// run; the claims cache holds them.
import { git } from "../git/git.ts";
import { tickedIn } from "../specs/spec-ticks.ts";
import { fail } from "../store/store.ts";
import { statusComplete } from "../../query.ts";
import {
  cachedOwnClaims,
  claimOf,
  leaseTextChanged,
  renewMembers,
  taskOfRef,
  type ClaimGitHub,
  type LeaseMember,
} from "./claims.ts";
import type { Store } from "../store/store.ts";

// A task as a run reads it: its ID, and the spec and repository it is in.
type RunTask = { id: string; planId?: string };
type RepositoryRef = { github?: string | null; root?: string | null };

// A claim, as far as a run reads it.
interface RunClaim {
  repository: string;
  spec: string;
  task: string;
  lease?: { members?: LeaseMember[] } | null;
}

// The task as the spec writes its ID (the lease's name for it).
const written = (task: RunTask) =>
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
  for (const member of members) {
    const current = data.tasks.find((t) => t.id === taskOfRef(spec, member.id));
    if (!current) return `${member.id} is no longer in the spec's task list`;
    if (leaseTextChanged({ task: member.task, done: member.done }, current))
      return `the text of ${member.id} changed since the run was claimed`;
    if (statusComplete(data, current.status))
      return `${member.id} was ticked on the done branch outside the run`;
    if (repository?.github && claimOf(store, repository.github, current.id))
      return `${member.id} holds its own claim branch`;
  }
  return null;
}

// What the worker has reported done in one attempt of a run: each member's
// commit and time, in order. A new attempt starts a new list.
export interface RunProgress {
  done: { id: string; commit: string; at: string }[];
}
const progressKey = (taskId: string, attempt: number) =>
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

// A worktree's HEAD, and whether it holds uncommitted changes.
async function head(root: string) {
  const [commit, dirty] = await Promise.all([
    git(root, ["rev-parse", "HEAD"]),
    git(root, ["status", "--porcelain"]),
  ]);
  return { commit: commit.trim(), clean: !dirty.trim() };
}

// A report on a run, for a worker session bound to its first member
// (`input.taskId`); `input.member` names the member the report is for.
// `report` sends a report for the first member to plans_report's own check.
//
// - done on a member before the last: checks that its commit holds its tick
//   and every tick before it, and records it, which restarts the time box.
// - done on the last member: the first member's done report, once every tick
//   is on the commit.
// - blocked on a member whose commit is not there yet, after the previous
//   member's commit: shortens the run to the members before it (rule 23.10),
//   which then land.
// - any other blocked report holds the whole run (rule 23.11).
export async function reportRun<R>(
  store: Store,
  github: ClaimGitHub | null | undefined,
  input: Record<string, unknown>,
  {
    task,
    attempt,
    report,
  }: {
    task: RunTask;
    attempt: number;
    report: (input: Record<string, unknown>) => Promise<R>;
  },
) {
  const { member, ...rest } = input,
    claim = runClaim(store, String(member)),
    members = claim?.lease?.members ?? [],
    lead = written(task),
    order = [lead, ...members.map((m) => m.id)],
    index = order.indexOf(String(member));
  if (!claim || claim.task !== task.id || index < 0)
    return fail(`${member} is not in the run of ${task.id}.`, 409);
  if (input.kind !== "done" && input.kind !== "blocked") return report(rest);
  const progress = runProgress(store, task.id, attempt),
    worktree = store.get<{ path?: string }>("task_worktrees", task.id)?.path;
  if (!worktree) return fail(`${task.id} has no worktree.`, 409);
  if (index > progress.done.length)
    return fail(
      `Report ${order[progress.done.length]} first: a run's members report in order.`,
      409,
    );
  const here = await head(worktree);
  if (input.kind === "blocked") {
    const previous = progress.done[index - 1]?.commit;
    // The first member, or a member with work of its own already committed,
    // holds the whole run.
    if (index === 0 || index < progress.done.length || previous !== here.commit)
      return report({ ...rest, kind: "blocked" });
    if (!github) return fail("Shortening a run needs GitHub.", 409);
    const kept = members.slice(0, index - 1);
    await renewMembers(store, github, claim.repository, task.id, kept);
    return report({
      taskId: task.id,
      kind: "done",
      commit: here.commit,
      text: `${input.text ?? ""}`.trim() || `Run shortened before ${member}.`,
    });
  }
  if (!here.clean)
    return fail(
      "The worktree has uncommitted changes. Commit the member's work and its tick, then report.",
      409,
    );
  const spec = task.planId ?? "",
    ticked = tickedIn(worktree, spec),
    missing = order.slice(0, index + 1).filter((id) => !ticked?.has(id));
  if (missing.length)
    return fail(
      `Commit ${here.commit.slice(0, 12)} does not tick ${missing.join(", ")} in the spec's task list. Commit each member's tick with its work.`,
      409,
    );
  const done = [
    ...progress.done.slice(0, index),
    { id: String(member), commit: here.commit, at: new Date().toISOString() },
  ];
  if (index === order.length - 1) {
    const reported = await report({ ...rest, commit: here.commit });
    store.setMeta(progressKey(task.id, attempt), { done });
    return reported;
  }
  store.setMeta(progressKey(task.id, attempt), { done });
  return { member, done: done.length, of: order.length, commit: here.commit };
}
