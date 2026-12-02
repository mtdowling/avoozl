// Work that stopped moving while nothing failed: a session the tick opened
// that Avoozl has not been able to read, and a claim this runner holds whose
// task has not moved. The tick holds new starts for an unread session only
// for UNREAD_HOLD_MS; after that each stall is a Needs you row, a notice and
// a `stalled` tick receipt, so a stall is never silent.
import {
  listSessionBindings,
  type Continues,
  type SessionBinding,
} from "../sessions/session-bindings.ts";
import { liveAttempt } from "../delivery/delivery.ts";
import type { Store } from "../store/store.ts";
import { statusComplete } from "../../model.ts";
import type { Task } from "../../types.ts";
import type { Notice } from "./notifications.ts";
import {
  DEFAULT_STALE_HOURS,
  claimsView,
  deleteClaimAction,
} from "../workers/claims.ts";
import {
  RECHECKS,
  unconfirmedStarts,
  type RequestRow,
} from "../sessions/session-requests.ts";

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

// A start for Kiro Crew that no executor took this long after it was
// requested. A tick can run for minutes, so the bound is two of those.
export const UNTAKEN_MS = 20 * 60_000;

// A Kiro Crew start that waits past UNTAKEN_MS, as Needs you names it.
export interface UntakenStart {
  id: string;
  task: string;
  role: string;
  requestedAt: string;
}

export function untakenStarts(store: Store, now = Date.now()) {
  return store
    .list<{
      id: string;
      kind?: string;
      executor?: string;
      state?: string;
      requestedAt?: string;
      expired?: number;
      request?: { task?: string; role?: string };
    }>("session_requests")
    .filter(
      (row) =>
        row.kind === "start" &&
        row.executor === "kirocrew" &&
        // Waiting too long, or claimed twice and dropped each time.
        ((row.state === "pending" &&
          now - Date.parse(row.requestedAt ?? "") > UNTAKEN_MS) ||
          (row.state !== "bound" && (row.expired ?? 0) >= 2)),
    )
    .map(
      (row): UntakenStart => ({
        id: row.id,
        task: row.request?.task ?? "",
        role: row.request?.role ?? "worker",
        requestedAt: row.requestedAt ?? "",
      }),
    );
}

const UNTAKEN_RESUME =
  "Avoozl released it, but Kiro Crew's avoozl-tick cron has not taken it. The installed Avoozl app may be older than this repository's .avoozl.json: press Sync on the Avoozl app page, then check that the cron runs.";

// One notice per waiting start; its text names the request time, so the
// same start queues one notice.
export const untakenNotice = (s: UntakenStart) => ({
  channel: "failure",
  task: s.task,
  title: `Kiro Crew has not opened the ${s.role} session for ${s.task}`,
  text: `Avoozl asked for it at ${s.requestedAt}.`,
  resume: UNTAKEN_RESUME,
});

// One Needs you row per waiting start.
export const untakenNeedsYou = (store: Store, now = Date.now()) =>
  untakenStarts(store, now).map((s) => ({
    kind: "needs-human",
    reason: "untaken-start",
    id: `untaken-start:${s.id}`,
    taskId: s.task,
    title: `Kiro Crew has not opened the ${s.role} session for ${s.task}`,
    detail: `Avoozl asked for it ${Math.floor((now - Date.parse(s.requestedAt)) / 60_000)} minutes ago. ${UNTAKEN_RESUME}`,
    openedAt: s.requestedAt,
  }));

// A worker attempt whose report Avoozl refused, or that has had two
// continues and never reported (COE N1). It is only shown: the attempt keeps
// its session, worktree and lane, and a report Avoozl accepts from it later
// clears it. A `process` child reports by its result file, which its own
// continue asks for, so only a refusal counts for one.
export interface UnreportedAttempt {
  slot: string;
  taskId: string;
  title: string | null;
  reason: string;
  since: string;
}

export function unreportedAttempts(store: Store): UnreportedAttempt[] {
  const deliveries = new Map(
    store
      .list<{ taskId: string; state?: string; continues?: Continues }>(
        "task_deliveries",
      )
      .map((d) => [d.taskId, d]),
  );
  const rows: UnreportedAttempt[] = [];
  for (const b of listSessionBindings(store)) {
    const delivery = deliveries.get(b.taskId);
    // A delivery that stopped for a decision already asks a person.
    if (
      b.role !== "worker" ||
      !liveAttempt(b) ||
      delivery?.state === "decision"
    )
      continue;
    const refused = b.reportRefused as
        | { at: string; reason: string }
        | undefined,
      sent = delivery?.continues,
      base = { slot: b.slot, taskId: b.taskId, title: b.title ?? null };
    if (refused && !(Date.parse(b.report?.at ?? "") > Date.parse(refused.at)))
      rows.push({
        ...base,
        reason: `Avoozl refused its report: ${refused.reason}`,
        since: refused.at,
      });
    else if (
      b.executor !== "process" &&
      !b.report &&
      sent?.slot === b.slot &&
      (sent.silent ?? 0) >= 2 &&
      (sent.at ?? "") >= b.boundAt
    )
      rows.push({
        ...base,
        reason: "its turn ended after two continues and it never reported",
        since: b.boundAt,
      });
  }
  return rows;
}

const UNREPORTED_RESUME =
  "Avoozl keeps the session and worktree and does not replace the worker. Open the session to see the report it tried. Once it reports and Avoozl accepts the report, this clears.";

// One notice per attempt and cause: its text names the time it began, so
// the same one queues once (notifications.ts).
export const unreportedNotice = (u: UnreportedAttempt) => ({
  channel: "failure",
  task: u.taskId,
  slot: u.slot,
  title: `The worker on ${u.taskId} cannot report`,
  text: `The worker session ${u.title || u.slot}: ${u.reason} (since ${u.since}).`,
  resume: UNREPORTED_RESUME,
});

export const unreportedNeedsYou = (store: Store) =>
  unreportedAttempts(store).map((u) => ({
    kind: "needs-human",
    reason: "cannot-report",
    id: `cannot-report:${u.slot}`,
    taskId: u.taskId,
    title: `The worker on ${u.taskId} cannot report`,
    detail: `${unreportedNotice(u).text} ${UNREPORTED_RESUME}`,
    openedAt: u.since,
  }));

// A start whose acknowledgement was lost and whose host has not said what
// happened to it in RECHECKS checks. It keeps its attempt: no second session
// opens while the first may still report, and other work goes on.
const unconfirmedTitle = (row: RequestRow) =>
  `Avoozl cannot tell whether the ${row.request.role ?? "worker"} session for ${row.request.task} opened`;
const unconfirmedText = (row: RequestRow) =>
  `${row.reason ?? "Its acknowledgement was lost"}. Avoozl keeps this attempt and opens no second session while this one may still report; other work goes on. It asks again at ${row.unconfirmed?.checkAt}.`;
const UNCONFIRMED_RESUME =
  "If the session is open, it can still report with the token in its brief, and Avoozl takes that verdict once. If you know no session opened, press Never opened to start it again.";

export const unconfirmedNotice = (row: RequestRow): Notice => ({
  channel: "failure",
  task: row.request.task,
  title: unconfirmedTitle(row),
  text: unconfirmedText(row),
  resume: UNCONFIRMED_RESUME,
});

// One Needs you row per start past its checks, with Never opened.
export const unconfirmedNeedsYou = (store: Store) =>
  unconfirmedStarts(store)
    .filter((row) => (row.unconfirmed?.checks ?? 0) >= RECHECKS)
    .map((row) => ({
      kind: "needs-human",
      reason: "unconfirmed-start",
      id: `unconfirmed-start:${row.id}`,
      taskId: row.request.task,
      title: unconfirmedTitle(row),
      detail: `${unconfirmedText(row)} ${UNCONFIRMED_RESUME}`,
      openedAt: row.unconfirmed?.since,
      actions: [
        {
          label: "Never opened",
          operation: "session.start.retry",
          input: { id: row.id },
        },
      ],
    }));

// The receipt's words for a stall.
export const stalledText = (stalled: {
  sessions?: string[];
  claims?: string[];
  starts?: string[];
  reports?: string[];
  canaries?: string[];
}) =>
  [
    stalled.canaries?.length
      ? `stalled: the report canary failed on ${stalled.canaries.join(", ")}`
      : null,
    stalled.reports?.length
      ? `stalled: the worker cannot report on ${stalled.reports.join(", ")}`
      : null,
    stalled.starts?.length
      ? `stalled: Kiro Crew has not opened ${stalled.starts.join(", ")}`
      : null,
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
    "Open Needs you: the row for the session or step it waits on says what to do, and Release deletes the claim branch so the task is ready again.",
});

// One Needs you row per idle claim, with Release: delete the claim branch
// and its leases, so the task is ready again.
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
    actions: [deleteClaimAction("Release", claim)],
  }));

// The labeled pull requests the run gate holds (labeled-pulls.ts) until a
// person runs their head anyway. A task with no decision left, or a done
// one, waits for nobody.
export const heldPulls = (store: Store) => {
  const data = store.read();
  return data.tasks.filter(
    (task) =>
      task.labeledPull?.gate &&
      task.decision &&
      task.labeledPull.runAnyway !== task.labeledPull.head.sha &&
      !statusComplete(data, task.status),
  );
};

const heldPullNotice = (task: Task, title: string): Notice => {
  const pull = task.labeledPull!,
    sha = pull.head.sha;
  return {
    channel: "decision",
    task: task.id,
    title,
    text: `${pull.gate!.reason} Avoozl holds ${task.id} at head ${sha} until you run it: https://github.com/${pull.repository}/pull/${pull.number}`,
    resume: `Read it, then run \`avoozl run-anyway ${task.id} --head ${sha}\` to run this exact head.`,
  };
};

// The run gate's notices: one when a pull request is held, and one more
// once it has waited `remindMinutes`, which marks its Needs you row overdue.
// Each is recorded on the task, so no later tick sends it again; a new head
// is a new task and starts over.
export function heldPullNotices(
  store: Store,
  now: number,
  remindMinutes: number,
) {
  const notices: Notice[] = [],
    marks = new Map<string, "notifiedAt" | "remindedAt">();
  for (const task of heldPulls(store)) {
    const { gate, number, author } = task.labeledPull!;
    const still = gate!.notifiedAt ? " still" : "";
    if (
      gate!.notifiedAt &&
      (gate!.remindedAt ||
        now - Date.parse(gate!.since) < remindMinutes * 60_000)
    )
      continue;
    notices.push(
      heldPullNotice(
        task,
        `Pull request #${number} by ${author}${still} waits for your OK to run`,
      ),
    );
    marks.set(task.id, still ? "remindedAt" : "notifiedAt");
  }
  if (marks.size)
    store.mutate("Record run gate notices", (data) => {
      const at = new Date(now).toISOString();
      for (const task of data.tasks) {
        const mark = marks.get(task.id);
        if (mark && task.labeledPull?.gate) task.labeledPull.gate[mark] = at;
      }
    });
  return notices;
}
