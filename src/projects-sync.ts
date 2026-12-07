import type { GitHub } from "./github.ts";
import { parseBoard, type Board, type Projects } from "./policy.ts";
import { splitRefs } from "./spec/spec-refs.ts";

/** PJ4.2: an item's ID on one board and the values a pass last wrote. */
export interface ProjectItem {
  item: string;
  values: Record<string, string>;
}
/** PJ11.1: a task's draft row on one board, as a pass last wrote it. */
export interface TaskRow {
  item: string;
  /** The draft's ID, gone once a person converts the row (PJ11.10). */
  draft?: string;
  title: string;
  body: string;
  values: Record<string, string>;
  /** PJ11.6: a person archived the row, so no pass writes it. */
  archived?: boolean;
}
/** PJ4.6, PJ5.2: what a pass keeps about one board between passes. */
export interface BoardRecord {
  /** The earliest time a pass writes to the board again after an error. */
  retry?: string;
  /** The fields and `Status` options the board lacked at its last read. */
  missing?: string[];
  /** The URLs the board's last read couldn't resolve to an issue or PR. */
  unresolved?: string[];
  /** When a pass last read the board. */
  checked?: string;
  /** PJ12.3: when a pass archived the board's task PR items. */
  swept?: string;
}
/** One spec issue and the values each board should show. */
export interface Wanted {
  /** The issue's URL. */
  url: string;
  values: Record<string, string>;
  /** Its stored items by board URL, when a pass stored any. */
  items?: Record<string, ProjectItem>;
  /** Stores its items, in the state comment that holds its spec. */
  keep: (items: Record<string, ProjectItem>) => void;
}
/** PJ9, PJ10: one task's row and what its board should show. */
export interface WantedRow {
  task: string;
  title: string;
  body: string;
  values: Record<string, string>;
  /** Its stored row on the row board, when a pass stored one. */
  row?: TaskRow;
  /** PJ11.3, PJ11.8: the plan no longer has the task. */
  removed?: boolean;
  /** Stores the row, or drops it, in the task's own stored state. */
  keep: (row: TaskRow | undefined) => void;
}
/** PJ12.2: a task PR's stored item on one board. */
export interface PullItem {
  board: string;
  item: string;
  /** Drops the item from the task's stored state. */
  drop: () => void;
}
/** PJ9, PJ12: the task rows and the task PR items a pass keeps in step. */
export interface Rows {
  /** PJ9.3: the epic's own board, the only one that gets task rows. */
  board?: string;
  epic: string;
  wanted: WantedRow[];
  pulls: PullItem[];
  /** PJ12.3: each PR a task names as its current or an earlier PR. */
  named: Set<string>;
}
export interface Warning {
  kind: "projects";
  detail: string;
}
const STATUSES = ["Todo", "In progress", "In review", "Blocked", "Done"];
const TEXT = ["Progress", "Epic"],
  ROW_TEXT = ["Task", "Group", "Waits on", "PR"];
// PJ3.1: the row kinds each `Status` names.
const TODO = ["ready", "prerequisites", "approval", "manual"],
  RUNNING = [
    "claim",
    "running",
    "dispatch",
    "dispatch-unknown",
    "repair",
    "stacked",
  ],
  REVIEW = [
    "checks",
    "base-update",
    "queued",
    "merge-queue",
    "landing",
    "review",
    "human-review",
    "human-merge",
    // MQ20.1, §D14: a PR held out of a full merge queue is ready to land.
    "queue-full",
    // MQ24.6: a member PR lands through its train.
    "train",
  ],
  BLOCKED = [
    "conflict",
    "configuration",
    "held",
    "human-host",
    "repair-failed",
    "review-cap",
    "policy",
    "paused",
  ];
/**
 * PJ3.1: a task row's `Status` for its row kind, or none for a kind PJ3.1
 * doesn't name. `Done` wins, then `Blocked`, then `In progress` for a draft
 * PR, which is still being built.
 */
export function taskStatus(
  kind: string,
  stopped: boolean,
  landed: boolean,
  draft = false,
) {
  if (landed) return "Done";
  if (stopped || BLOCKED.includes(kind)) return "Blocked";
  if (draft) return "In progress";
  if (REVIEW.includes(kind)) return "In review";
  if (RUNNING.includes(kind)) return "In progress";
  if (TODO.includes(kind)) return "Todo";
}
/** PJ3.2: a spec issue's `Status`. */
export function specStatus(started: boolean, completed: boolean) {
  return completed ? "Done" : started ? "In progress" : "Todo";
}
/** PJ2.2: the shared board and the root epic's own board, when it has one. */
export function boardsFor(p: Projects, epic: string) {
  return [...new Set([p.board, ...(p.epics[epic] ? [p.epics[epic]] : [])])];
}
// PJ9.2: an `@` before a name would read as a mention, so a zero-width
// space follows it.
const unmentioned = (text: string) => text.replace(/@(?=[\w-])/g, "@\u200b");
/** PJ9.1: a task row's title, the task's title without its refs and tags. */
export const rowTitle = (title: string) =>
  unmentioned(
    splitRefs(title)
      .title.replace(/\s*\(\*\*(?:MANUAL|PARALLEL|CI-SPEED)\*\*\)$/, "")
      .trim(),
  );
/** PJ9.2: a task row's body, which links its spec issue and PR. */
export const rowBody = (task: string, issue?: string, pull?: string) =>
  [
    `Task \`${unmentioned(task)}\`${issue ? ` of ${issue}` : ""}.`,
    ...(pull ? [`PR: ${pull}`] : []),
  ].join("\n\n");
interface Field {
  id: string;
  name: string;
  dataType?: string;
  options?: { id: string; name: string }[];
}
const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();
/** PJ3.5: a field by name, ignoring case, when it has the type sync writes. */
function field(fields: Field[], name: string) {
  const f = fields.find((f) => same(f.name, name));
  if (!f) return undefined;
  const wanted = name === "Status" ? "SINGLE_SELECT" : "TEXT";
  return f.dataType === wanted ? f : undefined;
}
/** PJ5.2, PJ10.7: what a board lacks of the fields and options sync writes. */
function lacking(fields: Field[], rows: boolean) {
  const status = field(fields, "Status");
  return [
    ...(status
      ? STATUSES.filter(
          (s) => !status.options?.some((o) => same(o.name, s)),
        ).map((s) => `Status option ${s}`)
      : ["Status"]),
    ...[...TEXT, ...(rows ? ROW_TEXT : [])].filter(
      (name) => !field(fields, name),
    ),
  ];
}
// PJ4.1: every Projects read and write goes through the GitHub layer's
// `api`, as one GraphQL request each.
function graphql<T>(hub: GitHub, query: string, variables: object) {
  return hub.api<{ data: T }>("graphql", "POST", { query, variables }).data;
}
/** An item of a board's `has:Task` or `is:pr` list. */
interface Listed {
  id: string;
  isArchived: boolean;
  type: string;
  content: { id?: string; title?: string; body?: string; url?: string } | null;
  fieldValues: {
    nodes: ({
      text?: string;
      name?: string;
      field?: { name?: string };
    } | null)[];
  };
}
interface Page {
  pageInfo: { hasNextPage: boolean; endCursor: string | null };
  nodes: Listed[];
}
const ROW_FIELDS = ["Status", "Epic", ...ROW_TEXT];
/**
 * PJ11.4: the row values a listed item shows, by the names sync writes, so
 * an adopted row's old values are set or cleared like a stored row's.
 */
function shown(n: Listed) {
  const values: Record<string, string> = {};
  for (const v of n.fieldValues.nodes) {
    const name = ROW_FIELDS.find((f) => same(f, v?.field?.name ?? "")),
      value = v?.text ?? v?.name;
    if (!name || value === undefined) continue;
    values[name] =
      name === "Status"
        ? (STATUSES.find((s) => same(s, value)) ?? value)
        : value;
  }
  return values;
}
const LISTED = `pageInfo { hasNextPage endCursor } nodes { id isArchived type content { ... on DraftIssue { id title body } ... on PullRequest { url } } fieldValues(first: 20) { nodes { ... on ProjectV2ItemFieldTextValue { text field { ... on ProjectV2FieldCommon { name } } } ... on ProjectV2ItemFieldSingleSelectValue { name field { ... on ProjectV2FieldCommon { name } } } } } }`,
  // PJ11.4: task rows, archived ones included.
  TASK_ROWS = `items(first: 100, after: $after, query: "has:Task", archivedStates: [ARCHIVED, NOT_ARCHIVED]) { ${LISTED} }`;
/**
 * PJ4.3: one read of a board's fields and options and of each URL's node
 * ID. With `rows`, the same read holds the first page of the board's task
 * rows (PJ11.4).
 */
function readBoard(hub: GitHub, b: Board, urls: string[], rows: boolean) {
  const owner = b.scope === "users" ? "user" : "organization",
    vars = urls.map((_, i) => `, $u${i}: URI!`).join(""),
    contents = urls
      .map(
        (_, i) =>
          ` c${i}: resource(url: $u${i}) { ... on Issue { id } ... on PullRequest { id } }`,
      )
      .join("");
  const data = graphql<
    Record<string, { id?: string } | null> & {
      owner: {
        projectV2: {
          id: string;
          fields: { nodes: Field[] };
          items?: Page;
        } | null;
      } | null;
    }
  >(
    hub,
    `query($login: String!, $number: Int!${rows ? ", $after: String" : ""}${vars}) { owner: ${owner}(login: $login) { projectV2(number: $number) { id fields(first: 50) { nodes { ... on ProjectV2FieldCommon { id name dataType } ... on ProjectV2SingleSelectField { options { id name } } } }${rows ? ` ${TASK_ROWS}` : ""} } }${contents} }`,
    {
      login: b.owner,
      number: b.number,
      ...(rows && { after: null }),
      ...Object.fromEntries(urls.map((u, i) => [`u${i}`, u])),
    },
  );
  const project = data.owner?.projectV2;
  if (!project) throw Error("GitHub finds no such project.");
  return {
    id: project.id,
    fields: project.fields.nodes,
    contents: urls.map((_, i) => data[`c${i}`]?.id),
    rows: project.items
      ? [
          ...project.items.nodes,
          ...more(hub, project.id, TASK_ROWS, project.items),
        ]
      : [],
  };
}
/** The pages of a board's item list after `first`, 100 at a time. */
function more(hub: GitHub, id: string, items: string, first: Page) {
  const out: Listed[] = [];
  for (let page = first; page.pageInfo.hasNextPage; ) {
    page = graphql<{ node: { items: Page } }>(
      hub,
      `query($id: ID!, $after: String) { node(id: $id) { ... on ProjectV2 { ${items} } } }`,
      { id, after: page.pageInfo.endCursor },
    ).node.items;
    out.push(...page.nodes);
  }
  return out;
}
/** PJ12.3: every PR item on a board, from the `is:pr` filter. */
function pullItems(hub: GitHub, id: string) {
  const items = `items(first: 100, after: $after, query: "is:pr") { ${LISTED} }`,
    first = graphql<{ node: { items: Page } }>(
      hub,
      `query($id: ID!, $after: String) { node(id: $id) { ... on ProjectV2 { ${items} } } }`,
      { id, after: null },
    ).node.items;
  return [...first.nodes, ...more(hub, id, items, first)];
}
/** A GraphQL error GitHub answered for one alias of a request. */
interface Refusal {
  message: string;
  type?: string;
}
/** What one mutation answers: an added item, or a draft and its item. */
interface Answer {
  item?: { id: string };
  projectItem?: { id: string; content?: { id?: string } | null };
}
/** A mutation and what its answer, or its refusal, does. */
interface Mutation {
  name: string;
  type: string;
  pick: string;
  input: object;
  done: (answer: Answer) => void;
  /** Handles a refusal; false makes the board rest under PJ4.6. */
  refused?: (r: Refusal) => boolean;
}
const kind = (name: string, type: string, pick: string) => ({
  name,
  type,
  pick,
});
const ADD = kind(
    "addProjectV2ItemById",
    "AddProjectV2ItemByIdInput",
    "item { id }",
  ),
  DRAFT = kind(
    "addProjectV2DraftIssue",
    "AddProjectV2DraftIssueInput",
    "projectItem { id content { ... on DraftIssue { id } } }",
  ),
  SET = kind(
    "updateProjectV2ItemFieldValue",
    "UpdateProjectV2ItemFieldValueInput",
    "projectV2Item { id }",
  ),
  CLEAR = kind(
    "clearProjectV2ItemFieldValue",
    "ClearProjectV2ItemFieldValueInput",
    "projectV2Item { id }",
  ),
  EDIT = kind(
    "updateProjectV2DraftIssue",
    "UpdateProjectV2DraftIssueInput",
    "draftIssue { id }",
  ),
  ARCHIVE = kind(
    "archiveProjectV2Item",
    "ArchiveProjectV2ItemInput",
    "item { id }",
  );
// GitHub's answers for an item that is gone and one a person archived.
const gone = (r: Refusal) =>
    r.type === "NOT_FOUND" || /Could not resolve to a node/.test(r.message),
  archivedItem = (r: Refusal) =>
    /The item is archived and cannot be updated/.test(r.message);
/**
 * PJ4.3, PJ11.2, PJ11.9: sends `ms` as aliased mutations, at most 20 a
 * request, each request at least a second after the last. Each answer the
 * request's `data` holds is handled before its errors, so what GitHub made
 * is stored even when another mutation in the request failed.
 */
function send(hub: GitHub, ms: Mutation[]) {
  for (let from = 0; from < ms.length; from += 20) {
    const part = ms.slice(from, from + 20);
    let data!: Record<string, Answer | null>,
      errors: (Refusal & { path?: unknown[] })[] = [],
      failure: unknown;
    hub.spaceMutation();
    try {
      data = graphql(
        hub,
        `mutation(${part.map((m, i) => `$m${i}: ${m.type}!`).join(", ")}) { ${part.map((m, i) => `m${i}: ${m.name}(input: $m${i}) { ${m.pick} }`).join(" ")} }`,
        Object.fromEntries(part.map((m, i) => [`m${i}`, m.input])),
      );
    } catch (e) {
      const partial = e as { data?: typeof data; errors?: typeof errors };
      if (!partial.data || typeof partial.data !== "object") throw e;
      ({ data, errors = [] } = partial as Required<typeof partial>);
      failure = e;
    }
    part.forEach((m, i) => {
      const answer = data[`m${i}`];
      if (answer) m.done(answer);
    });
    let rest = false;
    part.forEach((m, i) => {
      if (data[`m${i}`]) return;
      const r = errors.find((e) => e.path?.[0] === `m${i}`) ?? {
        message: "no answer",
      };
      if (!m.refused?.(r)) rest = true;
    });
    if (rest) throw failure ?? Error("GitHub answered a mutation with null.");
  }
}
const HOUR = 3600000;
/**
 * PJ2-PJ5, PJ9-PJ12: puts each wanted spec issue on each board, each task
 * row on the epic's own board, with their values, and archives task PR
 * items. Only a writing pass calls GitHub, and only for a board with a
 * change, outside an error's hour of rest. Returns the `projects` warnings
 * for `status`.
 */
export function keepItems(
  hub: GitHub,
  boards: string[],
  wanted: Wanted[],
  records: Record<string, BoardRecord>,
  now: string,
  write: boolean,
  rows?: Rows,
): Warning[] {
  const failures = new Map<string, string>(),
    // Each item's stored boards, as this pass leaves them.
    kept = new Map(wanted.map((w) => [w, { ...w.items }])),
    store = (w: Wanted) => w.keep(kept.get(w)!),
    // Each task's stored row on the row board, as this pass leaves it.
    held = new Map((rows?.wanted ?? []).map((r) => [r, r.row])),
    hold = (r: WantedRow, row: TaskRow | undefined) => {
      held.set(r, row);
      r.keep(row);
    };
  for (const url of write ? boards : []) {
    const b = parseBoard(url)!,
      rec = records[url] ?? {},
      rowBoard = rows?.board === url;
    if (rec.retry && Date.parse(now) < Date.parse(rec.retry)) continue;
    // PJ5.2, PJ4.4: what the last read lacked is no change until an hour
    // after that read, when a person may have fixed the board.
    const stale =
        !rec.checked || Date.parse(now) >= Date.parse(rec.checked) + HOUR,
      missing = new Set(stale ? [] : (rec.missing ?? [])),
      unresolved = new Set(stale ? [] : (rec.unresolved ?? [])),
      skipped = (name: string, value?: string) =>
        missing.has(name) ||
        (name === "Status" && missing.has(`Status option ${value}`)),
      changed = (w: Wanted) => {
        const item = kept.get(w)![url];
        if (!item) return !unresolved.has(w.url);
        return Object.entries(w.values).some(
          ([k, v]) => item.values[k] !== v && !skipped(k, v),
        );
      },
      rowChanged = (r: WantedRow) => {
        const row = held.get(r);
        if (r.removed) return !!row;
        if (!row) return !missing.has("Task");
        if (row.archived) return false;
        if (row.draft && (row.title !== r.title || row.body !== r.body))
          return true;
        return writes(r, row).some(([k, v]) => !skipped(k, v));
      },
      pulls = (rows?.pulls ?? []).filter((p) => p.board === url),
      sweep = !!rows && !rec.swept;
    const changes = wanted.filter(changed),
      rowChanges = rowBoard ? rows!.wanted.filter(rowChanged) : [];
    // PJ4.4: nothing to change means no Projects call.
    if (!changes.length && !rowChanges.length && !pulls.length && !sweep)
      continue;
    try {
      const fresh = changes.filter((w) => !kept.get(w)![url]),
        adding = rowChanges.filter((r) => !r.removed && !held.get(r)),
        board = readBoard(
          hub,
          b,
          fresh.map((w) => w.url),
          adding.length > 0,
        ),
        gaps = lacking(board.fields, rowBoard);
      if (gaps.length) rec.missing = gaps;
      else delete rec.missing;
      // A URL this read skipped keeps its place until the next full read.
      const lost = [
        ...fresh.filter((_, i) => !board.contents[i]).map((w) => w.url),
        ...[...unresolved].filter((u) =>
          wanted.some((w) => w.url === u && !kept.get(w)![url]),
        ),
      ];
      if (lost.length) rec.unresolved = [...new Set(lost)];
      else delete rec.unresolved;
      rec.checked = now;
      records[url] = rec;
      const project = board.id;
      // PJ12.3: the board's PR items, once, besides the ones stored.
      const archive = new Map(pulls.map((p) => [p.item, [p.drop]]));
      if (sweep)
        for (const n of pullItems(hub, project))
          if (n.content?.url && rows!.named.has(n.content.url) && !n.isArchived)
            archive.set(n.id, archive.get(n.id) ?? []);
      // PJ11.4: a task with no stored row adopts its epic's row that no
      // stored row names.
      const named = new Set(
          [...held.values()].flatMap((row) => (row ? [row.item] : [])),
        ),
        canAdd = !!field(board.fields, "Task");
      for (const r of adding) {
        const found = board.rows.find((n) => {
          const v = shown(n);
          return v.Task === r.task && v.Epic === rows!.epic && !named.has(n.id);
        });
        if (!found) continue;
        named.add(found.id);
        hold(r, {
          item: found.id,
          ...(found.type === "DRAFT_ISSUE" &&
            found.content?.id && { draft: found.content.id }),
          title: found.content?.title ?? r.title,
          body: found.content?.body ?? r.body,
          values: shown(found),
          ...(found.isArchived && { archived: true }),
        });
      }
      send(
        hub,
        fresh.flatMap((w, i) =>
          board.contents[i]
            ? [
                {
                  ...ADD,
                  input: { projectId: project, contentId: board.contents[i] },
                  done: (a: Answer) => {
                    kept.get(w)![url] = { item: a.item!.id, values: {} };
                    store(w);
                  },
                },
              ]
            : [],
        ),
      );
      // PJ10.7: a board without `Task` gets no row, since a lost state
      // couldn't adopt it.
      send(
        hub,
        (canAdd ? adding : [])
          .filter((r) => !held.get(r))
          .map((r) => ({
            ...DRAFT,
            input: { projectId: project, title: r.title, body: r.body },
            done: (a: Answer) =>
              hold(r, {
                item: a.projectItem!.id,
                ...(a.projectItem!.content?.id && {
                  draft: a.projectItem!.content.id,
                }),
                title: r.title,
                body: r.body,
                values: {},
              }),
          })),
      );
      // PJ3.5, PJ5.1, PJ5.2: a value goes only into a field and option the
      // board has, matched ignoring case. No pass adds either.
      const sets: Mutation[] = [];
      // A value the board lacked until this read is a change now.
      for (const w of wanted) {
        const item = kept.get(w)![url];
        if (!item) continue;
        for (const [name, text] of Object.entries(w.values)) {
          if (item.values[name] === text) continue;
          const f = field(board.fields, name),
            option = f?.options?.find((o) => same(o.name, text));
          if (!f || (name === "Status" && !option)) continue;
          sets.push({
            ...SET,
            input: {
              projectId: project,
              itemId: item.item,
              fieldId: f.id,
              value: option ? { singleSelectOptionId: option.id } : { text },
            },
            done: () => {
              const item = kept.get(w)![url];
              kept.get(w)![url] = {
                ...item,
                values: { ...item.values, [name]: text },
              };
              store(w);
            },
          });
        }
      }
      for (const r of rowBoard ? rows!.wanted : []) {
        const row = held.get(r);
        if (!row) continue;
        // PJ11.3, PJ11.8: a removed task's row is archived, then dropped.
        if (r.removed) {
          if (row.archived) hold(r, undefined);
          else archive.set(row.item, [() => hold(r, undefined)]);
          continue;
        }
        // PJ11.6: a row a person archived gets no write and stays archived.
        if (row.archived) continue;
        // PJ11.5, PJ11.6: a refusal for a deleted row drops it, and one for
        // an archived row keeps it unwritten.
        const refused = (e: Refusal) => {
          if (!held.get(r)) return true;
          if (archivedItem(e)) {
            hold(r, { ...held.get(r)!, archived: true });
            return true;
          }
          if (gone(e)) hold(r, undefined);
          return false;
        };
        // PJ11.10: only a draft's title and body are written.
        if (row.draft && (row.title !== r.title || row.body !== r.body))
          sets.push({
            ...EDIT,
            input: { draftIssueId: row.draft, title: r.title, body: r.body },
            done: () =>
              held.get(r) &&
              hold(r, { ...held.get(r)!, title: r.title, body: r.body }),
            // A converted draft's ID resolves to nothing, but its item stays.
            refused: (e) => {
              if (!held.get(r) || archivedItem(e)) return refused(e);
              if (!gone(e)) return false;
              const { draft: _, ...rest } = held.get(r)!;
              hold(r, rest);
              return true;
            },
          });
        for (const [name, text] of writes(r, row)) {
          const f = field(board.fields, name),
            option = text && f?.options?.find((o) => same(o.name, text));
          if (!f || (name === "Status" && !option)) continue;
          const value = (row: TaskRow) => {
            const values = { ...row.values };
            if (text === undefined) delete values[name];
            else values[name] = text;
            return values;
          };
          sets.push({
            // PJ10.6: a value no longer wanted is cleared.
            ...(text === undefined ? CLEAR : SET),
            input: {
              projectId: project,
              itemId: row.item,
              fieldId: f.id,
              ...(text !== undefined && {
                value: option ? { singleSelectOptionId: option.id } : { text },
              }),
            },
            done: () =>
              held.get(r) &&
              hold(r, { ...held.get(r)!, values: value(held.get(r)!) }),
            refused,
          });
        }
      }
      // PJ12.2: each task PR item is archived once, then forgotten. One
      // that is gone or already archived needs nothing more.
      for (const [item, drops] of archive)
        sets.push({
          ...ARCHIVE,
          input: { projectId: project, itemId: item },
          done: () => drops.forEach((d) => d()),
          refused: (e) => {
            if (!gone(e) && !archivedItem(e)) return false;
            drops.forEach((d) => d());
            return true;
          },
        });
      send(hub, sets);
      if (sweep) rec.swept = now;
      delete rec.retry;
    } catch (e) {
      // A bug in Avoozl isn't GitHub's error, so it stops the pass.
      if (e instanceof TypeError || e instanceof RangeError) throw e;
      // PJ4.6: the pass goes on, keeps what it stored, and rests the board.
      rec.retry = new Date(Date.parse(now) + HOUR).toISOString();
      records[url] = rec;
      failures.set(url, (e as Error).message.replace(/\.$/, ""));
    }
  }
  return boards.flatMap((url) => {
    const rec = records[url],
      out: Warning[] = [],
      fields = (rec?.missing ?? []).filter(
        (m) => !(m === "Task" && rows?.board === url),
      );
    if (rec?.retry && Date.parse(now) < Date.parse(rec.retry))
      out.push({
        kind: "projects",
        detail: `${failures.has(url) ? `Projects sync with ${url} failed: ${failures.get(url)}` : `Projects sync with ${url} failed`}. Avoozl kept its stored values and retries after ${rec.retry}.`,
      });
    if (rows?.board === url && rec?.missing?.includes("Task"))
      out.push({
        kind: "projects",
        detail: `${url} lacks Task, so Avoozl adds no task row to it. Run avoozl projects setup to add it.`,
      });
    if (fields.length)
      out.push({
        kind: "projects",
        detail: `${url} lacks ${fields.join(", ")}, so Avoozl skips those values. Run avoozl projects setup to add them.`,
      });
    return out;
  });
}
/**
 * PJ10: the values of a task row that differ from what its board shows,
 * with undefined for a value to clear. A row kind with no `Status` writes
 * none (PJ3.1).
 */
function writes(r: WantedRow, row: TaskRow) {
  const names = new Set([
    ...Object.keys(r.values),
    ...Object.keys(row.values).filter((k) => k !== "Status"),
  ]);
  return [...names]
    .map((k) => [k, r.values[k]] as [string, string | undefined])
    .filter(([k, v]) => row.values[k] !== v);
}
