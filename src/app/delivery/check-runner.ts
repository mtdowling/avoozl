// A repository's checks may run for twenty minutes, longer than a timer tick.
// The tick starts one detached runner per ready repository and returns. Each
// runner opens the workspace database, drains only that repository's queue,
// records the results there, and exits. The next tick judges those results.
import fs from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { Store } from "../store/store.ts";
import { drainCheckRuns, runnableCheckRepositories } from "./check-runs.ts";
import { openRunnerLog } from "../tick/runner-log.ts";
import { bindContentRules, contentBinding } from "../content/content-rules.ts";

const RUNNER = fileURLToPath(import.meta.url);

// `workspaceRoot` is the tick's: the runner reads that `.avoozl.json`'s
// flow settings (check timeouts, protected paths) and content rules, as
// the tick does.
function launch(
  dbPath: string,
  repositoryId: string,
  env: NodeJS.ProcessEnv,
  workspaceRoot: string | null,
) {
  const output = openRunnerLog(
    path.join(path.dirname(dbPath), "check-runner.log"),
  );
  let child;
  try {
    const args = [RUNNER, dbPath, repositoryId];
    if (workspaceRoot) args.push(workspaceRoot);
    child = spawn(process.execPath, args, {
      detached: true,
      stdio: ["ignore", output, output],
      env,
      windowsHide: true,
    });
  } finally {
    fs.closeSync(output);
  }
  if (!child.pid)
    throw Error(`Avoozl could not start checks for ${repositoryId}.`);
  child.on("error", () => {});
  child.unref();
  return child.pid;
}

export function startCheckRunners(
  store: Store,
  {
    dbPath,
    env = process.env,
    start = launch,
  }: {
    dbPath?: string;
    env?: NodeJS.ProcessEnv;
    start?: typeof launch;
  } = {},
) {
  if (typeof dbPath !== "string" || !path.isAbsolute(dbPath))
    throw Error("The check runner needs an absolute workspace database path.");
  const workspaceRoot = contentBinding(store)?.workspaceRoot ?? null;
  return runnableCheckRepositories(store).map((repositoryId) => ({
    repositoryId,
    pid: start(dbPath, repositoryId, env, workspaceRoot),
  }));
}

export async function runCheckRunner(
  dbPath?: string,
  repositoryId?: string,
  workspaceRoot?: string,
) {
  if (
    typeof dbPath !== "string" ||
    !path.isAbsolute(dbPath) ||
    typeof repositoryId !== "string" ||
    !repositoryId
  )
    throw Error("The check runner needs a database and repository.");
  const store = new Store(dbPath);
  // shortcut: no plugin settings file, so a `rules` plugin's sets are not
  // bound here; pass it too when a plugin's rules must scan check output.
  if (workspaceRoot) bindContentRules(store, { workspaceRoot });
  try {
    await drainCheckRuns(store, { repositoryIds: [repositoryId] });
  } finally {
    store.close();
  }
}

if (
  process.argv[1] &&
  path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url))
)
  runCheckRunner(process.argv[2], process.argv[3], process.argv[4]).catch(
    (error) => {
      const failure = error as Error;
      console.error(failure.stack ?? failure.message ?? String(error));
      process.exitCode = 1;
    },
  );
