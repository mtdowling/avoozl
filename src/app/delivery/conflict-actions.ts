// The owner's actions on Conflicts items, one or many at a time (the page's
// bulk select). Each item is settled or refused on its own, so one locked
// task does not stop the rest, and the reply says which and why. Task row
// edits keep the authority lock (§3.2): a GitHub or plugin task's row is
// refused, as task.update refuses it.
import { fail } from "../store/store.ts";
import { dismissScope } from "./feedback-answers.ts";
import { FINAL_STATUSES } from "../sessions/session-bindings.ts";
import { taskAuthority } from "../../work-model.ts";
import type { Store } from "../store/store.ts";
import type { Snapshot, Task } from "../../types.ts";

// One Conflicts item: its task, and for dismiss the ended session's slot or
// the feedback item a scope row names.
interface Item {
  taskId: string;
  slot?: string;
  feedback?: string;
  [key: string]: unknown;
}

const ACTIONS = new Set([
  "reviewed",
  "unblock",
  "dismiss",
  "settle",
  "reopen",
  "keep",
]);
const MAX_ITEMS = 500;

// One stop of a delivery. A new stop asks again after a Dismiss: a retry
// drops decisionNotifiedAt (delivery.ts), so the next stop has its own.
interface StoppedDelivery {
  id: string;
  state?: string;
  cause?: string;
  decisionNotifiedAt?: string;
  updatedAt?: unknown;
  dismissedStop?: string;
}
export const stopKey = (delivery: StoppedDelivery) =>
  `${delivery.decisionNotifiedAt ?? String(delivery.updatedAt ?? "")}|${delivery.cause ?? ""}`;
export const stopDismissed = (delivery: StoppedDelivery) =>
  delivery.dismissedStop === stopKey(delivery);

// Dismiss clears what made the row: a stopped delivery's ask (its
// ended-session row and its delivery-decision row alike), and the ended
// session's binding. A lane reuses its slot, and the older binding keeps
// the slot under a new id (session-bindings.ts), so it is found by slot
// and task, not by the slot's current row. A live binding is never touched.
function dismissStop(store: Store, taskId: string, slot: unknown, at: string) {
  let done = false;
  const delivery = store.get<StoppedDelivery>("task_deliveries", taskId);
  if (delivery?.state === "decision") {
    store.put("task_deliveries", {
      ...delivery,
      dismissedStop: stopKey(delivery),
    });
    done = true;
  }
  if (typeof slot === "string")
    for (const binding of store.list<{
      id: string;
      slot?: string;
      taskId?: string;
      status?: string;
      dismissedAt?: string;
    }>("session_bindings"))
      if (
        (binding.id === slot || binding.slot === slot) &&
        binding.taskId === taskId &&
        (FINAL_STATUSES.has(binding.status ?? "") || binding.status === "gone")
      ) {
        if (!binding.dismissedAt)
          store.put("session_bindings", { ...binding, dismissedAt: at });
        done = true;
      }
  return done;
}

function lockReason(task: Task) {
  const authority = taskAuthority(task);
  if (authority === "github")
    return "GitHub owns this task. Settle it on its issue.";
  return null;
}

// The status an unblocked task goes back to: `planned` when the workspace
// has it, else its first open status that is not blocked or deferred.
function openStatus(data: Snapshot) {
  const open = (data.statuses || []).filter(
    (s) => !s.complete && !["blocked", "deferred"].includes(s.id),
  );
  return open.find((s) => s.id === "planned")?.id ?? open[0]?.id ?? null;
}

export function settleConflicts(
  store: Store,
  input: { action?: unknown; items?: unknown; answer?: unknown } = {},
  expectedRevision?: number,
) {
  const { action, answer } = input,
    items = input.items as Item[];
  if (typeof action !== "string" || !ACTIONS.has(action))
    fail("Choose reviewed, unblock, dismiss, settle, reopen or keep.");
  if (
    !Array.isArray(items) ||
    !items.length ||
    items.length > MAX_ITEMS ||
    items.some((item) => typeof item?.taskId !== "string")
  )
    fail(`Name 1 to ${MAX_ITEMS} items, each with its taskId.`);
  if (
    action === "settle" &&
    (typeof answer !== "string" || !answer.trim() || answer.length > 2000)
  )
    fail("Give the decision's answer in 1–2000 characters.");
  if (expectedRevision === undefined)
    fail("Send the revision you read, so a stale page is refused.", 428);
  const settled: Item[] = [],
    refused: (Item & { reason: string })[] = [];
  store.mutate(
    `Settle ${items.length} conflict${items.length === 1 ? "" : "s"}: ${action}`,
    (data) => {
      const at = new Date().toISOString(),
        status = openStatus(data);
      for (const item of items) {
        const task = data.tasks.find((t) => t.id === item.taskId);
        const refuse = (reason: string) => refused.push({ ...item, reason });
        if (!task) {
          refuse("Task not found.");
          continue;
        }
        if (action === "dismiss" && typeof item.feedback === "string") {
          if (dismissScope(store, task.id, item.feedback, at))
            settled.push(item);
          else refuse("No scope answer for that item on this task.");
          continue;
        }
        if (action === "dismiss") {
          if (dismissStop(store, task.id, item.slot, at)) settled.push(item);
          else refuse("Nothing on this task is left to dismiss.");
          continue;
        }
        const locked = lockReason(task);
        if (locked) {
          refuse(locked);
          continue;
        }
        if (action === "reviewed") {
          if (!task.needsReview) {
            refuse("It does not need review.");
            continue;
          }
          task.needsReview = false;
          delete task.reviewPrior;
        } else if (action === "reopen" || action === "keep") {
          // A done task whose tick was taken out of tasks.md on the base
          // branch (spec-ticks.mjs): reopen it, or keep it done.
          if (!task.untick) {
            refuse("Its tick was not taken out.");
            continue;
          }
          if (action === "reopen") {
            if (!status) {
              refuse("This workspace has no open status to return it to.");
              continue;
            }
            task.status = status;
            delete task.acceptanceEvidence;
            delete task.archivedAt;
            if (task.integration?.into && !task.integration.landedAt)
              delete task.integration;
          }
          delete task.untick;
        } else if (action === "unblock") {
          if (task.status !== "blocked") {
            refuse("It is not blocked.");
            continue;
          }
          if (!status) {
            refuse("This workspace has no open status to return it to.");
            continue;
          }
          task.status = status;
        } else {
          if (!task.decision) {
            refuse("It has no open decision.");
            continue;
          }
          task.notes = [
            task.notes,
            `Decision ${task.decision} settled ${at}: ${String(answer).trim()}`,
          ]
            .filter(Boolean)
            .join("\n");
          delete task.decision;
        }
        task.statusAuthority = "database";
        task.updatedAt = at;
        settled.push(item);
      }
      return null;
    },
    expectedRevision,
  );
  return { revision: store.read().revision, settled, refused };
}
