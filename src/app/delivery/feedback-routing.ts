// Feedback items (pf-2.2, PF3.1, PF6.3): each review, line comment and
// conversation comment read from GitHub becomes one `pr_feedback` row,
// keyed by its kind and GitHub ID, because the three kinds take their IDs
// from separate counters. A review with an empty body is not an item; its
// line comments are. Reading an item again updates its row in place. A
// delivered item keeps the text the worker got; an edit on GitHub after
// delivery only sets `editedAfter`, so it is not sent again.
import type { IssueFeedback, PullFeedback } from "../github/github.ts";
import type { Store } from "../store/store.ts";

export type FeedbackKind = "review" | "line" | "comment";
export type FeedbackState =
  | "pending"
  | "delivered"
  | "shown"
  | "after-done"
  | "spec";
// Where an item was read: a pull request or an issue of the repository.
export interface FeedbackSource {
  kind: "pull" | "issue";
  number: number;
}
// One `pr_feedback` row (§D3).
export interface FeedbackRow {
  id: string;
  taskId: string | null;
  spec: string | null;
  source: FeedbackSource;
  kind: FeedbackKind;
  author: string | null;
  role: string | null;
  at: string | null;
  url: string | null;
  body: string;
  path?: string | null;
  line?: number | null;
  originalLine?: number | null;
  commit: string | null;
  outdated?: boolean;
  reviewState?: string | null;
  state: FeedbackState;
  reason: string | null;
  deliveredAt: string | null;
  editedAfter: boolean;
  answer: string | null;
  [key: string]: unknown;
}
// The task and spec an item belongs to, as far as the caller knows.
interface Owner {
  taskId?: string | null;
  spec?: string | null;
}
// What one item contributes from the read, before its delivery state.
type Read = Pick<
  FeedbackRow,
  | "kind"
  | "author"
  | "at"
  | "url"
  | "body"
  | "commit"
  | "path"
  | "line"
  | "originalLine"
  | "outdated"
  | "reviewState"
> & { key: string; editedAt: string | null };

interface Written {
  id: string | number | null;
  body: string;
  url: string | null;
  login: string | null;
  editedAt: string | null;
  commit: string | null;
  at: string | null;
}
const written = (kind: FeedbackKind, entry: Written) => ({
  key: `${kind}:${entry.id}`,
  kind,
  author: entry.login,
  at: entry.at,
  url: entry.url,
  body: entry.body,
  commit: entry.commit,
  editedAt: entry.editedAt,
});

// A source's items, keyed. An entry GitHub gave no ID is skipped.
export function feedbackItems(feedback: PullFeedback | IssueFeedback): Read[] {
  const pull = "threads" in feedback ? feedback : null,
    items: Read[] = [
      ...(pull?.reviews || [])
        .filter((review) => review.body.trim())
        .map((review) => ({
          ...written("review", review),
          reviewState: review.state,
        })),
      ...(pull?.threads || []).flatMap((thread) =>
        thread.comments.map((comment) => ({
          ...written("line", comment),
          path: thread.path,
          line: thread.line,
          originalLine: thread.originalLine,
          outdated: thread.outdated,
        })),
      ),
      ...feedback.comments.map((comment) => written("comment", comment)),
    ];
  return items.filter((item) => !item.key.endsWith(":null"));
}

// Keeps a source's items in `pr_feedback`: a new item is `pending`, a known
// one is refreshed in place and keeps its state. Returns the rows kept.
export function keepFeedback(
  store: Store,
  repository: string,
  source: FeedbackSource,
  feedback: PullFeedback | IssueFeedback,
  owner: Owner = {},
): FeedbackRow[] {
  return store.transaction(() =>
    feedbackItems(feedback).map(({ key, editedAt, ...item }) => {
      const id = `${repository}#${key}`,
        known = store.get<FeedbackRow>("pr_feedback", id),
        base = known || {
          id,
          taskId: owner.taskId ?? null,
          spec: owner.spec ?? null,
          source,
          role: null,
          state: "pending",
          reason: null,
          deliveredAt: null,
          editedAfter: false,
          answer: null,
        };
      if (known?.state === "delivered")
        return store.put("pr_feedback", {
          ...known,
          editedAfter:
            known.editedAfter ||
            Boolean(
              editedAt &&
                known.deliveredAt &&
                Date.parse(editedAt) > Date.parse(known.deliveredAt),
            ),
        });
      return store.put<FeedbackRow>("pr_feedback", { ...base, ...item });
    }),
  );
}

// A task's items still waiting for delivery.
export const pendingFeedback = (store: Store, taskId: string) =>
  store
    .list<FeedbackRow>("pr_feedback")
    .filter((row) => row.taskId === taskId && row.state === "pending");
