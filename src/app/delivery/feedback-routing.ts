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
//
// Delivered mark (pf-3.3, PF3, §D6): after a round is sent, the lease holder
// renews its lease with `Feedback:` lines that cover the sent items, and an
// item those lines cover reads as delivered, so a rebuild or a new lease
// holder sends it no more.
import { statusComplete } from "../../query.ts";
import { taskDone } from "../../work-model.ts";
import type { IssueFeedback, PullFeedback } from "../github/github.ts";
import { isPosted } from "../github/github-posted.ts";
import { runLead } from "../workers/serial-runs.ts";
import type { Store } from "../store/store.ts";
import {
  type ClaimGitHub,
  claimOf,
  claimOfBranch,
  type FeedbackMark,
  renewFeedback,
} from "../workers/claims.ts";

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
// Why a round was not sent (feedback rounds, pf-3.4). A read keeps these
// while the item's text is unchanged, so the hold is raised once; an edit
// makes the item pending again.
export const FORCE_PUSH_HELD = "not sent: it asks for a force push";
export const CONTENT_HELD = "not sent: a content rule blocks it";
const SEND_HELD = new Set([FORCE_PUSH_HELD, CONTENT_HELD]);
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

// Markdown block structure, read line by line as CommonMark 5 and 4 do:
// quotes and list items hold blocks, a fence or an indented block is code,
// and anything else is prose. A tab moves to the next multiple of 4.
type Container = { quote: true } | { quote: false; indent: number };
type Leaf =
  | { kind: "fence"; mark: string }
  | { kind: "indented" }
  | { kind: "paragraph" }
  | null;
const QUOTE = /^ {0,3}> ?/;
const ITEM = /^( {0,3})([-*+]|\d{1,9}[.)])( {1,4}(?! )| *$| {5,})/;
const FENCE = /^ {0,3}(`{3,}(?!.*`)|~{3,})/;
const CLOSE = /^ {0,3}(`{3,}|~{3,}) *$/;
// A line that starts a block, so it is never a lazy paragraph line.
const STARTS = /^ {0,3}(?:>|[-*+]( |$)|\d{1,9}[.)]( |$)|`{3,}|~{3,})/;
const SPAN = /(?<!`)(`+)(?!`)([^`][\s\S]*?)(?<!`)\1(?!`)/g;
const untab = (line: string) => {
  let out = "";
  for (const char of line)
    out += char === "\t" ? " ".repeat(4 - (out.length % 4)) : char;
  return out;
};
const indentOf = (text: string) => /^ */.exec(text)?.[0].length ?? 0;

// An HTML comment, which GitHub does not show.
const HTML_COMMENT = /<!--[\s\S]*?(?:-->|$)/g;

// The paragraphs of `body`, each as its lines outside fenced and indented
// code with quote and list markers dropped. A code span never crosses a
// paragraph (CommonMark 6.1), so each is read on its own.
// shortcut: a line parser, not a full CommonMark one; HTML blocks other than
// comments, setext headings and link definitions read as prose. Parse the
// body if that misroutes.
function proseOf(body: string) {
  const open: Container[] = [],
    prose: string[][] = [];
  let leaf: Leaf = null;
  // A comment's lines stay as blank lines, so the blocks around it keep
  // their shape.
  const shown = body.replace(HTML_COMMENT, (comment) =>
    comment.replace(/[^\n]/g, ""),
  );
  for (const raw of shown.split("\n")) {
    let text = untab(raw.replace(/\r$/, "")),
      matched = 0;
    for (const container of open) {
      if (container.quote) {
        const marker = QUOTE.exec(text);
        if (!marker) break;
        text = text.slice(marker[0].length);
      } else if (text.trim() && indentOf(text) < container.indent) break;
      else text = text.slice(Math.min(container.indent, indentOf(text)));
      matched += 1;
    }
    if (matched < open.length) {
      // A paragraph line may leave its containers' markers off.
      if (leaf?.kind === "paragraph" && text.trim() && !STARTS.test(text)) {
        prose[prose.length - 1].push(text);
        continue;
      }
      open.length = matched;
      leaf = null;
    }
    if (leaf?.kind === "fence") {
      const mark = CLOSE.exec(text)?.[1];
      if (mark?.[0] === leaf.mark[0] && mark.length >= leaf.mark.length)
        leaf = null;
      continue;
    }
    if (leaf?.kind === "indented") {
      if (!text.trim() || indentOf(text) >= 4) continue;
      leaf = null;
    }
    for (;;) {
      if (!text.trim()) {
        leaf = null;
        break;
      }
      if (indentOf(text) >= 4) {
        if (leaf?.kind === "paragraph") prose[prose.length - 1].push(text);
        else leaf = { kind: "indented" };
        break;
      }
      const quote = QUOTE.exec(text);
      if (quote) {
        open.push({ quote: true });
        text = text.slice(quote[0].length);
        leaf = null;
        continue;
      }
      const item = ITEM.exec(text);
      if (item) {
        const gap = item[3].length >= 5 || !text.slice(item[0].length).trim();
        open.push({
          quote: false,
          indent: item[1].length + item[2].length + (gap ? 1 : item[3].length),
        });
        text = text.slice(
          item[1].length +
            item[2].length +
            (gap ? Math.min(1, item[3].length) : item[3].length),
        );
        leaf = null;
        continue;
      }
      const fence = FENCE.exec(text);
      if (fence) {
        leaf = { kind: "fence", mark: fence[1] };
        break;
      }
      if (leaf?.kind === "paragraph") prose[prose.length - 1].push(text);
      else {
        leaf = { kind: "paragraph" };
        prose.push([text]);
      }
      break;
    }
  }
  return prose;
}

// The task IDs `body` names: each code span in its prose whose whole text
// is one of `ids`. A numbered ID may be written without its spec prefix, as
// a claim branch writes it. A bare ID is no ID.
export function namedTasks(body: string, spec: string, ids: Set<string>) {
  const named = proseOf(body)
    .flatMap((paragraph) => [...paragraph.join("\n").matchAll(SPAN)])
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
    owner = (named: string) => {
      // A later member's feedback goes to its run's worker (rule 23.16).
      const first = tasks.get(named),
        task = first && runLead(store, first),
        taskId = task?.id ?? named;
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

// An item's key, `kind:id`, from its row ID (`<repository>#<key>`, with
// `@<task>` for a spec issue comment).
export const itemKey = (row: Pick<FeedbackRow, "id">) =>
  row.id.slice(row.id.indexOf("#") + 1).replace(/@[^@]*$/, "");

// An item after `through` minus this window is delivered only when its key
// is listed, as GitHub may show it late.
export const MARK_WINDOW = 10 * 60_000;
const markOf = <M extends FeedbackMark>(
  marks: M[] | undefined,
  source: FeedbackSource,
) =>
  marks?.find(
    (mark) => mark.source === source.kind && mark.number === source.number,
  );

// Whether a lease's `Feedback:` lines cover an item (§D6): at or before
// `through` minus the window, or inside the window and listed. An item with
// no time is pending.
export function markCovers(
  marks: FeedbackMark[] | undefined,
  source: FeedbackSource,
  key: string,
  at: string | null,
) {
  const mark = markOf(marks, source),
    time = Date.parse(at ?? ""),
    through = Date.parse(mark?.through ?? "");
  if (!mark || !Number.isFinite(time) || time > through) return false;
  return time <= through - MARK_WINDOW || mark.keys.includes(key);
}

// The `Feedback:` lines after `sent` was delivered on top of `old`: each
// source's `through` moves to its newest sent item, and its keys are those
// inside the window. A key's time comes from `sent` or `known` (the task's
// other rows); a key with no known time stays while its old line's `through`
// is inside the new window, as the line does not say its time. A sent item
// with no time is left off, as no line can cover it.
export function deliveredMarks(
  old: FeedbackMark[],
  sent: FeedbackRow[],
  known: FeedbackRow[] = [],
) {
  const sourceOf = (source: FeedbackSource) =>
      `${source.kind} ${source.number}`,
    times = new Map(
      [...known, ...sent].map((row) => [
        `${sourceOf(row.source)} ${itemKey(row)}`,
        Date.parse(row.at ?? ""),
      ]),
    ),
    marks = old.map((mark) => ({
      ...mark,
      keys: [...mark.keys],
      before: Date.parse(mark.through),
    }));
  for (const row of sent) {
    const time = Date.parse(row.at ?? "");
    if (!Number.isFinite(time)) continue;
    let mark = markOf(marks, row.source);
    if (!mark) {
      mark = {
        source: row.source.kind,
        number: row.source.number,
        through: row.at as string,
        keys: [],
        before: -Infinity,
      };
      marks.push(mark);
    }
    if (time > Date.parse(mark.through)) mark.through = row.at as string;
    mark.keys.push(itemKey(row));
  }
  return marks.map(({ before, ...mark }) => {
    const start = Date.parse(mark.through) - MARK_WINDOW;
    return {
      ...mark,
      keys: [...new Set(mark.keys)].filter((key) => {
        const time = times.get(`${mark.source} ${mark.number} ${key}`);
        return Number.isFinite(time)
          ? (time as number) > start
          : before > start;
      }),
    };
  });
}

// After a round is sent: renew the task's lease with `Feedback:` lines that
// cover `sent`, then mark them delivered. The send comes first, so a failed
// renewal throws and leaves them pending for the next holder (PF3.5). A sent
// item with no time stays pending, as no line can cover it.
export async function recordDelivery(
  store: Store,
  github: ClaimGitHub,
  repository: string,
  taskId: string,
  sent: FeedbackRow[],
  now = Date.now(),
) {
  const known = store
      .list<FeedbackRow>("pr_feedback")
      .filter((row) => row.taskId === taskId),
    marks = await renewFeedback(
      store,
      github,
      repository,
      taskId,
      (old) => deliveredMarks(old, sent, known),
      now,
    ),
    deliveredAt = new Date(now).toISOString();
  store.transaction(() => {
    for (const row of sent)
      if (Number.isFinite(Date.parse(row.at ?? "")))
        store.put("pr_feedback", {
          ...(store.get<FeedbackRow>("pr_feedback", row.id) ?? row),
          state: "delivered",
          deliveredAt,
        });
  });
  return marks;
}

// Keeps a source's items in `pr_feedback`, one row for each task an item
// goes to (`routeOf`). A spec issue comment's row for a task is keyed
// `<item>@<task>`, because one comment may name several tasks; one that
// names none keeps the item's own key with state `spec` until an edit names
// a task. A pull request whose head is no claim branch, or an item for a task
// this workspace does not hold, keeps nothing. An
// item is `pending` when `count` counts its author, `delivered` when the
// `Feedback:` lines of its task's newest lease cover it, `after-done` when its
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
          tasks = owners(item.body).map((task) => {
            const lease = claimOf(store, repository, task.taskId)?.lease;
            return {
              ...task,
              delivered: markCovers(lease?.feedback, source, key, item.at),
              leaseAt: lease?.at ?? null,
            };
          }),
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
          : [
              {
                id: itemId,
                taskId: null,
                spec,
                done: false,
                delivered: false,
                leaseAt: null,
              },
            ];
        return targets.map(({ id, taskId, spec, done, delivered, leaseAt }) => {
          const known = store.get<FeedbackRow>("pr_feedback", id),
            state: FeedbackState = reason
              ? "shown"
              : !taskId
                ? "spec"
                : done
                  ? "after-done"
                  : delivered
                    ? "delivered"
                    : "pending",
            held =
              known?.state === "shown" &&
              SEND_HELD.has(String(known.reason)) &&
              known.body === item.body,
            counted =
              known && (held || !["pending", "shown"].includes(known.state))
                ? { role: known.role, state: known.state, reason: known.reason }
                : state === "delivered"
                  ? { role, state, reason, deliveredAt: leaseAt }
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

// What the task drawer and the spec view show of an item (PF6): its key,
// author, link, time, state, why it was not delivered, and the worker's
// answer. The body is GitHub text, data the page shows as plain text.
export interface FeedbackShown {
  key: string;
  kind: FeedbackKind;
  source: FeedbackSource;
  author: string | null;
  url: string | null;
  at: string | null;
  body: string;
  state: FeedbackState;
  reason: string | null;
  editedAfter: boolean;
  answer: string | null;
  answerNote: string | null;
}

// The items `keep` picks, oldest first.
export function feedbackShown(
  store: Store,
  keep: (row: FeedbackRow) => boolean,
): FeedbackShown[] {
  return store
    .list<FeedbackRow>("pr_feedback")
    .filter(keep)
    .sort((a, b) => (a.at ?? "").localeCompare(b.at ?? ""))
    .map((row) => ({
      key: itemKey(row),
      kind: row.kind,
      source: row.source,
      author: row.author,
      url: row.url,
      at: row.at,
      body: row.body,
      state: row.state,
      reason: row.reason,
      editedAfter: Boolean(row.editedAfter),
      answer: row.answer,
      answerNote: typeof row.answerNote === "string" ? row.answerNote : null,
    }));
}
