// The one state of a worker attempt, or of a task in a timed or quota wait,
// derived from what its executor last said, its last report and its
// delivery row (stalled-workers SW1.3, §D3). The page, `avoozl lanes` and
// Needs you read it; workerStateText turns it into words.
import type { WorkerStateName } from "./worker-state-text.ts";
import { previousAttemptEnded } from "./delivery.ts";
import { GONE_GRACE_MS } from "../sessions/session-bindings.ts";
import {
  ENDING_REPORTS,
  type SessionBinding,
} from "../sessions/session-bindings.ts";

// A Needs you row's checkpoint (§D9.4): the worktree's head and last report.
export interface Checkpoint {
  commit?: string;
  report?: string;
  at?: string;
}

// What workerState reads. Each field is optional: a task in a wait has no
// session, and a session has no wait.
export interface WorkerFacts {
  // The attempt's session binding.
  executor?: string;
  harness?: string;
  status?: string;
  statusAt?: string;
  boundAt?: string;
  report?: SessionBinding["report"];
  // Avoozl's stop of the session (SW2.2), as the binding stores it.
  interrupted?: unknown;
  // The worktree's head commit, for a checkpoint derived here (§D9.4).
  head?: string;
  // Continues sent since the last progress, and when the last one went.
  continues?: { count?: number; at?: string };
  // The delivery's decision, when a person must act (§D4, §D5).
  decision?: { stage?: string; at?: string; checkpoint?: Checkpoint };
  // A timed wait (§D9.2) and the first hold that keeps it from waking.
  wait?: { until: string; reason: string; at: string; wokenAt?: string };
  hold?: string;
  // A quota limit (§D7, §D8). `fallback` names the fallback harness; a
  // `refusal` (§D3's refusal table) says why it may not run.
  quota?: {
    at: string;
    primary: string;
    resetAt?: string;
    running?: boolean;
    fallback?: string;
    refusal?: string;
  };
  // The attempt runs on a fallback (§D8).
  fallback?: { from: string; harness: string; at: string };
}

// The settings workerState reads (SW8.1).
export interface WorkerLimits {
  stallMinutes: number;
  continueMinutes: number;
  continueMaxMinutes: number;
  continueAttempts: number;
  quotaRetryMinutes: number;
}

export interface WorkerState {
  state: WorkerStateName;
  since: string;
  nextAt?: string;
  try?: number;
  tries?: number;
  executor?: string;
  harness?: string;
  // The last report's time, or the start when there is no report yet.
  reportAt?: string;
  boundAt?: string;
  reason?: string;
  hold?: string;
  primary?: string;
  fallback?: string;
  refusal?: string;
  stage?: string;
  n?: number;
  checkpoint?: Checkpoint;
  ranOnFallback?: { from: string; harness: string; at: string };
}

const MINUTE = 60_000;
const iso = (ms: number) => new Date(ms).toISOString();
const ms = (value: string | undefined) => Date.parse(value ?? "") || 0;
// The tick runs every minute, so its next run is the next whole minute.
const nextTick = (now: number) => iso((Math.floor(now / MINUTE) + 1) * MINUTE);

// The delay before continue `k`, counting from 0 since the last progress (§D4).
const continueDelayMs = (k: number, limits: WorkerLimits) =>
  Math.min(limits.continueMinutes * 2 ** k, limits.continueMaxMinutes) * MINUTE;

function quotaState(
  quota: NonNullable<WorkerFacts["quota"]>,
  limits: WorkerLimits,
  now: number,
): WorkerState {
  const { at, primary, fallback, refusal } = quota,
    names = { primary, ...(fallback ? { fallback } : {}) };
  if (quota.running) return { state: "quota-running", since: at, ...names };
  if (fallback && !refusal)
    return {
      state: "quota-fallback",
      since: at,
      nextAt: nextTick(now),
      ...names,
    };
  const nextAt = quota.resetAt
    ? iso(ms(quota.resetAt))
    : iso(ms(at) + limits.quotaRetryMinutes * MINUTE);
  return fallback
    ? { state: "quota-refused", since: at, nextAt, ...names, refusal }
    : { state: "quota-retry", since: at, nextAt, primary };
}

function waitState(
  wait: NonNullable<WorkerFacts["wait"]>,
  hold: string | undefined,
  now: number,
): WorkerState {
  const due = Boolean(wait.wokenAt) || ms(wait.until) <= now,
    base = { since: wait.at, reason: wait.reason };
  if (due && hold)
    return { state: "wait-held", ...base, nextAt: wait.until, hold };
  return {
    state: "waiting",
    ...base,
    nextAt: due ? nextTick(now) : wait.until,
  };
}

// One state, or null when nothing is in flight: the attempt ended and no
// wait or quota limit holds the task.
export function workerState(
  facts: WorkerFacts,
  limits: WorkerLimits,
  now: number,
): WorkerState | null {
  const tag = {
    ...(facts.executor ? { executor: facts.executor } : {}),
    ...(facts.harness ? { harness: facts.harness } : {}),
    ...(facts.fallback ? { ranOnFallback: facts.fallback } : {}),
  };
  const done = (state: WorkerState | null) => state && { ...state, ...tag };
  if (facts.decision?.stage === "turns" || facts.decision?.stage === "vanished")
    return done({
      state: "needs-you",
      since: facts.decision.at ?? iso(now),
      stage: facts.decision.stage,
      ...(facts.decision.stage === "turns"
        ? { n: facts.continues?.count ?? limits.continueAttempts }
        : {}),
      checkpoint: facts.decision.checkpoint ?? {},
    });
  if (facts.wait) return done(waitState(facts.wait, facts.hold, now));
  if (facts.quota) return done(quotaState(facts.quota, limits, now));
  const status = facts.status ?? "";
  // Null only when the one guard (§D2) says the attempt ended. A settled
  // gone is shown until the vanished resume marks the binding lost.
  if (
    status !== "gone" &&
    previousAttemptEnded({ ...facts, boundAt: facts.boundAt ?? "" }, now)
  )
    return null;
  const reportAt = facts.report?.at,
    ending = ENDING_REPORTS.has(facts.report?.kind ?? "");
  if (status === "gone") {
    const missing = ms(facts.statusAt || facts.boundAt),
      settles = missing + GONE_GRACE_MS;
    if (now >= settles)
      return done({
        state: "gone",
        since: iso(settles),
        nextAt: nextTick(now),
      });
    // The supervisor's gone is itself the confirmation (Words: Gone); the
    // guard still waits out the grace, so the retry is due when it ends.
    return done(
      facts.executor === "process"
        ? { state: "gone", since: iso(missing), nextAt: iso(settles) }
        : { state: "not-listed", since: iso(missing), nextAt: iso(settles) },
    );
  }
  // An ending report the executor has not confirmed yet: still working.
  if ((status === "idle" || status === "turn-ended") && !ending) {
    // Progress (a report newer than the last continue) resets the count.
    const sent = facts.continues,
      k = reportAt && ms(reportAt) > ms(sent?.at) ? 0 : (sent?.count ?? 0),
      from = Math.max(
        ms(facts.statusAt || facts.boundAt),
        ms(reportAt),
        k ? ms(sent?.at) : 0,
      );
    if (k >= limits.continueAttempts)
      return done({
        state: "needs-you",
        since: iso(from),
        stage: "turns",
        n: k,
        checkpoint: {
          ...(facts.head ? { commit: facts.head } : {}),
          ...(facts.report?.text ? { report: facts.report.text } : {}),
          ...(reportAt ? { at: reportAt } : {}),
        },
      });
    return done({
      state: "turn-ended",
      since: facts.statusAt || facts.boundAt || iso(now),
      nextAt: iso(from + continueDelayMs(k, limits)),
      try: k + 1,
      tries: limits.continueAttempts,
    });
  }
  // Working: no progress for stallMinutes, from the later of the start and
  // the last report, reads as stalled (§D6).
  const progress = Math.max(ms(facts.boundAt), ms(reportAt)),
    stalledAt = progress + limits.stallMinutes * MINUTE,
    last = reportAt ? { reportAt } : { boundAt: iso(ms(facts.boundAt)) };
  return done(
    now >= stalledAt
      ? { state: "stalled", since: iso(stalledAt), ...last }
      : { state: "working", since: iso(progress), ...last },
  );
}
