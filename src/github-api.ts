import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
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
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}
function parseResponse(raw: string) {
  const boundary = /\r?\n\r?\n/.exec(raw);
  const header = boundary ? raw.slice(0, boundary.index) : raw;
  const text = boundary ? raw.slice(boundary.index + boundary[0].length) : "";
  const [statusLine, ...fields] = header.split(/\r?\n/);
  const status = Number(/^HTTP\/[\d.]+ (\d{3})/.exec(statusLine)?.[1]);
  const headers = new Map<string, string>();
  for (const line of fields) {
    const separator = line.indexOf(":");
    if (separator > 0)
      headers.set(
        line.slice(0, separator).toLowerCase(),
        line.slice(separator + 1).trim(),
      );
  }
  return { status, headers, text };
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
export class GitHubApi {
  private cache?: PollCache;
  private viewer?: string;
  constructor(cache?: PollCache) {
    this.cache = cache;
  }
  get pollCache() {
    return (this.cache ??= new PollCache());
  }

  gh(args: string[], input?: unknown) {
    try {
      return execFileSync("gh", args, {
        input: input === undefined ? undefined : JSON.stringify(input),
        stdio: ["pipe", "pipe", "pipe"],
        encoding: "utf8",
        maxBuffer: 32 * 1024 * 1024,
        timeout: 60000,
      }).trim();
    } catch (err) {
      const e = err as NodeJS.ErrnoException & {
        stderr?: string;
        stdout?: string;
        status?: number;
      };
      const message = String(e.stderr || e.message).trim();
      if (e.code === "ENOENT")
        throw new SetupNeeded(
          "github-cli",
          "Avoozl needs the GitHub CLI (gh) on PATH.",
        );
      if (e.status === 4) throw loginRequired();
      throw Object.assign(new Error(message), {
        response: e.stdout?.toString(),
      });
    }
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
  api<T>(endpoint: string, method = "GET", input?: unknown): T {
    const read = method === "GET" && input === undefined;
    if (!read || !this.memo) return this.request<T>(endpoint, method, input);
    if (!this.memo.has(endpoint))
      this.memo.set(endpoint, this.request<T>(endpoint, method, input));
    // A copy, so a caller that edits what it read can't change a later read.
    return structuredClone(this.memo.get(endpoint)) as T;
  }
  private request<T>(endpoint: string, method: string, input?: unknown): T {
    const body = signed(endpoint, method, input);
    const key =
      method === "GET" && body === undefined
        ? `GET ${this.login()} ${endpoint}`
        : undefined;
    const cache = this.pollCache;
    const previousDelay = cache.checkLimit(Date.now());
    const entry = key ? cache.read<{ etag: string; value: T }>(key) : undefined;
    const cached =
      typeof entry?.etag === "string" && Object.hasOwn(entry, "value")
        ? entry
        : undefined;
    const args = ["api", "--include", "-X", method, endpoint];
    if (cached) args.push("-H", `If-None-Match: ${cached.etag}`);
    if (body !== undefined) args.push("--input", "-");
    let raw: string, failure: unknown;
    try {
      raw = this.gh(args, body);
    } catch (error) {
      raw = (error as { response?: string }).response || "";
      failure = error;
    }
    const response = parseResponse(raw);
    cache.observeLimit(response, endpoint, failure, previousDelay);
    const { status, headers, text } = response;
    if (status === 304 && cached) return cached.value;
    if (status === 401) throw loginRequired();
    if (status >= 400)
      throw new GitHubHttpError(
        status,
        failure instanceof Error
          ? failure.message
          : `GitHub returned HTTP ${status} for ${endpoint}.`,
      );
    if (failure) throw failure;
    if (!(status >= 200 && status < 300))
      throw Error(`Unexpected GitHub HTTP status for ${endpoint}.`);
    const value = JSON.parse(text || "null") as T;
    const etag = headers.get("etag");
    if (key && etag && etag !== cached?.etag) cache.write(key, { etag, value });
    return value;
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
    const pageSize = 100;
    const separator = endpoint.includes("?") ? "&" : "?";
    for (let page = 1; ; page++) {
      const part = this.api<T[] | Record<string, T[]>>(
        `${endpoint}${separator}per_page=${pageSize}&page=${page}`,
      );
      const rows = Array.isArray(part) ? part : part[key!];
      yield* rows;
      if (rows.length !== pageSize) return;
    }
  }
  list<T>(endpoint: string, key?: string): T[] {
    return [...this.paginate<T>(endpoint, key)];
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
