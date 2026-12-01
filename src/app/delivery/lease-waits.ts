// Timed waits in the lease (stalled-workers SW6.3, §D9.2): the lease commit
// of a waiting task carries `Wait:` and `Reason:` lines, and SQLite holds
// only a copy (`delivery.wait`) that `avoozl rebuild` remakes from them.
import { enforce } from "../content/content-rules.ts";
import { queueNotifications } from "../tick/notifications.ts";
import {
  cachedOwnClaims,
  type ClaimGitHub,
  type LeaseWait,
  leaseWait,
  renewWait,
  waitLines,
} from "../workers/claims.ts";
import type { Store } from "../store/store.ts";
import type { Delivery } from "./delivery.ts";

// True when the lease already carries `wait` as its lines write it.
function sameWait(lease: LeaseWait | undefined, wait: LeaseWait) {
  const written = leaseWait(wait);
  return lease?.until === written.until && lease.reason === written.reason;
}

// The lease lines of a wait pass the pre-push content rules (R40) first,
// as a pushed commit message does: false when a rule blocks them. A block
// opens a decision and writes nothing.
function allowWaitLines(
  store: Store,
  repository: string,
  taskId: string,
  wait: LeaseWait,
) {
  const result = enforce(
    store,
    {
      boundary: "diff",
      repository,
      target: `lease:${taskId}`,
      added: waitLines(wait).map((text, i) => ({
        target: `commit:lease:${taskId}`,
        line: i + 1,
        text,
      })),
    },
    { mode: "decide", taskId },
  );
  queueNotifications(store, result.notify);
  return result.ok;
}

// Write each waiting task's wait into the lease this runner holds on it,
// once: a renewal with the lines, which every later renewal copies until the
// wake. A task whose repository has no claim keeps only its delivery's copy.
// Returns the failures.
export async function renewWaits(
  store: Store,
  github: ClaimGitHub | null | undefined,
  now = Date.now(),
) {
  const errors: { repository: string; error: string }[] = [];
  if (!github) return errors;
  for (const claim of cachedOwnClaims(store)) {
    const lease = claim.lease,
      delivery = store.get<Delivery>("task_deliveries", claim.task),
      wait = delivery?.state === "waiting" ? delivery.wait : null;
    if (!lease || lease.released || !wait || wait.wokenAt) continue;
    if (sameWait(lease.wait, wait)) continue;
    if (!allowWaitLines(store, claim.repository, claim.task, wait)) {
      errors.push({
        repository: claim.repository,
        error: `Content rules blocked the wait reason of ${claim.task}, so its lease records no wait.`,
      });
      continue;
    }
    try {
      await renewWait(store, github, claim.repository, claim.task, wait, now);
    } catch (error) {
      errors.push({
        repository: claim.repository,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }
  return errors;
}

// After `avoozl rebuild` read the claims: each claim this runner holds whose
// newest lease carries a wait gets its delivery's `wait` again, in state
// `waiting`. The wait's start is not in the lease, so `at` is the lease
// commit's time. Returns the task IDs restored.
export function restoreWaits(store: Store) {
  const tasks = new Set(store.read().tasks.map((task) => task.id)),
    restored: string[] = [];
  for (const claim of cachedOwnClaims(store)) {
    const wait = claim.lease?.wait;
    if (!wait || claim.lease?.released || !tasks.has(claim.task)) continue;
    const delivery = store.get<Delivery>("task_deliveries", claim.task);
    store.transaction(() =>
      store.put("task_deliveries", {
        ...(delivery ?? { id: claim.task, taskId: claim.task, attempts: [] }),
        state: "waiting",
        wait: {
          until: wait.until,
          reason: wait.reason,
          at: claim.lease?.at ?? new Date().toISOString(),
        },
      }),
    );
    restored.push(claim.task);
  }
  return restored;
}
