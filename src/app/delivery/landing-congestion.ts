// Downstream capacity (delivery spec R6.5, workflow v1 §12.3). A repository
// whose finished patches wait on checks, review or landing in numbers at or
// above `delivery.landingQueueLimit` takes no new claims until some of them
// land. Its ready leaves stay ready and show why they wait; other
// repositories keep starting work.
import type { Store } from "../store/store.ts";
import { taskRepository } from "../../work-model.ts";
import type { Task } from "../../types.ts";

// Delivery states of a finished patch that has not reached the base: reported
// and awaiting checks or review, or verified and awaiting landing.
const FINISHED = new Set(["done", "verified"]);

// The tasks with a finished patch in each repository: deliveries awaiting
// checks, review or landing, and tasks in a landing queue entry. A task counts
// once.
export function waitingPatches(store: Store) {
  const repositoryOf = new Map(
      store
        .read()
        .tasks.map((task: Task) => [task.id, taskRepository(task)] as const),
    ),
    waiting = new Map<string, Set<string>>(),
    add = (repository: string | null | undefined, taskId: string) => {
      if (!repository) return;
      const set = waiting.get(repository) ?? new Set<string>();
      set.add(taskId);
      waiting.set(repository, set);
    };
  for (const delivery of store.list<{ taskId: string; state: string }>(
    "task_deliveries",
  ))
    if (FINISHED.has(delivery.state))
      add(repositoryOf.get(delivery.taskId), delivery.taskId);
  for (const entry of store.list<{
    repositoryId: string;
    state: string;
    tasks?: (string | { task: string })[];
  }>("landing_queue"))
    if (entry.state === "queued")
      for (const task of entry.tasks ?? [])
        add(entry.repositoryId, typeof task === "string" ? task : task.task);
  return waiting;
}

// The repositories that take no new claims, each with the reason a ready leaf
// there shows, from the tasks that wait in each. A `limit` of 0 turns the hold
// off.
export function congestedFrom(
  waiting: Map<string, { size: number }>,
  limit: number,
) {
  const congested = new Map<string, string>();
  if (!(limit > 0)) return congested;
  for (const [repository, tasks] of waiting)
    if (tasks.size >= limit)
      congested.set(
        repository,
        `Waiting for ${repository} to land: ${tasks.size} finished patches are waiting on checks or landing (delivery.landingQueueLimit ${limit}).`,
      );
  return congested;
}

export const congestedRepositories = (store: Store, limit: number) =>
  congestedFrom(waitingPatches(store), limit);
