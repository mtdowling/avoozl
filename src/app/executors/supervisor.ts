// The supervisor pass (R95.1-R95.4, design §4.28): each `avoozl tick` runs it
// over every `process` child of the machine. Its state is one SQLite file in
// the machine state folder. A caller (the `process` executor) writes a session
// request there; a pass starts the approved harness in the request's
// worktree, through supervisor-child.mjs, and records the child's pid, start
// time, log and exit code. The children are detached, so they outlive the
// tick that started them; a later pass finds each one again by pid and start
// time, reads its exit file once it has ended, and records one it cannot find
// as `gone` (R88.4 decides what follows). No process stays up between ticks.
// Nothing here listens on a socket.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { randomBytes, randomUUID } from "node:crypto";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import type { ChildProcess } from "node:child_process";
import { fail } from "../store/store.ts";
import { withoutPushCredentials } from "../git/git.ts";
import { machineAvoozlPaths } from "../settings/host-config.ts";
import {
  fillHarnessArgv,
  harnessPermission,
  harnessReads,
  harnessSecretReads,
  loadHarnessDefinition,
  readRoleProblem,
  seedHarnessHome,
} from "./harness-definitions.ts";
import {
  catalogWorkspaceRoots,
  confineChild,
  sandboxNetwork,
  sandboxSecretPaths,
} from "./sandbox.ts";
import { harnessAllow, sandboxAllowCommands } from "./harness-allow.ts";
import { tryLock } from "./pass-lock.ts";
import { readMachineEnv, withKeptValues } from "./machine-env.ts";
import { findProgram } from "./harness-ready.ts";
import { ensurePassTable, recordPasses } from "./tick-passes.ts";
import { harnessNetwork } from "./harness-network.ts";

const CHILD_WRAPPER = fileURLToPath(
  new URL(
    `./supervisor-child${path.extname(import.meta.url)}`,
    import.meta.url,
  ),
);
const BROKER_MAIN = fileURLToPath(
  new URL(
    `./context-broker-main${path.extname(import.meta.url)}`,
    import.meta.url,
  ),
);
const SESSION = /^process-[0-9a-f-]{36}$/;
// Placeholders the supervisor fills itself; a request cannot set them.
const OWN_VALUES = [
  "worktree",
  "brief_file",
  "message_file",
  "model",
  "session",
  "session_uuid",
  "permission",
  "repository_allow_commands",
  "context_mcp",
  "lane_header",
];
const CONTEXT_RELAY = fileURLToPath(
  new URL(`./context-relay${path.extname(import.meta.url)}`, import.meta.url),
);
const stamp = () => new Date().toISOString();

// One `children` row (openSupervisorDatabase).
export type ChildRow = {
  session_id: string;
  role: string;
  task: string;
  worktree: string;
  harness: string;
  permission_class: string;
  model: string | null;
  brief: string;
  placeholder_values: string;
  state: string;
  harness_hash: string | null;
  pid: number | null;
  process_started: string | null;
  log_file: string | null;
  // The log's size when the last run started: that run's output begins here.
  log_start: number | null;
  exit_file: string | null;
  exit_code: number | null;
  error: string | null;
  requested_at: string;
  updated_at: string;
  settings: string;
  runs: number;
  result: string | null;
};
// One `messages` row.
interface MessageRow {
  id: number;
  session_id: string;
  text: string;
  state: string;
  queued_at: string;
}
// A lane session's settings (laneSettings).
interface Lane {
  home: string;
  header: string;
  resume?: string;
  keepSince?: string;
}
// A session's epic context (contextSettings).
interface ContextSettings {
  readable: string[];
  cleanup: string[];
  mcp: Record<
    string,
    { command: string[]; env?: string[]; [key: string]: unknown }
  >;
}
// A child's `settings` column.
interface ChildSettings {
  allowCommands?: readonly (readonly string[])[];
  network?: unknown;
  readable?: string[];
  context?: ContextSettings | null;
  lane?: Lane;
}
// A child's `placeholder_values` column.
type Values = Record<string, unknown> & {
  tmp?: string;
  repository_cache_dirs?: string[];
};
type StartTime = (pid: number) => string | null;
export const messageOf = (error: unknown) =>
  error instanceof Error ? error.message : String(error);
// A value's own fields, or none when it is not an object.
export const fieldsOf = (value: unknown): Record<string, unknown> =>
  value && typeof value === "object" && !Array.isArray(value)
    ? Object.fromEntries(Object.entries(value))
    : {};

// The package.json paths Node reads to find a module's type: each folder
// above `file` up to the first that has one.
function packageLookups(file: string) {
  const out: string[] = [];
  for (let dir = path.dirname(file); ; dir = path.dirname(dir)) {
    const candidate = path.join(dir, "package.json");
    out.push(candidate);
    if (fs.existsSync(candidate) || path.dirname(dir) === dir) return out;
  }
}

export function supervisorPaths(stateDirectory: unknown) {
  if (typeof stateDirectory !== "string" || !stateDirectory)
    fail("The machine state directory is required for the supervisor.");
  const root = path.join(path.resolve(stateDirectory), "supervisor");
  return {
    root,
    database: path.join(root, "supervisor.sqlite"),
    // Held for one pass, so two ticks never start the same child.
    lock: path.join(root, "pass.lock"),
    serveLog: path.join(root, "serve.log"),
    children: path.join(root, "children"),
  };
}

export function openSupervisorDatabase(stateDirectory: unknown) {
  const paths = supervisorPaths(stateDirectory);
  fs.mkdirSync(paths.root, { recursive: true, mode: 0o700 });
  const db = new DatabaseSync(paths.database);
  db.exec(`
    PRAGMA busy_timeout = 5000;
    PRAGMA journal_mode = WAL;
    CREATE TABLE IF NOT EXISTS children (
      session_id TEXT PRIMARY KEY,
      role TEXT NOT NULL,
      task TEXT NOT NULL,
      worktree TEXT NOT NULL,
      harness TEXT NOT NULL,
      permission_class TEXT NOT NULL,
      model TEXT,
      brief TEXT NOT NULL,
      placeholder_values TEXT NOT NULL,
      state TEXT NOT NULL,
      harness_hash TEXT,
      pid INTEGER,
      process_started TEXT,
      log_file TEXT,
      exit_file TEXT,
      exit_code INTEGER,
      error TEXT,
      requested_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS messages (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      session_id TEXT NOT NULL,
      text TEXT NOT NULL,
      state TEXT NOT NULL,
      queued_at TEXT NOT NULL
    );
  `);
  // Columns added after the first release of this file.
  const columns = new Set(
    db
      .prepare("PRAGMA table_info(children)")
      .all()
      .map((c) => String(c.name)),
  );
  if (!columns.has("settings"))
    db.exec(
      "ALTER TABLE children ADD COLUMN settings TEXT NOT NULL DEFAULT '{}'",
    );
  if (!columns.has("runs"))
    db.exec("ALTER TABLE children ADD COLUMN runs INTEGER NOT NULL DEFAULT 0");
  if (!columns.has("result"))
    db.exec("ALTER TABLE children ADD COLUMN result TEXT");
  if (!columns.has("log_start"))
    db.exec("ALTER TABLE children ADD COLUMN log_start INTEGER");
  ensurePassTable(db);
  return db;
}

const text = (value: unknown, name: string): string => {
  if (typeof value !== "string" || !value.trim())
    fail(`A supervisor request needs ${name}.`);
  return value;
};

// Queue one session request. Only the `process` executor's requests are
// taken (R95.2); a Kiro Crew chat never reaches the supervisor.
export function requestChild(db: DatabaseSync, given: unknown) {
  const request = fieldsOf(given);
  if (!given || typeof given !== "object")
    fail("A supervisor request must be an object.");
  if (request.executor !== "process")
    fail(
      `The supervisor takes only process requests, not ${JSON.stringify(request.executor)}.`,
    );
  const sessionId = String(request.sessionId ?? `process-${randomUUID()}`);
  if (!SESSION.test(sessionId))
    fail(`Session ID ${JSON.stringify(sessionId)} is not a process session.`);
  const permissionClass = String(request.permissionClass);
  if (!["read", "write"].includes(permissionClass))
    fail("permissionClass must be read or write.");
  const brief = request.brief;
  if (typeof brief !== "string") fail("A supervisor request needs a brief.");
  const model =
    request.model !== undefined && request.model !== null
      ? text(request.model, "a model or null")
      : null;
  const values = request.values ?? {};
  if (!values || typeof values !== "object" || Array.isArray(values))
    fail("Request values must be an object.");
  for (const [key, value] of Object.entries(values)) {
    if (OWN_VALUES.includes(key))
      fail(`The supervisor fills {${key}} itself; a request cannot set it.`);
    const list = Array.isArray(value) ? value : [value];
    if (!list.every((item) => typeof item === "string"))
      fail(`Value {${key}} must be a string or a list of strings.`);
  }
  // The repository's allow-list and network (R94.4c, R95.6), checked here and
  // again at start, so a bad request fails where it was made.
  const settings = {
    allowCommands: sandboxAllowCommands(request.allowCommands, {
      source: "allowCommands",
    }),
    network: request.network ?? "off",
    readable: absolutePaths(request.readable, "readable"),
    context: contextSettings(request.context),
    ...(request.lane ? { lane: laneSettings(request.lane) } : {}),
  };
  sandboxNetwork(settings.network === "off" ? undefined : settings.network);
  const now = stamp();
  try {
    db.prepare(
      `INSERT INTO children (session_id, role, task, worktree, harness,
         permission_class, model, brief, placeholder_values, settings, state,
         requested_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'requested', ?, ?)`,
    ).run(
      sessionId,
      text(request.role, "a role"),
      text(request.task, "a task"),
      path.resolve(text(request.worktree, "a worktree")),
      text(request.harness, "a harness"),
      permissionClass,
      model,
      brief,
      JSON.stringify(values),
      JSON.stringify(settings),
      now,
      now,
    );
  } catch (error) {
    if (/UNIQUE/.test(messageOf(error)))
      fail(`Session ${sessionId} was already requested.`, 409);
    throw error;
  }
  return sessionId;
}

// The harness's own session UUID for a child: the session a review round
// resumes, else the child's own.
export function harnessSession(row: {
  settings?: string | null;
  session_id: string;
}) {
  // The stored settings column.
  const lane: Lane | undefined = JSON.parse(row.settings || "{}").lane;
  return lane?.resume ?? row.session_id.slice("process-".length);
}

// A lane session's settings: {home, header, resume?}. The
// home is the lane's own folder; `resume` names the harness session a
// review round continues.
export function laneSettings(value: unknown): Lane {
  const { home, header, resume, keepSince } = fieldsOf(value);
  if (
    !value ||
    typeof value !== "object" ||
    typeof home !== "string" ||
    !path.isAbsolute(home) ||
    typeof header !== "string" ||
    !header.trim() ||
    header.length > 200 ||
    /[\u0000-\u001f]/.test(header) ||
    (resume !== undefined && !/^[0-9a-f-]{36}$/.test(String(resume))) ||
    (keepSince !== undefined && Number.isNaN(Date.parse(String(keepSince))))
  )
    fail("A request's lane must be {home, header, resume?, keepSince?}.");
  return {
    home: path.resolve(home),
    header,
    ...(resume ? { resume: String(resume) } : {}),
    ...(keepSince ? { keepSince: String(keepSince) } : {}),
  };
}

// When a lane's next task starts, delete the lane's session files older
// than its last task's start. Only files under the lane's
// own home and the harness's session folder there, never another home.
export function pruneLaneSessions(
  home: string,
  sessions: string,
  keepSince: string,
) {
  const root = path.join(home, sessions),
    before = Date.parse(keepSince),
    removed: string[] = [];
  const walk = (folder: string, depth: number) => {
    if (depth > 8) return;
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(folder, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      const file = path.join(folder, entry.name);
      if (entry.isDirectory()) walk(file, depth + 1);
      else if (entry.isFile() && fs.statSync(file).mtimeMs < before) {
        fs.rmSync(file, { force: true });
        removed.push(file);
      }
    }
  };
  if (Number.isFinite(before)) walk(root, 0);
  return removed;
}

// The epic context of a request (epic-context D6): {readable: [absolute],
// cleanup: [absolute], mcp: {alias: {command, env, plugin?}}}, or null.
// Reads are read-only roots for this session; `cleanup` folders are removed
// when it exits; each MCP alias is served by the broker.
export function contextSettings(value: unknown): ContextSettings | null {
  if (value === undefined || value === null) return null;
  if (typeof value !== "object" || Array.isArray(value))
    fail("Request context must be an object.");
  const given = fieldsOf(value),
    mcp = given.mcp ?? {};
  if (typeof mcp !== "object" || Array.isArray(mcp))
    fail("Request context.mcp must be an object.");
  const strings = (list: unknown): list is string[] =>
    Array.isArray(list) && list.every((item) => typeof item === "string");
  const servers: ContextSettings["mcp"] = {};
  for (const [alias, server] of Object.entries(fieldsOf(mcp))) {
    const { command, env, ...rest } = fieldsOf(server);
    if (
      !/^[a-z][a-z0-9-]{0,39}$/.test(alias) ||
      !strings(command) ||
      !command.length ||
      !strings(env ?? [])
    )
      fail(`Request context.mcp.${alias} must be {command, env}.`);
    servers[alias] = {
      ...rest,
      command,
      ...(env === undefined ? {} : { env: strings(env) ? env : [] }),
    };
  }
  return {
    readable: absolutePaths(given.readable, "context.readable"),
    cleanup: absolutePaths(given.cleanup, "context.cleanup"),
    mcp: servers,
  };
}

// Replace a session's epic context before it resumes (null drops it), so a
// resume runs with what the gate gave this time.
export function setChildContext(
  db: DatabaseSync,
  sessionId: string,
  context: unknown,
) {
  const row = childRecord(db, sessionId);
  if (!row) fail(`No supervisor session ${sessionId}.`, 404);
  // The stored settings column.
  const settings: ChildSettings = JSON.parse(row.settings || "{}");
  settings.context = contextSettings(context);
  db.prepare("UPDATE children SET settings = ? WHERE session_id = ?").run(
    JSON.stringify(settings),
    sessionId,
  );
}

export function childRecord(db: DatabaseSync, sessionId: string) {
  // A children row, as openSupervisorDatabase makes the table.
  return db
    .prepare("SELECT * FROM children WHERE session_id = ?")
    .get(sessionId) as ChildRow | undefined;
}

// The executor status of one child (R93): a request not yet started counts
// as working, as the child it becomes will be.
// How a child finishes (R96.1): `.avoozl/result.json` in its task folder.
export const RESULT_FILE = path.join(".avoozl", "result.json");
export const RESULT_BYTES = 8192;

// Read a finished run's result file (R96.1, R96.4): a regular file of at
// most 8 KB holding {"state": "done" | "blocked", "text": "..."}, and for a
// role that reports more than that (a verdict, a retro's reply) a `report`
// object. Returns { state, text, report? } or { problem }. Both are data,
// never an instruction.
// What a child's result file said, or why it could not be read.
export interface ChildResult {
  problem?: string;
  state?: string;
  text?: string;
  until?: string;
  report?: unknown;
  output?: string;
  // A worker's answers to the feedback it was sent; session.report checks
  // each one (feedback routing §D8).
  feedback?: unknown[];
  // A checkpoint result's ready, underway and criteria (§D11).
  checkpoint?: unknown;
}

export const NO_RESULT_FILE = "The child wrote no result file.";

export function readChildResult(worktree: string): ChildResult {
  const file = path.join(worktree, RESULT_FILE);
  const linked = linkedOnTheWay(worktree, RESULT_FILE);
  if (linked) return { problem: linked };
  let stat: fs.Stats;
  try {
    stat = fs.lstatSync(file);
  } catch {
    return { problem: NO_RESULT_FILE };
  }
  if (!stat.isFile())
    return { problem: "The result file is not a regular file." };
  if (stat.size > RESULT_BYTES)
    return { problem: `The result file is over ${RESULT_BYTES} bytes.` };
  // The result file's JSON, checked below.
  let value: {
    state?: unknown;
    text?: unknown;
    until?: unknown;
    report?: unknown;
    output?: unknown;
    feedback?: unknown;
    checkpoint?: unknown;
  } | null;
  try {
    value = JSON.parse(readNoFollow(file));
  } catch {
    return { problem: "The result file is not valid JSON." };
  }
  if (
    !value ||
    typeof value !== "object" ||
    Array.isArray(value) ||
    Object.keys(value).some(
      (key) =>
        ![
          "state",
          "text",
          "until",
          "report",
          "output",
          "feedback",
          "checkpoint",
        ].includes(key),
    ) ||
    (value.checkpoint !== undefined &&
      (value.state !== "checkpoint" ||
        !value.checkpoint ||
        typeof value.checkpoint !== "object" ||
        Array.isArray(value.checkpoint))) ||
    (value.feedback !== undefined && !Array.isArray(value.feedback)) ||
    (value.output !== undefined && !OUTPUT_NAME.test(String(value.output))) ||
    !["done", "blocked", "waiting", "checkpoint"].includes(
      String(value.state),
    ) ||
    // A wait names its wake time; session.report checks it (SW6.1).
    (value.state === "waiting") !== (typeof value.until === "string") ||
    (value.text !== undefined && typeof value.text !== "string") ||
    (value.report !== undefined &&
      (!value.report ||
        typeof value.report !== "object" ||
        Array.isArray(value.report)))
  )
    return {
      problem:
        'The result file must be {"state": "done" | "blocked", "text": "...", "report"?: {...}, "output"?: "<file name>", "feedback"?: [...]}, or {"state": "waiting", "text": "...", "until": "<time with zone>"}, or {"state": "checkpoint", "checkpoint": {"ready": "...", "underway"?: "...", "criteria"?: [1]}}.',
    };
  return {
    state: String(value.state),
    text: typeof value.text === "string" ? value.text : "",
    ...(typeof value.until === "string" ? { until: value.until } : {}),
    ...(value.report ? { report: value.report } : {}),
    ...(value.output ? { output: String(value.output) } : {}),
    ...(Array.isArray(value.feedback) ? { feedback: value.feedback } : {}),
    ...(value.checkpoint ? { checkpoint: value.checkpoint } : {}),
  };
}

// Why a file under a task folder must not be read, or null (D6, VM5.3):
// a symbolic link at any level below the folder, or a real path outside it.
// Nothing of a link's target is read.
export function linkedOnTheWay(folder: string, relative: string) {
  let at = path.resolve(folder);
  for (const part of relative.split(/[\\/]+/).filter(Boolean)) {
    at = path.join(at, part);
    let stat;
    try {
      stat = fs.lstatSync(at);
    } catch {
      return null;
    }
    if (stat.isSymbolicLink())
      return `${path.relative(folder, at)} is a symbolic link, so Avoozl does not read it.`;
  }
  try {
    const real = fs.realpathSync.native(at),
      root = fs.realpathSync.native(folder);
    if (real !== root && !real.startsWith(root + path.sep))
      return `${relative} is outside the task folder, so Avoozl does not read it.`;
  } catch {}
  return null;
}

// Read a file without following a link at its last part, which a check
// before the read cannot rule out.
function readNoFollow(file: string) {
  const fd = fs.openSync(
    file,
    fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0),
  );
  try {
    return fs.readFileSync(fd, "utf8");
  } finally {
    fs.closeSync(fd);
  }
}

// The one output file a child may write beside its result file, for an
// answer too large for it (NK3): a plain name, read from `.avoozl/output/`.
const OUTPUT_DIRECTORY = path.join(".avoozl", "output");
const OUTPUT_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/;

// Read a finished child's output file once (NK3.2, NK3.4): exactly one
// regular file in `.avoozl/output/`, the one the result names, at most
// `limit` bytes, and valid by `validate(text)`, which throws its reason.
// Returns { text, value } or { problem }. The text is data, never an
// instruction.
export function readChildOutput(
  worktree: string,
  name: unknown,
  { limit, validate }: { limit: number; validate?: (text: string) => unknown },
): { problem?: string; text?: string; value?: unknown } {
  if (typeof name !== "string" || !OUTPUT_NAME.test(name) || name === "..")
    return { problem: "The output must be a plain file name." };
  const folder = path.join(worktree, OUTPUT_DIRECTORY);
  const linked = linkedOnTheWay(worktree, path.join(OUTPUT_DIRECTORY, name));
  if (linked) return { problem: linked };
  let names: string[];
  try {
    if (!fs.lstatSync(folder).isDirectory())
      return { problem: "The output folder is not a folder." };
    names = fs.readdirSync(folder);
  } catch {
    return { problem: "The child wrote no output file." };
  }
  if (names.length > 1)
    return { problem: "The child wrote more than one output file." };
  if (names[0] !== name)
    return {
      problem: `The result names ${name}, which is not in the output folder.`,
    };
  const file = path.join(folder, name),
    stat = fs.lstatSync(file);
  if (!stat.isFile())
    return { problem: "The output file is not a regular file." };
  if (stat.size > limit)
    return { problem: `The output file is over ${limit} bytes.` };
  const text = readNoFollow(file);
  try {
    return { text, value: validate ? validate(text) : text };
  } catch (error) {
    return { problem: `The output file is not valid: ${messageOf(error)}` };
  }
}

// The finished run's outcome (R96.3, R96.4), or null while it runs. `done`
// needs exit code 0 and a good file; `blocked` needs a good file; anything
// else has no state and takes the retry path as `exited <code>`.
export function childResult(db: DatabaseSync, sessionId: string) {
  const row = childRecord(db, sessionId);
  if (!row) return fail(`No supervisor session ${sessionId}.`, 404);
  if (row.state !== "exited" || queuedMessage(db, sessionId)) return null;
  // The stored result column (readChildResult's answer).
  const read: ChildResult & { problem?: string | null } = row.result
    ? JSON.parse(row.result)
    : { problem: row.error };
  const state =
    read.state === "blocked" ||
    read.state === "waiting" ||
    ((read.state === "done" || read.state === "checkpoint") &&
      row.exit_code === 0)
      ? read.state
      : null;
  return {
    exitCode: row.exit_code,
    run: row.runs,
    worktree: row.worktree,
    state,
    text: state ? read.text : null,
    ...(state && read.until ? { until: read.until } : {}),
    ...(state && read.report ? { report: read.report } : {}),
    ...(state && read.output ? { output: read.output } : {}),
    ...(state && read.feedback ? { feedback: read.feedback } : {}),
    ...(state && read.checkpoint ? { checkpoint: read.checkpoint } : {}),
    problem: state
      ? null
      : read.state === "done" || read.state === "checkpoint"
        ? `The child said ${read.state} but exited ${row.exit_code}.`
        : (read.problem ?? "The child wrote no result file."),
  };
}

export function childStatus(db: DatabaseSync, sessionId: string) {
  const row = childRecord(db, sessionId);
  if (!row) return fail(`No supervisor session ${sessionId}.`, 404);
  if (row.state === "requested" || row.state === "running") return "working";
  if (row.state === "exited")
    return queuedMessage(db, sessionId) ? "working" : `exited ${row.exit_code}`;
  return "gone";
}

const queuedMessage = (db: DatabaseSync, sessionId: string) =>
  // A messages row, as openSupervisorDatabase makes the table.
  db
    .prepare(
      "SELECT * FROM messages WHERE session_id = ? AND state = 'queued' ORDER BY id LIMIT 1",
    )
    .get(sessionId) as MessageRow | undefined;

// Queue a message for a session (R93 send). The supervisor delivers it with
// the definition's resume argv once the current run exits. A gone or
// stopped session, or one that never ran, refuses it.
export function sendChild(db: DatabaseSync, sessionId: string, text: unknown) {
  if (typeof text !== "string") fail("A message must be text.");
  const row = childRecord(db, sessionId);
  if (!row) return fail(`No supervisor session ${sessionId}.`, 404);
  if (
    row.state === "gone" ||
    row.state === "stopped" ||
    (row.state === "exited" && !row.runs)
  )
    return "refused";
  db.prepare(
    "INSERT INTO messages (session_id, text, state, queued_at) VALUES (?, ?, 'queued', ?)",
  ).run(sessionId, text, stamp());
  return "accepted";
}

// Stop a session (R93 stop): a request not started never starts, queued
// messages are dropped, and a running child is asked to end (a stop file
// its wrapper reads, and SIGTERM to its process group off Windows); its
// wrapper then records the exit code. The signal checks the pid's start
// time first, so a reused pid is never signaled.
export function stopChild(
  db: DatabaseSync,
  sessionId: string,
  { startTime = processStartTime }: { startTime?: StartTime } = {},
) {
  const row = childRecord(db, sessionId);
  if (!row) return fail(`No supervisor session ${sessionId}.`, 404);
  db.prepare(
    "UPDATE messages SET state = 'dropped' WHERE session_id = ? AND state = 'queued'",
  ).run(sessionId);
  if (row.state === "requested")
    update(db, sessionId, {
      state: "exited",
      exit_code: -1,
      error: "Stopped before it started.",
    });
  else if (row.state === "running") {
    // The wrapper polls for this file and ends its program; on Windows it
    // is the only way, since a signal ends the wrapper before it records.
    if (row.exit_file) fs.writeFileSync(`${row.exit_file}.stop`, "");
    if (
      process.platform !== "win32" &&
      sameProcess(row.pid, row.process_started, startTime)
    )
      try {
        process.kill(-Number(row.pid), "SIGTERM");
      } catch {
        // Already exiting: the wrapper writes the code.
      }
  }
  return "stopped";
}

// The OS's start time for a pid, as an opaque string, or null when it cannot
// be read. A pid with a different start time is another process.
// shortcut: macOS needs the setuid `ps`, which some sandboxes forbid; then
// only pid liveness is checked. Read sysctl directly if pid reuse shows up.
export function processStartTime(pid: unknown): string | null {
  try {
    const out =
      process.platform === "win32"
        ? execFileSync(
            "powershell.exe",
            [
              "-NoProfile",
              "-NonInteractive",
              "-Command",
              `(Get-Process -Id ${Number(pid)}).StartTime.ToUniversalTime().ToString('o')`,
            ],
            {
              encoding: "utf8",
              timeout: 15_000,
              windowsHide: true,
              stdio: ["ignore", "pipe", "ignore"],
            },
          )
        : execFileSync("ps", ["-o", "lstart=", "-p", String(Number(pid))], {
            encoding: "utf8",
            timeout: 15_000,
            stdio: ["ignore", "pipe", "ignore"],
            env: { ...process.env, LC_ALL: "C" },
          });
    return out.trim() || null;
  } catch {
    return null;
  }
}

function pidAlive(pid: unknown): pid is number {
  if (typeof pid !== "number" || !Number.isInteger(pid) || pid <= 0)
    return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return !(
      error instanceof Error &&
      "code" in error &&
      error.code === "ESRCH"
    );
  }
}

// Whether `pid` is still the process that started at `started`. An unreadable
// start time keeps the child: a failed observation is never evidence of gone.
export const processIsSame = (pid: unknown, started: string | null) =>
  sameProcess(pid, started);
export function sameProcess(
  pid: unknown,
  started: string | null | undefined,
  startTime: StartTime = processStartTime,
) {
  if (!pidAlive(pid)) return false;
  if (!started) return true;
  const now = startTime(pid);
  return now === null || now === started;
}

function readJson<T>(file: string): T | null {
  try {
    // A JSON file this supervisor or its wrapper wrote.
    return JSON.parse(fs.readFileSync(file, "utf8"));
  } catch {
    return null;
  }
}

function update(
  db: DatabaseSync,
  sessionId: string,
  fields: Record<string, SQLInputValue>,
) {
  const keys = Object.keys(fields);
  db.prepare(
    `UPDATE children SET ${keys.map((k) => `${k} = ?`).join(", ")},
       updated_at = ? WHERE session_id = ?`,
  ).run(...keys.map((k) => fields[k]), stamp(), sessionId);
}

// Git's own user config under home, which a confined child still reads.
export const GIT_USER_CONFIG = [".gitconfig", path.join(".config", "git")];

// Absolute paths a request names, or [].
function absolutePaths(value: unknown, label: string): string[] {
  if (value === undefined || value === null) return [];
  if (
    !Array.isArray(value) ||
    value.some((item) => typeof item !== "string" || !path.isAbsolute(item))
  )
    fail(`Request ${label} must be absolute paths.`);
  return value.map((item) => path.resolve(item));
}

// `env` without the named variables.
function withoutNames(env: NodeJS.ProcessEnv, names: string[]) {
  const kept = { ...env };
  for (const name of names) delete kept[name];
  return kept;
}

// The worktree's shared git directory, which no write root may cover
// (R94.4a), or null outside a repository.
function gitCommonDir(worktree: string) {
  try {
    const out = execFileSync("git", ["rev-parse", "--git-common-dir"], {
      cwd: worktree,
      encoding: "utf8",
      timeout: 15_000,
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
    return out ? path.resolve(worktree, out) : null;
  } catch {
    return null;
  }
}

function killGroup(pid: number | null) {
  if (process.platform === "win32" || !pid) return;
  try {
    process.kill(-pid, "SIGKILL");
  } catch {
    // The group is already empty.
  }
}

// The broker process serving a session's MCP aliases, recorded in its folder.
const brokerRecord = (folder: string) => path.join(folder, "broker.json");
// And its egress proxy process.
const egressRecord = (folder: string) => path.join(folder, "egress.json");

// One supervisor for one tick: `pass()` records the state of running
// children, reaps those that ended, starts requested ones and resumes those
// with a queued message, all under the pass lock; a pass that finds the lock
// held does nothing and returns false. `close()` ends it; children run on.
export function openSupervisor({
  stateDirectory,
  configDirectory,
  startTime = processStartTime,
  env = process.env,
}: {
  stateDirectory: string;
  configDirectory: string;
  startTime?: StartTime;
  env?: NodeJS.ProcessEnv;
}) {
  const paths = supervisorPaths(stateDirectory);
  const db = openSupervisorDatabase(stateDirectory);
  // Children this process spawned; others are found again by pid.
  const own = new Map<string, ChildProcess>();
  // The epic context MCP broker of a session: its own detached process, since
  // the child outlives this tick. It ends when the run's exit file appears.
  const openContextMcp = (
    session: string,
    mcp: ContextSettings["mcp"],
    folder: string,
    exitFile: string,
  ) => {
    const sockets = fs.mkdtempSync(path.join(os.tmpdir(), "avz-"));
    fs.chmodSync(sockets, 0o700);
    const socket = path.join(sockets, "mcp.sock"),
      token = randomBytes(24).toString("hex"),
      spec = path.join(folder, "broker-spec.json");
    fs.writeFileSync(
      spec,
      JSON.stringify({
        session,
        servers: mcp,
        socket,
        token,
        exitFile,
        calls: path.join(folder, "context-calls.jsonl"),
        plugins: path.join(path.resolve(configDirectory), "plugins.json"),
      }),
      { mode: 0o600 },
    );
    const out = fs.openSync(path.join(folder, "broker.log"), "a", 0o600);
    let broker: ChildProcess;
    try {
      broker = spawn(process.execPath, [BROKER_MAIN, spec], {
        detached: true,
        stdio: ["ignore", out, out],
        env,
      });
    } finally {
      fs.closeSync(out);
    }
    broker.on("error", () => {});
    broker.unref();
    fs.writeFileSync(
      brokerRecord(folder),
      JSON.stringify({
        pid: broker.pid,
        started: broker.pid === undefined ? null : startTime(broker.pid),
      }),
      { mode: 0o600 },
    );
    // The relay connects as the agent starts, so the socket must be there.
    const end = Date.now() + 10_000;
    while (!fs.existsSync(socket) && Date.now() < end)
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 25);
    if (!fs.existsSync(socket))
      fail(`The MCP broker for ${session} did not start.`);
    const file = path.join(folder, "context-mcp.json");
    fs.writeFileSync(
      file,
      JSON.stringify(
        {
          mcpServers: Object.fromEntries(
            Object.keys(mcp).map((alias) => [
              alias,
              {
                command: process.execPath,
                args: [
                  CONTEXT_RELAY,
                  "--socket",
                  socket,
                  "--token",
                  token,
                  "--alias",
                  alias,
                ],
              },
            ]),
          ),
        },
        null,
        2,
      ),
      { mode: 0o600 },
    );
    return { file, socket };
  };
  // Stop the helper process a session's record names, if it is still that
  // process: its MCP broker or its egress proxy.
  const endRecorded =
    (record: (folder: string) => string) => (sessionId: string) => {
      const file = record(path.join(paths.children, sessionId)),
        found = readJson<{ pid: number; started: string | null }>(file);
      if (found && sameProcess(found.pid, found.started, startTime))
        try {
          process.kill(found.pid, "SIGTERM");
        } catch {}
      fs.rmSync(file, { force: true });
    };
  const endBroker = endRecorded(brokerRecord);
  const endEgress = endRecorded(egressRecord);
  // A finished session's epic context: its broker, and the folders made for
  // it (the skills copy); and its egress proxy.
  const endContext = (row: ChildRow) => {
    endBroker(row.session_id);
    endEgress(row.session_id);
    try {
      // The stored settings column.
      const settings: ChildSettings = JSON.parse(row.settings || "{}");
      for (const folder of settings.context?.cleanup ?? [])
        fs.rmSync(folder, { recursive: true, force: true });
    } catch {}
  };
  let closed = false;

  const start = (row: ChildRow, message: MessageRow | null = null) => {
    const folder = path.join(paths.children, row.session_id);
    const log = path.join(folder, "log");
    const run = (row.runs ?? 0) + 1;
    const exitFile = path.join(folder, `exit-${run}.json`);
    let hash: string | null = null;
    try {
      const stat = fs.statSync(row.worktree, { throwIfNoEntry: false });
      if (!stat?.isDirectory())
        fail(`The worktree ${row.worktree} does not exist.`);
      const definition = loadHarnessDefinition({
        configDirectory,
        name: row.harness,
      });
      hash = definition.hash;
      // A read-only child that cannot write its result never starts (NK6.1).
      const roleProblem = readRoleProblem(definition);
      if (row.permission_class === "read" && roleProblem)
        fail(roleProblem, 409);
      fs.mkdirSync(folder, { recursive: true, mode: 0o700 });
      // Each run writes its own result; one from an earlier run never counts.
      fs.mkdirSync(path.join(row.worktree, ".avoozl"), { recursive: true });
      fs.rmSync(path.join(row.worktree, RESULT_FILE), { force: true });
      fs.rmSync(path.join(row.worktree, OUTPUT_DIRECTORY), {
        recursive: true,
        force: true,
      });
      // The stored settings column.
      const settings: ChildSettings = JSON.parse(row.settings || "{}"),
        lane = settings.lane ?? null;
      const briefFile = path.join(folder, "brief.md");
      // A harness that names no session gets the lane's header as the
      // prompt's first line.
      fs.writeFileSync(
        briefFile,
        lane && !definition.label
          ? `${lane.header}\n\n${row.brief}`
          : row.brief,
        { mode: 0o600 },
      );
      let messageFile: string | null = null;
      if (message) {
        messageFile = path.join(folder, `message-${message.id}.md`);
        fs.writeFileSync(messageFile, message.text, { mode: 0o600 });
      }
      // The stored placeholder values column.
      const values: Values = JSON.parse(row.placeholder_values);
      // Epic context (epic-context D6): read-only folders, and MCP servers
      // through the relay when the harness loads a config file for them.
      const context = settings.context ?? null;
      const contextMcp =
        // shortcut: the relay's Unix socket is POSIX only; Windows has no
        // sandbox to keep a server's sign-in from the worker either.
        process.platform !== "win32" &&
        context &&
        Object.keys(context.mcp).length &&
        definition.context?.mcp
          ? (endBroker(row.session_id),
            openContextMcp(row.session_id, context.mcp, folder, exitFile))
          : (endBroker(row.session_id), null);
      const filled = {
        ...values,
        worktree: row.worktree,
        brief_file: briefFile,
        model: row.model,
        session: row.session_id,
        session_uuid: harnessSession(row),
        permission: definition.permission[row.permission_class],
        ...(lane ? { lane_header: lane.header } : {}),
        // A review round's resume reads the new brief as its message.
        ...(messageFile
          ? { message_file: messageFile }
          : lane?.resume
            ? { message_file: briefFile }
            : {}),
        ...(contextMcp ? { context_mcp: contextMcp.file } : {}),
      };
      // start or resume, then the model when one is named, then the
      // repository's allow-list, checked again here (R94.4c).
      // A review round continues its task's session in the lane.
      const argv = [
        ...fillHarnessArgv(
          message || lane?.resume
            ? (definition.resume ??
                fail(`Harness ${row.harness} has no resume argv.`, 409))
            : definition.start,
          filled,
        ),
        ...(lane && definition.label
          ? fillHarnessArgv(definition.label, filled)
          : []),
        ...(row.model && definition.model
          ? fillHarnessArgv(definition.model, filled)
          : []),
        // An empty list adds no flag: a bare allow flag would take the
        // next argument as its value.
        ...(settings.allowCommands?.length
          ? harnessAllow(definition, settings.allowCommands)
          : []),
        // A read-only session may still write its result file (R96.1).
        ...(row.permission_class === "read" && definition.resultAllow
          ? fillHarnessArgv(definition.resultAllow, filled)
          : []),
        ...(contextMcp
          ? fillHarnessArgv(definition.context?.mcp ?? [], filled)
          : []),
      ];
      // The program as the readiness check finds it (MS5.3), so the two
      // agree; the child runs with the PATH it was found on.
      const machineEnv = readMachineEnv(configDirectory);
      const found = findProgram(argv[0], { env, machineEnv });
      if (found.file === undefined) fail(found.problem, 409);
      argv[0] = found.file;
      const promptFile = (message && messageFile) || briefFile;
      const stdin =
        definition.promptFrom === "stdin" ? ["--stdin", promptFile] : [];
      // The sandbox wraps the agent, not the wrapper, which must still write
      // its exit file in the state folder the child cannot reach (R95.6).
      const access = harnessPermission(definition, {
        permissionClass: row.permission_class,
        worktree: row.worktree,
        tmp: values.tmp,
        cacheDirs: values.repository_cache_dirs ?? [],
        gitCommonDir: gitCommonDir(row.worktree) ?? undefined,
        configDirectory,
      });
      if (values.tmp)
        fs.mkdirSync(values.tmp, { recursive: true, mode: 0o700 });
      if (lane && definition.home) {
        fs.mkdirSync(lane.home, { recursive: true, mode: 0o700 });
        seedHarnessHome(definition, lane.home, env.HOME || os.homedir());
        if (definition.sessions && lane.keepSince && !lane.resume)
          pruneLaneSessions(lane.home, definition.sessions, lane.keepSince);
      }
      // Model access by the definition (MS5.5): exported keys, fixed
      // variables and the session's egress proxy, ended with its run.
      endEgress(row.session_id);
      const reach = harnessNetwork(definition, {
        env,
        machineEnv,
        folder,
        exitFile,
      });
      if (reach.proxy)
        fs.writeFileSync(
          egressRecord(folder),
          JSON.stringify({
            pid: reach.proxy.pid,
            started: startTime(reach.proxy.pid),
          }),
          { mode: 0o600 },
        );
      const allowed = [
        ...(Array.isArray(settings.network) ? settings.network : []),
        ...reach.ports,
      ];
      const confined = confineChild(argv, {
        definition,
        configDirectory,
        // A lane's home holds its harness's sessions;
        // an unconfined harness has no write roots.
        writeRoots: access.writeRoots && [
          ...access.writeRoots,
          ...(lane && definition.home ? [lane.home] : []),
        ],
        secrets: sandboxSecretPaths({
          home: env.HOME || os.homedir(),
          env,
          configDirectory,
          stateDirectory,
          workspaceRoots: catalogWorkspaceRoots(
            path.join(path.resolve(stateDirectory), "catalog.sqlite"),
          ),
        }),
        readable: [
          promptFile,
          ...(contextMcp ? [contextMcp.file] : []),
          ...harnessSecretReads(definition, env.HOME || os.homedir()),
        ],
        writable: [log],
        // Home is confined to the session's own folders, the harness's
        // config, git's user config and what the repository lists.
        home: env.HOME || os.homedir(),
        readRoots: [
          row.worktree,
          ...(lane && definition.home ? [lane.home] : []),
          ...(values.tmp ? [values.tmp] : []),
          ...(values.repository_cache_dirs ?? []),
          ...[gitCommonDir(row.worktree)].filter((dir) => dir !== null),
          ...harnessReads(definition, env.HOME || os.homedir()),
          ...GIT_USER_CONFIG.map((file) =>
            path.join(env.HOME || os.homedir(), file),
          ),
          ...(settings.readable ?? []),
          ...(context?.readable ?? []),
          // The relay and the node that runs it, and the config naming it.
          // Node reads the package.json files above a .ts file for its
          // module type, so those stay readable too.
          ...(contextMcp
            ? [
                CONTEXT_RELAY,
                ...packageLookups(CONTEXT_RELAY),
                process.execPath,
              ]
            : []),
        ],
        sockets: contextMcp ? [contextMcp.socket] : [],
        network: sandboxNetwork(allowed.length ? allowed : undefined),
        keepEnv: [...(definition.keepEnv ?? []), ...reach.keep],
        // Avoozl pushes; an agent gets no push credentials (R102.4). The
        // sandbox then sets git's own empty credential helper.
        // A name a context server's mapping reads never reaches the worker.
        env: withoutNames(
          withoutPushCredentials({
            // Model access the server's own environment lacks comes from
            // machine.env, for the definition's keepEnv names only (MS5.2).
            ...withKeptValues(env, definition.keepEnv ?? [], machineEnv),
            ...(found.path ? { PATH: found.path } : {}),
            ...(values.tmp
              ? Object.fromEntries(
                  ["TMPDIR", ...(definition.tmpEnv ?? [])].map((name) => [
                    name,
                    values.tmp,
                  ]),
                )
              : {}),
            ...(lane && definition.home
              ? { [definition.home]: lane.home }
              : {}),
            AVOOZL_CHILD: "1",
            ...reach.env,
            AVOOZL_CHILD_SESSION: row.session_id,
          }),
          [
            ...Object.values(context?.mcp ?? {}).flatMap(
              (server) => server.env ?? [],
            ),
            ...reach.unset,
          ],
        ),
      });
      const out = fs.openSync(log, "a", 0o600);
      const logStart = fs.fstatSync(out).size;
      let child: ChildProcess;
      try {
        child = spawn(
          process.execPath,
          [CHILD_WRAPPER, exitFile, ...stdin, ...confined.argv],
          {
            cwd: row.worktree,
            detached: true,
            stdio: ["ignore", out, out],
            env: confined.env,
            windowsHide: true,
          },
        );
      } finally {
        fs.closeSync(out);
      }
      if (!child.pid) fail(`The supervisor could not start ${argv[0]}.`);
      child.on("error", () => {});
      child.unref();
      own.set(row.session_id, child);
      // One step for readers: the message is delivered only as the child
      // reads running, so no reader sees the earlier run's exit with no
      // queued message and takes it for this run's end.
      const started = startTime(child.pid);
      db.exec("BEGIN IMMEDIATE");
      try {
        if (message)
          db.prepare(
            "UPDATE messages SET state = 'delivered' WHERE id = ?",
          ).run(message.id);
        update(db, row.session_id, {
          state: "running",
          harness_hash: hash,
          pid: child.pid,
          process_started: started,
          log_file: log,
          log_start: logStart,
          exit_file: exitFile,
          exit_code: null,
          result: null,
          error: null,
          runs: run,
        });
        db.exec("COMMIT");
      } catch (error) {
        db.exec("ROLLBACK");
        throw error;
      }
    } catch (error) {
      // Refused before it ran (an unapproved definition, a missing worktree):
      // `exited -1` takes the retry path rather than reopening as gone. A
      // refused resume drops its message and keeps the earlier run count.
      endContext(row);
      if (message)
        db.prepare("UPDATE messages SET state = 'refused' WHERE id = ?").run(
          message.id,
        );
      update(db, row.session_id, {
        state: "exited",
        harness_hash: hash,
        exit_code: -1,
        error: messageOf(error),
      });
    }
  };

  const observe = (row: ChildRow) => {
    const exit = row.exit_file
      ? readJson<{ code?: unknown; error?: string }>(row.exit_file)
      : null;
    if (exit && Number.isInteger(exit.code)) {
      own.delete(row.session_id);
      endContext(row);
      const read = readChildResult(row.worktree);
      return update(db, row.session_id, {
        state: "exited",
        exit_code: Number(exit.code),
        error: exit.error ?? read.problem ?? null,
        result: JSON.stringify(read),
      });
    }
    const child = own.get(row.session_id);
    const alive = child
      ? child.exitCode === null && child.signalCode === null
      : sameProcess(row.pid, row.process_started, startTime);
    if (alive) return;
    // The wrapper died without writing its exit file. Its agent may still
    // run in the same process group; stop it so nothing edits unowned.
    if (child) killGroup(row.pid);
    own.delete(row.session_id);
    endContext(row);
    update(db, row.session_id, {
      state: "gone",
      error: "No process of this child is left.",
    });
  };

  // Under the pass lock: a second tick at the same time would start each
  // requested child twice. Returns false when another tick holds it.
  const pass = () => {
    if (closed) return false;
    const lock = tryLock(paths.lock);
    if (!lock.held) return false;
    try {
      // Children rows, as openSupervisorDatabase makes the table.
      for (const row of db
        .prepare("SELECT * FROM children WHERE state = 'running'")
        .all() as ChildRow[])
        observe(row);
      for (const row of db
        .prepare(
          "SELECT * FROM children WHERE state = 'requested' ORDER BY requested_at",
        )
        .all() as ChildRow[])
        start(row);
      // A message for a session whose run has exited resumes it.
      for (const row of db
        .prepare(
          `SELECT c.* FROM children c WHERE c.state = 'exited' AND c.runs > 0
             AND EXISTS (SELECT 1 FROM messages m
               WHERE m.session_id = c.session_id AND m.state = 'queued')`,
        )
        .all() as ChildRow[])
        start(row, queuedMessage(db, row.session_id) ?? null);
      return true;
    } finally {
      lock.close();
    }
  };

  // Children are left running: they outlive the tick by design.
  const close = () => {
    if (closed) return;
    closed = true;
    db.close();
  };

  return {
    pass,
    close,
    // Each workspace's result from this tick, for `avoozl status`.
    record: (results: Parameters<typeof recordPasses>[1]) =>
      recordPasses(db, results),
    database: paths.database,
  };
}
