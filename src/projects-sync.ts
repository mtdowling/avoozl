import type { GitHub } from "./github.ts";
import { parseBoard, type Board, type Projects } from "./policy.ts";

/** PJ4.2: an item's ID on one board and the values a pass last wrote. */
export interface ProjectItem {
  item: string;
  values: Record<string, string>;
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
}
/** One spec issue or task PR and the values each board should show. */
export interface Wanted {
  /** The issue's or PR's URL. */
  url: string;
  values: Record<string, string>;
  /** Its stored items by board URL, when a pass stored any. */
  items?: Record<string, ProjectItem>;
  /** Stores its items, in the state comment that holds its spec or task. */
  keep: (items: Record<string, ProjectItem>) => void;
}
export interface Warning {
  kind: "projects";
  detail: string;
}
const STATUSES = ["Todo", "In progress", "In review", "Blocked", "Done"];
const TEXT = ["Progress", "Epic"];
const RUNNING = ["running", "dispatch", "repair", "stacked"],
  REVIEW = [
    "checks",
    "base-update",
    "queued",
    "landing",
    "review",
    "human-review",
    "human-merge",
    // MQ20.1, §D14: a PR held out of a full merge queue is ready to land.
    "queue-full",
  ],
  BLOCKED = ["conflict", "configuration", "held"];
/**
 * PJ3.1: a task PR's `Status` for its row, or none for a row PJ3.1 doesn't
 * name. §D7: a draft PR is still being built, so it shows `In progress`
 * until its worker marks it ready.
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
}
/** PJ3.2: a spec issue's `Status`. */
export function specStatus(started: boolean, completed: boolean) {
  return completed ? "Done" : started ? "In progress" : "Todo";
}
/** PJ2.2: the shared board and the root epic's own board, when it has one. */
export function boardsFor(p: Projects, epic: string) {
  return [...new Set([p.board, ...(p.epics[epic] ? [p.epics[epic]] : [])])];
}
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
/** PJ5.2: what a board lacks of the fields and options PJ3 writes. */
function lacking(fields: Field[]) {
  const status = field(fields, "Status");
  return [
    ...(status
      ? STATUSES.filter(
          (s) => !status.options?.some((o) => same(o.name, s)),
        ).map((s) => `Status option ${s}`)
      : ["Status"]),
    ...TEXT.filter((name) => !field(fields, name)),
  ];
}
// PJ4.1: every Projects read and write goes through the GitHub layer's
// `api`, as one GraphQL request each.
function graphql<T>(hub: GitHub, query: string, variables: object) {
  return hub.api<{ data: T }>("graphql", "POST", { query, variables }).data;
}
/** PJ4.3: one read of a board's fields and options and of each URL's node ID. */
function readBoard(hub: GitHub, b: Board, urls: string[]) {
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
        projectV2: { id: string; fields: { nodes: Field[] } } | null;
      } | null;
    }
  >(
    hub,
    `query($login: String!, $number: Int!${vars}) { owner: ${owner}(login: $login) { projectV2(number: $number) { id fields(first: 50) { nodes { ... on ProjectV2FieldCommon { id name dataType } ... on ProjectV2SingleSelectField { options { id name } } } } } }${contents} }`,
    {
      login: b.owner,
      number: b.number,
      ...Object.fromEntries(urls.map((u, i) => [`u${i}`, u])),
    },
  );
  const project = data.owner?.projectV2;
  if (!project) throw Error("GitHub finds no such project.");
  return {
    id: project.id,
    fields: project.fields.nodes,
    contents: urls.map((_, i) => data[`c${i}`]?.id),
  };
}
const ADD = {
    name: "addProjectV2ItemById",
    type: "AddProjectV2ItemByIdInput",
    pick: "item { id }",
  },
  SET = {
    name: "updateProjectV2ItemFieldValue",
    type: "UpdateProjectV2ItemFieldValueInput",
    pick: "projectV2Item { id }",
  };
/**
 * PJ4.3: sends `inputs` as aliased mutations, at most 20 a request, and
 * hands each request's answers to `done` before sending the next.
 */
function send(
  hub: GitHub,
  m: typeof ADD,
  inputs: object[],
  done: (answers: { item?: { id: string } }[], from: number) => void,
) {
  for (let from = 0; from < inputs.length; from += 20) {
    const part = inputs.slice(from, from + 20),
      data = graphql<Record<string, { item?: { id: string } }>>(
        hub,
        `mutation(${part.map((_, i) => `$m${i}: ${m.type}!`).join(", ")}) { ${part.map((_, i) => `m${i}: ${m.name}(input: $m${i}) { ${m.pick} }`).join(" ")} }`,
        Object.fromEntries(part.map((input, i) => [`m${i}`, input])),
      );
    done(
      part.map((_, i) => data[`m${i}`]),
      from,
    );
  }
}
const HOUR = 3600000;
/**
 * PJ2-PJ5: puts each wanted item on each board with its values. Only a
 * writing pass calls GitHub, and only for a board with a change, outside
 * an error's hour of rest. Returns the `projects` warnings for `status`.
 */
export function keepItems(
  hub: GitHub,
  boards: string[],
  wanted: Wanted[],
  records: Record<string, BoardRecord>,
  now: string,
  write: boolean,
): Warning[] {
  const failures = new Map<string, string>(),
    // Each item's stored boards, as this pass leaves them.
    kept = new Map(wanted.map((w) => [w, { ...w.items }])),
    store = (w: Wanted) => w.keep(kept.get(w)!);
  for (const url of write ? boards : []) {
    const b = parseBoard(url)!,
      rec = records[url] ?? {};
    if (rec.retry && Date.parse(now) < Date.parse(rec.retry)) continue;
    // PJ5.2, PJ4.4: what the last read lacked is no change until an hour
    // after that read, when a person may have fixed the board.
    const stale =
        !rec.checked || Date.parse(now) >= Date.parse(rec.checked) + HOUR,
      missing = new Set(stale ? [] : (rec.missing ?? [])),
      unresolved = new Set(stale ? [] : (rec.unresolved ?? [])),
      skipped = (name: string, value: string) =>
        missing.has(name) ||
        (name === "Status" && missing.has(`Status option ${value}`)),
      changed = (w: Wanted) => {
        const item = kept.get(w)![url];
        if (!item) return !unresolved.has(w.url);
        return Object.entries(w.values).some(
          ([k, v]) => item.values[k] !== v && !skipped(k, v),
        );
      };
    const changes = wanted.filter(changed);
    // PJ4.4: nothing to change means no Projects call.
    if (!changes.length) continue;
    try {
      const fresh = changes.filter((w) => !kept.get(w)![url]),
        board = readBoard(
          hub,
          b,
          fresh.map((w) => w.url),
        ),
        gaps = lacking(board.fields);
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
      const adds = fresh.flatMap((w, i) =>
        board.contents[i] ? [{ w, content: board.contents[i]! }] : [],
      );
      send(
        hub,
        ADD,
        adds.map((a) => ({ projectId: board.id, contentId: a.content })),
        (answers, from) =>
          answers.forEach((answer, i) => {
            const w = adds[from + i].w;
            kept.get(w)![url] = { item: answer.item!.id, values: {} };
            store(w);
          }),
      );
      // PJ3.5, PJ5.1, PJ5.2: a value goes only into a field and option the
      // board has, matched ignoring case. No pass adds either.
      const sets: { w: Wanted; name: string; text: string; input: object }[] =
        [];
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
            w,
            name,
            text,
            input: {
              projectId: board.id,
              itemId: item.item,
              fieldId: f.id,
              value: option ? { singleSelectOptionId: option.id } : { text },
            },
          });
        }
      }
      send(
        hub,
        SET,
        sets.map((s) => s.input),
        (_answers, from) => {
          for (const s of sets.slice(from, from + 20)) {
            const item = kept.get(s.w)![url];
            kept.get(s.w)![url] = {
              ...item,
              values: { ...item.values, [s.name]: s.text },
            };
            store(s.w);
          }
        },
      );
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
      out: Warning[] = [];
    if (rec?.retry && Date.parse(now) < Date.parse(rec.retry))
      out.push({
        kind: "projects",
        detail: `${failures.has(url) ? `Projects sync with ${url} failed: ${failures.get(url)}` : `Projects sync with ${url} failed`}. Avoozl kept its stored values and retries after ${rec.retry}.`,
      });
    if (rec?.missing?.length)
      out.push({
        kind: "projects",
        detail: `${url} lacks ${rec.missing.join(", ")}, so Avoozl skips those values. Run avoozl projects setup to add them.`,
      });
    return out;
  });
}
