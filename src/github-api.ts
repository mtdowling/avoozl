import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { exchange } from "./github-http.ts";
import { PollCache } from "./poll-cache.ts";

export class SetupNeeded extends Error {
  kind: "github-cli" | "github-login" | "tracker-policy";
  constructor(kind: SetupNeeded["kind"], message: string) {
    super(message);
    this.kind = kind;
  }
}
function loginRequired() {
  return new SetupNeeded(
    "github-login",
    "Avoozl needs a working GitHub login. Sign in with gh auth login.",
  );
}
export function git(root: string, args: string[]) {
  return execFileSync("git", ["-C", root, ...args], {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    timeout: 120000,
    maxBuffer: 64 * 1024 * 1024,
  });
}
/** Git arguments that sign in to github.com with the GitHub CLI's login. */
export const ghAuth = [
  "-c",
  "credential.helper=",
  "-c",
  "credential.helper=!gh auth git-credential",
];
/** Run body in a private bare repository holding repo's branch. */
export function fetched<T>(
  repo: string,
  branch: string,
  body: (dir: string) => T,
): T {
  const dir = mkdtempSync(join(tmpdir(), "avoozl-epic-"));
  try {
    git(dir, ["init", "--bare", "--quiet"]);
    git(dir, [
      ...ghAuth,
      "fetch",
      "--quiet",
      "--no-tags",
      `https://github.com/${repo}.git`,
      `refs/heads/${branch}`,
    ]);
    return body(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
export class GitHubHttpError extends Error {
  readonly status: number;
  /** The response body, for an answer that carries more than its message. */
  readonly text?: string;
  constructor(status: number, message: string, text?: string) {
    super(message);
    this.status = status;
    this.text = text;
  }
}
/** One API request, before GitHub's host and credentials are added. */
export interface ApiRequest {
  method: string;
  /** A REST path such as `repos/OWNER/REPO`, or `graphql`. */
  endpoint: string;
  etag?: string;
  body?: unknown;
}
export interface ApiResponse {
  status: number;
  headers: Map<string, string>;
  text: string;
}
const PAGE = 100;
/** The endpoint `paginate` reads for one page of a list. */
const pageOf = (endpoint: string, page: number) =>
  `${endpoint}${endpoint.includes("?") ? "&" : "?"}per_page=${PAGE}&page=${page}`;
const firstPage = (endpoint: string) => pageOf(endpoint, 1);
class Failed {
  readonly error: unknown;
  constructor(error: unknown) {
    this.error = error;
  }
}
// PJ11.9: the error keeps the answer's `data` and each error's path, so a
// caller can keep what the request's other mutations made.
function graphqlError(text: string) {
  try {
    const body = JSON.parse(text) as {
        data?: unknown;
        errors?: { message?: string; type?: string; path?: unknown[] }[];
      },
      errors = body.errors;
    if (errors?.length)
      return Object.assign(
        Error(`GraphQL: ${errors.map((e) => e.message).join("; ")}`),
        { data: body.data ?? null, errors },
      );
  } catch {}
}
function httpMessage(status: number, endpoint: string, text: string) {
  try {
    const body = JSON.parse(text) as {
      message?: string;
      errors?: ({ message?: string } | string)[];
    };
    const details = (body.errors ?? []).flatMap((e) =>
      typeof e === "string" ? [e] : e.message ? [e.message] : [],
    );
    if (body.message)
      return `${[body.message, ...details].join(": ")} (HTTP ${status})`;
  } catch {}
  return `GitHub returned HTTP ${status} for ${endpoint}.`;
}
/** SK4.2: the token Avoozl's own GitHub calls use, for `gh stack`. */
export const ghToken = () => connection().token;
let reached: { api: string; graphql: string; token: string } | undefined;
/** GitHub's API addresses and the token: GH_TOKEN, GITHUB_TOKEN or gh's login. */
function connection() {
  if (reached) return reached;
  const host = process.env.GH_HOST || "github.com",
    dotcom = host === "github.com";
  let token = process.env.GH_TOKEN || process.env.GITHUB_TOKEN;
  if (!token)
    try {
      token = execFileSync("gh", ["auth", "token", "--hostname", host], {
        encoding: "utf8",
        stdio: ["ignore", "pipe", "pipe"],
        timeout: 60000,
      }).trim();
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === "ENOENT")
        throw new SetupNeeded(
          "github-cli",
          "Avoozl needs the GitHub CLI (gh) on PATH.",
        );
      throw loginRequired();
    }
  if (!token) throw loginRequired();
  // GitHub Actions names its server's API in GITHUB_API_URL and
  // GITHUB_GRAPHQL_URL.
  const { GITHUB_API_URL: api, GITHUB_GRAPHQL_URL: graphql } = process.env;
  return (reached = {
    api: api
      ? api.replace(/\/?$/, "/")
      : dotcom
        ? "https://api.github.com/"
        : `https://${host}/api/v3/`,
    graphql:
      graphql ??
      (dotcom
        ? "https://api.github.com/graphql"
        : `https://${host}/api/graphql`),
    token,
  });
}
// Every issue and comment Avoozl writes opens with this line, so a reader
// on GitHub can tell the bot from the person whose login it uses.
export const BOT_LINE = "(from Avoozl bot)";
export const fromBot = (body: string) =>
  body.startsWith(BOT_LINE) ? body : `${BOT_LINE}\n\n${body}`;
// Issue create and edit, and issue or pull request comment create and edit.
const ISSUE_WRITE =
  /^repos\/[^/]+\/[^/]+\/issues(?:\/\d+(?:\/comments)?|\/comments\/\d+)?$/;
function signed(endpoint: string, method: string, body: unknown) {
  if (method === "GET" || !ISSUE_WRITE.test(endpoint)) return body;
  const fields = body as { body?: unknown } | undefined;
  return typeof fields?.body === "string"
    ? { ...fields, body: fromBot(fields.body) }
    : body;
}
/**
 * A write makes a snapshot forget reads of its own path and of each parent
 * below the repository, so a comment post drops the comment list and a
 * label change drops the issue.
 */
function forget(memo: Map<string, unknown>, endpoint: string) {
  const parts = endpoint.split("?")[0].split("/"),
    paths = new Set<string>();
  for (let n = parts.length; n >= 5; n--)
    paths.add(parts.slice(0, n).join("/"));
  for (const key of [...memo.keys()])
    if (paths.has(key.split("?")[0])) memo.delete(key);
}
export class GitHubApi {
  private cache?: PollCache;
  private viewer?: string;
  constructor(cache?: PollCache) {
    this.cache = cache;
  }
  get pollCache() {
    return (this.cache ??= new PollCache());
  }

  /**
   * Sends `requests` to GitHub's API from this process, up to six at a
   * time, and returns each answer in order. Tests replace it.
   */
  exchange(requests: ApiRequest[]): (ApiResponse | Error)[] {
    const { api, graphql, token } = connection();
    return exchange(
      requests.map((r) => ({
        method: r.method,
        url:
          r.endpoint === "graphql"
            ? graphql
            : api + r.endpoint.replace(/^\//, ""),
        headers: {
          accept: "application/vnd.github+json",
          authorization: `Bearer ${token}`,
          "user-agent": "avoozl",
          "x-github-api-version": "2022-11-28",
          ...(r.etag ? { "if-none-match": r.etag } : {}),
          ...(r.body === undefined
            ? {}
            : { "content-type": "application/json" }),
        },
        body: r.body === undefined ? undefined : JSON.stringify(r.body),
      })),
    ).map((r) =>
      "error" in r
        ? Error(`GitHub could not be reached: ${r.error}`)
        : { status: r.status, headers: new Map(r.headers), text: r.text },
    );
  }
  /**
   * A copy whose reads each answer once, from the first response, for a
   * read-only job that reads one moment of GitHub, such as the gate's
   * epic passes. Writes still go through.
   */
  snapshot(): this {
    return Object.assign(Object.create(Object.getPrototypeOf(this)), this, {
      memo: new Map<string, unknown>(),
    });
  }
  private memo?: Map<string, unknown>;
  /** Whether reads answer once, from the first response. */
  get snapshotted() {
    return !!this.memo;
  }
  /** The answers a snapshot holds, for another snapshot of the same moment. */
  answers(): [string, unknown][] {
    return [...(this.memo ?? [])].filter(([, v]) => !(v instanceof Failed));
  }
  /** Records answers read another way, for a snapshot's later reads. */
  remember(answers: [string, unknown][]) {
    for (const [endpoint, value] of answers)
      if (this.memo && !this.memo.has(endpoint)) this.memo.set(endpoint, value);
  }
  /**
   * In a snapshot, reads the first page of each list side by side, so
   * later `list` calls answer from memory. Elsewhere it does nothing.
   */
  prefetch(lists: string[]) {
    const memo = this.memo;
    if (!memo) return;
    const todo = [...new Set(lists.map((e) => firstPage(e)))].filter(
        (e) => !memo.has(e),
      ),
      prepared = todo.map((e) => this.prepare(e, "GET"));
    this.exchange(prepared.map((p) => p.sent)).forEach((r, i) => {
      try {
        memo.set(todo[i], this.settle(prepared[i], r));
      } catch (error) {
        memo.set(todo[i], new Failed(error));
      }
    });
  }
  private pastLimit = false;
  /**
   * MQ13.3: runs `f`, sending its calls even while a rate limit this
   * machine recorded is in force, for the one add back of a PR a failed
   * jump took out of its queue. GitHub's own answer still counts.
   */
  despiteLimit<T>(f: () => T): T {
    const was = this.pastLimit;
    this.pastLimit = true;
    try {
      return f();
    } finally {
      this.pastLimit = was;
    }
  }
  /** Reads `endpoint` from GitHub now, even in a snapshot. */
  fresh<T>(endpoint: string): T {
    const memo = this.memo;
    this.memo = undefined;
    try {
      return this.api<T>(endpoint);
    } finally {
      this.memo = memo;
    }
  }
  api<T>(endpoint: string, method = "GET", input?: unknown): T {
    const read = method === "GET" && input === undefined;
    if (!read && this.memo) forget(this.memo, endpoint);
    if (!read || !this.memo) return this.request<T>(endpoint, method, input);
    if (!this.memo.has(endpoint))
      this.memo.set(endpoint, this.request<T>(endpoint, method, input));
    const value = this.memo.get(endpoint);
    // A prefetched failure answers once, so a later read asks again.
    if (value instanceof Failed) {
      this.memo.delete(endpoint);
      throw value.error;
    }
    // A copy, so a caller that edits what it read can't change a later read.
    return structuredClone(value) as T;
  }
  private prepare(endpoint: string, method: string, input?: unknown) {
    const body = signed(endpoint, method, input);
    const key =
      method === "GET" && body === undefined
        ? `GET ${this.login()} ${endpoint}`
        : undefined;
    const previousDelay = this.pastLimit
      ? 0
      : this.pollCache.checkLimit(Date.now());
    const entry = key
      ? this.pollCache.read<{ etag: string; value: unknown }>(key)
      : undefined;
    const cached =
      typeof entry?.etag === "string" && Object.hasOwn(entry, "value")
        ? entry
        : undefined;
    const sent: ApiRequest = { method, endpoint, etag: cached?.etag, body };
    return { sent, key, cached, previousDelay };
  }
  private settle<T>(
    { sent, key, cached, previousDelay }: ReturnType<GitHubApi["prepare"]>,
    response: ApiResponse | Error,
  ): T {
    if (response instanceof Error) throw response;
    const { status, headers, text } = response,
      { endpoint } = sent,
      // GitHub answers a GraphQL error with HTTP 200.
      failure =
        endpoint === "graphql" && status === 200
          ? graphqlError(text)
          : undefined;
    this.pollCache.observeLimit(response, endpoint, failure, previousDelay);
    if (status === 304 && cached) return cached.value as T;
    if (status === 401) throw loginRequired();
    if (status >= 400)
      throw new GitHubHttpError(
        status,
        httpMessage(status, endpoint, text),
        text,
      );
    if (failure) throw failure;
    if (!(status >= 200 && status < 300))
      throw Error(`Unexpected GitHub HTTP status for ${endpoint}.`);
    const value = JSON.parse(text || "null") as T;
    const etag = headers.get("etag");
    if (key && etag && etag !== cached?.etag)
      this.pollCache.write(key, { etag, value });
    return value;
  }
  private request<T>(endpoint: string, method: string, input?: unknown): T {
    const prepared = this.prepare(endpoint, method, input);
    return this.settle<T>(prepared, this.exchange([prepared.sent])[0]);
  }
  optional<T>(endpoint: string): T | null {
    try {
      return this.api<T>(endpoint);
    } catch (e) {
      if (e instanceof GitHubHttpError && e.status === 404) return null;
      throw e;
    }
  }
  *paginate<T>(endpoint: string, key?: string): Generator<T> {
    for (let page = 1; ; page++) {
      const part = this.api<T[] | Record<string, T[]>>(pageOf(endpoint, page));
      const rows = Array.isArray(part) ? part : part[key!];
      yield* rows;
      if (rows.length !== PAGE) return;
    }
  }
  list<T>(endpoint: string, key?: string): T[] {
    return [...this.paginate<T>(endpoint, key)];
  }
  /**
   * The token's OAuth scopes from one read of `user`, which also learns
   * the login. Undefined when GitHub names none, as for a fine-grained or
   * App token, whose access shows only when a call is refused.
   */
  scopes(): string[] | undefined {
    const [r] = this.exchange([{ method: "GET", endpoint: "user" }]);
    if (r instanceof Error) throw r;
    if (r.status === 401) throw loginRequired();
    if (r.status >= 400)
      throw new GitHubHttpError(
        r.status,
        httpMessage(r.status, "user", r.text),
      );
    this.viewer ??= (JSON.parse(r.text || "{}") as { login?: string }).login;
    const header = r.headers.get("x-oauth-scopes");
    return header === undefined
      ? undefined
      : header
          .split(",")
          .map((s) => s.trim())
          .filter(Boolean);
  }
  login(): string {
    // §D1: an App installation token has no viewer, so the gate's
    // workflow names the App's bot login.
    this.viewer ??= process.env.AVOOZL_LOGIN || undefined;
    if (this.viewer) return this.viewer;
    const result = this.api<{ data: { viewer: { login: string } } }>(
      "graphql",
      "POST",
      { query: "query { viewer { login } }" },
    );
    const login = result.data?.viewer?.login;
    if (!login)
      throw Error("GitHub did not identify the authenticated account.");
    this.viewer = login;
    return login;
  }
}
