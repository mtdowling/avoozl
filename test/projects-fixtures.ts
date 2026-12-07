import assert from "node:assert/strict";
import { runPass, type Context } from "../src/pass.ts";
import { policy } from "../src/policy.ts";
import { Ledger } from "../src/state.ts";
import {
  Forge,
  atMinute,
  pull,
  settings,
  setup,
  slug,
} from "./epic-fixtures.ts";

export const SHARED = "https://github.com/users/alice/projects/4",
  EPIC = "https://github.com/orgs/acme-labs/projects/12";

export interface Field {
  id: string;
  name: string;
  dataType: string;
  options?: { id: string; name: string }[];
}
const text = (name: string): Field => ({
  id: `F_${name.replace(" ", "_")}`,
  name,
  dataType: "TEXT",
});
/** A board with GitHub's built-in `Status` and the text fields sync writes. */
export const fields = (): Field[] => [
  { id: "F_title", name: "Title", dataType: "TITLE" },
  {
    id: "F_status",
    name: "Status",
    dataType: "SINGLE_SELECT",
    // PJ3.5: names match ignoring case.
    options: ["Todo", "In Progress", "In review", "Blocked", "Done"].map(
      (name, i) => ({ id: `O_${i}`, name }),
    ),
  },
  { id: "F_progress", name: "progress", dataType: "TEXT" },
  { id: "F_epic", name: "Epic", dataType: "TEXT" },
  ...["Task", "Group", "Waits on", "PR"].map(text),
];
export interface Item {
  id: string;
  /** The issue's or PR's URL, or none for a draft. */
  content?: string;
  draft?: { id: string; title: string; body: string };
  type: "ISSUE" | "PULL_REQUEST" | "DRAFT_ISSUE";
  archived: boolean;
  values: Map<string, string>;
}
export interface Call {
  kind: string;
  board: string;
  /** The URLs a read resolves, or the mutations a write sends. */
  size: number;
  items: string[];
  /** The fake clock's milliseconds when the request came. */
  at: number;
}
const SHORT: Record<string, string> = {
  addProjectV2ItemById: "add",
  addProjectV2DraftIssue: "draft",
  updateProjectV2ItemFieldValue: "set",
  clearProjectV2ItemFieldValue: "clear",
  updateProjectV2DraftIssue: "edit",
  archiveProjectV2Item: "archive",
};
type Input = Record<string, string & Record<string, string>>;
/** A fake GitHub whose GraphQL endpoint holds two Projects boards. */
export class Boards extends Forge {
  boards = new Map<
    string,
    { url: string; id: string; fields: Field[]; items: Map<string, Item> }
  >();
  calls: Call[] = [];
  /** While set, every Projects request fails as GitHub's GraphQL errors do. */
  fail = false;
  /** Refuses one mutation of a request, as GitHub's partial errors do. */
  refuse?: (
    name: string,
    input: Input,
  ) => { message: string; type?: string } | undefined;
  /** Whether the tracker repository is private. */
  secret = false;
  /** The board URLs that are public. */
  publics = new Set<string>();
  /** The board URLs whose visibility read GitHub refuses. */
  unreadable = new Set<string>();
  /** The board the shared board's owner has titled after the epic, if any. */
  titled?: string;
  /** Whether the is:pr list holds archived items too. */
  listArchived = false;
  private made = 0;
  constructor() {
    super();
    this.board(SHARED);
    this.board(EPIC);
  }
  board(url: string, f = fields()) {
    const [, , , , owner, , number] = url.split("/"),
      old = this.boards.get(`${owner}/${number}`);
    this.boards.set(`${owner}/${number}`, {
      url,
      id: `P_${owner}_${number}`,
      fields: f,
      items: old?.items ?? new Map(),
    });
  }
  of(url: string) {
    return [...this.boards.values()].find((b) => b.url === url)!;
  }
  private byId(id: string) {
    return [...this.boards.values()].find((b) => b.id === id)!;
  }
  /** Puts a draft on `board` as a person or a lost state left it. */
  draft(board: string, title: string, values: Record<string, string>) {
    const b = this.of(board),
      id = `I:${b.id}:draft-${++this.made}`;
    b.items.set(id, {
      id,
      draft: { id: `DI_${this.made}`, title, body: "" },
      type: "DRAFT_ISSUE",
      archived: false,
      values: new Map(Object.entries(values)),
    });
    return b.items.get(id)!;
  }
  override openIssue(...args: Parameters<Forge["openIssue"]>) {
    const t = super.openIssue(...args);
    t.html_url = `https://github.com/${slug}/issues/${t.number}`;
    return t;
  }
  private listed(b: { items: Map<string, Item> }, q: string) {
    const nodes = [...b.items.values()]
      .filter((i) =>
        q === "is:pr"
          ? i.type === "PULL_REQUEST" && (this.listArchived || !i.archived)
          : i.values.has("Task"),
      )
      .map((i) => ({
        id: i.id,
        isArchived: i.archived,
        type: i.type,
        content: i.draft ?? (i.content ? { url: i.content } : null),
        fieldValues: {
          nodes: [...i.values].map(([name, value]) =>
            name === "Status"
              ? { name: value, field: { name } }
              : { text: value, field: { name } },
          ),
        },
      }));
    return { pageInfo: { hasNextPage: false, endCursor: null }, nodes };
  }
  override api<T>(endpoint: string, method = "GET", input?: unknown): T {
    if (endpoint === `repos/${slug}`)
      return { private: this.secret, default_branch: "main" } as T;
    if (endpoint !== "graphql") return super.api<T>(endpoint, method, input);
    const { query, variables: v } = input as {
      query: string;
      variables: Record<string, never>;
    };
    // The epic board's own reads, which these tests don't count.
    if (/query BoardVisibility/.test(query)) {
      const b = this.boards.get(`${v.l0}/${v.n0}`);
      if (!b || this.unreadable.has(b.url))
        throw Error("GraphQL: Could not resolve to a ProjectV2.");
      return {
        data: {
          b0: { projectV2: { id: b.id, public: this.publics.has(b.url) } },
        },
      } as T;
    }
    if (/query EpicBoard/.test(query))
      return {
        data: {
          repositoryOwner: this.titled && {
            id: "U_alice",
            projectV2: { id: "P_alice_4" },
            projectsV2: {
              nodes: [{ url: this.titled, title: "mapping", public: false }],
            },
          },
        },
      } as T;
    const at = this.msNow();
    if (query.startsWith("query") && query.includes("node(id: $id)")) {
      const b = this.byId(v.id),
        q = /query: "([^"]+)"/.exec(query)![1];
      this.calls.push({
        kind: q === "is:pr" ? "prs" : "list",
        board: b.url,
        size: 0,
        items: [],
        at,
      });
      if (this.fail) throw Error("GraphQL: Something went wrong.");
      return { data: { node: { items: this.listed(b, q) } } } as T;
    }
    if (query.startsWith("query")) {
      const b = this.boards.get(`${v.login}/${v.number}`),
        urls = Object.entries(v).filter(([k]) => /^u\d+$/.test(k));
      this.calls.push({
        kind: "read",
        board: b?.url ?? `${v.login}/${v.number}`,
        size: urls.length,
        items: query.includes('"has:Task"') ? ["has:Task"] : [],
        at,
      });
      if (this.fail) throw Error("GraphQL: Something went wrong.");
      return {
        data: {
          owner: {
            projectV2: b
              ? {
                  id: b.id,
                  fields: { nodes: b.fields },
                  ...(query.includes('"has:Task"') && {
                    items: this.listed(b, "has:Task"),
                  }),
                }
              : null,
          },
          // A URL GitHub can't resolve, such as a deleted PR, reads as null.
          ...Object.fromEntries(
            urls.map(([k, url]) => [
              `c${k.slice(1)}`,
              (url as string).includes("gone") ? null : { id: `N:${url}` },
            ]),
          ),
        },
      } as T;
    }
    const names = new Map(
        [...query.matchAll(/(m\d+): (\w+)\(input/g)].map((m) => [m[1], m[2]]),
      ),
      inputs = Object.entries(v).filter(([k]) => /^m\d+$/.test(k)) as [
        string,
        Input,
      ][],
      // A draft update names no project, so another input of the request,
      // or the draft itself, names its board.
      project = inputs.find(([, m]) => m.projectId)?.[1].projectId,
      b = project
        ? this.byId(project)
        : ([...this.boards.values()].find((b) =>
            [...b.items.values()].some(
              (i) => i.draft?.id === inputs[0][1].draftIssueId,
            ),
          ) ?? this.of(EPIC));
    this.calls.push({
      kind: [...new Set(inputs.map(([k]) => SHORT[names.get(k)!]))]
        .sort()
        .join("+"),
      board: b.url,
      size: inputs.length,
      items: inputs.map(([, m]) => m.itemId ?? m.contentId ?? m.title),
      at,
    });
    if (this.fail) throw Error("GraphQL: Something went wrong.");
    assert.ok(inputs.length <= 20, "at most 20 mutations a request");
    const data: Record<string, unknown> = {},
      errors: { message: string; type?: string; path: string[] }[] = [];
    for (const [k, m] of inputs) {
      const name = names.get(k)!,
        refused = this.refuse?.(name, m) ?? this.check(name, m, b);
      if (refused) {
        data[k] = null;
        errors.push({ ...refused, path: [k] });
        continue;
      }
      data[k] = this.apply(name, m, b);
    }
    if (errors.length)
      throw Object.assign(
        Error(`GraphQL: ${errors.map((e) => e.message).join("; ")}`),
        { data, errors },
      );
    return { data } as T;
  }
  /** GitHub's refusals: a deleted item, an archived one, a converted draft. */
  private check(name: string, m: Input, b: { items: Map<string, Item> }) {
    if (name === "updateProjectV2DraftIssue") {
      const item = [...b.items.values()].find(
        (i) => i.draft?.id === m.draftIssueId,
      );
      if (!item)
        return {
          type: "NOT_FOUND",
          message: `Could not resolve to a node with the global id of '${m.draftIssueId}'.`,
        };
      if (item.archived)
        return { message: "The item is archived and cannot be updated" };
      return;
    }
    if (!m.itemId) return;
    const item = b.items.get(m.itemId);
    if (!item)
      return {
        type: "NOT_FOUND",
        message: `Could not resolve to a node with the global id of '${m.itemId}'.`,
      };
    if (item.archived && name !== "archiveProjectV2Item")
      return { message: "The item is archived and cannot be updated" };
  }
  private apply(
    name: string,
    m: Input,
    b: { id: string; fields: Field[]; items: Map<string, Item> },
  ) {
    if (name === "addProjectV2ItemById") {
      const id = `I:${b.id}:${m.contentId}`;
      if (!b.items.has(id))
        b.items.set(id, {
          id,
          content: m.contentId.slice(2),
          type: m.contentId.includes("/pull/") ? "PULL_REQUEST" : "ISSUE",
          archived: false,
          values: new Map(),
        });
      return { item: { id } };
    }
    if (name === "addProjectV2DraftIssue") {
      const id = `I:${b.id}:draft-${++this.made}`,
        draft = { id: `DI_${this.made}`, title: m.title, body: m.body };
      b.items.set(id, {
        id,
        draft,
        type: "DRAFT_ISSUE",
        archived: false,
        values: new Map(),
      });
      return { projectItem: { id, content: { id: draft.id } } };
    }
    if (name === "updateProjectV2DraftIssue") {
      const item = [...b.items.values()].find(
        (i) => i.draft?.id === m.draftIssueId,
      )!;
      Object.assign(item.draft!, { title: m.title, body: m.body });
      return { draftIssue: { id: m.draftIssueId } };
    }
    const item = b.items.get(m.itemId)!;
    if (name === "archiveProjectV2Item") {
      item.archived = true;
      return { item: { id: item.id } };
    }
    const f = b.fields.find((f) => f.id === m.fieldId)!;
    if (name === "clearProjectV2ItemFieldValue") item.values.delete(f.name);
    else
      item.values.set(
        f.name,
        m.value.singleSelectOptionId
          ? f.options!.find((o) => o.id === m.value.singleSelectOptionId)!.name
          : m.value.text,
      );
    return { projectV2Item: { id: item.id } };
  }
  /** What `board` shows for the issue or PR at `url`, by field name. */
  shown(board: string, url: string) {
    const item = [...this.of(board).items.values()].find(
      (i) => i.content === url,
    );
    return item && Object.fromEntries(item.values);
  }
  /** The task row on `board` whose `Task` is `task`, as GitHub holds it. */
  row(board: string, task: string) {
    return [...this.of(board).items.values()].find(
      (i) => i.draft && i.values.get("Task") === task,
    );
  }
  /** The calls of one pass, as `kind size` lines with the board's number. */
  pass(c: Context, write = true) {
    this.calls = [];
    const report = runPass(c, write);
    return {
      report,
      calls: this.calls.map(
        (x) => `${x.kind} ${x.board.split("/").at(-1)} ${x.size}`,
      ),
    };
  }
}
export const spec = `https://github.com/${slug}/issues/1`,
  pr11 = `https://github.com/${slug}/pull/11`;
/** design's PR #11, open with its checks running. */
export const open = (over = {}) =>
  pull("design", { missing: ["test"], url: pr11, ...over });
/** design's PR #11, merged and verified. */
export const landed = (id = "design", over = {}) =>
  pull(id, {
    url: pr11,
    merged: atMinute(0),
    contained: true,
    commit: "m",
    open: false,
    ...over,
  });
/** The fixture epic on a tracker that syncs to the shared board. */
export function fixture(epics: Record<string, string> = {}) {
  const { c } = setup(),
    hub = new Boards();
  c.hub = hub;
  c.ledger = new Ledger(hub, slug, "mapping");
  c.policy = policy({
    ...settings,
    tasks: {},
    projects: { board: SHARED, epics, epicBoards: false },
  });
  return { c, hub };
}
