// A start the planner dropped because its brief may not be sent. The task
// stays ready and nothing else would say why, so each drop is an Activity
// row, a notice and a Needs you row until a brief for that task and role
// passes again.
import { recordActivity } from "../store/activity-log.ts";
import type { Store } from "../store/store.ts";
import { queueNotifications } from "../tick/notifications.ts";

const META = "delivery.droppedBriefs";

interface Dropped {
  taskId: string;
  role: string;
  reason: string;
  at: string;
}

const dropped = (store: Store) =>
  store.getMeta<Record<string, Dropped>>(META) ?? {};

// Record a drop (`reason`), or clear one when the brief passed (`null`).
// Writes only a change.
export function noteDroppedBrief(
  store: Store,
  {
    taskId,
    role,
    reason,
  }: { taskId: string; role: string; reason: string | null },
  now = Date.now(),
) {
  if (store.readOnly) return;
  const all = dropped(store),
    key = `${taskId}:${role}`;
  if (!reason) {
    if (!all[key]) return;
    const { [key]: _cleared, ...rest } = all;
    store.setMeta(META, rest);
    return;
  }
  if (all[key]?.reason === reason) return;
  const at = new Date(now).toISOString();
  store.setMeta(META, { ...all, [key]: { taskId, role, reason, at } });
  try {
    recordActivity(store, {
      source: "tick",
      actor: "avoozl",
      kind: "brief.dropped",
      summary: `Avoozl did not start the ${role} of ${taskId}: ${reason}`,
      key: `brief.dropped:${key}:${at}`,
    });
  } catch {
    // Activity is advisory; the Needs you row still shows the drop.
  }
  queueNotifications(store, [
    {
      channel: "failure",
      task: taskId,
      title: `Avoozl did not start the ${role} of ${taskId}`,
      text: `${reason[0].toUpperCase()}${reason.slice(1)} (${at}).`,
      resume: `Read the brief's quoted findings or report in Needs you, then change what it quotes or retry ${taskId}.`,
    },
  ]);
}

// One Needs you row per dropped start.
export const droppedBriefNeedsYou = (store: Store) =>
  Object.values(dropped(store)).map((d) => ({
    kind: "needs-human",
    reason: "brief-dropped",
    id: `brief-dropped:${d.taskId}:${d.role}`,
    taskId: d.taskId,
    title: `Avoozl did not start the ${d.role} of ${d.taskId}`,
    detail: `${d.reason[0].toUpperCase()}${d.reason.slice(1)}. The task stays ready and starts once a brief for it may be sent.`,
    openedAt: d.at,
  }));
