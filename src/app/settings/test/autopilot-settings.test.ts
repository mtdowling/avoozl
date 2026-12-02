// Settings › Autopilot: picking Autopilot writes the delivery block and this
// machine's loop, Off removes the loop, landing.pr saves while off, and
// Needs you says when ready tasks wait on a missing loop.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test, { type TestContext } from "node:test";
import { Operations, type OperationContext } from "../../api/operations.ts";
import {
  DELIVERY_DEFAULTS,
  deliveryPolicy,
  readyCandidates,
} from "../../delivery/delivery.ts";
import { Store } from "../../store/store.ts";
import { loadLayeredConfig } from "../layered-config.ts";
import { readDeliveryPolicy } from "../../tick/tick.ts";
import { fixture } from "../../test/fixtures.ts";
import { temporaryDirectory } from "../../test/temporary.ts";
import { withStatus } from "../../test/refusal.ts";
import type { ConflictsView } from "../../test/view-shapes.ts";

// What delivery.settings.get and .update answer.
interface Settings {
  on: boolean;
  delivery: {
    timeboxMinutes?: number;
    continueMinutes?: number;
    continueMaxMinutes?: number;
    continueAttempts?: number;
    stallMinutes?: number;
    waitMaxHours?: number;
    quotaRetryMinutes?: number;
    runGateRemindMinutes?: number;
    runTasks?: number;
    paceLeadMinutes?: number;
    retroEveryTasks?: number;
  };
  loop: { run: string[]; every?: string } | null;
  hash: string;
  landingPr?: string;
  landingEarlyReview?: boolean | null;
}

function setup(
  t: TestContext,
  value: Record<string, unknown> = {},
  machine: Record<string, unknown> | null = null,
) {
  const root = temporaryDirectory("avoozl-autopilot-"),
    configDirectory = path.join(root, "machine"),
    machineFile = path.join(configDirectory, "config.json"),
    store = new Store(path.join(root, "workspace.sqlite"));
  t.after(() => store.close());
  fs.writeFileSync(
    path.join(root, ".avoozl.json"),
    JSON.stringify({ version: 1, ...value }),
  );
  if (machine) {
    fs.mkdirSync(configDirectory, { recursive: true });
    fs.writeFileSync(machineFile, JSON.stringify(machine));
  }
  const ops = new Operations(store, { workspaceRoot: root, configDirectory });
  const workspace = () =>
    JSON.parse(fs.readFileSync(path.join(root, ".avoozl.json"), "utf8"));
  const machineValue = () => JSON.parse(fs.readFileSync(machineFile, "utf8"));
  const get = () => ops.execute<Settings>("delivery.settings.get", {});
  const update = (input: Record<string, unknown>, context?: OperationContext) =>
    ops.execute<Settings>(
      "delivery.settings.update",
      input,
      undefined,
      context,
    );
  return { ops, root, workspace, machineValue, get, update };
}

test("picking Autopilot writes delivery and this machine's loop; Off removes only the loop", async (t) => {
  const { workspace, machineValue, get, update } = setup(
    t,
    {},
    { version: 1, lanes: { local: 2 } },
  );
  const before = await get();
  assert.equal(before.on, false);
  assert.equal(before.loop, null);
  const on = await update({
    delivery: {},
    turnOn: true,
    expectedHash: before.hash,
    loop: { run: ["specs"], every: "1m" },
  });
  assert.equal(on.on, true);
  assert.deepEqual(on.loop, { run: ["specs"], every: "1m" });
  assert.deepEqual(workspace().delivery, {});
  assert.deepEqual(machineValue().lanes, { local: 2 });
  const off = await update({ expectedHash: on.hash, loop: null });
  assert.equal(off.loop, null);
  assert.equal(off.on, true, "the workspace block stays for other machines");
  assert.equal(machineValue().loop, undefined);
  assert.deepEqual(machineValue().lanes, { local: 2 });
});

test("Autopilot saves the time box and the recovery settings", async (t) => {
  const { workspace, get, update } = setup(t, {
    delivery: { reviewRounds: 2 },
  });
  const limits = {
    timeboxMinutes: 180,
    continueMinutes: 3,
    continueMaxMinutes: 20,
    continueAttempts: 2,
    stallMinutes: 45,
    waitMaxHours: 24,
    quotaRetryMinutes: 90,
    runGateRemindMinutes: 120,
    runTasks: 4,
    paceLeadMinutes: 90,
    retroEveryTasks: 0,
  };
  const saved = await update({
    expectedHash: (await get()).hash,
    delivery: limits,
  });
  assert.deepEqual(saved.delivery, limits);
  assert.deepEqual(workspace().delivery, { reviewRounds: 2, ...limits });
  // Nearby input: a longest delay below the first is refused by name, and
  // nothing is written.
  await assert.rejects(
    update({
      expectedHash: saved.hash,
      delivery: { ...limits, continueMinutes: 25 },
    }),
    /delivery\.continueMaxMinutes \(20\) must be at least delivery\.continueMinutes \(25\)/,
  );
  assert.deepEqual(workspace().delivery, { reviewRounds: 2, ...limits });
});

test("the recovery settings have SW8.1's defaults and bounds", () => {
  const policy = deliveryPolicy({ delivery: {} });
  const bounds = {
    continueMinutes: [2, 1, 1440],
    continueMaxMinutes: [30, 1, 1440],
    continueAttempts: [3, 0, 10],
    stallMinutes: [30, 5, 1440],
    waitMaxHours: [72, 1, 720],
    quotaRetryMinutes: [60, 5, 1440],
    runGateRemindMinutes: [60, 5, 1440],
    runTasks: [8, 1, 20],
    paceLeadMinutes: [120, 10, 10080],
    retroEveryTasks: [10, 0, 1000],
  } as const;
  for (const [key, [fallback, min, max]] of Object.entries(bounds)) {
    assert.equal(DELIVERY_DEFAULTS[key as keyof typeof bounds], fallback);
    assert.equal(policy[key], fallback);
    // The longest delay is held to the first, so each edge is tried with
    // the other at a value that passes.
    const pair =
      key === "continueMinutes"
        ? { continueMaxMinutes: 1440 }
        : key === "continueMaxMinutes"
          ? { continueMinutes: 1 }
          : {};
    for (const edge of [min, max])
      assert.equal(
        deliveryPolicy({ delivery: { ...pair, [key]: edge } })[key],
        edge,
      );
    for (const out of [min - 1, max + 1, 1.5])
      assert.throws(
        () => deliveryPolicy({ delivery: { ...pair, [key]: out } }),
        new RegExp(`delivery\\.${key} must be a whole number ${min}–${max}`),
      );
  }
});

test("a file with checkInMinutes or missedCheckIns is refused with its replacement", () => {
  for (const key of ["checkInMinutes", "missedCheckIns"]) {
    const root = temporaryDirectory("avoozl-removed-"),
      file = path.join(root, ".avoozl.json");
    fs.writeFileSync(
      file,
      JSON.stringify({ version: 1, delivery: { [key]: 15 } }),
    );
    const named = new RegExp(
      `delivery\\.${key} in .*\\.avoozl\\.json was removed\\. Use continueMinutes and continueAttempts\\.`,
    );
    assert.throws(
      () =>
        loadLayeredConfig({
          workspaceRoot: root,
          env: { XDG_CONFIG_HOME: path.join(root, "xdg") },
        }),
      named,
    );
    const read = readDeliveryPolicy(root);
    assert.equal(read.status, "invalid");
    assert.match(String(read.error), named);
  }
});

test("a bad loop writes nothing, and an agent tool may change it", async (t) => {
  const { workspace, get, update } = setup(t);
  const { hash } = await get();
  await assert.rejects(
    update({
      delivery: {},
      turnOn: true,
      expectedHash: hash,
      loop: { run: [] },
    }),
    /loop\.run must list/,
  );
  assert.equal(workspace().delivery, undefined);
  const saved = await update(
    { expectedHash: hash, loop: { run: ["specs"] } },
    { caller: { sessionKey: "dashboard:agent" }, mcp: true },
  );
  assert.deepEqual(saved.loop, { run: ["specs"] });
});

test("landing.pr saves while Autopilot is off, and starts nothing", async (t) => {
  const { workspace, get, update } = setup(t);
  const saved = await update({
    landingPr: "auto",
    expectedHash: (await get()).hash,
  });
  assert.equal(saved.landingPr, "auto");
  assert.equal(saved.loop, null);
  assert.equal(workspace().delivery, undefined);
});

test("landing.earlyReview is saved by a person and refused to an agent, MCP and the tick", async (t) => {
  const { workspace, get, update } = setup(t);
  const saved = await update(
    { landingEarlyReview: true, expectedHash: (await get()).hash },
    { person: true },
  );
  assert.equal(saved.landingEarlyReview, true);
  assert.deepEqual(workspace().landing, { earlyReview: true });
  for (const context of [
    { caller: { sessionKey: "dashboard:agent" } },
    { mcp: true },
    {},
  ])
    await assert.rejects(
      update(
        { landingEarlyReview: false, expectedHash: (await get()).hash },
        context,
      ),
      /Only a person sets landing\.earlyReview/,
    );
  assert.deepEqual(workspace().landing, { earlyReview: true });
  const cleared = await update(
    { landingEarlyReview: null, expectedHash: (await get()).hash },
    { person: true },
  );
  assert.equal(cleared.landingEarlyReview, null);
});

test("Needs you says Autopilot is off while ready tasks wait on a missing loop", async (t) => {
  const { root, store } = fixture(t),
    configDirectory = path.join(root, "machine");
  fs.writeFileSync(path.join(root, ".avoozl.json"), '{"version": 1}');
  assert.ok(readyCandidates(store).length, "the fixture has ready tasks");
  const ops = new Operations(store, { workspaceRoot: root, configDirectory });
  const off = async () =>
    (await ops.execute<ConflictsView>("conflicts.view", {})).items.filter(
      (item) => item.reason === "autopilot-off",
    );
  assert.deepEqual(await off(), [
    {
      kind: "needs-human",
      reason: "autopilot-off",
      id: "autopilot-off",
      taskId: null,
      title: "Autopilot is off on this machine, so ready tasks wait.",
      detail: "Turn it on in Settings › Autopilot, or run avoozl next --claim.",
    },
  ]);
  fs.mkdirSync(configDirectory, { recursive: true });
  fs.writeFileSync(
    path.join(configDirectory, "config.json"),
    JSON.stringify({ version: 1, loop: { run: ["specs"] } }),
  );
  assert.deepEqual(await off(), []);
});

test("autopilot on adds only delivery and keeps the file as Biome formats it", async (t) => {
  const { ops, root } = setup(t),
    filename = path.join(root, ".avoozl.json"),
    before = [
      "{",
      '  "$schema": "./src/avoozl-config.schema.json",',
      '  "version": 1,',
      '  "repositories": {',
      '    "code": {',
      '      "root": ".",',
      '      "checks": {',
      '        "test": ["npm", "run", "test:changed"]',
      "      }",
      "    }",
      "  }",
      "}",
      "",
    ].join("\n");
  fs.writeFileSync(filename, before);
  await ops.execute("autopilot.set", { on: true });
  assert.equal(
    fs.readFileSync(filename, "utf8"),
    before.replace("    }\n  }\n}\n", '    }\n  },\n  "delivery": {}\n}\n'),
  );
});
