// The words of each worker state (stalled-workers SW1.1, §D3). The page,
// `avoozl lanes` and Needs you import this one table, so the strings live
// once. Imports only types and `duration`, so the page bundles it.
import { duration } from "../insights/format.ts";
import type { WorkerState } from "./worker-state.ts";

export type WorkerStateName =
  | "working"
  | "stalled"
  | "turn-ended"
  | "not-listed"
  | "gone"
  | "waiting"
  | "wait-held"
  | "quota-fallback"
  | "quota-retry"
  | "quota-refused"
  | "quota-running"
  | "needs-you";

export interface WorkerStateText {
  label: string;
  cause: string;
  next: string;
  // Under the state, for an attempt that runs on a fallback harness.
  fallback?: string;
}

// `timeZone` is the viewer's; left out, the runtime's local zone.
export interface TextOptions {
  now: number;
  timeZone?: string;
}

const NOT_REPLACED = "Avoozl will not replace it";

// Each refusal of a fallback, by its start, and what the owner does (§D3).
const REFUSAL_FIXES: [string, string][] = [
  ["is not approved on this machine", "Approve it in Settings › Models."],
  [
    "changed since it was approved",
    "Approve the new version in Settings › Models.",
  ],
  ["would loosen permissions", "Choose a fallback with the same sandbox."],
  ["does not load", "Fix the file, then approve it in Settings › Models."],
];
const refusalFix = (refusal: string) =>
  REFUSAL_FIXES.find(([start]) => refusal.startsWith(start))?.[1] ?? "";

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;

// The time since, in words: 1 minute, 28 minutes, 2 hours 5 minutes, 3 days.
export function age(since: string | number, now: number) {
  const minutes = Math.max(
    0,
    Math.floor((now - new Date(since).getTime()) / 60_000),
  );
  if (minutes < 60) return plural(minutes, "minute");
  if (minutes < 1440) {
    const hours = plural(Math.floor(minutes / 60), "hour");
    return minutes % 60 ? `${hours} ${plural(minutes % 60, "minute")}` : hours;
  }
  return plural(Math.floor(minutes / 1440), "day");
}

// HH:MM on a 24-hour clock in the viewer's zone, with the short month and
// day first when the day is not today: 14:00, Nov 25, 14:00.
export function clock(at: string | number, options: TextOptions) {
  const parts = (ms: number) =>
    Object.fromEntries(
      new Intl.DateTimeFormat("en-US", {
        year: "numeric",
        month: "short",
        day: "numeric",
        hour: "2-digit",
        minute: "2-digit",
        hourCycle: "h23",
        ...(options.timeZone ? { timeZone: options.timeZone } : {}),
      })
        .formatToParts(new Date(ms))
        .map((part) => [part.type, part.value]),
    );
  const when = parts(new Date(at).getTime()),
    today = parts(options.now),
    time = `${when.hour}:${when.minute}`;
  return when.year === today.year &&
    when.month === today.month &&
    when.day === today.day
    ? time
    : `${when.month} ${when.day}, ${time}`;
}

function checkpointText(state: WorkerState, options: TextOptions) {
  const { commit, report, at } = state.checkpoint ?? {},
    said = report ? `report "${report.slice(0, 120)}"` : "report none";
  return `Last checkpoint: commit ${(commit ?? "none").slice(0, 7)}, ${said}${at ? ` at ${clock(at, options)}` : ""}. Open the session or retry the task.`;
}

function words(
  state: WorkerState,
  options: TextOptions,
): [string, string, string] {
  const time = state.nextAt ? clock(state.nextAt, options) : "",
    primary = state.primary ?? "",
    fallback = state.fallback ?? "";
  switch (state.state) {
    case "working":
      return [
        "Working",
        state.reportAt
          ? `Worker is running. Last progress report was ${age(state.reportAt, options.now)} ago.`
          : "Worker is running. It has not reported yet.",
        "Nothing to do.",
      ];
    case "stalled":
      return [
        "No recent progress",
        state.reportAt
          ? `Worker is still running. Last progress report was ${age(state.reportAt, options.now)} ago.`
          : `Worker is still running. It has not reported in ${age(state.boundAt ?? state.since, options.now)}.`,
        `${NOT_REPLACED}. Open or message the session.`,
      ];
    case "turn-ended":
      return [
        "Turn ended",
        "The worker's turn ended before a done report.",
        `Continuing in the same session at ${time} (try ${state.try} of ${state.tries}).`,
      ];
    case "not-listed":
      return [
        "Session not listed",
        "Kiro Crew does not list the session.",
        `Checking again until ${time}.`,
      ];
    case "gone":
      return [
        "Session gone",
        state.executor === "process"
          ? `The supervisor confirmed the ${state.harness ?? "worker"} process is gone.`
          : "Kiro Crew confirmed the session disappeared.",
        `Retrying in the same worktree at ${time}.`,
      ];
    case "waiting":
      return [
        "Waiting",
        `Worker is waiting: ${state.reason ?? ""}`,
        `Resuming at ${time}, or when you press Wake now.`,
      ];
    case "wait-held":
      return [
        "Waiting, held",
        `Worker is waiting: ${state.reason ?? ""}`,
        `Wake-up was due at ${time}. Held: ${state.hold ?? ""}.`,
      ];
    case "quota-fallback":
      return [
        "Quota limit",
        `${primary} hit its usage limit.`,
        `Starting ${fallback} in the same worktree at ${time}.`,
      ];
    case "quota-retry":
      return [
        "Quota limit",
        `${primary} hit its usage limit. No fallback is set.`,
        `Retrying ${primary} at ${time}.`,
      ];
    case "quota-refused": {
      const refusal = state.refusal ?? "";
      return [
        "Quota limit",
        `${primary} hit its usage limit. Fallback ${fallback} ${refusal}.`,
        `${refusalFix(refusal)} Retrying ${primary} at ${time}.`,
      ];
    }
    case "quota-running":
      return [
        "Quota limit",
        `${primary} is waiting for its usage limit to reset.`,
        fallback
          ? `${NOT_REPLACED} while it runs. Stop and fall back to ${fallback}, or let it wait.`
          : `${NOT_REPLACED} while it runs.`,
      ];
    case "needs-you":
      return [
        "Needs you",
        state.stage === "vanished"
          ? "The session disappeared twice without a report."
          : `The worker's turn ended ${state.n} times without progress.`,
        checkpointText(state, options),
      ];
  }
}

// The label, cause and next action of a state, exactly as §D3 writes them.
export function workerStateText(
  state: WorkerState,
  options: TextOptions,
): WorkerStateText {
  const [label, cause, next] = words(state, options),
    ran = state.ranOnFallback;
  return {
    label,
    cause,
    next,
    ...(ran
      ? {
          fallback: `Running on ${ran.harness} because ${ran.from} hit its usage limit at ${clock(ran.at, options)}.`,
        }
      : {}),
  };
}

// One line for a state, `{label} · {elapsed} · {cause} {next}`: `avoozl
// lanes` prints it (§D10).
export function workerStateLine(state: WorkerState, options: TextOptions) {
  const { label, cause, next } = workerStateText(state, options);
  return `${label} · ${duration(Math.max(0, (options.now - Date.parse(state.since)) / 1000))} · ${cause} ${next}`;
}
