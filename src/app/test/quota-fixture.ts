// Shared by the quota tests (stalled-workers §D7, §D8): a workspace folder
// with a config folder, and a worker session a quota limit closed.
import fs from "node:fs";
import path from "node:path";
import type { TestContext } from "node:test";
import { Store } from "../store/store.ts";
import { temporaryDirectory } from "./temporary.ts";

export const MINUTE = 60_000;

// A temporary workspace, its store, and its config folder with `harnesses/`.
export function quotaRoot(t: TestContext, prefix: string) {
  const root = temporaryDirectory(prefix),
    configDirectory = path.join(root, "config"),
    store = new Store(path.join(root, "workspace.sqlite"));
  t.after(() => store.close());
  fs.mkdirSync(path.join(configDirectory, "harnesses"), { recursive: true });
  return { root, configDirectory, store, now: Date.now() };
}

// Attempt `attempt`'s session of task `a`, closed by a quota limit at `at`
// (as the drain records it), on the fallback when `fallback` names it.
export function hit(
  store: Store,
  attempt: number,
  at: number,
  {
    resetAt,
    report,
    fallback,
  }: { resetAt?: string; report?: number; fallback?: string } = {},
) {
  const iso = new Date(at).toISOString(),
    slot = `process-s${attempt}`;
  store.put("session_bindings", {
    id: slot,
    slot,
    taskId: "a",
    role: "worker",
    attempt,
    source: "tick",
    executor: "process",
    title: `avoozl:a attempt ${attempt}`,
    boundAt: new Date(at - 60 * MINUTE).toISOString(),
    statusAt: iso,
    status: "closed",
    ...(report
      ? {
          report: {
            kind: "progress",
            text: "Parser half done",
            at: new Date(report).toISOString(),
          },
        }
      : {}),
    quota: {
      at: iso,
      harness: fallback ?? "fake-cli",
      ...(resetAt ? { resetAt } : {}),
    },
    ...(fallback
      ? { fallback: { from: "fake-cli", harness: fallback, at: iso } }
      : {}),
  });
  return slot;
}
