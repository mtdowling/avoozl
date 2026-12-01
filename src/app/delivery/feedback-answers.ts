// A worker's answers to the feedback it was sent (pf-4.1, PF5, PF6.5,
// feedback routing §D8): a report's `feedback` list answers each delivered
// item `fixed`, `no-change` or `scope`. The text is data, kept on the item.
// Each `scope` answer is one Needs you row for a person, keyed by task and
// item: feedback never changes what a task must do.
import { fail, type Store } from "../store/store.ts";
import { queueNotifications } from "../tick/notifications.ts";
import { type FeedbackRow, itemKey } from "./feedback-routing.ts";

export const ANSWERS = ["fixed", "no-change", "scope"];
const MAX_ENTRIES = 50,
  MAX_TEXT = 2000;
const KEYS = new Set(["item", "answer", "note", "suggestion"]);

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
    if (typeof item !== "string" || !delivered.has(item))
      fail(`Item ${String(item)} was not delivered to ${taskId}.`);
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
    ? `Edit the issue and add its label again to change what ${taskId} must do (rule 11.1): ${issue}`
    : `Change the spec through a pull request an approver merges (rule 7.5).`;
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

// One Needs you row per task and item a worker answered `scope`.
export const scopeNeedsYou = (store: Store) =>
  store
    .list<FeedbackRow>("pr_feedback")
    .filter((row) => row.answer === "scope" && row.taskId)
    .map((row) => ({
      kind: "needs-human",
      reason: "feedback-scope",
      id: `feedback-scope:${row.taskId}:${itemKey(row)}`,
      taskId: row.taskId,
      ...(row.url ? { link: row.url } : {}),
      title: scopeTitle(String(row.taskId)),
      detail: `${scopeText(row)}\n\n${scopeResume(store, String(row.taskId))}`,
      openedAt: row.answeredAt,
    }));
