// The line watch's check runs, off the tick. A suite can run for twenty
// minutes, and the tick holds its pass lock while it runs, so no tick ran
// while the line was checked. The tick's watch asks for each run it needs and
// moves on; the repository's detached check runner (check-runner.ts) runs it
// in a scratch worktree and records the result; the next tick reads it and
// judges the line exactly as before. A run asked twice for the same commit
// and check within one watch (a flaky retry) is a second run.
import type { Store } from "../store/store.ts";
import type { Repository } from "../git/git.ts";
import { runCheckAt, type LineRun, type LineCheckRun } from "./flow-line.ts";

const KIND = "line-run";
// A finished record no watch needs any more goes after a day.
const KEEP_MS = 24 * 3_600_000;

// Thrown by a deferred run whose result is not recorded yet: the watch
// writes nothing for that repository this tick.
export class LinePending extends Error {
  pending = true;
  constructor() {
    super("The line's check run is queued.");
  }
}
export const isLinePending = (error: unknown) => error instanceof LinePending;

interface Want {
  argv: string[];
  n: number;
  timeoutMs?: number;
}
export interface LineRecord {
  id: string;
  kind: typeof KIND;
  repositoryId: string;
  commit: string;
  state: "queued" | "running" | "finished";
  pid?: number;
  wants: Want[];
  results: Record<string, LineCheckRun>;
  queuedAt: string;
  finishedAt?: string;
  // A run for a task's base, not the newest head: no head move drops it.
  pinned?: boolean;
}

const keyOf = (argv: string[], n: number) => JSON.stringify([argv, n]);
const idOf = (repositoryId: string, commit: string) =>
  `${KIND}:${repositoryId}:${commit}`;

export const lineRuns = (store: Store): LineRecord[] => {
  try {
    return store
      .list<LineRecord>("flow_records")
      .filter((record) => record.kind === KIND);
  } catch {
    return [];
  }
};

// A run for the tick's watch: a recorded result, or a queued request and
// LinePending. One per watch, so its counts restart each tick. `pinned`
// asks for a commit that is not the newest head (a task's base).
export function deferredLineRun(
  store: Store,
  now = Date.now(),
  { pinned = false } = {},
): LineRun {
  const counts = new Map<string, number>();
  return async (repository, commit, argv, timeoutMs) => {
    const repositoryId = String((repository as Repository).id),
      base = JSON.stringify([repositoryId, commit, argv]),
      n = counts.get(base) ?? 0;
    counts.set(base, n + 1);
    const id = idOf(repositoryId, commit),
      key = keyOf(argv, n);
    const found = store.get<LineRecord>("flow_records", id)?.results?.[key];
    if (found) return found;
    store.transaction(() => {
      const current = store.get<LineRecord>("flow_records", id);
      const wants = current?.wants ?? [];
      if (wants.some((w) => keyOf(w.argv, w.n) === key)) return;
      // The watch judges only the newest head, so a run an earlier watch
      // asked for another commit, not yet started, is never read: drop it.
      if (!current && !pinned)
        for (const old of lineRuns(store))
          if (
            old.repositoryId === repositoryId &&
            !old.pinned &&
            old.state === "queued" &&
            !Object.keys(old.results).length &&
            old.queuedAt < new Date(now).toISOString()
          )
            store.remove("flow_records", old.id);
      store.put("flow_records", {
        id,
        kind: KIND,
        repositoryId,
        commit,
        results: {},
        queuedAt: new Date(now).toISOString(),
        ...current,
        ...(pinned ? { pinned: true } : {}),
        wants: [...wants, { argv, n, ...(timeoutMs ? { timeoutMs } : {}) }],
        state: current?.state === "running" ? "running" : "queued",
      } satisfies LineRecord);
    });
    throw new LinePending();
  };
}

// Run the oldest queued line run's next check of one repository and record
// its result; true when a check ran, false when none is left. One check at
// a time, so the caller can run a task's checks queued meanwhile first. The
// caller holds the repository's checks lock.
export async function runNextLineRun(
  store: Store,
  repository: Repository,
  { run = runCheckAt, now = () => Date.now() } = {},
) {
  for (const old of lineRuns(store))
    if (
      old.repositoryId === repository.id &&
      old.state === "finished" &&
      now() - Date.parse(old.finishedAt ?? "") > KEEP_MS
    )
      store.transaction(() => store.remove("flow_records", old.id));
  for (;;) {
    const next = lineRuns(store)
      .filter((r) => r.repositoryId === repository.id && r.state !== "finished")
      .sort((a, b) => (a.queuedAt < b.queuedAt ? -1 : 1))[0];
    if (!next) return false;
    const want = next.wants.find((w) => !next.results[keyOf(w.argv, w.n)]);
    if (!want) {
      store.transaction(() => {
        const current = store.get<LineRecord>("flow_records", next.id);
        if (
          current &&
          current.wants.every((w) => current.results[keyOf(w.argv, w.n)])
        )
          store.put("flow_records", {
            ...current,
            state: "finished",
            pid: undefined,
            finishedAt: new Date(now()).toISOString(),
          });
      });
      continue;
    }
    store.transaction(() =>
      store.put("flow_records", {
        ...(store.get<LineRecord>("flow_records", next.id) ?? next),
        state: "running",
        pid: process.pid,
      }),
    );
    const result = await run(
      repository,
      next.commit,
      want.argv,
      want.timeoutMs,
    );
    store.transaction(() => {
      const current = store.get<LineRecord>("flow_records", next.id) ?? next;
      store.put("flow_records", {
        ...current,
        results: { ...current.results, [keyOf(want.argv, want.n)]: result },
      });
    });
    return true;
  }
}
