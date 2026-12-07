// PJ8.4: reads each board item a pass stored for a spec issue, and prints
// the item's live `Status` beside the value the pass last wrote. It exits 1
// on a difference, or when no pass has set a spec issue's `Status` on the
// tracker's shared board yet. It writes nothing.
//
// PJ15.2: with `--rows`, it reads each task row a pass stored on an epic's
// own board instead, and prints the row's live `Status`, `Task`, `Waits on`
// and `PR` beside the values the pass last wrote. It exits 1 on a
// difference, a row gone from its board, a task with no stored row, or no
// epic with task rows.
//
//   node scripts/projects-check.ts --repo OWNER/TRACKER [--root DIR] [--rows]
//
// `--root` is a checkout of the tracker, by default the current directory.
import { realpathSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { epicBoardUrl } from "../src/epic-boards.ts";
import { GitHub } from "../src/github.ts";
import { compile } from "../src/plan.ts";
import { repository } from "../src/policy.ts";
import type { ProjectItem, TaskRow } from "../src/projects-sync.ts";
import { mergedEpics, withSpecs } from "../src/source.ts";
import { Ledger } from "../src/state.ts";
import { trackerPolicy } from "../src/tracker.ts";

/** One spec issue and the board items a pass stored for it. */
export type Stored = {
  spec: string;
  number?: number;
  boards: Record<string, ProjectItem>;
};
/** One item's live `Status` beside the pass's value. */
export type Row = {
  spec: string;
  number?: number;
  board: string;
  pass?: string;
  live: string | null;
  ok: boolean;
};

/**
 * Compares the stored values with `live`, each item's `Status` by item ID,
 * `null` for an item with none and `undefined` for one GitHub didn't find.
 */
export function compare(
  stored: Stored[],
  live: Record<string, string | null | undefined>,
): Row[] {
  return stored.flatMap((s) =>
    Object.entries(s.boards).map(([board, { item, values }]) => {
      const now = live[item] ?? null,
        pass = values.Status;
      return {
        spec: s.spec,
        number: s.number,
        board,
        pass,
        live: now,
        ok: pass !== undefined && now !== null && now === pass,
      };
    }),
  );
}

/** Prints the rows and returns the exit code. */
export function report(
  rows: Row[],
  shared: string,
  log: (line: string) => void,
): number {
  for (const r of rows)
    log(
      `${r.ok ? "ok  " : "DIFF"} ${r.spec}${r.number ? ` #${r.number}` : ""} on ${r.board}: pass ${r.pass ?? "none"}, board ${r.live ?? "none"}`,
    );
  if (!rows.some((r) => r.board === shared && r.pass !== undefined)) {
    log(`No pass has set a spec issue's Status on ${shared} yet.`);
    return 1;
  }
  const bad = rows.filter((r) => !r.ok).length;
  log(
    bad
      ? `${bad} of ${rows.length} items differ.`
      : `All ${rows.length} items match.`,
  );
  return bad ? 1 : 0;
}

/** PJ15.2: the task row fields the check shows. */
export const ROW_FIELDS = ["Status", "Task", "Waits on", "PR"] as const;
/** One task of an epic and the row a pass stored for it on the epic's board. */
export type StoredTask = {
  epic: string;
  board: string;
  task: string;
  row?: TaskRow;
};
/** One task row's live fields beside the pass's values. */
export type TaskCheck = StoredTask & {
  /** Each field's value on the board, `undefined` when the row is gone. */
  live?: Record<string, string>;
  ok: boolean;
};

/**
 * Compares each task's stored row with its live fields by item ID. A row
 * with no live fields is gone from its board. A row a person archived is
 * shown but not compared, since no pass writes it (PJ11.6).
 */
export function compareRows(
  tasks: StoredTask[],
  live: Record<string, Record<string, string>>,
): TaskCheck[] {
  return tasks.map((t) => {
    const now = t.row && live[t.row.item];
    return {
      ...t,
      live: now,
      ok:
        !!t.row &&
        (!!t.row.archived ||
          (!!now &&
            ROW_FIELDS.every((f) => (t.row!.values[f] ?? "") === (now[f] ?? "")))),
    };
  });
}

/** Prints each task row and returns the exit code. */
export function reportRows(
  checks: TaskCheck[],
  log: (line: string) => void,
): number {
  const show = (v: string | undefined) => v || "none";
  for (const c of checks) {
    const head = `${c.ok ? "ok  " : "DIFF"} ${c.epic}/${c.task} on ${c.board}:`;
    if (!c.row) log(`${head} no row`);
    else if (c.row.archived) log(`${head} archived by a person, not written`);
    else if (!c.live) log(`${head} row ${c.row.item} is gone from the board`);
    else
      log(
        `${head} ${ROW_FIELDS.map((f) => `${f} pass ${show(c.row!.values[f])}, board ${show(c.live![f])}`).join("; ")}`,
      );
  }
  if (!checks.some((c) => c.row)) {
    log("No pass has stored a task row on an epic board yet.");
    return 1;
  }
  const bad = checks.filter((c) => !c.ok).length;
  log(
    bad
      ? `${bad} of ${checks.length} tasks differ or have no row.`
      : `All ${checks.length} task rows match.`,
  );
  return bad ? 1 : 0;
}

export function parseArgs(argv: string[]) {
  const flags = new Map<string, string>();
  let rows = false;
  for (let i = 0; i < argv.length; i += 2) {
    if (argv[i] === "--rows") {
      rows = true;
      i--;
      continue;
    }
    if (!/^--(repo|root)$/.test(argv[i]) || argv[i + 1] === undefined)
      throw Error(
        "Usage: node scripts/projects-check.ts --repo OWNER/TRACKER [--root DIR] [--rows]",
      );
    flags.set(argv[i].slice(2), argv[i + 1]);
  }
  return {
    repo: repository(flags.get("repo")),
    root: path.resolve(flags.get("root") ?? "."),
    rows,
  };
}

const value = (name: string, alias: string, kind: "name" | "text") =>
  `${alias}: fieldValueByName(name: "${name}") { ... on ${kind === "name" ? "ProjectV2ItemFieldSingleSelectValue { name }" : "ProjectV2ItemFieldTextValue { text }"} }`;
const ITEMS = `query($ids: [ID!]!) { nodes(ids: $ids) { ... on ProjectV2Item { id
  ${value("Status", "fieldValueByName", "name")} } } }`;
const ROW_ITEMS = `query($ids: [ID!]!) { nodes(ids: $ids) { ... on ProjectV2Item { id
  ${value("Status", "status", "name")} ${value("Task", "task", "text")}
  ${value("Waits on", "waits", "text")} ${value("PR", "pr", "text")} } } }`;

/** Reads the tracker's stored items and their live values, and reports. */
export function projectsCheck(
  o: { repo: string; root: string; rows?: boolean },
  hub: GitHub,
  log: (line: string) => void,
): number {
  const p = trackerPolicy(hub, o.repo);
  if (!p.projects) {
    log(`${o.repo}'s policy has no projects.`);
    return 1;
  }
  hub.labels = p.labels;
  hub.gateApp = p.gateApp;
  const projects = p.projects,
    names = mergedEpics(o.root, o.repo, p, hub);
  if (o.rows) {
    const plans = withSpecs(
        o.root,
        o.repo,
        p,
        hub,
        (_source, _tip, folders) =>
          names.map((name) => compile(name, [...folders.values()])),
        true,
      ),
      tasks = plans.flatMap((plan) => {
        const { state } = new Ledger(hub, o.repo, plan.name).read(),
          board = epicBoardUrl(projects, state);
        // PJ9.3: only an epic's own board holds task rows.
        if (!board || board === projects.board) return [];
        // shortcut: a task whose spec has no spec issue yet gets no row, and
        // neither does one of a paused spec, which this check still lists.
        return plan.tasks
          .filter((t) => state.specIssues[t.spec]?.number)
          .map((t) => ({
            epic: plan.name,
            board,
            task: t.id,
            row: state.tasks[t.id]?.rows?.[board],
          }));
      }),
      ids = tasks.flatMap((t) => (t.row ? [t.row.item] : []));
    return reportRows(compareRows(tasks, liveRows(hub, ids)), log);
  }
  const stored = names.flatMap((name) => {
    const { state } = new Ledger(hub, o.repo, name).read(),
      // Only the boards a pass writes now; an old board keeps its items.
      boards = [projects.board, epicBoardUrl(projects, state)];
    return Object.entries(state.specIssues)
      .filter(([, s]) => s.projects)
      .map(([spec, s]) => ({
        spec,
        number: s.number,
        boards: Object.fromEntries(
          Object.entries(s.projects!).filter(([u]) => boards.includes(u)),
        ),
      }));
  });
  const ids = stored.flatMap((s) => Object.values(s.boards).map((b) => b.item));
  return report(compare(stored, liveStatus(hub, ids)), p.projects.board, log);
}

const MISSING = /Could not resolve to a node with the global id of '([^']+)'/g;

/** Reads each item's live `Status`, leaving out the items that are gone. */
export function liveStatus(hub: GitHub, ids: string[]) {
  const live: Record<string, string | null> = {};
  for (const n of liveNodes<{ fieldValueByName: { name?: string } | null }>(
    hub,
    ids,
    ITEMS,
  ))
    live[n.id] = n.fieldValueByName?.name ?? null;
  return live;
}

/** PJ15.2: reads each task row's live fields, leaving out the gone rows. */
export function liveRows(hub: GitHub, ids: string[]) {
  const live: Record<string, Record<string, string>> = {};
  for (const n of liveNodes<{
    status: { name?: string } | null;
    task: { text?: string } | null;
    waits: { text?: string } | null;
    pr: { text?: string } | null;
  }>(hub, ids, ROW_ITEMS))
    live[n.id] = {
      Status: n.status?.name ?? "",
      Task: n.task?.text ?? "",
      "Waits on": n.waits?.text ?? "",
      PR: n.pr?.text ?? "",
    };
  return live;
}

/**
 * Reads each item with `query`. GitHub fails the whole `nodes` request when
 * an ID is gone, naming each one, so it asks again without them and leaves
 * them out of the answer.
 */
export function liveNodes<T>(hub: GitHub, ids: string[], query: string) {
  const found: (T & { id: string })[] = [];
  // GitHub's `nodes` takes at most 100 IDs a request.
  for (let i = 0; i < ids.length; i += 100) {
    let batch = ids.slice(i, i + 100);
    while (batch.length) {
      let nodes;
      try {
        nodes = hub.api<{ data: { nodes: ((T & { id: string }) | null)[] } }>(
          "graphql",
          "POST",
          { query, variables: { ids: batch } },
        ).data.nodes;
      } catch (e) {
        const gone = new Set(
          [...String((e as Error).message).matchAll(MISSING)].map((m) => m[1]),
        );
        const rest = batch.filter((id) => !gone.has(id));
        if (rest.length === batch.length) throw e;
        batch = rest;
        continue;
      }
      for (const n of nodes) if (n) found.push(n);
      break;
    }
  }
  return found;
}

const argv1 = process.argv[1];
if (
  argv1 &&
  realpathSync(argv1) === realpathSync(fileURLToPath(import.meta.url))
) {
  try {
    process.exitCode = projectsCheck(
      parseArgs(process.argv.slice(2)),
      new GitHub(),
      console.log,
    );
  } catch (e) {
    console.error((e as Error).message);
    process.exitCode = 1;
  }
}
