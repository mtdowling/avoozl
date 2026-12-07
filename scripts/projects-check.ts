// PJ8.4: reads each board item a pass stored for a spec issue, and prints
// the item's live `Status` beside the value the pass last wrote. It exits 1
// on a difference, or when no pass has set a spec issue's `Status` on the
// tracker's shared board yet. It writes nothing.
//
//   node scripts/projects-check.ts --repo OWNER/TRACKER [--root DIR]
//
// `--root` is a checkout of the tracker, by default the current directory.
import { realpathSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { epicBoardUrl } from "../src/epic-boards.ts";
import { GitHub } from "../src/github.ts";
import { repository } from "../src/policy.ts";
import type { ProjectItem } from "../src/projects-sync.ts";
import { mergedEpics } from "../src/source.ts";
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

export function parseArgs(argv: string[]) {
  const flags = new Map<string, string>();
  for (let i = 0; i < argv.length; i += 2) {
    if (!/^--(repo|root)$/.test(argv[i]) || argv[i + 1] === undefined)
      throw Error(
        "Usage: node scripts/projects-check.ts --repo OWNER/TRACKER [--root DIR]",
      );
    flags.set(argv[i].slice(2), argv[i + 1]);
  }
  return {
    repo: repository(flags.get("repo")),
    root: path.resolve(flags.get("root") ?? "."),
  };
}

const ITEMS = `query($ids: [ID!]!) { nodes(ids: $ids) { ... on ProjectV2Item { id
  fieldValueByName(name: "Status") { ... on ProjectV2ItemFieldSingleSelectValue { name } } } } }`;

/** Reads the tracker's stored items and their live values, and reports. */
export function projectsCheck(
  o: { repo: string; root: string },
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
    stored = mergedEpics(o.root, o.repo, p, hub).flatMap((name) => {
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

/**
 * Reads each item's live `Status`. GitHub fails the whole `nodes` request
 * when an ID is gone, naming each one, so it asks again without them and
 * leaves them out of the answer.
 */
export function liveStatus(hub: GitHub, ids: string[]) {
  const live: Record<string, string | null> = {};
  // GitHub's `nodes` takes at most 100 IDs a request.
  for (let i = 0; i < ids.length; i += 100) {
    let batch = ids.slice(i, i + 100);
    while (batch.length) {
      let nodes;
      try {
        nodes = hub.api<{
          data: {
            nodes: ({
              id: string;
              fieldValueByName: { name?: string } | null;
            } | null)[];
          };
        }>("graphql", "POST", { query: ITEMS, variables: { ids: batch } }).data
          .nodes;
      } catch (e) {
        const gone = new Set(
          [...String((e as Error).message).matchAll(MISSING)].map((m) => m[1]),
        );
        const rest = batch.filter((id) => !gone.has(id));
        if (rest.length === batch.length) throw e;
        batch = rest;
        continue;
      }
      for (const n of nodes)
        if (n) live[n.id] = n.fieldValueByName?.name ?? null;
      break;
    }
  }
  return live;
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
