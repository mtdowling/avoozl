import { randomUUID } from "node:crypto";
import {
  mkdirSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { hash } from "./plan.ts";

const minute = 60_000;
const day = 24 * 60 * minute;
export class RateLimited extends Error {
  readonly retryAt: string;
  constructor(until: number) {
    const retryAt = new Date(until).toISOString();
    super(`GitHub rate limit reached. Resume the watch at ${retryAt}.`);
    this.retryAt = retryAt;
  }
}

// GitHub must confirm each ETag before a cached response can be used.
// Cursor snapshots hold fingerprints. The caller chooses when to advance.
export class PollCache {
  readonly directory: string;
  constructor(
    directory = join(
      process.env.XDG_CACHE_HOME || join(homedir(), ".cache"),
      "avoozl",
      hash(process.env.GH_HOST || "github.com"),
    ),
  ) {
    this.directory = directory;
    mkdirSync(join(directory, "limits"), { recursive: true, mode: 0o700 });
    const sweep = join(directory, "last-cleanup");
    if (
      Date.now() - (statSync(sweep, { throwIfNoEntry: false })?.mtimeMs ?? 0) >
      day
    ) {
      writeFileSync(sweep, "", { mode: 0o600 });
      for (const file of readdirSync(directory)) {
        if (!/^[a-f0-9]{64}(?:\..+)?$/.test(file)) continue;
        const path = join(directory, file);
        const modified = statSync(path, { throwIfNoEntry: false })?.mtimeMs;
        if (modified !== undefined && modified < Date.now() - 30 * day)
          rmSync(path, { force: true });
      }
    }
  }
  read<T>(key: string): T | undefined {
    const path = join(this.directory, hash(key));
    try {
      const value = JSON.parse(readFileSync(path, "utf8")) as T;
      // Keep active entries through cleanup without rewriting their contents
      // on each quiet sweep.
      const now = new Date();
      if (now.getTime() - statSync(path).mtimeMs > day)
        utimesSync(path, now, now);
      return value;
    } catch (error) {
      if (
        !(error instanceof SyntaxError) &&
        (error as NodeJS.ErrnoException).code !== "ENOENT"
      )
        throw error;
    }
  }
  write(key: string, value: unknown) {
    const path = join(this.directory, hash(key)),
      temp = `${path}.${randomUUID()}`;
    try {
      writeFileSync(temp, JSON.stringify(value), { mode: 0o600, flag: "wx" });
      renameSync(temp, path);
    } finally {
      rmSync(temp, { force: true });
    }
  }
  // Each independent limit keeps its deadline even when two
  // processes observe different responses concurrently on this machine.
  checkLimit(now: number) {
    let until = 0,
      previousDelay = 0;
    const directory = join(this.directory, "limits");
    for (const name of readdirSync(directory)) {
      const [end, delay] = name.split("-").map(Number);
      if (end > now) until = Math.max(until, end);
      else if (end > now - 5 * minute)
        previousDelay = Math.max(previousDelay, delay);
      else rmSync(join(directory, name), { force: true });
    }
    if (until) throw new RateLimited(until);
    return previousDelay;
  }
  observeLimit(
    {
      status,
      headers,
      text,
    }: { status: number; headers: Map<string, string>; text: string },
    endpoint: string,
    failure: unknown,
    previousDelay: number,
  ) {
    const exhausted = headers.get("x-ratelimit-remaining") === "0";
    const limited =
      status === 429 ||
      (endpoint === "graphql" &&
        !!failure &&
        (/"type"\s*:\s*"RATE_LIMITED"/.test(text) ||
          /rate limit/i.test(String(failure)))) ||
      (status === 403 &&
        (exhausted ||
          headers.has("retry-after") ||
          /rate limit|abuse detection/i.test(text + String(failure))));
    if (!limited && !exhausted) return;
    const now = Date.now();
    const hint = headers.get("retry-after") ?? "";
    const retry = /^\d+$/.test(hint)
      ? now + Number(hint) * 1000
      : Date.parse(hint);
    const reset = exhausted
      ? Number(headers.get("x-ratelimit-reset")) * 1000
      : 0;
    const fallback = Math.min(60 * minute, Math.max(minute, previousDelay * 2));
    const until = Math.max(
      Number.isFinite(retry) ? retry : 0,
      Number.isFinite(reset) ? reset : 0,
    );
    const resume = until > now ? until : now + fallback;
    writeFileSync(
      join(this.directory, "limits", `${resume}-${resume - now}`),
      "",
      {
        mode: 0o600,
      },
    );
    if (limited) throw new RateLimited(resume);
  }
}
