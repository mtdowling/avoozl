// What workerState reads, taken from a session binding and its task's
// delivery (stalled-workers §D3, §D10). The page, `avoozl lanes` and Needs
// you all read the state through here, so each shows the same words.
import { fallbackFor, type RolesConfig } from "../agents/role-table.ts";
import type { SessionBinding } from "../sessions/session-bindings.ts";
import type { BindingQuota } from "../executors/process.ts";
import type { Delivery } from "./delivery.ts";
import {
  workerState,
  type WorkerFacts,
  type WorkerLimits,
  type WorkerState,
} from "./worker-state.ts";

// What the view needs to read a state: the limits, and the worker's
// fallback for a primary (§D8): its name and why it may not run, or null.
export interface StateContext {
  limits: WorkerLimits;
  fallbackOf?: (
    primary: string,
  ) => { harness: string; refusal: string | null } | null;
  now?: number;
}

// The context for this machine: the delivery limits and the roles' fallback.
// A primary whose definition does not load has no fallback to show.
export function stateContext(
  limits: WorkerLimits,
  config: RolesConfig,
  configDirectory: string | null | undefined,
): StateContext {
  return {
    limits,
    fallbackOf: (primary) => {
      if (!configDirectory) return null;
      try {
        return fallbackFor({ config, configDirectory }, primary);
      } catch {
        return null;
      }
    },
  };
}

// The fields a process session's binding adds (§D7, §D8).
type Bound = SessionBinding & {
  harness?: string;
  fallback?: { from: string; harness: string; at: string };
  quota?: BindingQuota;
};

// The state of a worker session, or null when it ended. `newest` is whether
// it is its task's newest worker session: only that one is the delivery's.
export function sessionState(
  session: SessionBinding,
  delivery: Delivery | undefined,
  newest: boolean,
  { limits, fallbackOf, now = Date.now() }: StateContext,
): WorkerState | null {
  const binding = session as Bound;
  if (binding.role !== "worker") return null;
  const running = binding.quota?.running ? binding.quota : null,
    // A fallback that hit its own limit has no second fallback (§D8).
    primary = binding.fallback?.from ?? running?.harness ?? "",
    usable = running && !binding.fallback ? fallbackOf?.(primary) : null,
    facts: WorkerFacts = {
      executor: binding.executor,
      harness: binding.harness,
      status: binding.status,
      statusAt: binding.statusAt,
      boundAt: binding.boundAt,
      report: binding.report,
      interrupted: binding.interrupted,
      ...(binding.fallback ? { fallback: binding.fallback } : {}),
      ...(newest && delivery?.continues
        ? { continues: delivery.continues }
        : {}),
      ...(newest && delivery?.state === "decision"
        ? {
            decision: {
              stage: delivery.decisionStage,
              at: delivery.updatedAt,
              checkpoint: delivery.checkpoint,
            },
          }
        : {}),
      ...(running
        ? {
            quota: {
              at: running.at,
              primary,
              running: true,
              ...(usable && !usable.refusal
                ? { fallback: usable.harness }
                : {}),
            },
          }
        : {}),
    };
  return workerState(facts, limits, now);
}

// The state of a task in a quota limit with no live session (§D10), or null.
export function quotaState(
  delivery: Delivery | undefined,
  { limits, now = Date.now() }: StateContext,
): WorkerState | null {
  const quota = delivery?.state === "quota" ? delivery.quota : undefined;
  if (!quota) return null;
  return workerState(
    {
      quota: {
        at: quota.at,
        primary: quota.primary,
        ...(quota.resetAt ? { resetAt: quota.resetAt } : {}),
        ...(quota.fallback ? { fallback: quota.fallback } : {}),
        ...(quota.refusal ? { refusal: quota.refusal } : {}),
      },
    },
    limits,
    now,
  );
}
