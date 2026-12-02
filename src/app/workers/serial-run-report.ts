// A worker's report on a member of its serial run (workflow rule 23.9):
// the member's commit must hold its tick, and a blocked member with no
// commit shortens the run (23.10). Kept apart from serial-runs.ts, whose
// light reads many modules import, because it reads the worktree and the
// spec's ticks.
import { git } from "../git/git.ts";
import { tickedIn } from "../specs/spec-ticks.ts";
import { fail, type Store } from "../store/store.ts";
import { renewMembers, type ClaimGitHub } from "./claims.ts";
import {
  progressKey,
  runClaim,
  runProgress,
  written,
  type RunTask,
} from "./serial-runs.ts";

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
