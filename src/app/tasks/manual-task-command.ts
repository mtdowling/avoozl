// A workspace may materialize an approval before a manual task is marked
// Done. The command runs without a shell while the workspace tick lock is
// held, so a failure leaves the task and its dependents waiting.
import { commandEvidence } from "../git/git.ts";
import { fail } from "../store/store.ts";

type RecordValue = Record<string, unknown>;

export interface BeforeDoneCommand {
  run: string[];
  timeoutSeconds: number;
}

export interface ManualTasksSettings {
  beforeDone?: BeforeDoneCommand;
}

export const MANUAL_TASKS_KEYS = Object.freeze(["beforeDone"]);
export const BEFORE_DONE_KEYS = Object.freeze(["run", "timeoutSeconds"]);

const DEFAULT_TIMEOUT_SECONDS = 120;
const MAX_TIMEOUT_SECONDS = 600;

const record = (value: unknown): value is RecordValue =>
  Boolean(value) && typeof value === "object" && !Array.isArray(value);

// Check the `manualTasks` setting when layered configuration loads.
export function validateManualTasks(value: unknown): ManualTasksSettings {
  if (value === undefined) return {};
  if (!record(value)) fail("manualTasks must be an object.");
  for (const key of Object.keys(value))
    if (!MANUAL_TASKS_KEYS.includes(key))
      fail(`manualTasks.${key} is not a setting; use beforeDone.`);
  if (value.beforeDone === undefined) return {};
  if (!record(value.beforeDone))
    fail("manualTasks.beforeDone must be an object.");
  for (const key of Object.keys(value.beforeDone))
    if (!BEFORE_DONE_KEYS.includes(key))
      fail(
        `manualTasks.beforeDone.${key} is not a setting; use run and timeoutSeconds.`,
      );
  const run = value.beforeDone.run;
  if (
    !Array.isArray(run) ||
    !run.length ||
    !run.every((part) => typeof part === "string" && part)
  )
    fail("manualTasks.beforeDone.run must be a nonempty list of strings.");
  const timeoutSeconds =
    value.beforeDone.timeoutSeconds ?? DEFAULT_TIMEOUT_SECONDS;
  if (
    typeof timeoutSeconds !== "number" ||
    !Number.isInteger(timeoutSeconds) ||
    timeoutSeconds < 1 ||
    timeoutSeconds > MAX_TIMEOUT_SECONDS
  )
    fail(
      `manualTasks.beforeDone.timeoutSeconds must be 1 to ${MAX_TIMEOUT_SECONDS}.`,
    );
  return {
    beforeDone: {
      run: [...run],
      timeoutSeconds,
    },
  };
}

function failureDetail(stderr: string, stdout: string) {
  const text = (stderr.trim() || stdout.trim()).split(/\r?\n/).at(-1)?.trim();
  return text ? `: ${text.slice(0, 500)}` : "";
}

// Run the command from the workspace root with the manual task ID appended.
// A command must be safe to retry: it can finish before Avoozl records Done.
export async function runBeforeManualDone(
  value: unknown,
  {
    workspaceRoot,
    taskId,
  }: {
    workspaceRoot: string;
    taskId: string;
  },
) {
  const command = validateManualTasks(value).beforeDone;
  if (!command) return null;
  const evidence = await commandEvidence(
    workspaceRoot,
    [...command.run, taskId],
    {
      timeoutMs: command.timeoutSeconds * 1000,
      taskEnv: {
        AVOOZL_TASK: taskId,
        AVOOZL_WORKSPACE: workspaceRoot,
      },
    },
  );
  if (evidence.exitCode !== 0)
    fail(
      `manualTasks.beforeDone failed for ${taskId} (${
        evidence.exitCode === null
          ? evidence.signal
            ? `signal ${evidence.signal}`
            : "could not start or timed out"
          : `exit ${evidence.exitCode}`
      })${failureDetail(evidence.stderr, evidence.stdout)}`,
      409,
    );
  return evidence;
}
