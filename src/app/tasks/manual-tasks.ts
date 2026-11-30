// Manual tasks (design §4.16, Requirement 61.9–61.15): a leaf only a person
// does. It is never dispatched; it is marked done (Done, Skipped or
// Refused) or reopened from the page, the CLI or plans_control. Done and
// Skipped release its dependents; Refused is a no-go and keeps them held.
import { statusComplete } from "../../model.ts";
import { isManual } from "../../work-model.ts";
import { recordSpan } from "../flow/flow.ts";
import { fail, type Store } from "../store/store.ts";
import type { Snapshot, Task } from "../../types.ts";

interface ManualInput {
  taskId?: unknown;
  choice?: unknown;
  note?: unknown;
  links?: unknown;
}

const CHOICES = Object.freeze(["done", "skipped", "refused"]);

function manualTask(data: Snapshot, taskId: unknown): Task {
  const task = data.tasks.find((t) => t.id === taskId);
  if (!task) fail(`No task ${taskId}.`, 404);
  if (!isManual(task))
    fail(
      `${taskId} is not a manual task; an agent delivers it and its checks prove it.`,
      409,
    );
  return task;
}

// When the leaf started waiting for a person: its last blocker's finish,
// else when it was approved. Flow counts the time from then to Mark done
// as waiting on a person (R61.15).
function waitingSince(data: Snapshot, task: Task) {
  const byId = new Map(data.tasks.map((t) => [t.id, t]));
  const times = data.edges
    .filter(
      (e) => e.to === task.id && ["requires", "sequence"].includes(e.kind),
    )
    .map((e) => byId.get(e.from))
    .map((t) => t?.manualDone?.at || t?.integration?.at || t?.updatedAt || null)
    .filter((at): at is string => Boolean(at))
    .sort();
  return times.at(-1) || task.createdAt || null;
}

// task.manual.complete: {taskId, choice}. A `note` or `links` is refused
// rather than dropped. `by` is the person's name for the record.
export function validateManualCompletion(
  store: Store,
  input: ManualInput = {},
) {
  const data = store.read(),
    task = manualTask(data, input.taskId);
  const choice = input.choice;
  if (typeof choice !== "string" || !CHOICES.includes(choice))
    fail('choice must be "done", "skipped" or "refused".');
  if (task.manualDone || statusComplete(data, task.status))
    fail(
      `${task.id} is already ${task.manualDone?.choice === "refused" ? "refused" : "done"}. Reopen it first.`,
      409,
    );
  if (input.note != null && input.note !== "") fail("Tasks keep no notes.");
  if (input.links !== undefined) fail("Tasks keep no links.");
  return { task, choice };
}

export function completeManual(
  store: Store,
  input: ManualInput = {},
  { by = "person" } = {},
) {
  const data = store.read(),
    { task, choice } = validateManualCompletion(store, input);
  const at = new Date().toISOString(),
    refused = choice === "refused",
    // A refusal is not complete: it sits as Blocked, which holds its
    // dependents and shows in Needs you, until a person reopens it.
    status = refused
      ? data.statuses.some((s) => s.id === "blocked")
        ? "blocked"
        : "planned"
      : data.statuses.find((s) => s.complete)?.id || "done",
    since = waitingSince(data, task),
    record = {
      choice,
      by,
      at,
      via: "avoozl",
    };
  store.transaction(() => {
    const draft = structuredClone(store.read()),
      row = draft.tasks.find((t) => t.id === task.id)!;
    row.manualDone = record;
    row.status = status;
    row.updatedAt = at;
    store.commit(draft, `Mark ${task.id} ${choice}`);
    store.event(null, "task.manual.completed", {
      taskId: task.id,
      choice,
      by,
    });
    if (since && since < at)
      recordSpan(store, {
        id: `manual:${task.id}:${at}`,
        taskId: task.id,
        role: "person",
        stage: "waiting",
        startedAt: since,
        endedAt: at,
        source: "events",
        detail: "Waiting for a person",
      });
  });
  return { taskId: task.id, manualDone: record };
}

// task.manual.reopen: {taskId}. The leaf is open again: new dispatch of its
// dependents waits, running sessions are left alone. Reopening a refusal
// undoes it the same way.
export function reopenManual(
  store: Store,
  input: ManualInput = {},
  { by = "person" } = {},
) {
  const data = store.read(),
    task = manualTask(data, input.taskId);
  if (!task.manualDone && !statusComplete(data, task.status))
    fail(`${task.id} is not done.`, 409);
  const at = new Date().toISOString();
  store.transaction(() => {
    const draft = structuredClone(store.read()),
      row = draft.tasks.find((t) => t.id === task.id)!;
    delete row.manualDone;
    row.status = "planned";
    row.updatedAt = at;
    store.commit(draft, `Reopen ${task.id}`);
    store.event(null, "task.manual.reopened", { taskId: task.id, by });
  });
  return { taskId: task.id, reopened: true };
}
