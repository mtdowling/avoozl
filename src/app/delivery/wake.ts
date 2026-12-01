// Waking a task in a timed wait (stalled-workers SW6.5-SW6.7, §D9.3). At its
// wake time, or once a person woke it, the tick ends the wait unless a hold
// applies: it drops the lease's `Wait:` and `Reason:` lines with a renewal,
// and leaves the delivery for the planner, which opens one attempt in the
// same worktree after the guard. A held wait stays asleep and names its hold.
import { taskRepository } from "../../work-model.ts";
import { linePausedTaskIds } from "../flow/flow.ts";
import { stoppedSpecIds } from "../specs/label-filters.ts";
import { assigneeHolds } from "../specs/spec-assignee.ts";
import { listSessionBindings } from "../sessions/session-bindings.ts";
import {
  type ClaimGitHub,
  claimOf,
  leaseTextChanged,
  renewWait,
} from "../workers/claims.ts";
import { fail, type Store } from "../store/store.ts";
import type { Repository } from "../git/git.ts";
import type { Snapshot, Task } from "../../types.ts";
import {
  type Delivery,
  findTask,
  previousAttemptEnded,
  statusRead,
} from "./delivery.ts";

type Wait = NonNullable<Delivery["wait"]>;

// The GitHub name of a task's repository, or null for a local-only one.
function githubOf(store: Store, task: Task) {
  return (
    store.get<Repository & { github?: string | null }>(
      "repositories",
      taskRepository(task) ?? "",
    )?.github ?? null
  );
}

// What the holds read once per pass.
interface HoldFacts {
  data: Snapshot;
  autopilot: boolean;
  stopped: Set<string>;
  paused: Set<string>;
  assignees: Map<string, string>;
}

const holdFacts = (store: Store, autopilot: boolean): HoldFacts => {
  const data = store.read();
  return {
    data,
    autopilot,
    stopped: stoppedSpecIds(store),
    paused: linePausedTaskIds(store, data),
    assignees: assigneeHolds(store),
  };
};

// The first hold that keeps `task`'s wait asleep, in §D3's order, or null.
function waitHold(store: Store, task: Task, facts: HoldFacts) {
  const spec = task.planId ?? "",
    github = githubOf(store, task),
    lease = github ? claimOf(store, github, task.id)?.lease : null;
  if (facts.stopped.has(spec)) return "the spec is stopped";
  if (facts.paused.has(task.id)) return "Stop the line";
  if (!facts.autopilot) return "Autopilot is off";
  if (lease && !lease.released && leaseTextChanged(lease, task))
    return "the spec changed since the lease";
  if (task.needsReview || task.status === "draft")
    return "the spec is not approved";
  if (facts.assignees.has(spec))
    return "the spec issue is assigned to someone else";
  return null;
}

// Whether the newest worker attempt passed the guard (§D2): a session the
// tick reads must have ended before another attempt opens.
function attemptEnded(store: Store, taskId: string, now: number) {
  const binding = listSessionBindings(store)
    .filter((b) => b.taskId === taskId && b.role === "worker")
    .sort((a, b) => b.attempt - a.attempt)[0];
  return !binding || !statusRead(binding) || previousAttemptEnded(binding, now);
}

const sameWait = (a: Wait, b: Wait) => JSON.stringify(a) === JSON.stringify(b);

// The tick's wake step. For each waiting task whose wake time passed or that
// a person woke: a hold writes its name on the wait; otherwise, after the
// guard, a renewal drops the lease's wait lines, and the delivery leaves
// `waiting` for the planner with `woken` for the brief. A lease that cannot
// be renewed keeps the task waiting until a later pass. Returns the tasks
// woken and the renewals that failed.
export async function wakeWaiting(
  store: Store,
  github: ClaimGitHub | null | undefined,
  { autopilot, now = Date.now() }: { autopilot: boolean; now?: number },
) {
  const woken: string[] = [],
    errors: { repository: string; error: string }[] = [];
  const waiting = store
    .list<Delivery>("task_deliveries")
    .filter((d) => d.state === "waiting" && d.wait);
  if (!waiting.length) return { woken, errors };
  const facts = holdFacts(store, autopilot);
  for (const delivery of waiting) {
    const { hold: _held, ...wait } = delivery.wait as Wait,
      task = facts.data.tasks.find((t) => t.id === delivery.taskId);
    if (!task) continue;
    const due = Boolean(wait.wokenAt) || Date.parse(wait.until) <= now,
      hold = due ? waitHold(store, task, facts) : null,
      next = hold ? { ...wait, hold } : wait;
    if (hold || !due) {
      if (!sameWait(next, delivery.wait as Wait))
        store.transaction(() =>
          store.put("task_deliveries", { ...delivery, wait: next }),
        );
      continue;
    }
    if (!attemptEnded(store, task.id, now)) continue;
    const repository = githubOf(store, task),
      lease = repository ? claimOf(store, repository, task.id)?.lease : null;
    if (repository && lease?.wait && !lease.released) {
      if (!github) continue;
      try {
        await renewWait(store, github, repository, task.id, null, now);
      } catch (error) {
        errors.push({
          repository,
          error: error instanceof Error ? error.message : String(error),
        });
        continue;
      }
    }
    const at = new Date(now).toISOString(),
      { wait: _wait, ...rest } = delivery;
    store.transaction(() =>
      store.put("task_deliveries", {
        ...rest,
        // `failed` is the state the planner starts the next attempt from;
        // the waiting attempt counts against no bound (SW6.2).
        state: "failed",
        woken: {
          until: wait.until,
          reason: wait.reason,
          at,
          by: wait.wokenAt ? "person" : "time",
        },
        updatedAt: at,
      }),
    );
    woken.push(task.id);
  }
  return { woken, errors };
}

// `avoozl wake TASK` and Wake now (SW6.7): a person's call marks the wait
// woken, and the next tick wakes the task. A call over MCP, from an agent
// session or from any caller that is not a person is refused.
export function wakeTask(
  store: Store,
  input: { taskId?: unknown } = {},
  context: { caller?: unknown; mcp?: boolean; person?: boolean } = {},
) {
  if (context.caller || context.mcp || context.person !== true)
    fail("Only a person wakes a task.", 403);
  const task = findTask(store, input.taskId);
  return store.transaction(() => {
    const delivery = store.get<Delivery>("task_deliveries", task.id);
    if (delivery?.state !== "waiting" || !delivery.wait)
      fail(`${task.id} is not waiting.`, 409);
    const wokenAt = delivery.wait.wokenAt ?? new Date().toISOString();
    store.put("task_deliveries", {
      ...delivery,
      wait: { ...delivery.wait, wokenAt },
    });
    return { taskId: task.id, wokenAt };
  });
}
