// After a quota limit (stalled-workers SW7.4-SW7.7, §D8). The tick's quota
// step moves each task the limit left in `quota` on: with a usable fallback,
// once the guard confirms the session ended, the planner opens one fallback
// attempt in the same worktree; with none, at the reset time or
// `quotaRetryMinutes` after the exit, the primary's own session gets a
// continue when its definition has `resume`, else the planner opens one new
// attempt on the primary after the guard. A fallback that hits its own limit
// retries the primary and never falls back again. Each counts against
// `continueAttempts` when it made no progress (reconcileDeliveries).
import { fallbackFor, type RolesConfig } from "../agents/role-table.ts";
import { loadHarnessDefinition } from "../executors/harness-definitions.ts";
import type { BindingQuota } from "../executors/process.ts";
import type { Message } from "../landing/pr-landing.ts";
import type { SessionBinding } from "../sessions/session-bindings.ts";
import { fail, type Store } from "../store/store.ts";
import {
  continueText,
  type Delivery,
  type DeliveryQuota,
  findTask,
  lastWorker,
  newestAttemptEnded,
  worktreeHead,
} from "./delivery.ts";

const MINUTE = 60_000;

// The fallback for `quota`'s primary, as the quota-fallback and
// quota-refused states show it, or null: none is set, the attempt already
// ran on the fallback, or this pass has no machine config folder.
function fallbackOf(
  quota: Pick<DeliveryQuota, "primary" | "onFallback">,
  config: RolesConfig,
  configDirectory: string | null | undefined,
) {
  if (quota.onFallback || !configDirectory) return null;
  try {
    return fallbackFor({ config, configDirectory }, quota.primary);
  } catch {
    // The primary's own definition no longer loads, so no fallback can be
    // compared with it: the primary retries.
    return null;
  }
}

// Whether the primary resumes its own session (SW7.5): the attempt that hit
// the limit ran on it, as a `process` child whose definition has `resume`.
function resumes(
  quota: DeliveryQuota,
  binding: SessionBinding | undefined,
  configDirectory: string | null | undefined,
) {
  if (
    quota.onFallback ||
    !configDirectory ||
    binding?.slot !== quota.slot ||
    binding.executor !== "process"
  )
    return false;
  try {
    return Boolean(
      loadHarnessDefinition({ configDirectory, name: quota.primary }).resume,
    );
  } catch {
    return false;
  }
}

// The tick's quota step. Returns the continues it planned and the tasks it
// handed to the planner.
export async function quotaStep(
  store: Store,
  {
    config,
    configDirectory,
    quotaRetryMinutes,
    now = Date.now(),
  }: {
    config: RolesConfig;
    configDirectory?: string | null;
    quotaRetryMinutes: number;
    now?: number;
  },
) {
  const messages: Message[] = [],
    started: string[] = [],
    at = new Date(now).toISOString();
  for (const delivery of store.list<Delivery>("task_deliveries")) {
    const quota = delivery.quota;
    if (delivery.state !== "quota" || !quota) continue;
    const fallback = fallbackOf(quota, config, configDirectory),
      refusal = fallback?.refusal ?? undefined;
    // The view's names (§D3), written only when they change.
    if (fallback?.harness !== quota.fallback || refusal !== quota.refusal) {
      const { fallback: _f, refusal: _r, ...rest } = quota;
      store.transaction(() =>
        store.put("task_deliveries", {
          ...delivery,
          quota: {
            ...rest,
            ...(fallback ? { fallback: fallback.harness } : {}),
            ...(refusal ? { refusal } : {}),
          },
        }),
      );
    }
    const usable = fallback && !fallback.refusal ? fallback.harness : null,
      binding = lastWorker(store, delivery.taskId),
      due =
        Date.parse(quota.resetAt ?? "") ||
        Date.parse(quota.at) + quotaRetryMinutes * MINUTE;
    if (!usable && now < due) continue;
    const resume = !usable && resumes(quota, binding, configDirectory);
    // A new attempt opens only once the session ended (§D2).
    if (!resume && !newestAttemptEnded(store, delivery.taskId, now)) continue;
    const head = usable
        ? ((await worktreeHead(store, delivery.taskId)) ?? quota.head)
        : quota.head,
      tries = {
        count: (delivery.quotaTries?.count ?? 0) + 1,
        at,
        ...(head ? { head } : {}),
        // The primary's reset time, for a fallback that hits its own.
        ...(quota.onFallback
          ? delivery.quotaTries?.resetAt
            ? { resetAt: delivery.quotaTries.resetAt }
            : {}
          : quota.resetAt
            ? { resetAt: quota.resetAt }
            : {}),
      },
      {
        quota: _quota,
        fallbackNext: _next,
        ...rest
      } = store.get<Delivery>("task_deliveries", delivery.taskId) ?? delivery;
    if (resume && binding) {
      // The same session goes on: its quota outcome stays as a record, and
      // its next end is recorded again (reconcileDeliveries).
      messages.push({
        slot: binding.slot,
        task: delivery.taskId,
        text: continueText(binding, delivery.taskId),
      });
      const { quota: _seen, ...open } = binding;
      store.transaction(() => {
        store.put("session_bindings", {
          ...open,
          status: "working",
          statusAt: at,
        });
        store.put("task_deliveries", {
          ...rest,
          attempts: rest.attempts.map((a) =>
            a.attempt === quota.attempt && a.outcome === "quota"
              ? { ...a, resumed: at }
              : a,
          ),
          state: "running",
          quotaTries: tries,
          updatedAt: at,
        });
      });
      continue;
    }
    // `failed` is the state the planner starts the next attempt from; a
    // quota limit counts against no retry (SW7.6).
    store.transaction(() =>
      store.put("task_deliveries", {
        ...rest,
        state: "failed",
        quotaTries: tries,
        ...(usable
          ? {
              fallbackNext: {
                from: quota.primary,
                harness: usable,
                at,
                attempt: quota.attempt + 1,
                ...(head ? { head } : {}),
              },
            }
          : {}),
        updatedAt: at,
      }),
    );
    started.push(delivery.taskId);
  }
  return { messages, started };
}

// Stop and fall back (SW7.7): a person stops a worker that waits through
// its limit while it runs. Its exit is then a quota limit, and the quota
// step opens the fallback once a later status read passes the guard. The
// stop itself is `stop(slot)`, the process executor's.
export async function stopAndFallBack(
  store: Store,
  input: { taskId?: unknown } = {},
  context: { caller?: unknown; mcp?: boolean; person?: boolean } = {},
  {
    config,
    configDirectory,
    stop,
  }: {
    config: RolesConfig;
    configDirectory?: string | null;
    stop: (slot: string) => unknown;
  },
) {
  if (context.caller || context.mcp || context.person !== true)
    fail("Only a person stops a worker to fall back.", 403);
  const task = findTask(store, input.taskId),
    binding = lastWorker(store, task.id),
    quota = binding?.quota as BindingQuota | undefined;
  if (!binding || binding.executor !== "process" || !quota?.running)
    fail(`${task.id} is not waiting on a usage limit while it runs.`, 409);
  // With no usable fallback the stop would only end the worker's wait.
  const on = binding.fallback as { from?: string } | undefined,
    fallback = fallbackOf(
      { primary: on?.from ?? quota.harness, onFallback: Boolean(on) },
      config,
      configDirectory,
    );
  if (!fallback || fallback.refusal)
    fail(
      fallback
        ? `${task.id} has no usable fallback: ${fallback.harness} ${fallback.refusal}.`
        : `${task.id} has no fallback; set one in Settings › Models.`,
      409,
    );
  // `stopped` is on the binding before the stop, so a drain that reads the
  // exit keeps it; after the stop it is merged into a fresh read.
  const stopped = new Date().toISOString(),
    mark = () => {
      const current =
        store.get<SessionBinding>("session_bindings", binding.id) ?? binding;
      store.transaction(() =>
        store.put("session_bindings", {
          ...current,
          quota: {
            ...((current.quota as BindingQuota | undefined) ?? quota),
            stopped,
          },
        }),
      );
    };
  mark();
  await stop(binding.slot);
  mark();
  return { taskId: task.id, slot: binding.slot, stopped };
}
