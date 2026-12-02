// Report by command line (R88.2, R88.3, design §4.26): a chat or a person runs
// `avoozl runner report TASK done|blocked` from the worktree Avoozl bound to
// that attempt. Avoozl needs neither MCP sharing nor the gateway's session
// identity. Explicit report tokens remain accepted for older briefs.
import crypto from "node:crypto";
import { execFile } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fail } from "../store/store.ts";
import {
  listSessionBindings,
  reconnectStart,
} from "../sessions/session-bindings.ts";
import { unconfirmedStarts } from "../sessions/session-requests.ts";
import { runClaim } from "./serial-runs.ts";
import { canaryReport } from "../tick/canary.ts";
import type { SessionBinding } from "../sessions/session-bindings.ts";
import type { Store } from "../store/store.ts";
import type { Operations } from "../api/operations.ts";

// A batch's binding names the tasks its leader reports for.
type Bound = SessionBinding & { batch?: { tasks?: string[] } };
type Worktree = { id: string; path?: string };

const slotKey = (slot: string) =>
  slot.startsWith("dashboard:") ? slot.slice("dashboard:".length) : slot;
const SECRET = "report.secret";

// The token is an HMAC of the task and attempt under a secret kept in the
// store, so a brief built twice carries the same token, and a new attempt
// gets a new one. The store keeps the secret, never a token. It reads only:
// null means no secret exists yet, and the brief keeps the MCP report.
// A role other than the worker gets its own token, so one role's token
// never reports for another.
export function issueReportToken(
  store: Store,
  {
    taskId,
    attempt = 1,
    role = "worker",
  }: { taskId: string; attempt?: number; role?: string },
) {
  const secret = store.getMeta<string>(SECRET);
  if (!secret) return null;
  return crypto
    .createHmac("sha256", secret)
    .update(
      role === "worker"
        ? `${taskId}\n${attempt}`
        : `${taskId}\n${role}\n${attempt}`,
    )
    .digest("hex")
    .slice(0, 48);
}

// A review's token, written to a file whose name only its brief carries.
// The directory is write and search only (0300), so a worker on this machine
// can open a file it knows the name of but cannot list the others. The name
// is an HMAC too, so a brief built twice names the same file.
// shortcut: Windows ignores the modes; a same-user agent could still chmod
// the directory or read the store's secret. Upgrade if reviews need a real
// boundary against their own workers.
export function reviewTokenFile(
  store: Store,
  workspaceRoot: string,
  { taskId, attempt, role }: { taskId: string; attempt: number; role: string },
) {
  const token = issueReportToken(store, { taskId, attempt, role }),
    secret = store.getMeta<string>(SECRET);
  if (!token || !secret) return null;
  const directory = path.join(
      workspaceRoot,
      ".avoozl",
      "local",
      "review-tokens",
    ),
    name = crypto
      .createHmac("sha256", secret)
      .update(`file\n${taskId}\n${role}\n${attempt}`)
      .digest("hex")
      .slice(0, 32),
    file = path.join(directory, name);
  fs.mkdirSync(directory, { recursive: true, mode: 0o300 });
  fs.chmodSync(directory, 0o300);
  fs.writeFileSync(file, token, { mode: 0o600 });
  return file;
}

const real = (p: string) => {
  try {
    return fs.realpathSync(p);
  } catch {
    return null;
  }
};

// True when `cwd` is the worktree or inside it, after symlinks resolve.
function inside(worktree: string, cwd: string) {
  const root = real(worktree),
    here = real(cwd);
  if (!root || !here) return false;
  const rel = path.relative(root, here);
  return rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel));
}

// The newest binding for this role that may report for this task. A batch's
// session is bound to its leader and reports for each member (WP4.1).
function latestBinding(
  store: Store,
  taskId: string,
  role: string,
): Bound | undefined {
  return (listSessionBindings(store) as Bound[])
    .filter(
      (binding) =>
        binding.role === role &&
        (binding.taskId === taskId || binding.batch?.tasks?.includes(taskId)),
    )
    .sort((x, y) => (y.attempt || 0) - (x.attempt || 0))[0];
}

// A review whose start lost its acknowledgement proves its session opened
// by reporting with the token only that start's brief carries: Avoozl binds
// that session then, once, and the report counts (stalled-workers SW2.5).
// A worker's token proves nothing about its worktree, so only a review
// reconnects here.
function lostSession(
  store: Store,
  taskId: string,
  role: string,
  token: string,
) {
  if (role === "worker") return null;
  const got = Buffer.from(token);
  for (const row of unconfirmedStarts(store)) {
    if (row.request.task !== taskId || row.request.role !== role) continue;
    const want = Buffer.from(
      issueReportToken(store, {
        taskId,
        attempt: row.request.attempt ?? 1,
        role,
      }) ?? "",
    );
    if (want.length === got.length && crypto.timingSafeEqual(want, got))
      return reconnectStart(
        store,
        row.id,
        "its session reported with its brief's token",
      );
  }
  return null;
}

// The session binding a command-line report speaks for. Every refusal is a 403
// with one fixed message per cause, and none echoes the token.
export function matchCliReport(
  store: Store,
  {
    taskId,
    token,
    cwd,
    role = "worker",
  }: { taskId?: unknown; token?: unknown; cwd: string; role?: string },
) {
  if (typeof taskId !== "string" || !taskId) return fail("Name the task.");
  if (typeof token !== "string" || !/^[0-9a-f]{48}$/.test(token))
    fail("The report token is missing or malformed.", 403);
  const binding =
    lostSession(store, taskId, role, token) ??
    latestBinding(store, taskId, role);
  if (!binding || !store.getMeta(SECRET))
    return fail("The report token does not match this task.", 403);
  const want = Buffer.from(
      issueReportToken(store, {
        taskId: binding.taskId,
        attempt: binding.attempt,
        role,
      }) ?? "",
    ),
    got = Buffer.from(token);
  if (want.length !== got.length || !crypto.timingSafeEqual(want, got))
    fail("The report token does not match this task.", 403);
  // A read role owns no worktree; its token is its own role's, so it is
  // matched by the token alone.
  if (role !== "worker") return binding;
  const worktree = store.get<Worktree>("task_worktrees", binding.taskId)?.path;
  if (!worktree || !inside(worktree, cwd))
    fail("Run the report from this task's worktree.", 403);
  return binding;
}

// A tokenless command-line report belongs to either a manual take or a Kiro
// Crew session Avoozl opened. Its exact worktree is the local capability:
// another task, review role or attempt gets another binding and path.
function matchWorktreeReport(
  store: Store,
  {
    taskId,
    cwd,
    role = "worker",
  }: { taskId?: unknown; cwd: string; role?: string },
) {
  if (typeof taskId !== "string" || !taskId) return fail("Name the task.");
  // A review worktree's path can be guessed, so a path alone never counts
  // as a verdict: a review reports with the token file its brief names.
  if (role !== "worker")
    fail("A review reports with the --token-file in its brief.", 403);
  const binding = latestBinding(store, taskId, role);
  if (!binding)
    return fail(`No one has taken ${taskId}. Run avoozl take.`, 409);
  if (binding.conductor !== "cli" && binding.executor !== "kirocrew")
    fail("This session cannot report from the command line.", 403);
  // Older Kiro Crew bindings named the checkout that dispatched the task,
  // not the task worktree. The task_worktrees row is authoritative for a
  // worker and lets an in-flight task use this fix after Avoozl is updated.
  const worktree =
    role === "worker"
      ? store.get<Worktree>("task_worktrees", binding.taskId)?.path ||
        binding.worktree
      : binding.worktree;
  if (!worktree || !inside(worktree, cwd))
    fail("Run the report from this task's worktree.", 403);
  return binding;
}

// A worker report refused for who sent it (403) is noted on the task's
// newest worker binding, so the tick ends that attempt as blocked instead of
// waiting on a report that cannot come (COE N1). A refusal of what the report
// says (400, 409) is the worker's to fix and is not noted.
async function noting<T>(
  store: Store,
  taskId: unknown,
  role: string,
  step: () => T | Promise<T>,
) {
  try {
    return await step();
  } catch (error) {
    const binding =
      role === "worker" &&
      typeof taskId === "string" &&
      (error as { status?: number })?.status === 403
        ? latestBinding(store, taskId, role)
        : null;
    if (binding && !["done", "blocked"].includes(binding.report?.kind ?? ""))
      store.put("session_bindings", {
        ...binding,
        reportRefused: {
          at: new Date().toISOString(),
          reason: String((error as Error).message).slice(0, 300),
        },
      });
    throw error;
  }
}

// The caller identity reportSession reads, built from the matched binding.
export const cliReportCaller = (binding: { slot: string }) => ({
  sessionKey: `dashboard:${slotKey(binding.slot)}`,
});

// `avoozl runner report TASK done|blocked [--token T]`, or `wait --until
// TIME --text REASON`, run from the bound worktree. A review runs it from its
// detached worktree with `--role review:<id>`, and a done one names its verdict
// file with `--review FILE`. `ops` is an Operations on this workspace's store.
// The commit of a done report is read from the worktree's HEAD, never taken
// from the caller.
export async function reportByToken(
  store: Store,
  ops: Operations,
  {
    taskId,
    state,
    token,
    cwd,
    text,
    until,
    role = "worker",
    review = null,
    feedback,
    checkpoint,
  }: {
    taskId?: unknown;
    state?: unknown;
    token?: unknown;
    cwd: string;
    text?: string;
    until?: unknown;
    role?: string;
    review?: {
      verdict?: unknown;
      findings?: unknown;
      closures?: unknown;
      text?: unknown;
    } | null;
    // A worker's answers to the feedback it was sent (`--feedback FILE`).
    feedback?: unknown;
    // A checkpoint's commit, ready, underway and criteria (`--commit`,
    // `--checkpoint FILE`).
    checkpoint?: Record<string, unknown>;
  },
) {
  if (
    typeof state !== "string" ||
    !["done", "blocked", "wait", "checkpoint"].includes(state)
  )
    fail("State is done, blocked, wait or checkpoint.");
  if (state === "checkpoint" && role !== "worker")
    fail("Only a worker reports a checkpoint.");
  // A report canary (tick/canary.ts) reports done from its folder.
  if (role === "canary" && state === "done")
    return canaryReport(store, taskId, cwd, inside);
  if (role !== "worker" && !/^review:[A-Za-z0-9._-]+$/.test(role))
    fail("--role is worker, canary or review:<id>.");
  if (review && (role === "worker" || state !== "done"))
    fail("--review goes with --role review:<id> and done.");
  // A member of a serial run reports through the session of the run's first
  // member (rule 23.9), which holds the token and the worktree.
  const run =
      role === "worker" && typeof taskId === "string"
        ? runClaim(store, taskId)
        : null,
    leadId = run?.task ?? taskId,
    binding = await noting(store, leadId, role, () =>
      token === undefined
        ? matchWorktreeReport(store, { taskId: leadId, cwd, role })
        : matchCliReport(store, { taskId: leadId, token, cwd, role }),
    ),
    input =
      state === "done"
        ? {
            taskId: leadId,
            ...(run ? { member: taskId } : {}),
            kind: "done",
            // A review's verdict, findings and closures (reviewBrief); the
            // commit is still read from the cwd's HEAD.
            ...(review
              ? {
                  verdict: review.verdict,
                  findings: review.findings,
                  closures: review.closures,
                  ...(review.text === undefined ? {} : { text: review.text }),
                }
              : {}),
            commit: await new Promise<string>((resolve, reject) =>
              execFile("git", ["rev-parse", "HEAD"], { cwd }, (error, out) =>
                error ? reject(error) : resolve(out.trim()),
              ),
            ),
          }
        : state === "checkpoint"
          ? {
              taskId: leadId,
              kind: "checkpoint",
              ...checkpoint,
              // Without --commit, the commit is the worktree's HEAD.
              commit:
                checkpoint?.commit ??
                (await new Promise<string>((resolve, reject) =>
                  execFile(
                    "git",
                    ["rev-parse", "HEAD"],
                    { cwd },
                    (error, out) =>
                      error ? reject(error) : resolve(out.trim()),
                  ),
                )),
            }
          : state === "wait"
            ? // session.report checks the wake time and the reason (SW6.1).
              { taskId, kind: "wait", until, text }
            : {
                taskId: leadId,
                ...(run ? { member: taskId } : {}),
                kind: "blocked",
                text: text || "The worker reported blocked.",
              };
  // session.report checks each answer against what was delivered (§D8).
  if (feedback !== undefined) Object.assign(input, { feedback });
  return noting(store, leadId, role, () =>
    ops.execute("session.report", input, undefined, {
      caller: cliReportCaller(binding),
    }),
  );
}
