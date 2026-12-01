// `avoozl status` with a workspace named by --workspace or AVOOZL_WORKSPACE
// reports that workspace, registered on this machine or not, beside the
// machine view. Naming a workspace is never ignored.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { workspaceConfig } from "../../settings/config.ts";
import { Store } from "../../store/store.ts";
import { initializeWorkspace } from "../workspace.ts";
import { snapshot } from "../../test/fixtures.ts";
import { temporaryDirectory } from "../../test/temporary.ts";

const CLI = fileURLToPath(new URL("../../../../cli.ts", import.meta.url));

// A machine with an offline host (port 0) and no workspace in its environment.
function machine() {
  const root = temporaryDirectory("avoozl-workspace-status-"),
    home = path.join(root, "home"),
    config = path.join(root, "config"),
    env = { ...process.env };
  for (const key of Object.keys(env))
    if (/^(AVOOZL|KIROCREW)(_|$)/.test(key)) delete env[key];
  Object.assign(env, {
    HOME: home,
    XDG_CONFIG_HOME: config,
    XDG_STATE_HOME: path.join(root, "state"),
  });
  fs.mkdirSync(home, { recursive: true });
  const hostFile = path.join(config, "avoozl", "config.json");
  fs.mkdirSync(path.dirname(hostFile), { recursive: true });
  fs.writeFileSync(
    hostFile,
    JSON.stringify({ version: 1, port: 0, workspaces: {} }),
  );
  return { root, env };
}

function cli(env: NodeJS.ProcessEnv, ...args: string[]) {
  const run = spawnSync(process.execPath, [CLI, ...args], {
    env,
    encoding: "utf8",
  });
  assert.equal(run.status, 0, run.stderr);
  return JSON.parse(run.stdout);
}

// An initialized workspace holding the fixture's one planned task.
function workspace(root: string, name: string) {
  const directory = path.join(root, name);
  initializeWorkspace(directory, { name: "Status fixture", port: 0 });
  const store = new Store(workspaceConfig({ workspace: directory }).dbPath);
  try {
    store.write({ ...structuredClone(store.read()), tasks: snapshot().tasks });
  } finally {
    store.close();
  }
  return directory;
}

test("status reports a named workspace that this machine has not registered", () => {
  const { root, env } = machine(),
    directory = workspace(root, "unregistered"),
    status = cli(env, "status", "--workspace", directory);
  assert.equal(status.workspace.named, directory);
  assert.equal(status.workspace.from, "--workspace");
  assert.equal(status.workspace.root, directory);
  assert.equal(status.workspace.name, "Status fixture");
  assert.match(status.workspace.namespace, /^avz_/);
  assert.equal(
    status.workspace.configFile,
    path.join(directory, ".avoozl.json"),
  );
  assert.equal(status.workspace.registered, false);
  assert.equal(Object.hasOwn(status.workspace, "registration"), false);
  assert.equal(status.workspace.initialized, true);
  assert.equal(status.workspace.health, "ok");
  assert.deepEqual(status.workspace.counts, {
    tasks: 1,
    tasksByStatus: { planned: 1 },
    documents: 0,
    plans: 0,
  });
  // The machine view is still there, beside the workspace.
  assert.deepEqual(status.workspaces, []);
  assert.deepEqual(status.machine.passes, []);
  assert.deepEqual(status.workspace.heldPulls, []);
});

test("status lists a labeled pull request the run gate holds, with how long it waited", () => {
  const { root, env } = machine(),
    directory = workspace(root, "held"),
    since = new Date(Date.now() - 90 * 60_000).toISOString(),
    head = "a".repeat(40),
    store = new Store(workspaceConfig({ workspace: directory }).dbPath);
  try {
    const data = structuredClone(store.read()),
      pull = (number: number, extra: Record<string, unknown>) => ({
        ...data.tasks[0],
        id: `pr-${number}`,
        decision: "Held.",
        labeledPull: {
          repository: "o/app",
          number,
          author: "fork-owner",
          head: { repository: "fork-owner/app", ref: "fix", sha: head },
          event: { id: "1", createdAt: since },
          ...extra,
        },
      });
    // Nearby: one run anyway at its head waits for nobody.
    data.tasks.push(
      pull(41, { gate: { reason: "Why.", since, remindedAt: since } }),
      pull(42, { gate: { reason: "Why.", since }, runAnyway: head }),
    );
    store.write(data);
  } finally {
    store.close();
  }
  const status = cli(env, "status", "--workspace", directory);
  assert.equal(status.workspace.heldPulls.length, 1);
  const [held] = status.workspace.heldPulls;
  assert.deepEqual(
    { ...held, waitedMinutes: held.waitedMinutes >= 90 },
    {
      task: "pr-41",
      pull: "o/app#41",
      author: "fork-owner",
      head,
      reason: "Why.",
      since,
      waitedMinutes: true,
      overdue: true,
    },
  );
});

test("status says a named workspace is registered, by path, by ID and from the environment", () => {
  const { root, env } = machine(),
    directory = workspace(root, "registered");
  cli(env, "workspace", "add", "status-fixture", "--root", directory);
  const expected = {
    id: "status-fixture",
    default: true,
    enabled: true,
    state: "closed",
  };
  const cases: [string[], Record<string, string>, string, string][] = [
    [["--workspace", directory], {}, "--workspace", directory],
    [["--workspace", "status-fixture"], {}, "--workspace", "status-fixture"],
    [[], { AVOOZL_WORKSPACE: directory }, "AVOOZL_WORKSPACE", directory],
  ];
  for (const [args, extra, from, named] of cases) {
    const status = cli({ ...env, ...extra }, "status", ...args);
    assert.equal(status.workspace.named, named);
    assert.equal(status.workspace.from, from);
    assert.equal(
      fs.realpathSync(status.workspace.root),
      fs.realpathSync(directory),
    );
    assert.equal(status.workspace.workspaceId, "status-fixture");
    assert.equal(status.workspace.registered, true);
    assert.deepEqual(status.workspace.registration, expected);
    assert.equal(status.workspace.counts.tasks, 1);
    assert.equal(status.defaultWorkspace, "status-fixture");
  }
});

test("status with no workspace named keeps the machine view alone", () => {
  const { root, env } = machine();
  workspace(root, "unnamed");
  const status = cli(env, "status");
  assert.equal(Object.hasOwn(status, "workspace"), false);
  assert.deepEqual(Object.keys(status), [
    "host",
    "port",
    "defaultWorkspace",
    "configPath",
    "catalogPath",
    "workspaces",
    "machine",
  ]);
});

test("status says so when the named path holds no workspace, and creates nothing", () => {
  const { root, env } = machine(),
    missing = path.join(root, "missing"),
    status = cli(env, "status", "--workspace", missing);
  assert.equal(status.workspace.root, missing);
  assert.equal(status.workspace.initialized, false);
  assert.equal(status.workspace.registered, false);
  assert.equal(status.workspace.name, null);
  assert.equal(
    status.workspace.health,
    `No workspace at ${missing}. Create one with avoozl init ${missing}.`,
  );
  assert.equal(Object.hasOwn(status.workspace, "counts"), false);
  assert.equal(fs.existsSync(missing), false);

  // A configuration whose database is gone is a different state.
  const directory = workspace(root, "no-database"),
    { dbPath } = workspaceConfig({ workspace: directory });
  for (const suffix of ["", "-wal", "-shm"])
    fs.rmSync(dbPath + suffix, { force: true });
  const configured = cli(env, "status", "--workspace", directory);
  assert.equal(configured.workspace.name, "Status fixture");
  assert.equal(configured.workspace.initialized, false);
  assert.match(configured.workspace.health, /configured but has no database/);
  assert.equal(fs.existsSync(dbPath), false);
});
