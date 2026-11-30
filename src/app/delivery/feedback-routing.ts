// Feedback items (pf-2.2, PF3.1, PF6.3): each review, line comment and
// conversation comment read from GitHub becomes one `pr_feedback` row,
// keyed by its kind and GitHub ID, because the three kinds take their IDs
// from separate counters. A review with an empty body is not an item; its
// line comments are. Reading an item again updates its row in place. A
// delivered item keeps the text the worker got; an edit on GitHub after
// delivery only sets `editedAfter`, so it is not sent again.
//
// Counted authors (pf-3.1, PF2, §D4): only a writer's, an approver's or a
// listed bot's item waits for delivery. Avoozl's own posts get no row, and
// a hidden item or anyone else's is `shown` with the reason.
import type { IssueFeedback, PullFeedback } from "../github/github.ts";
import { isPosted } from "../github/github-posted.ts";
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
// Why an item is shown and not delivered.
export const HIDDEN = "hidden on GitHub";
export const NOT_COUNTED = "not a writer, approver or listed bot";
export type AuthorRole = "writer" | "approver" | "bot";
// An author's role, or null when the author does not count.
export type AuthorCount = (
  login: string | null,
  authorType: string | null,
) => Promise<AuthorRole | null>;

// `feedback` in `.avoozl.json`: `bots`, the bot logins whose items count.
export const FEEDBACK_KEYS = ["bots"];
export function validateFeedback(value: unknown) {
  if (value === undefined) return;
  if (!value || typeof value !== "object" || Array.isArray(value))
    throw Error("feedback must be an object.");
  for (const key of Object.keys(value))
    if (!FEEDBACK_KEYS.includes(key))
      throw Error(
        `feedback.${key} is not a setting; use ${FEEDBACK_KEYS.join(", ")}.`,
      );
  const { bots } = value as { bots?: unknown };
  if (
    bots !== undefined &&
    (!Array.isArray(bots) ||
      new Set(bots).size !== bots.length ||
      bots.some((login) => typeof login !== "string" || !login))
  )
    throw Error("feedback.bots must be a list of different bot logins.");
}

const WRITE = new Set(["write", "maintain", "admin"]),
  HOUR = 3_600_000;
const bare = (login: string) => login.toLowerCase().replace(/\[bot\]$/, "");
// Counts an author when GitHub reports write, maintain or admin, when the
// repository's policy makes the login an approver (`approverCheck` asked
// with a login), or when the login is on `bots` and GitHub reports a `Bot`.
// A bot login matches with or without `[bot]`. A failed read counts no one.
// shortcut: each permission answer is kept for a fixed hour; read it on each
// delivery if a revoked writer's items must stop at once.
export function authorCounter({
  permission,
  approver,
  bots = [],
  now = Date.now,
}: {
  permission: (login: string) => Promise<string | null | undefined>;
  approver: (login: string) => Promise<boolean>;
  bots?: readonly string[];
  now?: () => number;
}): AuthorCount {
  const listed = new Set(bots.map(bare)),
    held = new Map<string, { permission: string | null; at: number }>();
  const permissionOf = async (login: string) => {
    const key = login.toLowerCase(),
      kept = held.get(key);
    if (kept && now() - kept.at < HOUR) return kept.permission;
    // A failed read is not an answer: it counts no one now and is read
    // again next time.
    let answer: string | null;
    try {
      answer = (await permission(login)) ?? null;
    } catch {
      return null;
    }
    held.set(key, { permission: answer, at: now() });
    return answer;
  };
  return async (login, authorType) => {
    if (!login) return null;
    if (authorType === "Bot" && listed.has(bare(login))) return "bot";
    if (WRITE.has((await permissionOf(login)) ?? "")) return "writer";
    return (await approver(login).catch(() => false)) ? "approver" : null;
  };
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
> & {
  key: string;
  editedAt: string | null;
  authorType: string | null;
  minimized: boolean;
};

interface Written {
  id: string | number | null;
  body: string;
  url: string | null;
  login: string | null;
  authorType: string | null;
  minimized: boolean;
  editedAt: string | null;
  commit: string | null;
  at: string | null;
}
const written = (kind: FeedbackKind, entry: Written) => ({
  key: `${kind}:${entry.id}`,
  kind,
  author: entry.login,
  authorType: entry.authorType,
  minimized: entry.minimized,
  at: entry.at,
  url: entry.url,
  body: entry.body,
  commit: entry.commit,
  editedAt: entry.editedAt,
});

// A source's items, keyed. An entry GitHub gave no ID, and Avoozl's own
// post, are skipped.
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
  return items.filter(
    (item) => !item.key.endsWith(":null") && !isPosted(item.body),
  );
}

// Keeps a source's items in `pr_feedback`: an item is `pending` when `count`
// counts its author, and `shown` with the reason when it is hidden or its
// author does not count. A known item is refreshed in place; a delivered,
// after-done or spec row keeps its state. Returns the rows kept.
export async function keepFeedback(
  store: Store,
  repository: string,
  source: FeedbackSource,
  feedback: PullFeedback | IssueFeedback,
  count: AuthorCount,
  owner: Owner = {},
): Promise<FeedbackRow[]> {
  const items = feedbackItems(feedback),
    roles = await Promise.all(
      items.map((item) =>
        item.minimized ? null : count(item.author, item.authorType),
      ),
    );
  return store.transaction(() =>
    items.map(({ key, editedAt, authorType, minimized, ...item }, index) => {
      const id = `${repository}#${key}`,
        known = store.get<FeedbackRow>("pr_feedback", id),
        role = roles[index] ?? null,
        reason = minimized ? HIDDEN : role ? null : NOT_COUNTED,
        counted =
          known && !["pending", "shown"].includes(known.state)
            ? { role: known.role, state: known.state, reason: known.reason }
            : { role, state: reason ? "shown" : "pending", reason },
        base = known || {
          id,
          taskId: owner.taskId ?? null,
          spec: owner.spec ?? null,
          source,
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
      return store.put<FeedbackRow>("pr_feedback", {
        ...base,
        ...item,
        ...counted,
      } as FeedbackRow);
    }),
  );
}

// A task's items still waiting for delivery.
export const pendingFeedback = (store: Store, taskId: string) =>
  store
    .list<FeedbackRow>("pr_feedback")
    .filter((row) => row.taskId === taskId && row.state === "pending");
