// Who signs Avoozl in to GitHub (plugin-credentials §D3, §D4, §D8). For each
// owner on a host: the credentials plugin that claims it, else `env`
// (AVOOZL_GITHUB_TOKEN), else `gh`. An owner a plugin claims never falls
// back to `env` or `gh`. Tokens live in this process's memory only: never
// on disk, in the store, a log, an error or a child's environment.
import { execFile } from "node:child_process";
import path from "node:path";
import { checkTokenReply } from "../plugins/plugin-contract.ts";
import { recordActivity } from "../store/activity-log.ts";
import { fail, type Store } from "../store/store.ts";
import {
  PluginProcess,
  SECRET_VALUE,
  contentHash,
  inspectPlugins,
  listeningSockets,
  pluginSettingsPath,
  readPluginSettings,
  writePluginSettings,
  type InspectedPlugin,
  type PluginSettings as SharedSettings,
} from "../plugins/plugins.ts";
import { jobOf, type Permissions, permissionText } from "./github-jobs.ts";
export { tokenTransportAllowed } from "./github-jobs.ts";

const CALL_TIMEOUT_MS = 20_000;
const GH_TIMEOUT_MS = 5000;
const HOUR_MS = 60 * 60 * 1000;
const EARLY_MS = 5 * 60 * 1000;
const REHASH_MS = 10 * 60 * 1000;
const RESTART_MS = 60 * 1000;
const MAX_REASON = 500;
export const BUILT_IN = ["env", "gh"];

// Which hosts and owners a credentials plugin signs in for.
interface CredentialClaim {
  hosts?: string[];
  owners?: string[];
}
// A plugin, as inspectPlugins reports what credentials read of it.
type CredentialPlugin = InspectedPlugin;
// This machine's plugins.json.
type PluginSettings = SharedSettings;
// Who serves one owner: a provider, or why none can.
interface Choice {
  provider: string | null;
  plugin?: CredentialPlugin;
  refusal?: string;
  clash?: string[];
}
// What a provider gives for one call.
interface Minted {
  token: string;
  login?: string | null;
  person?: string | null;
  granted: "all" | Permissions;
  broader?: boolean;
  expiresAt?: string | null;
}
// A token held for one provider, host, scope and permission set.
type CachedToken = Minted & {
  provider: string | null;
  host: string;
  repository: string | null;
  owner?: string | null;
  job: string;
  key: string;
  at: number;
};
// One refused token call, as Needs you shows it.
interface Failure {
  key: string;
  provider: string | null;
  host: string;
  owner?: string | null;
  job: string;
  reason: string;
  clash?: string[] | null;
  at?: string;
}
// One new token, as Activity records it.
interface Made {
  provider: string | null;
  host: string;
  job: string;
  repository: string | null;
  owner?: string | null;
  login?: string | null;
  granted?: "all" | Permissions;
  broader?: boolean;
  expiresAt?: string | null;
}
// What each credentials event hands its listeners.
interface Events {
  token: Made;
  failure: Failure;
  success: { key: string };
}
// Let a pipe (a socket at run time) not hold the process open.
const unref = (stream: object) => {
  if ("unref" in stream && typeof stream.unref === "function") stream.unref();
};
const messageOf = (error: unknown) =>
  error instanceof Error ? error.message : String(error);

// The GitHub host Avoozl talks to: github.com for api.github.com, else the
// host (and port) of AVOOZL_GIT_URL or GITHUB_API_URL.
function githubHost(apiUrl: string, gitUrl: string | undefined) {
  if (/^https:\/\/api\.github\.com\/?$/.test(apiUrl || "")) return "github.com";
  try {
    return new URL(gitUrl || apiUrl).host.toLowerCase();
  } catch {
    return "github.com";
  }
}

class CredentialError extends Error {
  status: number;
  credentials: { key: string | null; provider: string | null };
  constructor(
    message: string,
    {
      status = 503,
      key = null,
      provider = null,
    }: { status?: number; key?: string | null; provider?: string | null } = {},
  ) {
    super(message);
    this.status = status;
    this.credentials = { key, provider };
  }
}

// Every token held, and every credential-looking value, becomes [redacted];
// then the text is cut to 500 characters (PC11.4).
const held = new Set<string>();
export function redact(text: unknown, max = MAX_REASON) {
  let value = String(text ?? "");
  for (const token of held)
    if (token) value = value.split(token).join("[redacted]");
  for (const pattern of SECRET_VALUE)
    value = value.replace(new RegExp(pattern.source, "g"), "[redacted]");
  return value.length > max ? value.slice(0, max - 1) + "…" : value;
}

const lower = (value: unknown) => String(value || "").toLowerCase();

// The plugins that claim `owner` on `host` (D3 step 1), from this machine's
// plugins.json. A plugin with no approval here claims nothing; a disabled
// one neither. A changed, missing or broken one still claims.
function claimsFor(plugins: CredentialPlugin[], host: string, owner: string) {
  const wanted = lower(owner);
  return plugins.filter((plugin) => {
    if (plugin.source !== "machine" || plugin.state === "disabled")
      return false;
    if (!plugin.approval && plugin.state !== "approved") return false;
    const claim = plugin.credentials ?? plugin.approval?.credentials;
    if (
      !claim ||
      !(plugin.provides ?? plugin.approval?.provides ?? []).includes(
        "credentials",
      )
    )
      return false;
    if (!claim.hosts?.includes(host)) return false;
    return !claim.owners || claim.owners.some((name) => lower(name) === wanted);
  });
}

// The reasons credentials plugins cannot be used, such as one declared in
// .avoozl.json (PC2.2), for `avoozl check`.
export function credentialsProblems(
  options: Parameters<typeof inspectPlugins>[0],
) {
  const plugins: CredentialPlugin[] = inspectPlugins(options);
  return plugins
    .filter(
      (plugin) =>
        plugin.state === "invalid" && plugin.provides?.includes("credentials"),
    )
    .map((plugin) => plugin.reason);
}

// Settings › Plugins **Use this one** (PC2.5, PC2.6): which credentials
// plugin serves `host` where two or more claim one owner. A person's act.
export function pickCredentials(
  options: Parameters<typeof inspectPlugins>[0] & { settingsFile: string },
  { host, id }: { host?: unknown; id?: unknown } = {},
) {
  if (typeof host !== "string" || !host) fail("Name the host.");
  const plugins: CredentialPlugin[] = inspectPlugins(options),
    plugin = plugins.find((p) => p.id === id);
  if (!plugin) fail(`Plugin ${id} is not declared.`, 404);
  const claim = plugin.credentials ?? plugin.approval?.credentials;
  if (!claim?.hosts?.includes(host))
    fail(`Plugin ${id} does not sign Avoozl in to ${host}.`, 409);
  const settings: PluginSettings = readPluginSettings(options.settingsFile);
  settings.credentialsPick = {
    ...(settings.credentialsPick || {}),
    [host]: plugin.id,
  };
  writePluginSettings(options.settingsFile, settings);
  return { host, id };
}

// The provider for one owner (D3): {provider, plugin} or {refusal}.
function chooseProvider({
  plugins,
  settings,
  host,
  owner,
  env,
}: {
  plugins: CredentialPlugin[];
  settings: PluginSettings;
  host: string;
  owner: string | null | undefined;
  env: NodeJS.ProcessEnv;
}): Choice {
  const claims = owner ? claimsFor(plugins, host, owner) : [];
  if (claims.length > 1) {
    const picked = settings.credentialsPick?.[host];
    const plugin = claims.find((p) => p.id === picked);
    if (!plugin)
      return {
        refusal: `${claims.map((p) => p.id).join(" and ")} both claim ${owner} on ${host}. Pick one in Settings › Plugins.`,
        clash: claims.map((p) => p.id),
        provider: null,
      };
    return usable(plugin, owner);
  }
  if (claims.length === 1) return usable(claims[0], owner);
  return { provider: env.AVOOZL_GITHUB_TOKEN?.trim() ? "env" : "gh" };
}

function usable(plugin: CredentialPlugin, owner?: string | null): Choice {
  if (plugin.state === "approved") return { provider: plugin.id, plugin };
  return {
    provider: plugin.id,
    refusal: `Approve ${plugin.id} again; GitHub work for ${owner} waits. (${plugin.reason || plugin.state})`,
  };
}

// The token's login, from GitHub's GET /user (built-in providers, PC3.4).
async function userLogin(
  fetchImpl: typeof fetch,
  apiUrl: string,
  token: string,
) {
  let response: Response;
  try {
    response = await fetchImpl(new URL(apiUrl.replace(/\/$/, "") + "/user"), {
      headers: {
        Authorization: "Bearer " + token,
        Accept: "application/vnd.github+json",
        "User-Agent": "avoozl",
      },
      signal: AbortSignal.timeout(CALL_TIMEOUT_MS),
    });
  } catch (error) {
    throw new CredentialError(`GitHub is unreachable: ${messageOf(error)}`);
  }
  if (response.status === 401)
    throw new CredentialError("GitHub refused the token (401).");
  if (!response.ok) return null;
  // GitHub's GET /user answer.
  const body: unknown = await response.json().catch(() => null),
    login = body && typeof body === "object" && "login" in body && body.login;
  return typeof login === "string" ? login : null;
}

const SIGN_IN = "Run `gh auth login`, or set AVOOZL_GITHUB_TOKEN.";

// `ghCommand` is "gh", or [program, ...arguments] that stands in for it.
function ghToken(
  host: string,
  { env, ghCommand }: { env: NodeJS.ProcessEnv; ghCommand: string | string[] },
) {
  const [program, ...first] =
    typeof ghCommand === "string" ? [ghCommand] : ghCommand;
  return new Promise<string>((resolve, reject) =>
    execFile(
      program,
      [...first, "auth", "token", "--hostname", host],
      { encoding: "utf8", timeout: GH_TIMEOUT_MS, env, windowsHide: true },
      (error, stdout) => {
        const token = String(stdout || "").trim();
        if (error || !token) reject(new CredentialError(SIGN_IN));
        else resolve(token);
      },
    ),
  );
}

// The credentials child of one plugin, kept for this process's life (D4).
class CredentialChild {
  plugin: CredentialPlugin;
  timeoutMs: number;
  checkListeners: typeof listeningSockets;
  guard: boolean;
  process: PluginProcess | null;
  hashedAt: number;
  startedAt: number;
  constructor(
    plugin: CredentialPlugin,
    {
      timeoutMs,
      checkListeners,
      guard,
    }: {
      timeoutMs: number;
      checkListeners: typeof listeningSockets;
      guard: boolean;
    },
  ) {
    this.plugin = plugin;
    this.timeoutMs = timeoutMs;
    this.checkListeners = checkListeners;
    this.guard = guard;
    this.process = null;
    this.hashedAt = 0;
    this.startedAt = 0;
  }
  same(plugin: CredentialPlugin) {
    return plugin.hash === this.plugin.hash && plugin.state === "approved";
  }
  async call(params: Record<string, unknown>) {
    const plugin = this.plugin;
    if (
      plugin.entry?.git === undefined &&
      Date.now() - this.hashedAt > REHASH_MS
    ) {
      let now;
      try {
        now = contentHash(plugin.location);
      } catch (error) {
        this.stop();
        throw new CredentialError(
          `${plugin.id} cannot be read: ${messageOf(error)}`,
        );
      }
      if (now !== plugin.hash) {
        this.stop();
        throw new CredentialError(
          `${plugin.id} changed after it was approved; approve it again.`,
        );
      }
      this.hashedAt = Date.now();
    }
    if (this.process?.broken) {
      if (Date.now() - this.startedAt < RESTART_MS)
        throw new CredentialError(`${plugin.id} ${this.process.broken}`);
      this.process = null;
    }
    if (!this.process) {
      const location = plugin.location,
        entry = plugin.manifest?.credentials?.entry;
      if (!location || !entry)
        throw new CredentialError(`${plugin.id} names no credentials entry.`);
      this.startedAt = Date.now();
      this.process = new PluginProcess(plugin, {
        timeoutMs: this.timeoutMs,
        deadline: Number.POSITIVE_INFINITY,
        guard: this.guard,
        checkListeners: this.checkListeners,
      });
      // Kept for the process's life, but never what keeps it alive: a CLI
      // command exits when its work is done. A call's own timeout timer
      // holds the process open while that call waits.
      const { child } = this.process;
      child.unref();
      unref(child.stdin);
      unref(child.stdout);
      await this.process
        .request("hello", {
          entry: path.join(location, entry),
          config: plugin.entry?.config ?? {},
          kind: "credentials",
        })
        .catch((error: unknown) => {
          throw new CredentialError(`${plugin.id} ${messageOf(error)}`);
        });
    }
    try {
      return await this.process.request("credentials.token", params);
    } catch (error) {
      throw new CredentialError(
        `${plugin.id} refused: ${messageOf(error).replace(/^failed: /, "")}`,
      );
    }
  }
  stop() {
    const child = this.process;
    this.process = null;
    child?.close().catch(() => {});
  }
}

// This machine's providers, for one host. Tests pass `plugins` (a list as
// inspectPlugins returns) or a settings file, a fake `fetch` and `env`.
export function machineCredentials({
  settingsFile = pluginSettingsPath(),
  apiUrl = process.env.GITHUB_API_URL || "https://api.github.com",
  gitUrl = process.env.AVOOZL_GIT_URL,
  fetch: fetchImpl = globalThis.fetch,
  env = process.env,
  ghCommand = "gh",
  timeoutMs = CALL_TIMEOUT_MS,
  guard = true,
  checkListeners = listeningSockets,
  plugins: listPlugins = () =>
    inspectPlugins({ workspaceRoot: null, settingsFile }),
  settings: readSettings = () => readPluginSettings(settingsFile),
  now = Date.now,
}: {
  settingsFile?: string;
  apiUrl?: string;
  gitUrl?: string;
  fetch?: typeof fetch;
  env?: NodeJS.ProcessEnv;
  // "gh", or [program, ...arguments] that stands in for it.
  ghCommand?: string | string[];
  timeoutMs?: number;
  guard?: boolean;
  checkListeners?: typeof listeningSockets;
  plugins?: () => ReturnType<typeof inspectPlugins>;
  settings?: () => ReturnType<typeof readPluginSettings>;
  now?: () => number;
} = {}) {
  const host = githubHost(apiUrl, gitUrl),
    cache = new Map<string, CachedToken>(),
    inflight = new Map<string, Promise<CachedToken>>(),
    children = new Map<string, CredentialChild>(),
    listeners: { [E in keyof Events]: ((event: Events[E]) => void)[] } = {
      token: [],
      failure: [],
      success: [],
    };
  let inspected: {
    plugins: CredentialPlugin[];
    settings: PluginSettings;
    at: number;
    signature?: string;
  } | null = null;

  const inspect = () => {
    const plugins: CredentialPlugin[] = listPlugins();
    // A changed, disabled or removed plugin stops and drops its tokens
    // before the next call (PC11.6).
    for (const [id, child] of children) {
      const plugin = plugins.find((p) => p.id === id);
      if (!plugin || !child.same(plugin)) {
        child.stop();
        children.delete(id);
        for (const [key, entry] of cache)
          if (entry.provider === id) {
            held.delete(entry.token);
            cache.delete(key);
          }
      }
    }
    inspected = { plugins, settings: readSettings(), at: now() };
    return inspected;
  };
  // plugins.json is read on every token call (one small file); the folders
  // are inspected again when it changed, or every 10 minutes.
  const current = () => {
    const settings: PluginSettings = readSettings(),
      signature = JSON.stringify(settings);
    if (
      !inspected ||
      inspected.signature !== signature ||
      now() - inspected.at > REHASH_MS
    )
      inspected = { ...inspect(), signature };
    return inspected;
  };
  const choose = (owner?: string | null) => {
    const { plugins, settings } = current();
    return chooseProvider({
      plugins,
      settings,
      host,
      owner,
      env,
    });
  };

  async function mint(
    choice: Choice,
    {
      repository,
      owner,
      permissions,
      purpose,
    }: {
      repository: string | null;
      owner?: string | null;
      permissions: ReturnType<typeof jobOf>["permissions"];
      purpose: string;
    },
  ): Promise<Minted> {
    if (choice.provider === "env" || choice.provider === "gh") {
      const token =
        choice.provider === "env"
          ? String(env.AVOOZL_GITHUB_TOKEN).trim()
          : await ghToken(host, { env, ghCommand });
      held.add(token);
      const login = await userLogin(fetchImpl, apiUrl, token);
      return {
        token,
        login,
        person: login,
        granted: "all",
        broader: false,
        expiresAt: null,
      };
    }
    const plugin = choice.plugin;
    if (!plugin) throw new CredentialError("No credentials plugin is chosen.");
    let child = children.get(plugin.id);
    if (!child) {
      child = new CredentialChild(plugin, {
        timeoutMs,
        checkListeners,
        guard,
      });
      children.set(plugin.id, child);
    }
    const reply = await child.call({ repository, owner, permissions, purpose }),
      token =
        reply && typeof reply === "object" && "token" in reply && reply.token;
    if (typeof token === "string") held.add(token);
    try {
      return checkTokenReply(reply, permissions);
    } catch (error) {
      throw new CredentialError(
        `${plugin.id} sent a bad reply: ${messageOf(error)}`,
      );
    }
  }

  const fresh = (entry: CachedToken) =>
    entry.expiresAt
      ? Date.parse(entry.expiresAt) - EARLY_MS > now()
      : now() - entry.at < HOUR_MS;

  return {
    host,
    apiUrl,
    // True when a provider is chosen for this owner: false only on a clash
    // or an unusable claiming plugin (D3).
    available(owner?: string) {
      return !choose(owner).refusal;
    },
    choose,
    on<E extends keyof Events>(event: E, fn: (made: Events[E]) => void) {
      listeners[event].push(fn);
    },
    // {token, login, person, provider, granted, broader, expiresAt}.
    async token({
      repository = null,
      owner,
      job,
    }: {
      repository?: string | null;
      owner?: string | null;
      job: string;
    }) {
      const permissions = jobOf(job).permissions,
        scopeKey = lower(repository || owner),
        choice = choose(owner),
        failureKey = choice.clash
          ? ["clash", host, lower(owner)].join("|")
          : [choice.provider || "none", host, lower(owner), job].join("|");
      if (choice.refusal) {
        const error = new CredentialError(redact(choice.refusal), {
          key: failureKey,
          provider: choice.provider,
        });
        for (const fn of listeners.failure)
          fn({
            key: failureKey,
            provider: choice.provider,
            host,
            owner,
            job,
            reason: error.message,
            clash: choice.clash ?? null,
          });
        throw error;
      }
      const key = [
        choice.provider,
        host,
        scopeKey,
        permissionText(permissions),
      ].join("|");
      const cached = cache.get(key);
      if (cached && fresh(cached)) return cached;
      const already = inflight.get(key);
      if (already) return already;
      const pending = (async () => {
        try {
          const reply = await mint(choice, {
            repository,
            owner,
            permissions,
            purpose: job,
          });
          const entry: CachedToken = {
            ...reply,
            provider: choice.provider,
            host,
            repository,
            owner,
            job,
            key,
            at: now(),
          };
          cache.set(key, entry);
          for (const fn of listeners.success) fn({ key: failureKey });
          for (const fn of listeners.token)
            fn({
              provider: entry.provider,
              host,
              job,
              repository,
              owner,
              login: entry.login,
              granted: entry.granted,
              broader: entry.broader,
              expiresAt: entry.expiresAt,
            });
          return entry;
        } catch (error) {
          const reason = redact(messageOf(error));
          for (const fn of listeners.failure)
            fn({
              key: failureKey,
              provider: choice.provider,
              host,
              owner,
              job,
              reason,
            });
          throw new CredentialError(reason, {
            key: failureKey,
            provider: choice.provider,
          });
        } finally {
          inflight.delete(key);
        }
      })();
      inflight.set(key, pending);
      return pending;
    },
    // GitHub answered 401 with this token: ask again next time (PC5.4).
    drop(entry: { key?: string } | null | undefined) {
      if (entry?.key && cache.get(entry.key) === entry) cache.delete(entry.key);
    },
    // What Settings shows: the newest token per provider in use (D11), from
    // plugins.json as it is now: an approval shows at once.
    signIns() {
      const { plugins } = current(),
        rows = new Map<string | null, CachedToken>();
      for (const entry of cache.values()) {
        const row = rows.get(entry.provider);
        if (!row || row.at < entry.at) rows.set(entry.provider, entry);
      }
      const builtIn = env.AVOOZL_GITHUB_TOKEN?.trim() ? "env" : "gh";
      const lines: {
        host: string;
        provider: string;
        owners: string[] | string;
        state?: string;
        login: string | null;
        person: string | null;
        granted: string;
        broader: string[];
        expiresAt: string | null;
      }[] = [];
      for (const plugin of plugins) {
        const claim = plugin.credentials ?? plugin.approval?.credentials;
        if (
          !claim?.hosts?.includes(host) ||
          !claimsFor([plugin], host, claim.owners?.[0] ?? "any").length
        )
          continue;
        const entry = rows.get(plugin.id);
        lines.push({
          host,
          provider: plugin.id,
          owners: claim.owners ?? "all",
          state: plugin.state,
          login: entry?.login ?? null,
          person: entry?.person ?? null,
          granted: "per-job",
          broader: [...cache.values()]
            .filter((e) => e.provider === plugin.id && e.broader)
            .map((e) => e.job)
            .filter((job, i, all) => all.indexOf(job) === i),
          expiresAt: entry?.expiresAt ?? null,
        });
      }
      const allClaimed = lines.some((line) => line.owners === "all");
      if (!allClaimed) {
        const entry = rows.get(builtIn);
        lines.push({
          host,
          provider: builtIn,
          owners: lines.length ? "other" : "all",
          state: "approved",
          login: entry?.login ?? null,
          person: entry?.person ?? null,
          granted: "all",
          broader: [],
          expiresAt: null,
        });
      }
      return lines;
    },
    close() {
      for (const child of children.values()) child.stop();
      children.clear();
    },
  };
}

// ---- Needs you and Activity (PC7.3, PC9.6) ------------------------------

const META = "githubCredentials";
// The token a host, scope and job last had: who made it, for which owner.
interface Held {
  source: string;
  host: string;
  owner: string;
  job: string;
}
// The credentials meta: each open failure by its key, and each scope's
// held token source.
type CredentialsMeta = {
  failures?: Record<string, Failure>;
  tokens?: Record<string, Held>;
};
const readMeta = (store: Pick<Store, "getMeta">): CredentialsMeta => {
  try {
    return store.getMeta<CredentialsMeta>(META) || {};
  } catch {
    return {};
  }
};
// Edit one record of the meta; `edit` returns false to write nothing.
const writeMeta = <K extends keyof CredentialsMeta>(
  store: Pick<Store, "getMeta" | "setMeta">,
  field: K,
  edit: (record: NonNullable<CredentialsMeta[K]>) => false | undefined | void,
) => {
  try {
    const meta = readMeta(store),
      record = { ...(meta[field] || {}) } as NonNullable<CredentialsMeta[K]>;
    if (edit(record) === false) return;
    store.setMeta(META, { ...meta, [field]: record });
  } catch {
    // A read-only or busy store only loses the Needs you or Activity row.
  }
};
const writeFailures = (
  store: Pick<Store, "getMeta" | "setMeta">,
  edit: (failures: Record<string, Failure>) => false | undefined,
) => writeMeta(store, "failures", edit);

const activity = (store: Store, actor: string | null, summary: string) => {
  try {
    recordActivity(store, {
      source: "github",
      actor,
      kind: "github.token",
      summary: redact(summary, 400),
    });
  } catch {
    // Activity is a record, never a reason to fail the call.
  }
};

// One Needs you row per provider, host, owner and job; it clears itself on
// the next token call that works for that key. Activity gets one row when a
// host, scope and job gains a token, its source (provider, login or grant)
// changes, or it loses its token: never the token, and nothing for a fresh
// token from the same source, so each tick adds no row.
export type MachineCredentials = ReturnType<typeof machineCredentials>;

export function recordCredentialEvents(
  store: Store,
  credentials: Partial<Pick<MachineCredentials, "on">> | null | undefined,
) {
  if (!credentials?.on) return;
  credentials.on("failure", (failure) => {
    writeFailures(store, (failures) => {
      const same = failures[failure.key];
      if (same?.reason === failure.reason) return false;
      failures[failure.key] = { ...failure, at: new Date().toISOString() };
    });
    writeMeta(store, "tokens", (tokens) => {
      const lost = Object.entries(tokens).filter(
        ([, held]) =>
          held.host === failure.host &&
          held.job === failure.job &&
          held.owner === lower(failure.owner),
      );
      if (!lost.length) return false;
      for (const [scope] of lost) delete tokens[scope];
      activity(
        store,
        failure.provider,
        `Lost the GitHub token on ${failure.host} for ${failure.job} on ${failure.owner || "this machine"}: ${failure.reason}`,
      );
    });
  });
  credentials.on("success", ({ key }) =>
    writeFailures(store, (failures) => {
      if (!failures[key]) return false;
      delete failures[key];
    }),
  );
  credentials.on("token", (made) => {
    const granted =
        made.granted === "all"
          ? "full access"
          : `granted ${permissionText(made.granted ?? {})}`,
      source = [made.provider, made.login || "", granted].join("|"),
      scope = [made.host, lower(made.repository || made.owner), made.job].join(
        "|",
      );
    writeMeta(store, "tokens", (tokens) => {
      const before = tokens[scope];
      if (before?.source === source) return false;
      tokens[scope] = {
        source,
        host: made.host,
        owner: lower(made.owner),
        job: made.job,
      };
      activity(
        store,
        made.login || made.provider,
        `${before ? "GitHub token changed: now" : "New GitHub token"} from ${made.provider} on ${made.host} for ${made.job} on ${made.repository || made.owner || "this machine"}: signed in as ${made.login || "unknown"}, ${granted}, ${made.expiresAt ? `expires ${made.expiresAt}` : "no expiry"}.`,
      );
    });
  });
}

export function credentialsNeedsYou(store: Pick<Store, "getMeta">) {
  return Object.values(readMeta(store).failures || {}).map((failure) => ({
    kind: "needs-human",
    reason: "crew",
    id: `github-credentials:${failure.key}`,
    taskId: null,
    authority: "github",
    title: failure.clash
      ? `Pick who signs Avoozl in for ${failure.owner} on ${failure.host}`
      : `${failure.provider || "GitHub sign-in"} refused ${failure.job} for ${failure.owner || "this machine"}`,
    detail: `${failure.reason} GitHub work for ${failure.owner || "this machine"} waits; nothing falls back to another sign-in.`,
    openedAt: failure.at,
    ...(failure.clash
      ? {
          actions: failure.clash.map((id) => ({
            label: "Use this one",
            plugin: id,
            operation: "plugin.credentials.pick",
            input: { host: failure.host, id },
          })),
        }
      : {}),
  }));
}

// A provider that names no person (PC10.4): steps that need the person's
// login wait, with one Needs you row per provider and owner.
export function recordNoPerson(
  store: Pick<Store, "getMeta" | "setMeta">,
  {
    provider,
    owner,
  }: { provider: string | null | undefined; owner?: string | null },
) {
  const key = ["person", provider, lower(owner || "")].join("|");
  writeFailures(store, (failures) => {
    if (failures[key]) return false;
    failures[key] = {
      key,
      provider: provider ?? null,
      host: "",
      owner,
      job: "the person's login",
      reason: `${provider} names no person in its token reply, so the spec issue's assignee, driver claims and rights checks wait.`,
      at: new Date().toISOString(),
    };
  });
}
