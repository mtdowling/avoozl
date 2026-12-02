// The per-epic controller (avoozl-delivery R6.7). On every tick, each
// unfinished epic gets exactly one line, read from the evidence the tick just
// acted on and never from a second guess:
//
//   action    the next step, taken this tick (a worker or reviewer started)
//   wait      a named event, and the time it is looked at again
//   decision  a named person's choice, with who owns it
//
// Task rows come from `nextView` (the read `avoozl next` shows), the starts
// are the ones the tick planned, and the branch is the head `headStep` read.
// A person's merge of the integration branch stays theirs (workflow rule
// 14.2): the line only says what is ready. The controller writes its rows to
// a file beside the database (so a tick that changes nothing leaves every table
// untouched, as the health receipt does) and one notice per ready head.
import fs from "node:fs";
import path from "node:path";
import { liveAttempt } from "../delivery/delivery.ts";
import { nextTick, type WorkerState } from "../delivery/worker-state.ts";
import { openStops, stopScope } from "../flow/flow.ts";
import { listSessionBindings } from "../sessions/session-bindings.ts";
import type { nextView } from "../workers/runner.ts";
import type { Store } from "../store/store.ts";
import { crossPlanEpics } from "./epics.ts";
import { integrationView } from "./integration-head.ts";
import { nextSyncAt } from "./integration-sync.ts";

const FILE = "epic-next.json";
const OWNER = "the owner";

export type EpicNext =
  | { kind: "action"; text: string; taskId?: string }
  | { kind: "wait"; text: string; event: string; recheckAt: string }
  | { kind: "decision"; text: string; owner: string; link?: string };

export interface EpicNextRow {
  epic: string;
  title: string;
  landed: number;
  total: number;
  next: EpicNext;
}

// What the tick knows when it asks.
export interface EpicFacts {
  view: ReturnType<typeof nextView>;
  // The starts the tick planned, workers and reviewers.
  dispatched: { task?: string; role?: string }[];
  // Why this tick starts no worker at all, or null when it may.
  startsHeld: {
    kind: "decision" | "wait";
    text: string;
    event?: string;
  } | null;
  // Tasks the machine loop does not run.
  outOfLoop: Set<string>;
  // A worker session's state (its next time, or that it needs a person).
  stateOf?: (slot: string) => WorkerState | null;
  now: number;
}

type Row = Record<string, unknown>;
type Candidate = { rank: 0 | 1 | 2; next: EpicNext };
const iso = (ms: number) => new Date(ms).toISOString();
const sha = (head: unknown) => String(head ?? "").slice(0, 7);

// The rows of the last tick, or none. `database` is the workspace database's
// path; the file sits beside it.
export function readEpicNextFile(database: string | null | undefined): {
  at: string | null;
  rows: EpicNextRow[];
} {
  const none = { at: null, rows: [] };
  if (!database || database === ":memory:") return none;
  try {
    return {
      ...none,
      ...JSON.parse(
        fs.readFileSync(
          path.join(path.dirname(path.resolve(database)), FILE),
          "utf8",
        ),
      ),
    };
  } catch {
    return none;
  }
}
export const readEpicNext = (store: Pick<Store, "filename">) =>
  readEpicNextFile(store.filename);

// One epic's row, or null when it has none (not unfinished).
export const epicNextOf = (store: Pick<Store, "filename">, id: string) =>
  readEpicNext(store).rows.find((row) => row.epic === id) ?? null;

// A group of plans the controller steers: a cross-plan epic, or a plan no
// epic holds.
type Group = { id: string; title: string; planIds: string[] };

function groupsOf(store: Store, taskIds: Set<string>): Group[] {
  const data = store.read(),
    epics = crossPlanEpics(data),
    held = new Set(
      epics.flatMap((epic) => [...(epic.plans ?? []), epic.planId]),
    ),
    groups: Group[] = epics.map((epic) => ({
      id: epic.id,
      title: epic.title ?? epic.id,
      planIds: epic.plans ?? [],
    }));
  for (const plan of store.list<{
    id: string;
    title?: string;
    deletedAt?: string;
  }>("plans"))
    if (
      !plan.deletedAt &&
      !held.has(plan.id) &&
      data.tasks.some((task) => task.planId === plan.id && taskIds.has(task.id))
    )
      groups.push({
        id: plan.id,
        title: plan.title ?? plan.id,
        planIds: [plan.id],
      });
  return groups;
}

export function epicControl(
  store: Store,
  facts: EpicFacts,
): { rows: EpicNextRow[]; notices: Record<string, unknown>[] } {
  const { view, now } = facts,
    data = store.read(),
    recheck = nextTick(now),
    buckets = ["done", "running", "ready", "needsYou", "waiting"] as const,
    byTask = new Map<string, { bucket: (typeof buckets)[number]; row: Row }>();
  for (const bucket of buckets)
    for (const row of view[bucket] as Row[])
      byTask.set(String(row.id), { bucket, row });
  const bindings = listSessionBindings(store),
    stops = openStops(store).filter((stop) => !stop.runAnyway),
    scopes = stops.map((stop) => ({
      stop,
      scope: stopScope(store, data, stop),
    })),
    branches = integrationView(store).branches,
    rows: EpicNextRow[] = [],
    notices: Record<string, unknown>[] = [];
  for (const group of groupsOf(store, new Set(byTask.keys()))) {
    const ids = data.tasks
        .filter(
          (task) =>
            group.planIds.includes(task.planId ?? "") && byTask.has(task.id),
        )
        .map((task) => task.id),
      open = ids.filter((id) => byTask.get(id)!.bucket !== "done"),
      landed = ids.length - open.length,
      branch = branches.find(
        (entry) => entry.planId && group.planIds.includes(entry.planId),
      ),
      name = (id: string) => String(byTask.get(id)?.row.title ?? id),
      cands: Candidate[] = [],
      act = (text: string, taskId?: string) =>
        cands.push({
          rank: 0,
          next: { kind: "action", text, ...(taskId ? { taskId } : {}) },
        }),
      decide = (text: string, link?: string) =>
        cands.push({
          rank: 1,
          next: {
            kind: "decision",
            text,
            owner: OWNER,
            ...(link ? { link } : {}),
          },
        }),
      wait = (text: string, event: string, at = recheck) =>
        cands.push({
          rank: 2,
          next: { kind: "wait", text, event, recheckAt: at },
        });
    if (!ids.length) {
      // Only archived tasks left means the epic is finished.
      if (data.tasks.some((task) => group.planIds.includes(task.planId ?? "")))
        continue;
      decide(
        `${group.title} has no tasks to run. Approve its spec or add tasks.`,
      );
    }
    // The starts the tick planned for this epic's tasks.
    for (const start of facts.dispatched)
      if (start.task && ids.includes(start.task))
        act(
          `Started the ${start.role?.startsWith("review:") ? "reviewer" : (start.role ?? "worker")} for ${name(start.task)}.`,
          start.task,
        );
    for (const id of open) {
      const { bucket, row } = byTask.get(id)!,
        title = name(id),
        pause = scopes.find(({ scope }) => scope.has(id))?.stop;
      if (bucket === "needsYou")
        decide(
          `${title} needs you (${String(row.reason)}): ${String(row.detail ?? "")}`.trim(),
        );
      else if (pause && bucket !== "running")
        decide(
          `The line is stopped: ${pause.reason ?? "a check failed"}. ${title} waits for it.`,
        );
      else if (bucket === "running") {
        const slot = String(row.slot ?? ""),
          state = slot ? facts.stateOf?.(slot) : null,
          reviewing = bindings.some(
            (b) => b.taskId === id && b.role !== "worker" && liveAttempt(b),
          );
        if (state?.state === "needs-you")
          decide(
            `${title}'s worker needs you (${state.stage ?? "it stopped"}).`,
          );
        else if (row.phase === "verifying")
          wait(
            `Waiting for ${reviewing ? "the review verdict" : "checks and review"} on ${title}.`,
            reviewing
              ? `a review verdict on ${title}`
              : `checks and review of ${title}`,
          );
        else if (row.phase === "integrating")
          wait(`Waiting for ${title} to land.`, `${title} to land`);
        else
          wait(
            `Waiting for the worker on ${title}.`,
            `the worker's report on ${title}`,
            state?.nextAt ?? recheck,
          );
      } else if (bucket === "ready") {
        if (facts.dispatched.some((start) => start.task === id)) continue;
        const held = facts.startsHeld;
        if (held?.kind === "decision") decide(held.text);
        else if (held) wait(held.text, held.event ?? held.text);
        else if (facts.outOfLoop.has(id))
          decide(
            `This machine's loop does not run ${title}. Add its spec to the loop or take it with avoozl take.`,
          );
        else
          wait(
            `${title} is ready and waits for a free worker lane.`,
            "a free worker lane",
          );
      } else {
        const blockers =
            (row.blockedBy as { id: string; title?: string }[]) ?? [],
          reason = String(row.reason ?? "");
        if (blockers.length) {
          // A blocker in this epic carries the line; one outside it is waited on.
          const outside = blockers.filter((b) => !open.includes(b.id));
          if (outside.length)
            wait(
              `${title} waits for ${outside.map((b) => b.title ?? b.id).join(", ")}, in another spec.`,
              `${outside[0].title ?? outside[0].id} to finish`,
            );
        } else if (["draft", "deferred"].includes(reason))
          decide(`${title} is ${reason}. Approve or undefer it to run it.`);
        else if (["no repository", "plan archived"].includes(reason))
          decide(`${title} cannot run: ${reason}.`);
        else if (reason === "capacity")
          wait(
            `${title} is ready and waits for a free worker lane.`,
            "a free worker lane",
          );
        else wait(`${title} is held: ${reason}.`, reason);
      }
    }
    // Every task has landed: the integration branch is what is left.
    if (ids.length && !open.length) {
      // No branch, or the person merged it (rule 14.2): the epic is finished.
      if (!branch || branch.merged) continue;
      const stop = stops.find((s) => s.branch === branch.key),
        at = `${branch.branch} head ${sha(branch.head)}`,
        link = `https://github.com/${branch.repository}/compare/${branch.base}...${branch.branch}`;
      if (branch.error && !branch.head)
        wait(
          `${branch.branch} could not be read: ${branch.error}`,
          `a GitHub read of ${branch.branch}`,
        );
      else if (stop || branch.checks === "red")
        decide(
          `${at} is stopped: ${stop?.reason ?? "a check is red"}. Fix it on the branch.`,
          link,
        );
      else if (branch.checks !== "green")
        wait(
          `All ${ids.length} tasks landed. Waiting for the checks on ${at}.`,
          `the checks on ${at}`,
        );
      else if (branch.behind) {
        const due = nextSyncAt(store, branch.key, String(branch.sync));
        if (due)
          wait(
            `All ${ids.length} tasks landed. ${branch.branch} is ${branch.behind} commits behind ${branch.base}; the scheduled sync merges it.`,
            `the scheduled sync of ${branch.base} into ${branch.branch}`,
            iso(Math.max(due, Date.parse(recheck))),
          );
        else
          decide(
            `${branch.branch} is ${branch.behind} commits behind ${branch.base} and has no scheduled sync. Merge ${branch.base} into it.`,
            link,
          );
      } else if (!branch.accepted)
        wait(
          `All ${ids.length} tasks landed. Waiting for acceptance of ${at}.`,
          `acceptance of ${at}`,
        );
      else if (branch.landing?.head === branch.head)
        decide(
          `${at} is approved. Merge ${branch.branch} into ${branch.base} on GitHub.`,
          link,
        );
      else {
        const text = `Ready for your merge: all ${ids.length} tasks landed and ${at} is green and accepted. Approve this head, then merge ${branch.branch} into ${branch.base} on GitHub.`;
        decide(text, link);
        notices.push({
          channel: "decision",
          title: `${group.title} is ready for your merge`,
          text,
          record: `branch-landing:${branch.key}`,
          resume: "Approve the head in Needs you, then merge it on GitHub.",
        });
      }
    }
    if (!cands.length)
      wait(
        `${group.title} has open tasks and none can start yet: ${open.map(name).join(", ")}.`,
        "an open task to become ready",
      );
    const best = Math.min(...cands.map((c) => c.rank)),
      pick = cands
        .filter((c) => c.rank === best)
        .sort((a, b) =>
          a.next.kind === "wait" && b.next.kind === "wait"
            ? a.next.recheckAt.localeCompare(b.next.recheckAt)
            : 0,
        )[0];
    rows.push({
      epic: group.id,
      title: group.title,
      landed,
      total: ids.length,
      next: pick.next,
    });
  }
  return { rows, notices };
}

// Keeps the rows for `avoozl status`, `epics.next` and the page. Advisory: a
// failed write must not fail the tick.
export function recordEpicNext(store: Store, rows: EpicNextRow[], now: number) {
  if (!store.filename || store.filename === ":memory:") return;
  const file = path.join(path.dirname(path.resolve(store.filename)), FILE),
    temporary = `${file}.${process.pid}.tmp`;
  try {
    fs.writeFileSync(temporary, JSON.stringify({ at: iso(now), rows }) + "\n", {
      mode: 0o600,
    });
    fs.renameSync(temporary, file);
  } catch {
    fs.rmSync(temporary, { force: true });
  }
}
