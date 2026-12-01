// A worker's answers to the feedback it was sent (pf-4.1, PF5, PF6.5,
// feedback routing §D8): a report's `feedback` list answers each delivered
// item `fixed`, `no-change` or `scope`. The text is data, kept on the item.
// Each `scope` answer is one Needs you row for a person, keyed by task and
// item: feedback never changes what a task must do.
import { statusComplete } from "../../query.ts";
import { fail, type Store } from "../store/store.ts";
import { queueNotifications } from "../tick/notifications.ts";
import { type FeedbackRow, itemKey } from "./feedback-routing.ts";

export const ANSWERS = ["fixed", "no-change", "scope"];
const MAX_ENTRIES = 50,
  MAX_TEXT = 2000;
const KEYS = new Set(["item", "answer", "note", "suggestion"]);
// An item key: `<kind>:<id>`, as itemKey gives it.
const ITEM_KEY = /^[a-z][a-z-]{0,30}:[A-Za-z0-9_.=-]{1,100}$/;

// One checked answer.
export interface FeedbackAnswer {
  item: string;
  answer: string;
  note?: string;
  suggestion?: string;
}

const text = (value: unknown, name: string) => {
  if (value === undefined) return undefined;
  if (
    typeof value !== "string" ||
    value.length > MAX_TEXT ||
    /[\u0000-\u0008\u000b-\u001f\u007f]/.test(value)
  )
    fail(`A feedback ${name} is text of at most ${MAX_TEXT} characters.`);
  return value.trim() || undefined;
};

// The items delivered to `taskId`, by key.
const deliveredTo = (store: Store, taskId: string) =>
  new Map(
    store
      .list<FeedbackRow>("pr_feedback")
      .filter((row) => row.taskId === taskId && row.state === "delivered")
      .map((row) => [itemKey(row), row]),
  );

// A report's `feedback` list, checked: at most 50 entries, each naming an
// item delivered to `taskId` once, with its answer; a `scope` answer names
// the spec change it suggests.
export function checkAnswers(
  store: Store,
  taskId: string,
  value: unknown,
): FeedbackAnswer[] {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.length > MAX_ENTRIES)
    fail(`List at most ${MAX_ENTRIES} feedback answers.`);
  const delivered = deliveredTo(store, taskId),
    seen = new Set<string>();
  return value.map((entry: unknown) => {
    if (
      !entry ||
      typeof entry !== "object" ||
      Array.isArray(entry) ||
      Object.keys(entry).some((key) => !KEYS.has(key))
    )
      fail(
        'Each feedback answer is {"item", "answer", "note"?, "suggestion"?}.',
      );
    const { item, answer, note, suggestion } = entry as Record<string, unknown>;
    // A key not in the item-key form is quoted clipped, so the refusal
    // stays short and printable (it becomes a blocked report's text).
    if (typeof item !== "string" || !ITEM_KEY.test(item))
      fail(
        `Item ${JSON.stringify(item)?.slice(0, 80) ?? "undefined"} is no item key such as comment:123.`,
      );
    if (!delivered.has(item))
      fail(`Item ${item} was not delivered to ${taskId}.`);
    if (seen.has(item)) fail(`Item ${item} is answered twice.`);
    seen.add(item);
    if (typeof answer !== "string" || !ANSWERS.includes(answer))
      fail(`Answer item ${item} ${ANSWERS.join(", ")}.`);
    const said = text(note, "note"),
      change = text(suggestion, "suggestion");
    if (answer === "scope" && !change)
      fail(`A scope answer names the spec change it suggests: item ${item}.`);
    return {
      item,
      answer,
      ...(said ? { note: said } : {}),
      ...(change ? { suggestion: change } : {}),
    };
  });
}

// The labeled issue a task came from, as a link, or null.
function labeledIssueLink(store: Store, taskId: string) {
  const issue = store
    .read()
    .tasks.find((task) => task.id === taskId)?.labeledIssue;
  return issue?.repository && issue.number
    ? `https://github.com/${issue.repository}/issues/${issue.number}`
    : null;
}

// What resumes a scope conflict: a spec change through approval, or for a
// labeled issue an edit and a new label.
function scopeResume(store: Store, taskId: string) {
  const issue = labeledIssueLink(store, taskId);
  return issue
    ? `Edit the issue and add its label again to change what ${taskId} must do (rule 11.1), or dismiss the row: ${issue}`
    : `Change the spec through a pull request an approver merges (rule 7.5), or dismiss the row.`;
}

const scopeTitle = (taskId: string) =>
  `${taskId}: feedback asks for a spec change`;
const scopeText = (row: FeedbackRow) =>
  `${row.author ?? "Someone"} wrote at ${row.url ?? itemKey(row)}:\n${row.body}\n\nThe worker suggests: ${row.suggestion}`;

// Keep each answer on its item, and raise one notice for each scope
// answer (the same notice twice is one row).
export function recordAnswers(
  store: Store,
  taskId: string,
  answers: FeedbackAnswer[],
  at: string,
) {
  if (!answers.length) return;
  const delivered = deliveredTo(store, taskId),
    raised: FeedbackRow[] = [];
  for (const { item, answer, note, suggestion } of answers) {
    const row = delivered.get(item);
    if (!row) continue;
    const { answerNote: _n, suggestion: _s, ...rest } = row;
    const next = store.put<FeedbackRow>("pr_feedback", {
      ...rest,
      answer,
      ...(note ? { answerNote: note } : {}),
      ...(suggestion ? { suggestion } : {}),
      answeredAt: at,
    });
    if (answer === "scope") raised.push(next);
  }
  queueNotifications(
    store,
    raised.map((row) => ({
      channel: "decision",
      task: taskId,
      title: scopeTitle(taskId),
      text: scopeText(row),
      resume: scopeResume(store, taskId),
    })),
  );
}

// Dismiss the scope row of `taskId`'s item `item` (conflicts.settle):
// the row stays, marked, and leaves Needs you. False when there is none.
export function dismissScope(
  store: Store,
  taskId: string,
  item: string,
  at: string,
) {
  const row = store
    .list<FeedbackRow>("pr_feedback")
    .find(
      (r) => r.taskId === taskId && r.answer === "scope" && itemKey(r) === item,
    );
  if (!row) return false;
  store.put<FeedbackRow>("pr_feedback", { ...row, dismissedAt: at });
  return true;
}

// One Needs you row per task and item a worker answered `scope`, while the
// task is open and the row is not dismissed.
export function scopeNeedsYou(store: Store) {
  const data = store.read(),
    open = new Set(
      data.tasks
        .filter(
          (task) =>
            !task.archivedAt &&
            task.status !== "deferred" &&
            !statusComplete(data, task.status),
        )
        .map((task) => task.id),
    );
  return store
    .list<FeedbackRow>("pr_feedback")
    .filter(
      (row) =>
        row.answer === "scope" &&
        row.taskId &&
        open.has(row.taskId) &&
        !row.dismissedAt,
    )
    .map((row) => ({
      kind: "needs-human",
      reason: "feedback-scope",
      id: `feedback-scope:${row.taskId}:${itemKey(row)}`,
      taskId: row.taskId,
      feedback: itemKey(row),
      ...(row.url ? { link: row.url } : {}),
      title: scopeTitle(String(row.taskId)),
      detail: `${scopeText(row)}\n\n${scopeResume(store, String(row.taskId))}`,
      openedAt: row.answeredAt,
    }));
}
