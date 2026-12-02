// Recheck execution authority at consumption; unrelated writes do not fence work.
import { sessionRequestHold } from "./session-bindings.ts";
import { linePausedTaskIds } from "../flow/flow.ts";
import { unconfirmedStarts } from "./session-requests.ts";

import type { Store } from "../store/store.ts";

export function sessionStartHold(
  store: Store,
  request: { task: string; role: string },
  queued: {
    id?: string;
    approval?: { planId: string; hash?: string } | null;
  } = {},
) {
  const data = store.read();
  const hold = sessionRequestHold(data, request.task, request.role);
  if (hold) return hold;
  // A start whose acknowledgement was lost may have an open session that
  // still reports: no second session of its role opens (SW2.5).
  if (
    unconfirmedStarts(store).some(
      (row) =>
        row.id !== queued.id &&
        row.request.task === request.task &&
        row.request.role === request.role,
    )
  )
    return `A ${request.role} session for ${request.task} may still be open.`;
  if (request.role === "worker") {
    if (linePausedTaskIds(store, data).has(request.task))
      return "Stop the line holds this task.";
    const approval = queued.approval;
    if (approval) {
      const plan = store.get<{
        id: string;
        archivedAt?: string;
        state?: string;
        hash?: string;
      }>("plans", approval.planId);
      if (
        !plan ||
        plan.archivedAt ||
        plan.state !== "approved" ||
        plan.hash !== approval.hash
      )
        return "The queued task's approved plan changed.";
    }
  }
  return null;
}
