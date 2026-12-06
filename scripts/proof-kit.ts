// What the live proof scripts share: a log of each command and GitHub's
// answer, calls through Avoozl's GitHub layer, waits, and redaction of text
// bound for a public PR.
import { homedir } from "node:os";
import type { GitHub } from "../src/github.ts";

/** Removes local paths and the home folder from text bound for a public PR. */
export const scrub = (text: string, dirs: string[]) =>
  [...dirs, homedir()]
    .filter(Boolean)
    .reduce((t, d) => t.split(d).join("<local>"), text)
    .replace(/([?&]token=)[^"&\s]+/g, "$1<redacted>")
    .replace(/\bgh[opsu]_[A-Za-z0-9]+/g, "<redacted>");

export const pause = (ms: number) =>
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

export interface Answer {
  status: number;
  // biome-ignore lint/suspicious/noExplicitAny: GitHub's JSON as read.
  body: any;
}

/**
 * A proof's record of commands and answers, its GitHub calls and its waits.
 * `dirs` are the local paths the record hides, and `lines` caps each answer.
 */
export function proofKit(
  hub: GitHub,
  dirs: string[],
  log: (line: string) => void,
  lines = 12,
) {
  const steps: string[] = [];
  const clip = (text: string, max = lines) => {
    const all = scrub(text.trim(), dirs).split("\n");
    return all.length > max
      ? [...all.slice(0, max), `... (${all.length - max} more lines)`].join(
          "\n",
        )
      : all.join("\n");
  };
  const record = (command: string, answer: string) => {
    steps.push(`$ ${command}`, clip(answer) || "(no output)", "");
    log(`$ ${command}\n${clip(answer, 4)}`);
  };
  /** JSON cut to 700 characters, or whole when it carries GitHub's message. */
  const summarize = (v: unknown): string => {
    const text = JSON.stringify(v) ?? "";
    const message = !!v && typeof v === "object" && "message" in v;
    return !message && text.length > 700 ? `${text.slice(0, 700)}...` : text;
  };
  /**
   * A REST or GraphQL call through Avoozl's GitHub layer. `note` records it,
   * under its own label when it is a string.
   */
  const call = (
    method: string,
    endpoint: string,
    body?: unknown,
    note: boolean | string = true,
  ): Answer => {
    const [r] = hub.exchange([{ method, endpoint, body }]);
    if (r instanceof Error) throw r;
    let parsed: unknown = null;
    try {
      parsed = r.text ? JSON.parse(r.text) : null;
    } catch {
      parsed = r.text;
    }
    if (note)
      record(
        typeof note === "string"
          ? note
          : `${method} ${endpoint}${body === undefined ? "" : ` ${JSON.stringify(body)}`}`,
        `HTTP ${r.status} ${summarize(parsed)}`,
      );
    return { status: r.status, body: parsed };
  };
  const must = (a: Answer, what: string) => {
    if (a.status >= 300 || a.body?.errors)
      throw Error(`${what}: HTTP ${a.status} ${summarize(a.body)}`);
    return a.body;
  };
  const until = <T>(what: string, read: () => T | undefined, tries = 60) => {
    for (let i = 0; i < tries; i++) {
      const v = read();
      if (v !== undefined) return v;
      pause(5000);
    }
    throw Error(`${what} didn't happen in ${tries * 5} seconds.`);
  };
  /**
   * Waits up to `tries` times 5 seconds for the `test` check run to finish
   * on `sha` and returns its conclusion.
   */
  const ci = (repo: string, sha: string, tries = 60) =>
    until(
      `CI on ${sha.slice(0, 9)}`,
      () => {
        const runs = must(
          call(
            "GET",
            `repos/${repo}/commits/${sha}/check-runs?check_name=test`,
            undefined,
            false,
          ),
          "check runs",
        ).check_runs as { status: string; conclusion: string }[];
        return runs.find((r) => r.status === "completed")?.conclusion;
      },
      tries,
    );
  return { steps, clip, record, summarize, call, must, until, ci };
}
