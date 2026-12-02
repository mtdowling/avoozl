// The kit's `early` case field (pf-6.6): a case's checkpoints go through
// Avoozl's early review, and the `early*` probes answer.
import assert from "node:assert/strict";
import test from "node:test";
import type { Case } from "../../../workflow-kit/load.ts";
import { avoozl } from "./workflow-kit-adapter.ts";

const earlyCase = (early: Record<string, unknown>) =>
  ({
    name: "inline",
    title: "inline",
    files: {},
    runner: { login: "acme-alice", defaultBranch: "main" },
    origin: { branches: ["main"] },
    early: {
      checkpoints: [{ commit: "c1", ready: "Part one.", criteria: [1] }],
      ...early,
    },
    expect: {},
  }) as unknown as Case;

test("a checkpoint opens one draft pull request and marks nothing ready", async () => {
  const got = await avoozl(earlyCase({}));
  assert.deepEqual(got.earlyPush, [{ commit: "c1", fastForward: true }]);
  assert.deepEqual(got.earlyOpen, [{ draft: true, base: "main" }]);
  assert.equal(got.earlyReady, false);
  assert.equal("earlyWaiting" in got, false);
});

test("a repository with early review off, or a runner without the lease, pushes nothing", async () => {
  for (const early of [{ setting: false }, { holder: false }]) {
    const got = await avoozl(earlyCase(early));
    assert.deepEqual(
      [got.earlyPush, got.earlyOpen, got.earlyRefuse],
      [[], [], []],
    );
  }
});

test("a done task reports what landing waits for", async () => {
  const got = await avoozl(
    earlyCase({
      pr: "ready",
      done: true,
      checks: { conclusion: "success", started: "after" },
    }),
  );
  assert.deepEqual(
    [got.earlyReady, got.earlyWaiting, got.earlyMerged],
    [true, "merge", false],
  );
});
