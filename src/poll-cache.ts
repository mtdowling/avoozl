import { randomUUID } from "node:crypto";
import {
  mkdirSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { hash } from "./plan.ts";

const day = 86400000;
export class RateLimited extends Error {
  retryAt: string;
  constructor(until: number) {
    const retryAt = new Date(until).toISOString();
    super(`GitHub rate limit reached. Resume the watch at ${retryAt}.`);
    this.retryAt = retryAt;
  }
}

// GitHub must confirm each ETag before a cached response can be used.
// Cursor snapshots hold fingerprints. The caller chooses when to advance.
export class PollCache {
  directory: string;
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
    try {
      return JSON.parse(readFileSync(join(this.directory, hash(key)), "utf8"));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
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
      else if (end > now - 5 * 60000)
        previousDelay = Math.max(previousDelay, delay);
      else rmSync(join(directory, name), { force: true });
    }
    if (until) throw new RateLimited(until);
    return previousDelay;
  }
  observeLimit(
    status: number,
    headers: Map<string, string>,
    text: string,
    failure: unknown,
    previousDelay: number,
  ) {
    const exhausted = headers.get("x-ratelimit-remaining") === "0";
    const limited =
      status === 429 ||
      (!!failure && /"type"\s*:\s*"RATE_LIMITED"/.test(text)) ||
      (status === 403 &&
        (exhausted ||
          headers.has("retry-after") ||
          /rate limit|abuse detection/i.test(text + String(failure))));
    const now = Date.now();
    if (limited || exhausted) {
      const hint = headers.get("retry-after") ?? "";
      const retry = /^\d+$/.test(hint)
        ? now + Number(hint) * 1000
        : Date.parse(hint);
      const reset = exhausted
        ? Number(headers.get("x-ratelimit-reset")) * 1000
        : 0;
      const fallback = Math.min(3600000, Math.max(60000, previousDelay * 2));
      const until = Math.max(
        Number.isFinite(retry) ? retry : 0,
        Number.isFinite(reset) ? reset : 0,
      );
      const resume = until > now ? until : now + fallback;
      this.defer(resume, resume - now);
      if (limited) throw new RateLimited(resume);
    }
  }
  private defer(until: number, delay: number) {
    writeFileSync(join(this.directory, "limits", `${until}-${delay}`), "", {
      mode: 0o600,
    });
  }
}
