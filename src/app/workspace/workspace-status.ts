// One workspace's own state, for `avoozl status` when a workspace is named
// with --workspace or AVOOZL_WORKSPACE: what it is, where it is, whether this
// machine's catalog lists it, and what its database holds. Read-only, like
// machine-status.mjs: it creates no folder or database and changes no file,
// so asking about a path that holds nothing leaves it holding nothing.
import fs from "node:fs";
import { DatabaseSync } from "node:sqlite";
import type { WorkspaceConfig } from "../settings/config.ts";
import type { Task } from "../../types.ts";
import { readEpicNextFile } from "../epics/epic-controller.ts";

// One workspace as the machine catalog lists it.
interface CatalogWorkspace {
  id: string;
  root: string;
  enabled?: boolean;
  state?: string;
}

// A row of the read-only queries below; each names the columns it reads.
interface Row {
  value: string;
  body: string;
  n: number;
}

// A Kiro Crew role that waits, as needs-kirocrew keeps it.
interface Waiting {
  role: string;
  since: string;
  requests: unknown[];
}

const real = (target: string) => {
  try {
    return fs.realpathSync.native(target);
  } catch {
    return null;
  }
};

function savedIdentity(filename: string) {
  try {
    const saved = JSON.parse(fs.readFileSync(filename, "utf8"));
    return {
      workspaceId:
        typeof saved.workspaceId === "string" ? saved.workspaceId : null,
      namespace: typeof saved.namespace === "string" ? saved.namespace : null,
    };
  } catch {
    return { workspaceId: null, namespace: null };
  }
}

// The stored snapshot's revision and what the database holds, counted in
// SQLite. A table an older database lacks counts as empty.
function contents(database: string) {
  const db = new DatabaseSync(database, { readOnly: true });
  try {
    db.exec("PRAGMA busy_timeout = 5000");
    const rows = (sql: string) => {
      try {
        return db.prepare(sql).all() as unknown as Row[];
      } catch {
        return [];
      }
    };
    const snapshot = rows("SELECT value FROM meta WHERE key = 'snapshot'")[0];
    if (!snapshot) return null;
    const { revision = null, updatedAt = null } = JSON.parse(snapshot.value);
    const byStatus: Record<string, number> = {},
      heldPulls: Record<string, unknown>[] = [];
    for (const { body } of rows(
      "SELECT body FROM entities WHERE kind = 'task'",
    )) {
      const task = JSON.parse(body) as Task,
        status = task.status ?? "unknown",
        pull = task.labeledPull;
      byStatus[status] = (byStatus[status] ?? 0) + 1;
      // A labeled pull request the run gate holds, as heldPulls reads it.
      if (pull?.gate && task.decision && pull.runAnyway !== pull.head.sha)
        heldPulls.push({
          task: task.id,
          pull: `${pull.repository}#${pull.number}`,
          author: pull.author,
          head: pull.head.sha,
          reason: pull.gate.reason,
          since: pull.gate.since,
          waitedMinutes: Math.max(
            0,
            Math.floor((Date.now() - Date.parse(pull.gate.since)) / 60_000),
          ),
          overdue: Boolean(pull.gate.remindedAt),
        });
    }
    const count = (sql: string) => rows(sql)[0]?.n ?? 0;
    const meta = (key: string) => {
      const row = rows(`SELECT value FROM meta WHERE key = '${key}'`)[0];
      return row ? JSON.parse(row.value) : null;
    };
    // Notifications sent nowhere yet (NK7.6), as notifications.mjs counts.
    const waiting = rows("SELECT body FROM app_notifications")
      .map(({ body }) => JSON.parse(body))
      .filter((row) => !row.sentAt && !Object.keys(row.sentTo ?? {}).length)
      .map((row) => row.queuedAt)
      .filter(Boolean)
      .sort();
    const seenAt = meta("kirocrew.seenAt");
    return {
      revision,
      updatedAt,
      // Kiro Crew is reachable when its executor cron took a request in
      // the last ten minutes (needs-kirocrew.mjs), and what waits on it.
      kirocrew: {
        reachable:
          typeof seenAt === "string" &&
          Date.now() - Date.parse(seenAt) < 600_000,
        seenAt: typeof seenAt === "string" ? seenAt : null,
        waiting: Object.values(
          (meta("needs-kirocrew.items") ?? {}) as Record<string, Waiting>,
        ).map((item) => ({
          role: item.role,
          since: item.since,
          sessions: item.requests.length,
        })),
      },
      notifications: {
        waiting: waiting.length,
        oldestAt: waiting[0] ?? null,
        oldestAgeSeconds: waiting.length
          ? Math.max(
              0,
              Math.round((Date.now() - Date.parse(waiting[0])) / 1000),
            )
          : null,
      },
      heldPulls,
      // Each unfinished epic's next line, as the last tick wrote it.
      epics: readEpicNextFile(database).rows,
      counts: {
        tasks: Object.values(byStatus).reduce((sum, n) => sum + n, 0),
        tasksByStatus: byStatus,
        documents: count(
          "SELECT COUNT(*) AS n FROM entities WHERE kind = 'document'",
        ),
        plans: count("SELECT COUNT(*) AS n FROM plans"),
      },
    };
  } finally {
    db.close();
  }
}

// `named` is what the person wrote and `from` where (--workspace or the
// environment variable). `config` is that workspace's resolved configuration.
// `catalog` is the machine view `avoozl status` prints beside this: its
// `workspaces` and `defaultWorkspace` say whether the workspace is registered.
export function workspaceStatus({
  named,
  from,
  config,
  catalog,
}: {
  named: string;
  from: string;
  config: WorkspaceConfig;
  catalog: {
    workspaces?: CatalogWorkspace[];
    defaultWorkspace?: string | null;
  };
}) {
  const root = config.workspaceRoot,
    realRoot = real(root),
    configFile = fs.existsSync(config.filename) ? config.filename : undefined,
    registration = (catalog.workspaces || []).find(
      (workspace) =>
        workspace.id === named ||
        (realRoot !== null && real(workspace.root) === realRoot),
    );
  const status = {
    named,
    from,
    root,
    name: configFile ? config.name : null,
    ...savedIdentity(config.filename),
    configFile: configFile ?? null,
    database: config.dbPath,
    documentsRoot: config.plansRoot,
    registered: Boolean(registration),
    ...(registration
      ? {
          registration: {
            id: registration.id,
            default: catalog.defaultWorkspace === registration.id,
            enabled: registration.enabled,
            state: registration.state,
          },
        }
      : {}),
    initialized: false,
  };
  if (!fs.existsSync(config.dbPath))
    return {
      ...status,
      health: configFile
        ? `This workspace is configured but has no database at ${config.dbPath}. avoozl init ${root} creates an empty one under the same configuration.`
        : `No workspace at ${root}. Create one with avoozl init ${root}.`,
    };
  let held;
  try {
    held = contents(config.dbPath);
  } catch (error) {
    return {
      ...status,
      health: `The database at ${config.dbPath} could not be read: ${(error as Error).message}`,
    };
  }
  if (!held)
    return {
      ...status,
      health: `The database at ${config.dbPath} holds no workspace yet.`,
    };
  return { ...status, initialized: true, health: "ok", ...held };
}
