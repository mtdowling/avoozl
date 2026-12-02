// One landing queue per base branch, with a brief integration lock
// (Requirement 87.5 and 102.15, design §4.26 Land and §4.32.5, task 41.2).
//
// - Each repository and base branch has one queue. Portions land one at a
//   time, in the order they were queued. A portion names an exact commit and
//   its tasks, never "the current head".
// - Stop the line pauses the queue. A paused head stays first and nothing
//   behind it moves ahead, so the order is the same after Resume.
// - The merge with the base and the checks run outside the integration lock.
//   The lock (`withWorkLock` kind `integration`, git.mjs) covers only the
//   base re-read, the guarded ref move and the push.
// - Under the lock the base is read again. If it moved since the candidate
//   was built, nothing is pushed: the head stays first and the next call
//   builds and checks a new candidate on the new base. The ref move itself
//   is guarded too (`guardedFastForward`, guarded-push.mjs), so a move
//   between the re-read and the push also refuses.
//
// - A merge batch (merge-batches spec) takes the head and the members right
//   behind it, up to the base's size limit, whatever their spec.
//   A failed batch is rerun once, then bisected to its culprit; the members
//   before the culprit land and the members after it stay queued.
//
// The git and check steps are passed in, so direct landing
// (merge-batch.mjs) and pull request landing reuse the same queue.
import { type Repository, withWorkLock } from "../git/git.ts";
import { openStops, type Stop as FlowStop } from "../flow/flow.ts";
import { stoppedSpecIds } from "../specs/label-filters.ts";
import { outputExcerpt } from "../delivery/verify.ts";
import { fail, type Store } from "../store/store.ts";
import type { Notice } from "../tick/notifications.ts";
import { checkKey } from "../workspace/repository-checks.ts";

const SHA = /^[0-9a-f]{40}$/;
const TABLE = "landing_queue";

// A task is its ID, or {task, definition} when it lands with an intent.
// A pull request's task may also carry its public name and the issue it
// closes (pr-landing.ts).
export type QueuedTask =
  | string
  | { task: string; definition?: unknown; public?: string; closes?: number };
// One check result a landing verdict carries.
export interface CheckResult {
  name?: string;
  command?: string;
  conclusion?: string | null;
  exitCode?: number | null;
  tail?: string;
  [key: string]: unknown;
}
// Why the head waits, kept on its queued entry.
interface Waiting {
  reason: string;
  candidate: string;
  checks: { name?: string; command?: string; conclusion: string | null }[];
  since?: string;
}
// One portion in a base's queue: an exact commit and its tasks.
export interface QueueEntry {
  id: string;
  repositoryId: string;
  base: string;
  key: string;
  commit: string;
  tasks: QueuedTask[];
  spec: string | null;
  // A serial run (workflow rule 23.13): `tasks` are its members in order,
  // the first being the key's task.
  run?: boolean;
  // A pull request portion's head: its repository and branch.
  source?: { repository: string; branch: string } | null;
  pr?: number;
  // The merge commit someone else's merge left (observed landing).
  mergeCommit?: string | null;
  // A person's Merge in Avoozl for this head (landing-pulls.ts).
  mergeApproved?: { commit: string; by?: string; at?: string };
  seq: number;
  state: string;
  queuedAt: string;
  finishedAt?: string;
  waiting?: Waiting;
  // A finished entry's record: its failing checks and their log excerpt,
  // the members it failed only with, its conflicted files, a flaky pass.
  checks?: CheckResult[];
  excerpt?: string;
  with?: string[];
  files?: string[];
  flaky?: boolean;
  [key: string]: unknown;
}
// An open stop, or a stop label on the portion's spec.
type Stop = Partial<FlowStop> & { id: string; label?: boolean };
// A queue's repository and base branch.
interface QueueRef {
  repositoryId: string;
  base: string;
}
// What a step's check run says about a candidate.
export interface Verdict {
  ok?: boolean;
  wait?: boolean;
  reason?: string;
  checks?: CheckResult[];
  record?: Record<string, unknown>;
}
// What preparing a candidate gives.
interface Prepared {
  candidate?: string;
  // A merge batch's stack: the head after each member.
  heads?: (string | undefined)[];
  conflict?: string[];
  key?: string;
  pr?: number;
}
// What observing the head finds: landed by someone else, or closed.
interface Observed {
  merged?: boolean;
  closed?: boolean;
  candidate?: string;
  pr?: number;
  [key: string]: unknown;
}
// The git and check steps a landing mode passes in (see landNext).
export interface LandingSteps {
  observe?: (entry: QueueEntry) => Promise<Observed | null | undefined>;
  readBase: () => Promise<string>;
  prepare: (
    entries: QueueEntry[],
    baseHead: string,
  ) => Promise<Prepared | null | undefined>;
  check: (
    candidate: string,
    entries: QueueEntry[],
    baseHead: string,
    only?: (string | null)[],
  ) => Promise<Verdict>;
  land: (move: {
    entries: QueueEntry[];
    entry: QueueEntry;
    candidate: string;
    baseHead: string;
    checks: CheckResult[];
  }) => Promise<boolean>;
  afterLand?: (landed: {
    entries: QueueEntry[];
    candidate: string;
  }) => Promise<unknown>;
}
// How a batch is formed and reported (see landNext).
interface BatchOptions {
  limit?: number;
  isAlone?: (entry: QueueEntry) => boolean;
  accept?: (entry: QueueEntry) => boolean;
}
interface LandOptions extends BatchOptions {
  onStep?: (step: string, entries: QueueEntry[]) => unknown;
  bisect?: boolean;
  // The work lock the land step takes. `integration` (the default) waits
  // for every other lock on the repository, as a local ref move must. A
  // merge GitHub makes moves no local ref, so pull request landing takes
  // `landing`, which waits only for integration and another landing of the
  // same base: a check run in another worktree no longer holds it back.
  lockKind?: "integration" | "landing";
}

const queueId = (repositoryId: string, base: string) =>
  `${repositoryId}\0${base}`;
const entryId = (repositoryId: string, base: string, key: string) =>
  `${queueId(repositoryId, base)}\0${key}`;

function requireQueue(repositoryId: unknown, base: unknown) {
  if (typeof repositoryId !== "string" || !repositoryId)
    fail("A landing queue names its repository.", 400);
  if (typeof base !== "string" || !base)
    fail("A landing queue names its base branch.", 400);
}

// The queued portions for one base, first in line first.
export function landingQueue(store: Store, { repositoryId, base }: QueueRef) {
  requireQueue(repositoryId, base);
  return store
    .list<QueueEntry>(TABLE)
    .filter(
      (e) =>
        e.repositoryId === repositoryId &&
        e.base === base &&
        e.state === "queued",
    )
    .sort((a, b) => a.seq - b.seq);
}

// Adds a portion at the end of its base's queue. Queuing the same key again
// while it waits changes nothing; a key that already left the queue (landed,
// failed, conflict) comes back at the end with its new commit.
export function enqueueLanding(
  store: Store,
  {
    repositoryId,
    base,
    key,
    commit,
    tasks = [],
    spec = null,
    run = false,
    source = null,
    pr = null,
    keepPlace = false,
  }: QueueRef & {
    key: string;
    commit: string;
    tasks?: QueuedTask[];
    spec?: string | null;
    run?: boolean;
    source?: QueueEntry["source"];
    pr?: number | null;
    // A queued key takes the new commit and keeps its place, as when its
    // pull request's branch merged the moved base in.
    keepPlace?: boolean;
  },
  { now = Date.now() } = {},
) {
  requireQueue(repositoryId, base);
  if (typeof key !== "string" || !key) fail("A queued portion has a key.", 400);
  if (!SHA.test(commit ?? ""))
    fail("A queued portion names an exact commit.", 400);
  return store.transaction(() => {
    const id = entryId(repositoryId, base, key),
      existing = store.get<QueueEntry>(TABLE, id);
    if (existing?.state === "queued") {
      if (!keepPlace || existing.commit === commit) return existing;
      const { waiting: _waiting, ...kept } = existing;
      return store.put<QueueEntry>(TABLE, {
        ...kept,
        commit,
        tasks: [...tasks],
        ...(source ? { source } : {}),
        ...(pr ? { pr } : {}),
      });
    }
    const seq =
      Math.max(0, ...store.list<QueueEntry>(TABLE).map((e) => e.seq ?? 0)) + 1;
    return store.put<QueueEntry>(TABLE, {
      id,
      repositoryId,
      base,
      key,
      commit,
      tasks: [...tasks],
      spec,
      ...(run ? { run } : {}),
      ...(source ? { source } : {}),
      ...(pr ? { pr } : {}),
      seq,
      state: "queued",
      queuedAt: new Date(now).toISOString(),
    });
  });
}

// The task IDs of a portion.
export const taskIds = (entry: Pick<QueueEntry, "tasks">) =>
  entry.tasks.map((t) => (typeof t === "string" ? t : t.task));

// The members that land together from the head: the head, then each next
// member while the batch stays within `limit` members, none is paused, none
// must land alone and `accept` agrees. The head lands alone when it must.
export function batchOf(
  store: Store,
  queue: QueueEntry[],
  { limit = 1, isAlone = () => false, accept = () => true }: BatchOptions = {},
) {
  const [head] = queue,
    out: QueueEntry[] = [];
  if (!head) return out;
  for (const entry of queue) {
    if (out.length) {
      if (isAlone(head) || isAlone(entry)) break;
      if (out.length >= limit || pausedBy(store, entry) || !accept(entry))
        break;
    }
    out.push(entry);
  }
  return out;
}

// The open stop that pauses this portion, if any: a task stop names one of
// its tasks, a spec stop its spec, a repository or automatic stop its
// repository, and an all-scope or full stop everything.
export function pausedBy(
  store: Store,
  entry: Pick<QueueEntry, "tasks" | "spec" | "repositoryId">,
): Stop | null {
  return (
    openStops(store).find((stop: Stop) => {
      if (stop.scope === "task")
        return (
          Boolean(stop.taskId) && taskIds(entry).includes(String(stop.taskId))
        );
      if (stop.scope === "spec")
        return Boolean(entry.spec) && entry.spec === (stop.spec ?? stop.planId);
      if (stop.repositoryId) return stop.repositoryId === entry.repositoryId;
      return true;
    }) ??
    // Rule 10.2: a stopped spec's portion does not land until the stop
    // clears.
    (entry.spec && stoppedSpecIds(store).has(entry.spec)
      ? { id: `label-stop:${entry.spec}`, label: true }
      : null)
  );
}

// The checks of a verdict that failed, and the log excerpt they carry,
// capped at 8 KB (MB4.3). `tail` is the check's last output lines.
const EXCERPT_BYTES = 8192;
const failedOf = (checks: CheckResult[] = []) =>
  checks.filter((c) => c.exitCode !== 0);
// Reruns and bisect steps name the checks they run again by check name.
const namesOf = (checks?: CheckResult[]) => failedOf(checks).map(checkKey);
const bare = (checks: CheckResult[] = []) =>
  checks.map(({ tail, ...rest }) => rest);
const excerptOf = (checks?: CheckResult[]) =>
  outputExcerpt(
    failedOf(checks)
      .map((c) => c.tail)
      .filter(Boolean)
      .join("\n"),
  ).slice(-EXCERPT_BYTES);

function finish(
  store: Store,
  entry: QueueEntry,
  state: string,
  extra: Record<string, unknown> = {},
) {
  return store.put<QueueEntry>(TABLE, {
    ...entry,
    ...extra,
    state,
    finishedAt: new Date().toISOString(),
  });
}

// Keeps why the head waits (checks or review) on its queued entry, so the
// Landing queue page can say so from the store (task 44.5). Written only
// when the reason, candidate or check list changes, not on every tick.
function noteWait(
  store: Store,
  entry: QueueEntry,
  candidate: string,
  verdict: Verdict,
) {
  const waiting: Waiting = {
    reason:
      verdict.reason && ["review", "draft", "merge"].includes(verdict.reason)
        ? verdict.reason
        : "checks",
    candidate,
    checks: (verdict.checks ?? []).map(({ name, command, conclusion }) => ({
      ...(name !== undefined ? { name } : {}),
      command,
      conclusion: conclusion ?? null,
    })),
  };
  const before = entry.waiting;
  if (
    before &&
    JSON.stringify({ ...before, since: undefined }) === JSON.stringify(waiting)
  )
    return entry;
  // The checks ran outside any lock: write only onto the same entry still
  // queued, so a withdrawal meanwhile is never undone.
  return store.transaction(() => {
    const now = store.get<QueueEntry>(TABLE, entry.id);
    if (now?.state !== "queued" || now.commit !== entry.commit) return entry;
    return store.put<QueueEntry>(TABLE, {
      ...now,
      waiting: { ...waiting, since: new Date().toISOString() },
    });
  });
}

// Keeps the pull request a portion's step opened or found on its queued
// entry, so a held or failed portion still links to it (Requirement 92.1).
// Same rule as noteWait: only onto the same entry still queued.
function notePull(store: Store, entry: QueueEntry, pr: number) {
  if (!Number.isSafeInteger(pr) || pr < 1 || entry.pr === pr) return entry;
  return store.transaction(() => {
    const now = store.get<QueueEntry>(TABLE, entry.id);
    if (now?.state !== "queued" || now.commit !== entry.commit) return entry;
    return store.put<QueueEntry>(TABLE, { ...now, pr });
  });
}

const running = new Map<string, Promise<unknown>>();

// Takes a waiting portion out of its queue, e.g. when its base moved and
// its commit will be replaced; the key may be queued again later.
// The queue heads one landing pass takes: each repository of one mode, or
// only `only` (`avoozl land`), whose base has a queued portion, with its
// base, its head portion and its `tries`. `rounds` is a count or, per
// repository, a function of the repository.
export function* queueHeads(
  store: Store,
  isMode: (repository: Repository) => boolean,
  {
    only = null,
    rounds,
  }: {
    only?: string | null;
    rounds?: number | ((repository: Repository) => number);
  } = {},
) {
  for (const repository of store.list<Repository>("repositories")) {
    if (!isMode(repository) || (only && repository.id !== only)) continue;
    const base = repository.baseBranch || "main",
      [head] = landingQueue(store, { repositoryId: repository.id, base });
    if (head)
      yield {
        repository,
        base,
        head,
        tries: typeof rounds === "function" ? rounds(repository) : rounds,
      };
  }
}

// The failure notice for a queue head that could not land `how`, once per
// head and cause (kept in the store's meta under `seenKey`), not once per
// tick. Null when this cause was already told.
export function landingFailure(
  store: Store,
  seenKey: string,
  head: QueueEntry,
  error: Error,
  how: string,
): Notice | null {
  const seen = store.getMeta<Record<string, string>>(seenKey) ?? {},
    cause = `${head.commit}:${error.message}`;
  if (seen[head.id] === cause) return null;
  store.setMeta(seenKey, { ...seen, [head.id]: cause });
  return {
    channel: "failure",
    task: head.key,
    title: `Avoozl could not land ${head.key} ${how}`,
    text: error.message,
  };
}

export function withdrawLanding(
  store: Store,
  { repositoryId, base, key }: QueueRef & { key: string },
  reason: string,
) {
  const entry = store.get<QueueEntry>(TABLE, entryId(repositoryId, base, key));
  if (entry?.state !== "queued") return null;
  return store.transaction(() => finish(store, entry, "withdrawn", { reason }));
}

// Takes the head of one base's queue, alone or as a merge batch, one step
// toward landing.
//
// steps:
//   observe(entry)  (optional)          -> {merged, candidate, ...record} when
//                                          someone else already landed the
//                                          head, or {closed, pr} when its pull
//                                          request closed unmerged; checked
//                                          before anything else
//   readBase()                          -> the base's current commit
//   prepare(entries, baseHead)          -> {candidate}, or {conflict: [files],
//                                          key} naming the conflicted member
//   check(candidate, entries, baseHead, only) -> {ok, checks, record?}, or
//                                          {wait, checks} while checks or
//                                          reviews are pending; `record` is
//                                          kept on the landed entries. `only`
//                                          names the checks to run (a rerun
//                                          or a bisect step), else all.
//   land({entries, entry, candidate, baseHead}) -> true when the guarded
//                                          move pushed
//   afterLand({entries, candidate}) (optional) -> merges the landed base
//                                          back into each working branch,
//                                          outside the lock (task 41.5)
//
// options: `limit` (default 1) bounds a batch; `isAlone(entry)` marks a
// member that must land alone; `accept(entry)` lets a member join a batch;
// `onStep(step, entries)` tells the Landing queue page what the batch is
// doing ("testing", "rerun", "bisect", "push"); `bisect` turns on the rerun, the search for the culprit and the
// confirmation alone (MB4) for batches of direct landing.
//
// Returns {state, entry, entries} with state one of: empty, paused,
// running, conflict, failed, retry, waiting, base-moved, busy, not-landed,
// closed, landed. `batch` is {held, waiting, landed, culprits} (member keys) for
// the size record. `sentBack` lists members that left the queue as
// {state: "conflict" | "failed", entry} while the rest went on. A member
// that conflicted or failed alone leaves the queue; landed takes out what
// landed. Every other state keeps the order.
export async function landNext(
  store: Store,
  { repositoryId, base }: QueueRef,
  steps: LandingSteps,
  options: LandOptions = {},
) {
  requireQueue(repositoryId, base);
  const key = queueId(repositoryId, base);
  // One step per base at a time in this process; across processes the
  // integration lock and the base re-read keep it safe.
  if (running.has(key)) return { state: "running" };
  const step = (async () => {
    const queue = landingQueue(store, { repositoryId, base });
    if (!queue.length) return { state: "empty" };
    const seen = await steps.observe?.(queue[0]);
    // A pull request closed unmerged leaves the queue; its claim branch
    // stays until a person deletes it.
    if (seen?.closed)
      return {
        state: "closed",
        entry: finish(store, queue[0], "closed", { pr: seen.pr }),
      };
    if (seen?.merged) {
      const { merged, ...record } = seen,
        entry = finish(store, queue[0], "landed", {
          observed: true,
          ...record,
        });
      return {
        state: "landed",
        observed: true,
        candidate: seen.candidate,
        entry,
        entries: [entry],
      };
    }
    const stop = pausedBy(store, queue[0]);
    if (stop) return { state: "paused", entry: queue[0], stop: stop.id };
    let entries = batchOf(store, queue, options);
    const batch = { held: entries.length, waiting: queue.length },
      sentBack = [],
      baseHead = await steps.readBase();
    if (!SHA.test(baseHead ?? ""))
      fail(`The base ${base} has no exact head to land on.`, 409);
    // Outside the lock: stack the members on the base and run the checks.
    options.onStep?.("testing", entries);
    let candidate = "",
      verdict: Verdict = {},
      flaky = false,
      culprits: string[] = [];
    for (;;) {
      const prepared = await steps.prepare(entries, baseHead);
      // One pull request is one member (pr landing never makes a batch).
      if (entries.length === 1 && prepared?.pr)
        entries = [notePull(store, entries[0], prepared.pr)];
      if (prepared?.conflict) {
        // The later member goes back; the others go on (MB5.2).
        const at = Math.max(
            0,
            entries.findIndex((e) => e.key === prepared.key),
          ),
          sent = finish(store, entries[at], "conflict", {
            baseHead,
            files: prepared.conflict,
          });
        sentBack.push({ state: "conflict", entry: sent });
        entries = entries.filter((_, i) => i !== at);
        if (entries.length) continue;
        return {
          state: "conflict",
          entries: [sent],
          entry: sent,
          sentBack: sentBack.slice(0, -1),
          batch: { ...batch, landed: [], culprits: [] },
        };
      }
      candidate = prepared?.candidate ?? "";
      if (!SHA.test(candidate))
        fail("Preparing a landing gives an exact candidate commit.", 500);
      verdict = await steps.check(candidate, entries, baseHead);
      if (verdict?.ok) break;
      if (verdict?.wait)
        return {
          state: "waiting",
          entries,
          entry: noteWait(store, entries[0], candidate, verdict),
          checks: verdict.checks ?? [],
        };
      if (!options.bisect) {
        return {
          state: "failed",
          entries: [entries[0]],
          entry: finish(store, entries[0], "failed", {
            baseHead,
            candidate,
            checks: bare(verdict?.checks),
            excerpt: excerptOf(verdict?.checks),
          }),
          sentBack,
          batch: { ...batch, landed: [], culprits: [entries[0].key] },
        };
      }
      // MB4.1: a failing check runs once more on the same head.
      let failing = namesOf(verdict.checks);
      options.onStep?.("rerun", entries);
      const again = await steps.check(candidate, entries, baseHead, failing);
      if (again?.ok) {
        flaky = true;
        verdict = {
          ...verdict,
          ok: true,
          checks: (verdict.checks ?? []).map(
            (c) =>
              (again.checks ?? []).find((a) => checkKey(a) === checkKey(c)) ??
              c,
          ),
        };
        break;
      }
      if (namesOf(again?.checks).length) failing = namesOf(again.checks);
      // MB4.2: the first boundary where the failing checks fail.
      options.onStep?.("bisect", entries);
      let lo = 1,
        hi = entries.length,
        atHi: Verdict & { candidate?: string } = {
          candidate,
          checks: again?.checks ?? verdict.checks,
        };
      while (lo < hi) {
        const mid = Math.floor((lo + hi) / 2),
          part = await steps.prepare(entries.slice(0, mid), baseHead),
          result = part?.candidate
            ? await steps.check(
                part.candidate,
                entries.slice(0, mid),
                baseHead,
                failing,
              )
            : { ok: false, checks: atHi.checks };
        if (result.ok) lo = mid + 1;
        else {
          hi = mid;
          atHi = { candidate: part?.candidate ?? atHi.candidate, ...result };
        }
      }
      const culprit = entries[lo - 1],
        before = entries.slice(0, lo - 1);
      // MB4.3: the culprit alone on the base, with the failing checks.
      let culpritChecks = atHi.checks,
        culpritCandidate = atHi.candidate,
        together: string[] = [];
      if (before.length) {
        const alone = await steps.prepare([culprit], baseHead),
          result = alone?.candidate
            ? await steps.check(alone.candidate, [culprit], baseHead, failing)
            : { ok: false, checks: culpritChecks };
        if (result.ok) together = before.map((e) => e.key);
        else {
          culpritChecks = result.checks;
          culpritCandidate = alone?.candidate ?? culpritCandidate;
        }
      }
      const gone = () =>
        finish(store, culprit, "failed", {
          baseHead,
          candidate: culpritCandidate,
          checks: bare(culpritChecks),
          excerpt: excerptOf(culpritChecks),
          ...(together.length ? { with: together } : {}),
        });
      if (!before.length) {
        const sent = gone();
        return {
          state: "failed",
          entries: [sent],
          entry: sent,
          sentBack,
          batch: { ...batch, landed: [], culprits: [culprit.key] },
        };
      }
      // The members ahead of the culprit land, after one full check of
      // exactly that candidate (MB3.3).
      const part = (await steps.prepare(before, baseHead))?.candidate,
        full = part ? await steps.check(part, before, baseHead) : { ok: false };
      if (!part || !full.ok)
        return {
          state: "retry",
          entries: before,
          entry: before[0],
          sentBack,
          batch: { ...batch, landed: [], culprits: [], halve: true },
        };
      sentBack.push({ state: "failed", entry: gone() });
      culprits = [culprit.key];
      entries = before;
      candidate = part;
      verdict = full;
      break;
    }
    // A stop pulled while the checks ran still pauses the queue.
    const late = entries.map((e) => pausedBy(store, e)).find(Boolean);
    if (late)
      return { state: "paused", entry: entries[0], entries, stop: late.id };
    // Inside the lock: re-read the base, move the ref, push. Nothing else.
    options.onStep?.("push", entries);
    let outcome;
    try {
      outcome = await withWorkLock(
        store,
        {
          id: `landing:${key}`,
          repositoryId,
          kind: options.lockKind ?? "integration",
        },
        async () => {
          const now = await steps.readBase();
          if (now !== baseHead) return { state: "base-moved", baseHead: now };
          const pushed = await steps.land({
            entries,
            entry: entries[0],
            candidate,
            baseHead,
            // The checks that passed at this exact candidate: the intent's
            // evidence, so the landed outcome completes its tasks.
            checks: verdict.checks ?? [],
          });
          return { state: pushed ? "landed" : "not-landed" };
        },
      );
    } catch (error) {
      if ((error as { contention?: boolean }).contention)
        return { state: "busy", entry: entries[0], entries };
      throw error;
    }
    if (outcome.state !== "landed")
      return { ...outcome, entry: entries[0], entries, candidate, sentBack };
    const landed = entries.map((e) =>
      finish(store, e, "landed", {
        baseHead,
        candidate,
        checks: bare(verdict.checks),
        ...(flaky ? { flaky: true } : {}),
        ...verdict.record,
      }),
    );
    // Outside the lock: bring the new base back into each working branch.
    // A failure there never undoes the landing.
    let mergedBack;
    try {
      mergedBack = await steps.afterLand?.({ entries: landed, candidate });
    } catch (error) {
      mergedBack = { error: (error as Error).message };
    }
    return {
      state: "landed",
      candidate,
      entry: landed[0],
      entries: landed,
      sentBack,
      batch: { ...batch, landed: landed.map((e) => e.key), culprits },
      ...(mergedBack ? { mergedBack } : {}),
    };
  })();
  running.set(key, step);
  try {
    return await step;
  } finally {
    running.delete(key);
  }
}
