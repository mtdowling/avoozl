// Task stall-3.3: a worker child's quota limit, as the drain records it
// (stalled-workers SW7.4, SW7.7, §D7, §D8). An exit on the limit closes the
// session as `quota`, not as a turn that ended; a child that shows it while
// it runs stays running until a person's Stop and fall back.
import assert from "node:assert/strict";
import path from "node:path";
import test, { type TestContext } from "node:test";
import {
  type Delivery,
  deliveryPolicy,
  reconcileDeliveries,
} from "../../delivery/delivery.ts";
import { stopAndFallBack } from "../../delivery/quota.ts";
import { drainProcessRequests, processExecutor } from "../process.ts";
import { enqueueSessionRequests } from "../../sessions/session-requests.ts";
import type { SessionBinding } from "../../sessions/session-bindings.ts";
import { appStore, machine, until } from "./process-machine.ts";

const QUOTA = {
  quota: {
    from: "output",
    match: [{ field: "result", pattern: "usage limit" }],
    reset: { field: "result", pattern: "\\|([0-9]{10})$" },
  },
};
// The limit line the fake CLI prints, as Claude Code's final object does.
const LIMIT = JSON.stringify({
  is_error: true,
  result: "Claude usage limit reached|1764576000",
});

// A worker child on the fake CLI, which has `resume` and a `quota` key,
// started with `brief`.
async function started(t: TestContext, brief: string) {
  const { root, stateDirectory, checkout, worktree, supervisor, defer } =
    machine(t, QUOTA);
  const store = appStore(
    { root, defer },
    { root: checkout, executor: "process", harness: "fake-cli" },
  );
  const ops = {
    execute: async () => {},
    configDirectory: path.join(root, "config"),
  };
  enqueueSessionRequests(store, {
    starts: [
      {
        executor: "process",
        role: "worker",
        task: "sample-task",
        brief,
        worktree,
        permissionClass: "write",
        fallback: { from: "claude-code", harness: "fake-cli", at: "x" },
      },
    ],
  });
  await drainProcessRequests(store, {
    stateDirectory,
    ops,
    prepareWorktree: async () => ({ path: worktree }),
  });
  const [binding] = store.list<SessionBinding>("session_bindings");
  const slot = String(binding?.slot);
  const read = async () => {
    supervisor.pass();
    await drainProcessRequests(store, { stateDirectory, ops });
    return store.get<SessionBinding>("session_bindings", slot);
  };
  return { store, stateDirectory, slot, read };
}

test("a worker child that exits on its quota line closes as quota, not as a turn that ended", async (t) => {
  const w = await started(t, `Stop on the limit. EXIT:1\n${LIMIT}`);
  const binding = await until(async () => {
    const now = await w.read();
    return now?.status === "closed" || now?.status === "idle" ? now : null;
  });
  assert.equal(binding.status, "closed", "a definition with resume");
  // The start's fallback is on its binding (§D8).
  assert.equal(
    (binding.fallback as { harness?: string } | undefined)?.harness,
    "fake-cli",
  );
  assert.deepEqual(
    [
      (binding.quota as { harness?: string }).harness,
      (binding.quota as { resetAt?: string }).resetAt,
      (binding.quota as { running?: boolean }).running,
    ],
    ["fake-cli", "2025-12-01T08:00:00.000Z", undefined],
  );
  const policy = deliveryPolicy({ delivery: { retries: 0 } });
  const { messages } = await reconcileDeliveries(w.store, policy, {
    script: true,
  });
  assert.deepEqual(messages, [], "no continue for a quota exit");
  const delivery = w.store.get<Delivery>(
    "task_deliveries",
    "sample-task",
  ) as Delivery;
  assert.deepEqual(
    [delivery.state, delivery.attempts.map((a) => a.outcome)],
    ["quota", ["quota"]],
  );
  assert.equal(delivery.quota?.primary, "claude-code");
  assert.equal(delivery.quota?.onFallback, true);
});

test("a child that shows its limit while it runs stays running until Stop and fall back, whose exit is the limit", async (t) => {
  const w = await started(
    t,
    `Wait through the limit. WAIT:never-written\n${LIMIT}`,
  );
  const running = await until(async () => {
    const now = await w.read();
    return (now?.quota as { running?: boolean } | undefined)?.running
      ? now
      : null;
  });
  assert.equal(running.status, "working");
  const policy = deliveryPolicy({ delivery: { retries: 0 } });
  // Nothing is recorded while it runs (SW7.7).
  await reconcileDeliveries(w.store, policy, {});
  assert.equal(
    w.store.get<Delivery>("task_deliveries", "sample-task")?.attempts.length ??
      0,
    0,
  );
  const executor = processExecutor({ stateDirectory: w.stateDirectory });
  await stopAndFallBack(
    w.store,
    { taskId: "sample-task" },
    { person: true },
    (slot) => executor.stop?.(slot),
  );
  const ended = await until(async () => {
    const now = await w.read();
    return now?.status === "closed" ? now : null;
  });
  const quota = ended.quota as { running?: boolean; stopped?: string };
  assert.ok(quota.stopped);
  assert.equal(quota.running, undefined);
  await reconcileDeliveries(w.store, policy, {});
  assert.deepEqual(
    w.store
      .get<Delivery>("task_deliveries", "sample-task")
      ?.attempts.map((a) => a.outcome),
    ["quota"],
  );
});
