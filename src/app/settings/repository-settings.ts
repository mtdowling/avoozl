import {
  mergeRoles,
  resolveRoles,
  validateRoles,
} from "../agents/role-table.ts";
import { sandboxWriteRoots } from "../executors/harness-definitions.ts";
import { sandboxAllowCommands } from "../executors/harness-allow.ts";
import { sandboxNetwork } from "../executors/sandbox.ts";
import { validateLanes } from "../tick/lanes.ts";
import {
  applyLandingModes,
  applyRunnerSettings,
  PR_MODES,
} from "../landing/landing-config.ts";
import { flowPolicy } from "../flow/flow.ts";
import { deliveryPolicy } from "../delivery/delivery.ts";
import { createHash, randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import {
  githubSources,
  type SourceSettings,
  writeGitHubSources,
} from "../github/github-sources.ts";
import {
  normalizeGitHubPolicy,
  POLICY_KEYS,
  policySection,
} from "../github/github-policy.ts";
import {
  assertPortableRepositoryConfig,
  assertSafeConfig,
  assertKnownKeys,
  avoozlConfigSchemaPath,
} from "./layered-config.ts";
import { validateContentRules } from "../content/content-rules.ts";
import {
  DEFAULT_RETENTION_DAYS,
  activityRetention,
  validateActivitySettings,
} from "../store/activity-log.ts";
import { fail, type Store } from "../store/store.ts";
import { checksSetting } from "../workspace/repository-checks.ts";
import { isolationSetting } from "../workspace/check-isolation.ts";
import { type Repository, repositoryConfig } from "../git/git.ts";
import { parseRepository } from "../github/github.ts";
import { machineIdentity } from "../github/github-sync.ts";
import {
  REPOSITORY_CONFIG_SCHEMA_URL,
  savedSchemaUrl,
} from "./config-schema.ts";
import { formatJson } from "./json-format.ts";

const MAX_CONFIG_BYTES = 1024 * 1024;
const APPLY_KEYS = Object.freeze([
  "repositories",
  "github",
  "planningRepository",
]);

// A JSON object: a parsed .avoozl.json, or one of its blocks.
type Obj = Record<string, unknown>;
// A stored repositories row, as far as these settings read it.
interface RepositoryRow {
  id: string;
  name?: string;
  root: string;
  baseBranch?: string;
  integrationBranch?: string;
  worktreeRoot?: string;
  checks?: unknown;
  checksEnv?: string[];
  worktreeHelper?: string;
  landing?: string;
  claims?: Obj;
  labels?: Obj;
  planning?: boolean;
  editable?: boolean;
  executor?: string;
  harness?: string;
  sandbox?: Obj;
  isolation?: unknown;
  github?: string | null;
}
// One GitHub source a github_repositories row keeps.
interface IntakeRow {
  id: string;
  repositoryId: string;
  workspaceRepositoryId?: string;
  assignee: string;
  autoStart?: boolean;
  provider?: string | null;
  model?: string | null;
}
// A GitHub source to write, named by its repository.
type Intake = SourceSettings & { id: string };
// The planning repository, as the workspace keeps it.
interface PlanningRepository {
  root: string;
  remote?: string;
  branch?: string;
  directory: string;
}
// The file as read: its value, text and hash.
interface ReadFile {
  value: Obj;
  text: string | null;
  hash: string | null;
  exists: boolean;
}
const messageOf = (error: unknown) =>
  error instanceof Error ? error.message : String(error);

function hash(text: string) {
  return createHash("sha256").update(text).digest("hex");
}

function record(value: unknown): value is Obj {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}
// An object field of a block, or an empty one.
const objectOf = (value: unknown): Obj => (record(value) ? value : {});

function same(left: unknown, right: unknown) {
  return JSON.stringify(left) === JSON.stringify(right);
}

function privilegedConfiguration(value: Obj) {
  return Object.fromEntries(
    Object.entries(value).filter(
      ([key]) => !["$schema", "version", "conversations"].includes(key),
    ),
  );
}

function changedTopLevelKeys(left: Obj, right: Obj) {
  return [...new Set([...Object.keys(left), ...Object.keys(right)])]
    .filter((key) => !same(left[key], right[key]))
    .sort();
}

function text(value: unknown, label: string) {
  if (typeof value !== "string" || !value.trim()) fail(`${label} is required.`);
  return value.trim();
}

function sortedRecord<T>(value: Record<string, T>): Record<string, T> {
  return Object.fromEntries(
    Object.entries(value).sort(([left], [right]) => left.localeCompare(right)),
  );
}

function envNames(value: unknown, id: string) {
  if (
    !Array.isArray(value) ||
    value.some(
      (n) => typeof n !== "string" || !/^[A-Za-z_][A-Za-z0-9_]*$/.test(n),
    )
  )
    fail(
      `Repository ${id} checksEnv must be a list of environment variable names.`,
    );
  return [...value];
}

function helperHash(value: unknown, id: string) {
  if (typeof value !== "string" || !/^[0-9a-f]{64}$/.test(value))
    fail(`Repository ${id} worktreeHelper must be a SHA-256 hash.`);
  return value;
}

// `claims.staleHours`: hours without a commit before a claim
// branch shows as stale.
export const CLAIMS_KEYS = Object.freeze(["staleHours"]);
export function claimsOf(value: unknown, id: string) {
  if (
    !record(value) ||
    Object.keys(value).some((key) => !CLAIMS_KEYS.includes(key))
  )
    fail(`Repository ${id} claims may set only staleHours.`);
  const hours = value.staleHours;
  if (
    hours !== undefined &&
    !(typeof hours === "number" && hours >= 1 && hours <= 720)
  )
    fail(`Repository ${id} claims.staleHours must be a number 1–720.`);
  return hours === undefined ? {} : { staleHours: hours };
}

// `labels.require` and `labels.exclude`: label names on a
// spec issue, read by label-filters.mjs. `labels.execute` (rule 11): the
// labels that hand an issue or pull request to this runner.
// `labels.stop` (rule 10) names the stop label, default `avoozl:stopped`.
export const LABELS_KEYS = Object.freeze([
  "require",
  "exclude",
  "execute",
  "stop",
]);
export function labelsOf(value: unknown, id: string) {
  if (
    !record(value) ||
    Object.keys(value).some((key) => !LABELS_KEYS.includes(key))
  )
    fail(
      `Repository ${id} labels may set only require, exclude, execute and stop.`,
    );
  const out: Partial<
    Record<"stop", string> & Record<"require" | "exclude" | "execute", string[]>
  > = {};
  if (value.stop !== undefined) {
    if (typeof value.stop !== "string" || !value.stop || value.stop.length > 50)
      fail(
        `Repository ${id} labels.stop must be one label name of 1–50 characters.`,
      );
    out.stop = value.stop;
  }
  for (const key of ["require", "exclude", "execute"] as const) {
    const names = value[key];
    if (names === undefined) continue;
    if (
      !Array.isArray(names) ||
      names.length > 20 ||
      new Set(names).size !== names.length ||
      names.some(
        (name) => typeof name !== "string" || !name || name.length > 50,
      )
    )
      fail(
        `Repository ${id} labels.${key} must be up to 20 different label names of 1–50 characters.`,
      );
    out[key] = names.map(String);
  }
  return out;
}

function landingOf(value: unknown, id: string) {
  if (value !== "direct" && value !== "pr" && value !== "off")
    fail(`Repository ${id} landing must be direct, pr or off.`);
  return value;
}

// Every key one `repositories` entry, its sandbox, a legacy issue intake entry
// and a legacy Queue entry accept. A test holds
// src/avoozl-config.schema.json to these lists.
export const REPOSITORY_KEYS = Object.freeze([
  "name",
  "root",
  "baseBranch",
  "integrationBranch",
  "worktreeRoot",
  "checks",
  "checksEnv",
  "worktreeHelper",
  "landing",
  "claims",
  "labels",
  "planning",
  "editable",
  "executor",
  "harness",
  "sandbox",
  // The isolation the repository's checks run under (check-isolation.mjs).
  "isolation",
  // Settings > Flow writes a repository's override here; flow.mjs reads and
  // validates it (flowSection), so this list only has to let it through.
  "flow",
]);
export const SANDBOX_KEYS = Object.freeze([
  "writeRoots",
  "allowCommands",
  "network",
  // Loopback ports of the model proxy: every role gets them, even one with
  // no network, or its agent cannot reach its model.
  "modelProxy",
]);
export const PLANNING_REPOSITORY_KEYS = Object.freeze([
  "root",
  "remote",
  "branch",
  "directory",
]);
function repositoryInput(value: unknown, id: string, base: string) {
  if (!record(value)) fail(`Repository ${id} must contain a JSON object.`);
  for (const key of Object.keys(value))
    if (!REPOSITORY_KEYS.includes(key))
      fail(`Unknown repository setting repositories.${id}.${key}.`);
  // The repository's named checks; the older list of argv arrays loads too.
  const checks = checksSetting(value.checks, `Repository ${id} checks`);
  const resolve = (candidate: string) =>
    path.isAbsolute(candidate) ? candidate : path.resolve(base, candidate);
  // Branches reach git as positional arguments; a leading dash is an option.
  const branch = (value: unknown, label: string) => {
    const name = text(value, label);
    if (name.startsWith("-")) fail(`${label} must not start with a dash.`);
    return name;
  };
  return {
    ...(value.name === undefined
      ? {}
      : { name: text(value.name, `Repository ${id} name`) }),
    root: resolve(text(value.root, `Repository ${id} root`)),
    baseBranch: branch(
      value.baseBranch || "main",
      `Repository ${id} base branch`,
    ),
    ...(value.integrationBranch === undefined
      ? {}
      : {
          integrationBranch: branch(
            value.integrationBranch,
            `Repository ${id} integration branch`,
          ),
        }),
    ...(value.worktreeRoot === undefined
      ? {}
      : {
          worktreeRoot: resolve(
            text(value.worktreeRoot, `Repository ${id} worktree root`),
          ),
        }),
    checks: structuredClone(checks),
    ...(value.checksEnv === undefined
      ? {}
      : { checksEnv: envNames(value.checksEnv, id) }),
    ...(value.worktreeHelper === undefined
      ? {}
      : { worktreeHelper: helperHash(value.worktreeHelper, id) }),
    ...(value.landing === undefined
      ? {}
      : { landing: landingOf(value.landing, id) }),
    ...(value.claims === undefined
      ? {}
      : { claims: claimsOf(value.claims, id) }),
    ...(value.labels === undefined
      ? {}
      : { labels: labelsOf(value.labels, id) }),
    planning: Boolean(value.planning),
    editable: value.editable !== false,
    ...executorInput(value, id),
  };
}

// Which executor runs the repository's sessions (R93.5), the harness a
// `process` session uses, and its sandbox (R94.4, R94.4c, R95.6).
function executorInput(value: Obj, id: string) {
  const out: Pick<
    RepositoryRow,
    "executor" | "harness" | "sandbox" | "isolation"
  > = {};
  if (value.executor !== undefined) {
    if (value.executor !== "kirocrew" && value.executor !== "process")
      fail(`Repository ${id} executor must be kirocrew or process.`);
    out.executor = value.executor;
  }
  if (value.harness !== undefined) {
    if (
      typeof value.harness !== "string" ||
      !/^[a-z][a-z0-9-]{0,60}$/.test(value.harness)
    )
      fail(`Repository ${id} harness must name a harness definition.`);
    out.harness = value.harness;
  }
  if (value.sandbox !== undefined) {
    if (!record(value.sandbox))
      fail(`Repository ${id} sandbox must be an object.`);
    for (const key of Object.keys(value.sandbox))
      if (!SANDBOX_KEYS.includes(key))
        fail(`Unknown repository setting repositories.${id}.sandbox.${key}.`);
    const { writeRoots, allowCommands, network, modelProxy } = value.sandbox;
    sandboxWriteRoots(writeRoots);
    sandboxAllowCommands(allowCommands, {
      source: `repositories.${id}.sandbox.allowCommands`,
    });
    sandboxNetwork(network);
    sandboxNetwork(modelProxy, "sandbox.modelProxy");
    out.sandbox = structuredClone(value.sandbox);
  }
  if (value.isolation !== undefined)
    out.isolation = isolationSetting(
      value.isolation,
      `repositories.${id}.isolation`,
    );
  return out;
}

// The executor, isolation, claim and label settings of a stored
// repository, as saved.
const executorSettings = (repository: RepositoryRow) => ({
  ...(repository.executor ? { executor: repository.executor } : {}),
  ...(repository.harness ? { harness: repository.harness } : {}),
  ...(repository.sandbox
    ? { sandbox: structuredClone(repository.sandbox) }
    : {}),
  ...(repository.isolation
    ? { isolation: structuredClone(repository.isolation) }
    : {}),
  ...(Object.keys(repository.claims ?? {}).length
    ? { claims: structuredClone(repository.claims) }
    : {}),
  ...(Object.keys(repository.labels ?? {}).length
    ? { labels: structuredClone(repository.labels) }
    : {}),
});

function repositoriesInput(value: unknown, base: string) {
  if (value === undefined) return {};
  if (!record(value))
    fail("Repositories configuration must contain a JSON object.");
  const result: Record<string, ReturnType<typeof repositoryInput>> = {};
  for (const [id, repository] of Object.entries(value)) {
    if (!/^[a-z][a-z0-9-]{1,60}$/.test(id))
      fail(`Invalid repository ID ${id}.`);
    result[id] = repositoryInput(repository, id, base);
  }
  return sortedRecord(result);
}

// The `github` block's policy, checked, and the GitHub sources of the
// whole file (`intake.sources`) by repository.
function githubInput(github: unknown, whole: Obj = { github }) {
  if (github !== undefined) {
    if (!record(github))
      fail("GitHub configuration must contain a JSON object.");
    // Mode, Project and repository rules (§4.4); applied when read, not here.
    normalizeGitHubPolicy(github);
  }
  return {
    issueIntake: sortedRecord(
      Object.fromEntries(
        githubSources(whole).map((source) => [
          source.repository,
          source.settings,
        ]),
      ),
    ),
  };
}

function planningRepositoryInput(value: unknown, base: string) {
  if (value === undefined || value === null) return null;
  if (!record(value))
    fail("Planning repository configuration must contain a JSON object.");
  for (const key of Object.keys(value))
    if (!PLANNING_REPOSITORY_KEYS.includes(key))
      fail(`Unknown planning repository setting ${key}.`);
  const root = text(value.root, "Planning repository root");
  return {
    root: path.isAbsolute(root) ? root : path.resolve(base, root),
    remote: text(value.remote || "origin", "Planning repository remote"),
    branch: text(
      value.branch || "avoozl-workspace",
      "Planning repository branch",
    ),
    directory: text(value.directory || ".", "Planning repository directory"),
  };
}

// A repository's base branch is set once, on its GitHub settings (Edit
// repository > Landing). The checkout that source runs in lands there, so the
// checkout's own `baseBranch` is read only for a repository with no GitHub
// settings.
function desiredActions(value: Obj, base: string) {
  const repositories = repositoriesInput(value.repositories, base),
    github = githubInput(value.github, value);
  for (const { repository, settings } of githubSources(value)) {
    const branch = objectOf(
      objectOf(objectOf(value.github).repositories)[repository],
    ).baseBranch;
    const row = repositories[String(settings.repositoryId)];
    if (typeof branch === "string" && branch && row) row.baseBranch = branch;
  }
  return {
    repositories,
    github,
    planningRepository: planningRepositoryInput(value.planningRepository, base),
  };
}

function appliedActions(store: Store) {
  const repositories = Object.fromEntries(
      store.list<RepositoryRow>("repositories").map((repository) => [
        repository.id,
        {
          ...(repository.name === undefined ? {} : { name: repository.name }),
          root: repository.root,
          baseBranch: repository.baseBranch || "main",
          ...(repository.integrationBranch
            ? { integrationBranch: repository.integrationBranch }
            : {}),
          ...(repository.worktreeRoot
            ? { worktreeRoot: repository.worktreeRoot }
            : {}),
          checks: structuredClone(repository.checks || []),
          ...(repository.checksEnv
            ? { checksEnv: [...repository.checksEnv] }
            : {}),
          ...(repository.worktreeHelper
            ? { worktreeHelper: repository.worktreeHelper }
            : {}),
          ...(repository.landing ? { landing: repository.landing } : {}),
          ...(repository.claims
            ? { claims: structuredClone(repository.claims) }
            : {}),
          ...(repository.labels
            ? { labels: structuredClone(repository.labels) }
            : {}),
          planning: Boolean(repository.planning),
          editable: repository.editable !== false,
          ...executorSettings(repository),
        },
      ]),
    ),
    issueIntake = Object.fromEntries(
      store.list<IntakeRow>("github_repositories").map((entry) => [
        entry.id,
        {
          repositoryId: entry.repositoryId,
          ...(entry.workspaceRepositoryId &&
          entry.workspaceRepositoryId !== entry.repositoryId
            ? { workspaceRepositoryId: entry.workspaceRepositoryId }
            : {}),
          assignee: entry.assignee,
          enabled: true,
          autoStart: Boolean(entry.autoStart),
          provider: entry.provider || null,
          model: entry.model || null,
        },
      ]),
    ),
    planning = store.getMeta<PlanningRepository>("workspaceRepository");
  return {
    repositories: sortedRecord(repositories),
    github: { issueIntake: sortedRecord(issueIntake) },
    planningRepository: planning
      ? {
          root: planning.root,
          remote: planning.remote || "origin",
          branch: planning.branch || "avoozl-workspace",
          directory: planning.directory,
        }
      : null,
  };
}

function withoutKeys(value: Obj, excluded: string[]) {
  return Object.fromEntries(
    Object.entries(value).filter(([key]) => !excluded.includes(key)),
  );
}

function entryStat(filename: string) {
  try {
    return fs.lstatSync(filename);
  } catch (error) {
    if (error && typeof error === "object" && "code" in error)
      if (error.code === "ENOENT") return null;
    throw error;
  }
}

function assertDirectory(filename: string, label: string) {
  const stat = entryStat(filename);
  if (!stat) fail(`${label} does not exist.`);
  if (stat.isSymbolicLink() || !stat.isDirectory())
    fail(`${label} must be a real directory.`);
}

function assertFile(filename: string) {
  const stat = entryStat(filename);
  if (!stat) fail("Workspace Avoozl configuration does not exist.");
  if (stat.isSymbolicLink() || !stat.isFile())
    fail("Workspace Avoozl configuration must be a regular file.");
}

function readText(filename: string) {
  assertFile(filename);
  const stat = fs.statSync(filename);
  if (stat.size > MAX_CONFIG_BYTES)
    fail("Workspace Avoozl configuration is too large.");
  return fs.readFileSync(filename, "utf8");
}

function parse(text: string, filename: string, { portable = false } = {}): Obj {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch (error) {
    fail(
      `Could not parse workspace Avoozl configuration at ${filename}: ${messageOf(error)}`,
    );
  }
  if (!record(value))
    fail("Workspace Avoozl configuration must contain a JSON object.");
  if (value.version !== 1)
    fail("Unsupported workspace Avoozl configuration version.");
  assertSafeConfig(value, `workspace Avoozl configuration at ${filename}`);
  try {
    assertKnownKeys(value, `workspace Avoozl configuration at ${filename}`);
  } catch (error) {
    fail(messageOf(error));
  }
  validateRoles(value);
  if (portable)
    assertPortableRepositoryConfig(
      value,
      `repository Avoozl configuration at ${filename}`,
    );
  return value;
}

// `.avoozl.json` `conversations`. Only autoArchiveCompleted acts: an
// accepted task's finished runs leave the conversation list. Other keys are
// dropped.
export const CONVERSATION_KEYS = new Set(["autoArchiveCompleted"]);
function conversationInput(
  value: unknown,
): { autoArchiveCompleted?: boolean } | null {
  if (value === undefined) return null;
  if (!record(value))
    fail("Conversation configuration must contain a JSON object.");
  const archive = value.autoArchiveCompleted;
  if ("autoArchiveCompleted" in value && typeof archive !== "boolean")
    fail("Choose whether completed conversations auto-archive.");
  return typeof archive === "boolean" ? { autoArchiveCompleted: archive } : {};
}

export function conversationSettings(store: Pick<Store, "getMeta">) {
  return {
    autoArchiveCompleted:
      store.getMeta<{ autoArchiveCompleted?: boolean }>("conversationSettings")
        ?.autoArchiveCompleted !== false,
  };
}

// The worker's agent and model are in the roles table (Settings › Models,
// R98.7); who merges is each repository's landing block (§4.25).
const DELIVERY_FORM_KEYS = [
  "timeboxMinutes",
  "continueMinutes",
  "continueMaxMinutes",
  "continueAttempts",
  "stallMinutes",
  "waitMaxHours",
  "quotaRetryMinutes",
  "runGateRemindMinutes",
  "runTasks",
  "paceLeadMinutes",
  "retroEveryTasks",
];

export class RepositorySettings {
  store: Store;
  workspaceRoot: string;
  realWorkspaceRoot: string;
  filename: string;
  directory: string;
  files: { repository: string; global?: string };
  sources: { label?: string; filename?: string }[];
  baseRoles: ReturnType<typeof resolveRoles>;
  baseConversationConfigured: boolean;
  baseConversationSettings: { autoArchiveCompleted?: boolean };
  debounceMs: number;
  watchFactory: (
    directory: string,
    listener: (kind: string, name: string | null) => void,
  ) => { close(): void };
  watcher: { close(): void } | null;
  timer: NodeJS.Timeout | null;
  restartBaseline: Obj | null;
  restartRequired: string[];
  applyRequired: string[];
  lastApplied: { at: string; keys: string[]; hash: string } | null;
  // The file this reads and the last load's outcome.
  state: {
    filename: string;
    exists: boolean;
    hash: string | null;
    loadedAt: string | null;
    error: { message: string; at: string } | null;
  };
  constructor(
    store: Store,
    {
      workspaceRoot,
      files = {},
      sources = [],
      baseConfig = {},
      debounceMs = 350,
      watchFactory = fs.watch,
    }: {
      workspaceRoot?: string;
      files?: { repository?: string; global?: string };
      sources?: { label?: string; filename?: string }[];
      baseConfig?: Record<string, unknown>;
      debounceMs?: number;
      watchFactory?: (
        directory: string,
        listener: (kind: string, name: string | null) => void,
      ) => { close(): void };
    } = {},
  ) {
    if (!workspaceRoot) fail("Choose a workspace root.");
    this.store = store;
    this.workspaceRoot = path.resolve(workspaceRoot);
    this.realWorkspaceRoot = fs.realpathSync.native(this.workspaceRoot);
    this.filename =
      files.repository || path.join(this.workspaceRoot, ".avoozl.json");
    this.directory = path.dirname(this.filename);
    this.files = {
      ...files,
      repository: this.filename,
    };
    this.sources = sources;
    validateRoles(baseConfig);
    this.baseRoles = resolveRoles(baseConfig);
    this.baseConversationConfigured = baseConfig.conversations !== undefined;
    this.baseConversationSettings = {
      autoArchiveCompleted: true,
      ...conversationInput(baseConfig.conversations),
    };
    this.debounceMs = debounceMs;
    this.watchFactory = watchFactory;
    this.watcher = null;
    this.timer = null;
    this.restartBaseline = null;
    this.restartRequired = [];
    this.applyRequired = [];
    this.lastApplied =
      store.getMeta<RepositorySettings["lastApplied"]>(
        "repositorySettingsLastApplied",
      ) || null;
    this.state = {
      filename: this.filename,
      exists: false,
      hash: null,
      loadedAt: null,
      error: null,
    };
  }

  assertParents({ create = false } = {}) {
    assertDirectory(this.workspaceRoot, "Workspace root");
    if (!entryStat(this.directory)) {
      if (!create) return false;
      fs.mkdirSync(this.directory, { mode: 0o755 });
    }
    assertDirectory(this.directory, "Repository configuration directory");
    return true;
  }

  readFile(): ReadFile {
    if (!this.assertParents() || !entryStat(this.filename)) {
      return {
        value: { version: 1 },
        text: null,
        hash: null,
        exists: false,
      };
    }
    const text = readText(this.filename);
    return {
      value: parse(text, this.filename, { portable: true }),
      text,
      hash: hash(text),
      exists: true,
    };
  }

  readConfiguration(scope: unknown) {
    if (scope !== "global" && scope !== "repository")
      fail("Choose the global or repository Avoozl configuration.");
    if (scope === "repository") {
      const file = this.readFile();
      return {
        scope,
        filename: this.filename,
        exists: file.exists,
        hash: file.hash,
        text: file.text || JSON.stringify({ version: 1 }, null, 2) + "\n",
      };
    }
    const filename = this.files.global;
    if (!filename) fail("Global Avoozl configuration is unavailable.", 404);
    if (!entryStat(filename))
      return {
        scope,
        filename,
        exists: false,
        hash: null,
        text: JSON.stringify({ version: 1 }, null, 2) + "\n",
      };
    const text = readText(filename);
    parse(text, filename);
    return {
      scope,
      filename,
      exists: true,
      hash: hash(text),
      text,
    };
  }

  updateConfiguration({
    scope,
    text,
    expectedHash,
  }: {
    scope?: unknown;
    text?: unknown;
    expectedHash?: unknown;
  }) {
    if (typeof text !== "string") fail("Configuration JSON is required.");
    if (Buffer.byteLength(text) > MAX_CONFIG_BYTES)
      fail("Avoozl configuration is too large.");
    const current = this.readConfiguration(scope);
    if (expectedHash !== current.hash)
      fail("Avoozl configuration changed; reload before saving.", 409);
    const value = parse(text, current.filename, {
      portable: scope === "repository",
    });
    if (scope === "repository") {
      // Refuse an invalid GitHub policy before it reaches the file.
      githubInput(value.github, value);
      this.write(value, { expectedHash });
      this.reload();
      return {
        ...this.readConfiguration(scope),
        restartRequired: this.metadata().restartRequired,
      };
    }
    const directory = path.dirname(current.filename);
    fs.mkdirSync(directory, { recursive: true, mode: 0o755 });
    assertDirectory(directory, "Global Avoozl configuration directory");
    if (entryStat(current.filename)) assertFile(current.filename);
    const formatted = JSON.stringify(value, null, 2) + "\n",
      pending = path.join(
        directory,
        `.config.json.${process.pid}.${randomUUID()}.pending`,
      ),
      mode = current.exists
        ? fs.statSync(current.filename).mode & 0o777
        : 0o644;
    let descriptor: number | undefined;
    try {
      descriptor = fs.openSync(pending, "wx", mode);
      fs.writeFileSync(descriptor, formatted);
      fs.fsyncSync(descriptor);
      fs.closeSync(descriptor);
      descriptor = undefined;
      if (entryStat(current.filename)) assertFile(current.filename);
      fs.renameSync(pending, current.filename);
    } finally {
      if (descriptor !== undefined) fs.closeSync(descriptor);
      if (entryStat(pending)) fs.unlinkSync(pending);
    }
    return {
      ...this.readConfiguration(scope),
      restartRequired: ["Restart Avoozl to apply global configuration changes"],
    };
  }

  assertWritable() {
    this.readFile();
    return true;
  }

  metadata() {
    const sources = structuredClone(this.sources);
    if (
      this.state.exists &&
      !sources.some(({ filename }) => filename === this.filename)
    )
      sources.push({
        label: "repository Avoozl configuration",
        filename: this.filename,
      });
    return {
      version: 1,
      schemaPath: avoozlConfigSchemaPath,
      files: structuredClone(this.files),
      sources,
      repository: structuredClone(this.state),
      pending: [...new Set([...this.applyRequired, ...this.restartRequired])],
      applyRequired: [...this.applyRequired],
      restartRequired: [...this.restartRequired],
      lastApplied: structuredClone(this.lastApplied),
    };
  }

  reload({ emit = true } = {}) {
    try {
      const file = this.readFile(),
        input = conversationInput(file.value.conversations),
        privileged = privilegedConfiguration(file.value),
        desired = desiredActions(file.value, this.realWorkspaceRoot),
        applied = appliedActions(this.store),
        // `intake` is read on each use (intake.mjs declaredSources), and
        // its GitHub sources are compared under `github` above.
        restartDesired = withoutKeys(privileged, [...APPLY_KEYS, "intake"]);
      // Each repository's `landing.mode` onto its checkouts (§4.25).
      applyLandingModes(this.store, file.value);
      // Each repository's claims and label filters onto its row (§D3, §D5).
      applyRunnerSettings(this.store, file.value);
      if (this.restartBaseline === null)
        this.restartBaseline = structuredClone(restartDesired);
      this.applyRequired = changedTopLevelKeys(applied, desired);
      this.restartRequired = changedTopLevelKeys(
        this.restartBaseline,
        restartDesired,
      );
      if (input || this.baseConversationConfigured || file.exists) {
        const next = { ...this.baseConversationSettings, ...input };
        if (!same(this.store.getMeta("conversationSettings"), next))
          this.store.transaction(() => {
            this.store.setMeta("conversationSettings", next);
            this.store.event(null, "workspace.settings.applied", {
              filename: this.filename,
              hash: file.hash,
            });
          });
      }
      this.state = {
        filename: this.filename,
        exists: file.exists,
        hash: file.hash,
        loadedAt: new Date().toISOString(),
        error: null,
      };
      return this.metadata();
    } catch (error) {
      this.state = {
        ...this.state,
        filename: this.filename,
        error: {
          message: messageOf(error),
          at: new Date().toISOString(),
        },
      };
      if (emit)
        this.store.event(null, "workspace.settings.error", {
          filename: this.filename,
          message: messageOf(error),
        });
      return this.metadata();
    }
  }

  // `avoozl rebuild` (design §4.42): the file's repositories and GitHub
  // sources become rows again, as Add repository stores them. The file is
  // only read. A checkout this machine lacks is skipped and named.
  async restoreRepositories() {
    const desired = desiredActions(
        this.readFile().value,
        this.realWorkspaceRoot,
      ),
      rows: (Repository & Obj)[] = [],
      errors: string[] = [];
    for (const [id, entry] of Object.entries(desired.repositories))
      try {
        rows.push({ ...entry, ...(await repositoryConfig({ id, ...entry })) });
      } catch (error) {
        errors.push(`Repository ${id}: ${messageOf(error)}`);
      }
    const sources = Object.entries(desired.github.issueIntake);
    this.store.transaction(() => {
      for (const row of rows) this.store.put("repositories", row);
      for (const [id, settings] of sources)
        this.store.put("github_repositories", {
          ...parseRepository(id),
          id,
          ...settings,
          activeMachine: machineIdentity(this.store).id,
        });
    });
    this.reload();
    return {
      repositories: rows.map((row) => row.id),
      github: sources.map(([id]) => id),
      ...(errors.length ? { errors } : {}),
    };
  }

  write(value: Obj, { expectedHash }: { expectedHash?: unknown } = {}) {
    this.assertParents({ create: true });
    const before = this.readFile();
    if (expectedHash !== undefined && expectedHash !== before.hash)
      fail(
        "Workspace Avoozl configuration changed; reload before saving.",
        409,
      );
    assertSafeConfig(
      value,
      `workspace Avoozl configuration at ${this.filename}`,
    );
    assertPortableRepositoryConfig(
      value,
      `repository Avoozl configuration at ${this.filename}`,
    );
    validateContentRules(value.contentRules);
    validateRoles(value);
    validateRoles({ roles: mergeRoles(this.baseRoles, resolveRoles(value)) });
    validateLanes(value.lanes);
    try {
      validateActivitySettings(value.activity);
      flowPolicy(value);
      deliveryPolicy(value);
    } catch (error) {
      fail(messageOf(error));
    }
    const text = formatJson(value);
    if (Buffer.byteLength(text) > MAX_CONFIG_BYTES)
      fail("Workspace Avoozl configuration is too large.");
    const pending = path.join(
      this.directory,
      `.${path.basename(this.filename)}.${process.pid}.${randomUUID()}.pending`,
    );
    const mode = before.exists
      ? fs.statSync(this.filename).mode & 0o777
      : 0o644;
    let descriptor: number | undefined;
    try {
      descriptor = fs.openSync(pending, "wx", mode);
      fs.writeFileSync(descriptor, text);
      fs.fsyncSync(descriptor);
      fs.closeSync(descriptor);
      descriptor = undefined;
      this.assertParents();
      if (entryStat(this.filename)) assertFile(this.filename);
      fs.renameSync(pending, this.filename);
      let directory: number | undefined;
      try {
        directory = fs.openSync(this.directory, "r");
        fs.fsyncSync(directory);
      } catch {}
      if (directory !== undefined) fs.closeSync(directory);
    } finally {
      if (descriptor !== undefined) fs.closeSync(descriptor);
      if (entryStat(pending)) fs.unlinkSync(pending);
    }
    return { text, hash: hash(text) };
  }

  // The `github` policy keys of this file (design §4.4) for the Settings view.
  readGitHubSettings() {
    const file = this.readFile(),
      github = record(file.value.github) ? file.value.github : {};
    return {
      filename: this.filename,
      exists: file.exists,
      hash: file.hash,
      github: policySection(
        Object.fromEntries(
          POLICY_KEYS.filter((key) => Object.hasOwn(github, key)).map((key) => [
            key,
            github[key],
          ]),
        ),
      ),
    };
  }

  // Replaces the policy keys of `github` and keeps every other key. The
  // whole block is validated before the file is written.
  updateGitHubSettings({
    github,
    expectedHash,
  }: {
    github?: unknown;
    expectedHash?: unknown;
  } = {}) {
    const section = policySection(github),
      before = this.readFile();
    if (expectedHash !== before.hash)
      fail("Avoozl configuration changed; reload before saving.", 409);
    const value = this.updateValue(before),
      next = Object.fromEntries(
        Object.entries(record(value.github) ? value.github : {}).filter(
          ([key]) => !POLICY_KEYS.includes(key),
        ),
      );
    Object.assign(next, section);
    githubInput(next, { ...value, github: next });
    if (Object.keys(next).length) value.github = next;
    else delete value.github;
    this.write(value, { expectedHash: before.hash });
    return this.readGitHubSettings();
  }

  // Settings > Flow (§8.4): the workspace's `flow` and each repository's
  // override (`repositories.<id>.flow`).
  readFlowSettings() {
    const file = this.readFile(),
      repositories = record(file.value.repositories)
        ? file.value.repositories
        : {};
    return {
      filename: this.filename,
      exists: file.exists,
      hash: file.hash,
      flow: record(file.value.flow) ? structuredClone(file.value.flow) : {},
      repositories: Object.fromEntries(
        Object.entries(repositories).flatMap(([id, p]) =>
          record(p) && record(p.flow) ? [[id, structuredClone(p.flow)]] : [],
        ),
      ),
    };
  }

  // Replace the workspace's `flow` (or one repository's override) whole,
  // with an expected hash so a stale edit fails instead of overwriting.
  updateFlowSettings({
    flow,
    repository = null,
    expectedHash,
  }: {
    flow?: unknown;
    repository?: unknown;
    expectedHash?: unknown;
  } = {}) {
    const before = this.readFile();
    if (expectedHash !== before.hash)
      fail("Avoozl configuration changed; reload before saving.", 409);
    if (!record(flow)) fail("Give the flow settings as an object.");
    const given = flow,
      value = this.updateValue(before);
    // Settings > Flow does not edit `verify` (protected paths, check
    // timeouts), so a save without it keeps the file's own.
    const kept = (old: unknown): Obj =>
      given.verify === undefined && record(old) && record(old.verify)
        ? { ...given, verify: old.verify }
        : given;
    if (repository) {
      const entry = objectOf(value.repositories)[String(repository)];
      if (!record(entry))
        fail(
          `Repository ${repository} is not in .avoozl.json repositories.`,
          404,
        );
      const next = kept(entry.flow);
      if (Object.keys(next).length) entry.flow = next;
      else delete entry.flow;
    } else {
      const next = kept(value.flow);
      if (Object.keys(next).length) value.flow = next;
      else delete value.flow;
    }
    this.write(value, { expectedHash: before.hash });
    return this.readFlowSettings();
  }

  // Settings > Models: the roles table (R98.6), each role's harness,
  // agent and model, with the older keys read in (R98.8).
  readModelSettings() {
    const file = this.readFile();
    return {
      filename: this.filename,
      exists: file.exists,
      hash: file.hash,
      roles: mergeRoles(this.baseRoles, resolveRoles(file.value)),
    };
  }

  // Replace the table whole. An empty table removes `roles`.
  updateModelSettings({
    roles = {},
    expectedHash,
  }: {
    roles?: Record<string, unknown>;
    expectedHash?: string | null;
  } = {}) {
    const before = this.readFile();
    if (expectedHash !== before.hash)
      fail("Avoozl configuration changed; reload before saving.", 409);
    const checked = validateRoles({ roles });
    for (const role of Object.keys(checked))
      if (!Object.keys(checked[role] ?? {}).length) delete checked[role];
    const value = this.updateValue(before);
    if (Object.keys(checked).length) value.roles = checked;
    else delete value.roles;
    this.write(value, { expectedHash: before.hash });
    return this.readModelSettings();
  }

  // Settings > General: how long the activity log keeps rows (§4.19).
  readActivitySettings() {
    const file = this.readFile();
    return {
      filename: this.filename,
      exists: file.exists,
      hash: file.hash,
      retentionDays: activityRetention(file.value),
      default: DEFAULT_RETENTION_DAYS,
    };
  }

  // null clears the key, so the default applies again.
  updateActivitySettings({
    retentionDays,
    expectedHash,
  }: {
    retentionDays?: unknown;
    expectedHash?: unknown;
  } = {}) {
    const before = this.readFile();
    if (expectedHash !== before.hash)
      fail("Avoozl configuration changed; reload before saving.", 409);
    const value = this.updateValue(before);
    if (retentionDays === null || retentionDays === undefined)
      delete value.activity;
    else value.activity = { ...objectOf(value.activity), retentionDays };
    try {
      validateActivitySettings(value.activity);
    } catch (error) {
      fail(messageOf(error));
    }
    this.write(value, { expectedHash: before.hash });
    return this.readActivitySettings();
  }

  // Settings > Autopilot: whether the delivery block is set, and the
  // workspace's landing.pr (R119.1). Other delivery keys are kept as they are.
  readDeliverySettings() {
    const file = this.readFile(),
      delivery = record(file.value.delivery) ? file.value.delivery : {};
    return {
      filename: this.filename,
      exists: file.exists,
      hash: file.hash,
      on: record(file.value.delivery),
      landingPr: record(file.value.landing)
        ? (file.value.landing.pr ?? null)
        : null,
      landingEarlyReview: record(file.value.landing)
        ? (file.value.landing.earlyReview ?? null)
        : null,
      delivery: Object.fromEntries(
        DELIVERY_FORM_KEYS.filter((key) => key in delivery).map((key) => [
          key,
          delivery[key],
        ]),
      ),
    };
  }

  // `turnOn: true` writes an empty `delivery` section first (every key at
  // its default), so Settings > Autopilot can turn Autopilot on with one
  // save. `landingPr` sets the workspace's landing.pr; null removes it.
  updateDeliverySettings({
    delivery,
    expectedHash,
    turnOn,
    landingPr,
    landingEarlyReview,
  }: {
    delivery?: unknown;
    expectedHash?: unknown;
    turnOn?: unknown;
    landingPr?: unknown;
    landingEarlyReview?: unknown;
  } = {}): ReturnType<RepositorySettings["readDeliverySettings"]> {
    const before = this.readFile();
    if (expectedHash !== before.hash)
      fail("Avoozl configuration changed; reload before saving.", 409);
    if (landingPr !== undefined || landingEarlyReview !== undefined) {
      if (landingPr != null && !PR_MODES.some((mode) => mode === landingPr))
        fail("landing.pr must be draft, ready or auto.");
      if (landingEarlyReview != null && typeof landingEarlyReview !== "boolean")
        fail("landing.earlyReview must be true or false.");
      const value = this.updateValue(before),
        landing = { ...(record(value.landing) ? value.landing : {}) };
      if (landingPr === null) delete landing.pr;
      else if (landingPr !== undefined) landing.pr = landingPr;
      if (landingEarlyReview === null) delete landing.earlyReview;
      else if (landingEarlyReview !== undefined)
        landing.earlyReview = landingEarlyReview;
      if (Object.keys(landing).length) value.landing = landing;
      else delete value.landing;
      this.write(value, { expectedHash: before.hash });
      if (delivery === undefined) return this.readDeliverySettings();
      return this.updateDeliverySettings({
        delivery,
        turnOn,
        expectedHash: this.readFile().hash,
      });
    }
    if (!record(delivery)) fail("Give the delivery settings as an object.");
    for (const key of Object.keys(delivery))
      if (!DELIVERY_FORM_KEYS.includes(key))
        fail(`delivery.${key} is not set here.`);
    const value = this.updateValue(before);
    if (!record(value.delivery) && turnOn === true) value.delivery = {};
    if (!record(value.delivery))
      fail(
        "Autopilot is off in .avoozl.json; turn it on before changing these.",
        409,
      );
    const next = { ...value.delivery };
    for (const key of DELIVERY_FORM_KEYS)
      if (delivery[key] === undefined || delivery[key] === null)
        delete next[key];
      else next[key] = delivery[key];
    // The tick's own check, so a save never leaves a policy it refuses.
    try {
      deliveryPolicy({ ...value, delivery: next });
    } catch (error) {
      fail(messageOf(error));
    }
    value.delivery = next;
    this.write(value, { expectedHash: before.hash });
    return this.readDeliverySettings();
  }

  // Let the tick run it (worker-paths WP1.3): remove the old
  // `delivery.runner` key, so a workspace a conductor drove is started by
  // the tick from now on. Refused when the file moved since it was read.
  removeDeliveryRunner({ expectedHash }: { expectedHash?: unknown } = {}) {
    const before = this.readFile();
    if (expectedHash !== before.hash)
      fail("Avoozl configuration changed; reload before saving.", 409);
    const value = this.updateValue(before);
    if (!record(value.delivery) || value.delivery.runner === undefined)
      fail(
        "delivery.runner is not set; the tick already runs this workspace.",
        409,
      );
    const { runner, ...rest } = value.delivery;
    void runner;
    value.delivery = rest;
    this.write(value, { expectedHash: before.hash });
    return this.readFile();
  }

  // Settings > Content rules: replace `contentRules.sets`. `options` are the
  // plugin ids a set may name, so a save never leaves a policy the guard
  // reads as invalid (which would block every write).
  updateContentRules(
    { sets, expectedHash }: { sets?: unknown; expectedHash?: unknown } = {},
    { pluginIds = null }: { pluginIds?: string[] | null } = {},
  ) {
    const before = this.readFile();
    if (expectedHash !== before.hash)
      fail("Avoozl configuration changed; reload before saving.", 409);
    if (!Array.isArray(sets)) fail("Give the list of rule sets.");
    const value = this.updateValue(before);
    validateContentRules({ sets }, { pluginIds });
    if (sets.length) value.contentRules = { sets };
    else delete value.contentRules;
    const written = this.write(value, { expectedHash: before.hash });
    return { hash: written?.hash ?? this.readFile().hash };
  }

  updateConversationSettings(input: Obj = {}) {
    const before = this.readFile(),
      next = {
        ...conversationSettings(this.store),
        ...conversationInput(
          "autoArchiveCompleted" in input
            ? { autoArchiveCompleted: input.autoArchiveCompleted }
            : {},
        ),
      },
      value = this.updateValue(before);
    value.version = 1;
    value.conversations = next;
    const written = this.write(value, {
      expectedHash: Object.hasOwn(input, "expectedHash")
        ? input.expectedHash
        : before.hash,
    });
    this.reload();
    return {
      settings: next,
      configuration: {
        ...this.metadata().repository,
        hash: written.hash,
      },
    };
  }

  updateExecutionRepository(repository: RepositoryRow) {
    const before = this.readFile(),
      value = this.updateValue(before),
      repositories = objectOf(value.repositories);
    value.version = 1;
    value.repositories = repositories;
    // `landing` here is the older key of the repository's `landing.mode`
    // (§4.25): kept as the file has it, never written from the row.
    const old = objectOf(repositories[repository.id]).landing;
    repositories[repository.id] = {
      ...(repository.name ? { name: repository.name } : {}),
      root: this.portablePath(repository.root),
      baseBranch: repository.baseBranch || "main",
      ...(repository.integrationBranch
        ? { integrationBranch: repository.integrationBranch }
        : {}),
      ...(repository.worktreeRoot
        ? { worktreeRoot: this.portablePath(repository.worktreeRoot) }
        : {}),
      checks: structuredClone(repository.checks || []),
      ...(repository.checksEnv ? { checksEnv: [...repository.checksEnv] } : {}),
      ...(repository.worktreeHelper
        ? { worktreeHelper: repository.worktreeHelper }
        : {}),
      ...(old === undefined ? {} : { landing: old }),
      planning: Boolean(repository.planning),
      editable: repository.editable !== false,
      ...executorSettings(repository),
    };
    return this.writeApplied(value, before.hash, ["repositories"]);
  }

  removeExecutionRepository(id: string) {
    const before = this.readFile(),
      value = this.updateValue(before);
    value.version = 1;
    if (record(value.repositories)) {
      delete value.repositories[id];
      if (!Object.keys(value.repositories).length) delete value.repositories;
    }
    return this.writeApplied(value, before.hash, ["repositories"]);
  }

  // A GitHub source for `entry`, a github_repositories record (§4.39).
  updateGitHubIssueIntake(entry: Intake) {
    const before = this.readFile(),
      value = this.updateValue(before);
    value.version = 1;
    writeGitHubSources(value, {
      upsert: { repository: entry.id, settings: entry },
    });
    return this.writeApplied(value, before.hash, ["github"]);
  }

  updateUnifiedRepository({
    id,
    previousRepository,
    repository,
    issueIntake,
  }: {
    id: string;
    previousRepository?: string | null;
    repository: RepositoryRow | null;
    issueIntake: Intake | null;
  }) {
    const before = this.readFile(),
      value = this.updateValue(before);
    value.version = 1;
    if (record(value.repositories)) delete value.repositories[id];
    if (repository) {
      const repositories = objectOf(value.repositories);
      value.repositories = repositories;
      repositories[id] = {
        ...(repository.name ? { name: repository.name } : {}),
        root: this.portablePath(repository.root),
        baseBranch: repository.baseBranch || "main",
        ...(repository.integrationBranch
          ? { integrationBranch: repository.integrationBranch }
          : {}),
        ...(repository.worktreeRoot
          ? { worktreeRoot: this.portablePath(repository.worktreeRoot) }
          : {}),
        checks: structuredClone(repository.checks || []),
        ...(repository.checksEnv
          ? { checksEnv: [...repository.checksEnv] }
          : {}),
        ...(repository.worktreeHelper
          ? { worktreeHelper: repository.worktreeHelper }
          : {}),
        planning: Boolean(repository.planning),
        editable: repository.editable !== false,
        ...executorSettings(repository),
      };
    }
    writeGitHubSources(value, {
      upsert: issueIntake
        ? { repository: issueIntake.id, settings: issueIntake }
        : null,
      remove: previousRepository ? [previousRepository] : [],
    });
    if (!Object.keys(objectOf(value.repositories)).length)
      delete value.repositories;
    return this.writeApplied(value, before.hash, ["repositories", "github"]);
  }

  removeUnifiedRepository(repository: Pick<RepositoryRow, "id" | "github">) {
    return this.updateUnifiedRepository({
      id: repository.id,
      previousRepository: repository.github,
      repository: null,
      issueIntake: null,
    });
  }

  updatePlanningRepository(configuration: PlanningRepository) {
    const before = this.readFile(),
      value = this.updateValue(before);
    value.version = 1;
    value.planningRepository = {
      root: this.portablePath(configuration.root),
      remote: configuration.remote || "origin",
      branch: configuration.branch || "avoozl-workspace",
      directory: configuration.directory,
    };
    return this.writeApplied(value, before.hash, ["planningRepository"]);
  }

  writeApplied(value: Obj, expectedHash: string | null, keys: string[]) {
    const written = this.write(value, { expectedHash });
    this.lastApplied = {
      at: new Date().toISOString(),
      keys: [...new Set(keys)].sort(),
      hash: written.hash,
    };
    this.store.setMeta("repositorySettingsLastApplied", this.lastApplied);
    this.reload();
    return {
      configuration: {
        ...this.metadata().repository,
        hash: written.hash,
      },
      status: {
        pending: [...this.metadata().pending],
        applyRequired: [...this.metadata().applyRequired],
        restartRequired: [...this.metadata().restartRequired],
        lastApplied: structuredClone(this.lastApplied),
      },
    };
  }

  portablePath(value: string) {
    let absolute = path.resolve(value);
    if (
      absolute === this.workspaceRoot ||
      absolute.startsWith(this.workspaceRoot + path.sep)
    )
      absolute =
        this.realWorkspaceRoot + absolute.slice(this.workspaceRoot.length);
    else if (entryStat(absolute)) absolute = fs.realpathSync.native(absolute);
    const relative = path.relative(this.realWorkspaceRoot, absolute);
    if (path.isAbsolute(relative))
      fail(
        "Repository configuration cannot contain an absolute machine path. Put machine-local paths in ~/.config/avoozl/config.json.",
      );
    return relative || ".";
  }

  updateValue(before: ReadFile): Obj {
    const value = structuredClone(before.value);
    value.version = 1;
    value.$schema = savedSchemaUrl(value.$schema, REPOSITORY_CONFIG_SCHEMA_URL);
    if (before.exists) return value;
    const applied = appliedActions(this.store);
    if (Object.keys(applied.repositories).length)
      value.repositories = Object.fromEntries(
        Object.entries(applied.repositories).map(([id, repository]) => [
          id,
          {
            ...repository,
            root: this.portablePath(repository.root),
            ...(repository.worktreeRoot
              ? { worktreeRoot: this.portablePath(repository.worktreeRoot) }
              : {}),
          },
        ]),
      );
    for (const [repository, settings] of Object.entries(
      applied.github.issueIntake,
    ))
      writeGitHubSources(value, { upsert: { repository, settings } });
    if (applied.planningRepository)
      value.planningRepository = {
        ...applied.planningRepository,
        root: this.portablePath(applied.planningRepository.root),
      };
    return value;
  }

  watch() {
    if (this.watcher) return () => this.close();
    this.assertParents({ create: true });
    this.reload();
    this.watcher = this.watchFactory(this.directory, (_kind, name) => {
      if (String(name || "") !== path.basename(this.filename)) return;
      clearTimeout(this.timer ?? undefined);
      this.timer = setTimeout(() => this.reload(), this.debounceMs);
      this.timer.unref?.();
    });
    return () => this.close();
  }

  close() {
    clearTimeout(this.timer ?? undefined);
    this.timer = null;
    this.watcher?.close();
    this.watcher = null;
  }
}
