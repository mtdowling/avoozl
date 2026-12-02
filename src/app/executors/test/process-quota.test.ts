// Task stall-3.3: a worker child's quota limit, as the drain records it
// (stalled-workers SW7.4, SW7.7, §D7, §D8). An exit on the limit closes the
// session as `quota`, not as a turn that ended; a child that shows it while
// it runs stays running until a person's Stop and fall back.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test, { type TestContext } from "node:test";
import {
  type Delivery,
  deliveryPolicy,
  reconcileDeliveries,
} from "../../delivery/delivery.ts";
import { stopAndFallBack } from "../../delivery/quota.ts";
import { processExecutor } from "../process.ts";
import { approveHarnessByName } from "../harness-definitions.ts";
import type { SessionBinding } from "../../sessions/session-bindings.ts";
import { startedWorker, until } from "./process-machine.ts";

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
// started with `brief` as a fallback for claude-code unless `primary`.
const started = (t: TestContext, brief: string, primary = false) =>
  startedWorker(t, {
    extra: QUOTA,
    brief,
    fields: primary
      ? {}
      : { fallback: { from: "claude-code", harness: "fake-cli", at: "x" } },
  });
// The binding once `ready` holds of it.
const once = (
  read: () => Promise<SessionBinding | null | undefined>,
  ready: (binding: SessionBinding) => boolean,
) =>
  until(async () => {
    const now = await read();
    return now && ready(now) ? now : null;
  }) as Promise<SessionBinding>;

test("a worker child that exits on its quota line closes as quota, not as a turn that ended", async (t) => {
  const w = await started(t, `Stop on the limit. EXIT:1\n${LIMIT}`);
  const binding = await once(
    w.read,
    (now) => now.status === "closed" || now.status === "idle",
  );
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
    true,
  );
  const running = await once(w.read, (now) =>
    Boolean((now.quota as { running?: boolean } | undefined)?.running),
  );
  assert.equal(running.status, "working");
  const policy = deliveryPolicy({ delivery: { retries: 0 } });
  // Nothing is recorded while it runs (SW7.7).
  await reconcileDeliveries(w.store, policy, {});
  assert.equal(
    w.store.get<Delivery>("task_deliveries", "sample-task")?.attempts.length ??
      0,
    0,
  );
  // fake-two, a copy of the fake CLI, is the approved fallback.
  const configDirectory = w.ops.configDirectory,
    file = (name: string) =>
      path.join(configDirectory, "harnesses", `${name}.json`);
  fs.writeFileSync(
    file("fake-two"),
    JSON.stringify({
      ...JSON.parse(fs.readFileSync(file("fake-cli"), "utf8")),
      name: "fake-two",
    }),
  );
  approveHarnessByName({ configDirectory, name: "fake-two" });
  const executor = processExecutor({ stateDirectory: w.stateDirectory });
  await stopAndFallBack(
    w.store,
    { taskId: "sample-task" },
    { person: true },
    {
      config: { roles: { worker: { fallback: "fake-two" } } },
      configDirectory,
      stop: (slot) => executor.stop?.(slot),
    },
  );
  const ended = await once(w.read, (now) => now.status === "closed");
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
