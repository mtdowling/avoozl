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
//
// Routing (pf-3.2, PF1, PF6, §D5): an item on a task's pull request goes to
// that task, a labeled issue's comment to `issue-<n>`, and a spec issue
// comment to each task of that spec it names in a code span. A spec issue
// comment that names none stays on the spec, state `spec`. An item on a done
// task is `after-done`: it never reopens the task or starts a worker.
import { statusComplete } from "../../query.ts";
import { taskDone } from "../../work-model.ts";
import type { IssueFeedback, PullFeedback } from "../github/github.ts";
import { isPosted } from "../github/github-posted.ts";
import type { Store } from "../store/store.ts";
import { claimOfBranch } from "../workers/claims.ts";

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

// Where a source's items go (§D5): the open pull request whose head is
// `branch`, a labeled issue (the source's number), or the issue of `spec`.
export type FeedbackRoute =
  | { kind: "pull"; branch: string }
  | { kind: "labeled" }
  | { kind: "spec"; spec: string };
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

// An opening fence after any indent and blockquote and list markers, so a
// fence inside a list item or a quote counts too.
const OPEN =
  /^((?:[ \t]*(?:>|[-*+][ \t]|\d{1,9}[.)][ \t]))*[ \t]*)(`{3,}|~{3,})/;
const QUOTE = /^ {0,3}> ?/;
// A closing fence: at most 3 spaces in from its container, and only spaces
// after it (CommonMark 4.5).
const CLOSE = /^ {0,3}(`{3,}|~{3,})[ \t]*$/;
const SPAN = /(?<!`)(`+)(?!`)([^`][\s\S]*?)(?<!`)\1(?!`)/g;
// An open fence: its marks, how many quotes hold it, and the indent its
// lines keep inside those quotes (a list item's content column).
interface Fence {
  mark: string;
  quotes: number;
  indent: number;
}
const unquote = (line: string, quotes: number) => {
  let text = line;
  for (let depth = 0; depth < quotes; depth++) {
    const marker = QUOTE.exec(text);
    if (!marker) return null;
    text = text.slice(marker[0].length);
  }
  return text;
};
// A line inside `fence`: "close" when it ends the fence, "end" when it is
// outside the fence's quote or list item (so it ends the fence and is read
// again as prose), else "code".
function insideFence(line: string, fence: Fence) {
  const quoted = unquote(line, fence.quotes);
  if (quoted === null) return "end";
  if (!quoted.trim()) return "code";
  const spaces = /^ */.exec(quoted)?.[0].length ?? 0;
  if (spaces < fence.indent) return "end";
  const mark = CLOSE.exec(quoted.slice(fence.indent))?.[1];
  return mark?.[0] === fence.mark[0] && mark.length >= fence.mark.length
    ? "close"
    : "code";
}
// The task IDs `body` names: each code span outside a fence whose whole
// text is one of `ids`. A numbered ID may be written without its spec
// prefix, as a claim branch writes it. A bare ID is no ID.
// shortcut: fences are found line by line, not by a Markdown parser; a quote
// inside a list item and an indented code block are read loosely. Parse the
// body if that misroutes.
export function namedTasks(body: string, spec: string, ids: Set<string>) {
  let fence: Fence | null = null;
  const prose: string[] = [];
  for (const line of body.split("\n")) {
    if (fence) {
      const where = insideFence(line, fence);
      if (where !== "end") {
        if (where === "close") fence = null;
        continue;
      }
      fence = null;
    }
    const open = OPEN.exec(line);
    if (open) {
      const quotes = (open[1].match(/>/g) ?? []).length,
        inner = unquote(open[1], quotes) ?? "";
      // A list item sets the column its lines keep; so does an indent of 4
      // or more, which is code already. A smaller indent is the fence's own.
      fence = {
        mark: open[2],
        quotes,
        indent: /[-*+\d]/.test(inner) || inner.length > 3 ? inner.length : 0,
      };
    } else prose.push(line);
  }
  const named = [...prose.join("\n").matchAll(SPAN)]
    .map((match) => match[2].trim())
    .map((text) => (ids.has(text) ? text : `${spec}.${text}`))
    .filter((id) => ids.has(id));
  return [...new Set(named)];
}

// The tasks an item goes to under `route`, each with its spec and whether
// it is done, as a function of the item's text.
function routeOf(store: Store, source: FeedbackSource, route: FeedbackRoute) {
  const data = store.read(),
    tasks = new Map(data.tasks.map((task) => [task.id, task])),
    // A task this workspace does not hold gets no row.
    owner = (taskId: string) => {
      const task = tasks.get(taskId);
      return task
        ? [
            {
              taskId,
              spec: task.planId ?? null,
              done: taskDone(task, (status) => statusComplete(data, status)),
            },
          ]
        : [];
    };
  if (route.kind === "pull") {
    const claim = claimOfBranch(route.branch);
    return () => (claim ? owner(claim.task) : []);
  }
  if (route.kind === "labeled") return () => owner(`issue-${source.number}`);
  const ids = new Set(
    data.tasks
      .filter((task) => task.planId === route.spec)
      .map((task) => task.id),
  );
  return (body: string) => namedTasks(body, route.spec, ids).flatMap(owner);
}

// Keeps a source's items in `pr_feedback`, one row for each task an item
// goes to (`routeOf`). A spec issue comment's row for a task is keyed
// `<item>@<task>`, because one comment may name several tasks; one that
// names none keeps the item's own key with state `spec` until an edit names
// a task. A pull request whose head is no claim branch, or an item for a task
// this workspace does not hold, keeps nothing. An
// item is `pending` when `count` counts its author, `after-done` when its
// task is done, and `shown` with the reason when it is hidden or its author
// does not count. A known item is refreshed in place; a delivered,
// after-done or spec row keeps its state. Returns the rows kept.
// shortcut: an edit that stops naming a task leaves that task's row; drop
// it when edits must move work between tasks.
export async function keepFeedback(
  store: Store,
  repository: string,
  source: FeedbackSource,
  feedback: PullFeedback | IssueFeedback,
  count: AuthorCount,
  route: FeedbackRoute,
): Promise<FeedbackRow[]> {
  const items = feedbackItems(feedback),
    owners = routeOf(store, source, route),
    roles = await Promise.all(
      items.map((item) =>
        item.minimized ? null : count(item.author, item.authorType),
      ),
    );
  return store.transaction(() =>
    items.flatMap(
      ({ key, editedAt, authorType, minimized, ...item }, index) => {
        const itemId = `${repository}#${key}`,
          tasks = owners(item.body),
          role = roles[index] ?? null,
          reason = minimized ? HIDDEN : role ? null : NOT_COUNTED,
          spec = route.kind === "spec" ? route.spec : null;
        if (!spec && !tasks.length) return [];
        // An edit named a task: the comment leaves the spec's view.
        if (
          spec &&
          tasks.length &&
          store.get<FeedbackRow>("pr_feedback", itemId)?.state === "spec"
        )
          store.remove("pr_feedback", itemId);
        const targets = tasks.length
          ? tasks.map((task) => ({
              ...task,
              id: spec ? `${itemId}@${task.taskId}` : itemId,
            }))
          : [{ id: itemId, taskId: null, spec, done: false }];
        return targets.map(({ id, taskId, spec, done }) => {
          const known = store.get<FeedbackRow>("pr_feedback", id),
            state: FeedbackState = reason
              ? "shown"
              : !taskId
                ? "spec"
                : done
                  ? "after-done"
                  : "pending",
            counted =
              known && !["pending", "shown"].includes(known.state)
                ? { role: known.role, state: known.state, reason: known.reason }
                : { role, state, reason },
            base = known || {
              id,
              taskId,
              spec,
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
        });
      },
    ),
  );
}

// A task's items still waiting for delivery.
export const pendingFeedback = (store: Store, taskId: string) =>
  store
    .list<FeedbackRow>("pr_feedback")
    .filter((row) => row.taskId === taskId && row.state === "pending");
