// Work that stopped moving while nothing failed: a session the tick opened
// that Avoozl has not been able to read, and a claim this runner holds whose
// task has not moved. The tick holds new starts for an unread session only
// for UNREAD_HOLD_MS; after that each stall is a Needs you row, a notice and
// a `stalled` tick receipt, so a stall is never silent.
import {
  listSessionBindings,
  type SessionBinding,
} from "../sessions/session-bindings.ts";
import type { Store } from "../store/store.ts";
import { DEFAULT_STALE_HOURS, claimsView } from "../workers/claims.ts";

// After a restart the first reads land within a tick or two. Past this an
// unread session holds only its own lane and task, not every new start.
export const UNREAD_HOLD_MS = 10 * 60_000;
const HOUR = 3_600_000;
const META = "stalled.sessions";

// An unread session past its hold, as Needs you and the receipt name it.
export interface UnreadSession {
  slot: string;
  taskId: string;
  role: string;
  title: string | null;
  boundAt: string;
}

// Split the unread sessions into those still holding new starts and those
// past the hold. A binding with no readable time is past it.
export function splitUnread(unread: SessionBinding[], now: number) {
  const holding: string[] = [],
    stalled: UnreadSession[] = [];
  for (const binding of unread) {
    const since = Date.parse(binding.boundAt ?? "");
    if (Number.isFinite(since) && now - since < UNREAD_HOLD_MS)
      holding.push(binding.slot);
    else
      stalled.push({
        slot: binding.slot,
        taskId: binding.taskId,
        role: binding.role,
        title: binding.title ?? null,
        boundAt: binding.boundAt,
      });
  }
  return { holding, stalled };
}

// Keep this tick's list for Needs you; writes only a change.
export function recordUnread(store: Store, stalled: UnreadSession[]) {
  const before = store.getMeta<UnreadSession[]>(META) ?? [];
  if (JSON.stringify(before) !== JSON.stringify(stalled))
    store.setMeta(META, stalled);
}

const sessionName = (s: UnreadSession) => s.title || s.slot;

// One notice per unread session: its text names the bind time, not an age,
// so the same session queues one notice (notifications.mjs).
export const unreadNotice = (s: UnreadSession) => ({
  channel: "failure",
  task: s.taskId,
  slot: s.slot,
  title: `Avoozl cannot read ${sessionName(s)}`,
  text: `The ${s.role} session for ${s.taskId}, opened ${s.boundAt}, has never been read, so Avoozl cannot tell whether it is working. Other work goes on; this session keeps its lane and task.`,
  resume:
    "Check that the Avoozl app backend runs and that Kiro Crew lets it read the session. A review that sends no verdict within the time box is ended and opened again; a worker is never replaced for this.",
});

// One Needs you row per unread session past its hold.
export function unreadNeedsYou(store: Store, now = Date.now()) {
  return (store.getMeta<UnreadSession[]>(META) ?? []).map((s) => ({
    kind: "needs-human",
    reason: "unread-session",
    id: `unread-session:${s.slot}`,
    taskId: s.taskId,
    title: `Avoozl cannot read ${sessionName(s)}`,
    detail: `${unreadNotice(s).text} Unread for ${Math.floor((now - Date.parse(s.boundAt)) / HOUR)} hours. ${unreadNotice(s).resume}`,
    openedAt: s.boundAt,
  }));
}

// The receipt's words for a stall.
export const stalledText = (stalled: {
  sessions?: string[];
  claims?: string[];
}) =>
  [
    stalled.sessions?.length
      ? `stalled: cannot read ${stalled.sessions.join(", ")}`
      : null,
    stalled.claims?.length
      ? `stalled: no progress on ${stalled.claims.join(", ")}`
      : null,
  ]
    .filter(Boolean)
    .join("; ");

// A claim this runner holds whose task has not moved for its repository's
// `claims.staleHours` (default 24). Leases renew on a timer, so an own
// claim never reads as stale; progress is read here from the task's own
// sessions and delivery instead. A task that landed or integrated is done.
export interface IdleClaim {
  repository: string;
  branch: string;
  task: string;
  hours: number;
  since: string;
  state: string | null;
}

const DONE_STATES = new Set(["integrated", "landed"]);

export function idleClaims(store: Store, now = Date.now()) {
  const own = claimsView(store, now).filter(
    (claim) => claim.holder === "this runner",
  );
  if (!own.length) return [];
  const bindings = listSessionBindings(store),
    hours = new Map(
      store
        .list<{ github?: string | null; claims?: { staleHours?: number } }>(
          "repositories",
        )
        .map((r) => [
          String(r.github ?? "").toLowerCase(),
          r.claims?.staleHours ?? DEFAULT_STALE_HOURS,
        ]),
    ),
    idle: IdleClaim[] = [];
  for (const claim of own) {
    const delivery = store.get<{ state?: string; updatedAt?: string }>(
      "task_deliveries",
      claim.task,
    );
    if (DONE_STATES.has(String(delivery?.state))) continue;
    const times = [
        claim.at,
        delivery?.updatedAt,
        ...bindings
          .filter((b) => b.taskId === claim.task)
          .flatMap((b) => [b.boundAt, b.statusAt, b.report?.at]),
      ]
        .map((value) => Date.parse(value ?? ""))
        .filter(Number.isFinite),
      last = Math.max(...times),
      bound = hours.get(claim.repository.toLowerCase()) ?? DEFAULT_STALE_HOURS;
    if (times.length && now - last > bound * HOUR)
      idle.push({
        repository: claim.repository,
        branch: claim.branch,
        task: claim.task,
        hours: bound,
        since: new Date(last).toISOString(),
        state: delivery?.state ?? null,
      });
  }
  return idle;
}

// The notice for an idle claim; its text names the time it stopped, so the
// same stall queues one notice.
export const idleNotice = (claim: IdleClaim) => ({
  channel: "failure",
  task: claim.task,
  title: `${claim.task} has not moved since ${claim.since}`,
  text: `This runner holds ${claim.branch}, but ${claim.task} has had no session, report or delivery change for over ${claim.hours} hours.${claim.state ? ` Its delivery is ${claim.state}.` : ""}`,
  resume:
    "Open Needs you: the row for the session or step it waits on says what to do.",
});

// One Needs you row per idle claim.
export const idleNeedsYou = (store: Store, now = Date.now()) =>
  idleClaims(store, now).map((claim) => ({
    kind: "needs-human",
    reason: "idle-claim",
    id: `idle-claim:${claim.repository}:${claim.branch}`,
    taskId: claim.task,
    link: `https://github.com/${claim.repository}/tree/${claim.branch}`,
    title: `${claim.task} has not moved for ${Math.floor((now - Date.parse(claim.since)) / HOUR)} hours`,
    detail: `${idleNotice(claim).text} Avoozl keeps renewing the claim's lease, so no other runner takes it. ${idleNotice(claim).resume}`,
    openedAt: claim.since,
  }));
