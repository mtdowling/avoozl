// GP12.2: proves that a repo outside Avoozl gets a green avoozl/gate from
// its own App, posted by a run of the reusable workflow at the commit `v0`
// names. It opens a throwaway PR, waits for the gate, then closes the PR and
// deletes its branch whatever the result. It runs as the person through
// their `gh` login and writes no credential to a file.
//
//   node scripts/check/gate-caller.ts --repo OWNER/REPO --app APP-SLUG
import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { parseArgs } from "node:util";

export const WORKFLOW = "mtdowling/avoozl/.github/workflows/avoozl-gate.yml";
const GATE = "avoozl/gate";

/** Runs gh with `args`, and `input` on stdin; tests pass a fake. */
export type Run = (args: string[], input?: string) => string;

const run: Run = (args, input) =>
  execFileSync("gh", args, { encoding: "utf8", input });

type Status = {
  context: string;
  state: string;
  target_url?: string | null;
  creator?: { login: string } | null;
};

export type Options = {
  gh?: Run;
  log?: (line: string) => void;
  /** Waits between status reads; tests pass a no-op. */
  sleep?: (ms: number) => void;
  /** Status reads before giving up. */
  tries?: number;
  interval?: number;
  branch?: string;
};

const pause = (ms: number) =>
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

/** Returns once the gate is green; throws with the reason otherwise. */
export function check(repo: string, app: string, o: Options = {}) {
  const gh = o.gh ?? run,
    log = o.log ?? console.log,
    sleep = o.sleep ?? pause,
    tries = o.tries ?? 80,
    interval = o.interval ?? 15_000;
  const api = (path: string, method = "GET", body?: object) =>
    JSON.parse(
      gh(
        ["api", "-X", method, path, ...(body ? ["--input", "-"] : [])],
        body && JSON.stringify(body),
      ) || "null",
    );
  const bot = `${app}[bot]`;
  const v0: string = api(`repos/${WORKFLOW.split("/.")[0]}/commits/v0`).sha;
  const base: string = api(`repos/${repo}`).default_branch;
  const start: string = api(`repos/${repo}/git/ref/heads/${base}`).object.sha;
  const branch =
    o.branch ?? `avoozl/gate-check-${randomBytes(4).toString("hex")}`;
  api(`repos/${repo}/git/refs`, "POST", {
    ref: `refs/heads/${branch}`,
    sha: start,
  });
  let pr: number | undefined;
  try {
    const head: string = api(
      `repos/${repo}/contents/.avoozl-gate-check`,
      "PUT",
      {
        message: "Check the Avoozl gate",
        content: Buffer.from(`${branch}\n`).toString("base64"),
        branch,
      },
    ).commit.sha;
    pr = api(`repos/${repo}/pulls`, "POST", {
      title: "Check the Avoozl gate",
      head: branch,
      base,
      body: "This PR checks that avoozl/gate posts green here. The check closes it and deletes its branch when it ends.",
    }).number as number;
    log(`Opened ${repo}#${pr} on ${head}; waiting for ${GATE}.`);
    let green: Status | undefined;
    for (let i = 0; i < tries && !green; i++) {
      if (i) sleep(interval);
      const s = (
        api(`repos/${repo}/commits/${head}/statuses`) as Status[]
      ).find((s) => s.context === GATE);
      if (!s || s.state === "pending") continue;
      if (s.creator?.login !== bot)
        throw Error(
          `${GATE} on ${head} is from ${s.creator?.login ?? "nobody"}, not ${bot}.`,
        );
      if (s.state !== "success")
        throw Error(`${GATE} on ${head} is ${s.state}.`);
      green = s;
    }
    if (!green) throw Error(`No green ${GATE} from ${bot} on ${head} in time.`);
    const id = new RegExp(`/${repo}/actions/runs/(\\d+)`).exec(
      green.target_url ?? "",
    )?.[1];
    if (!id)
      throw Error(`${GATE} links to ${green.target_url}, not a ${repo} run.`);
    const used = (
      api(`repos/${repo}/actions/runs/${id}`).referenced_workflows as {
        path: string;
        sha: string;
      }[]
    ).find((w) => w.path.startsWith(`${WORKFLOW}@`));
    if (used?.sha !== v0)
      throw Error(
        `Run ${id} used ${used ? `${WORKFLOW} at ${used.sha}` : `no ${WORKFLOW}`}, not v0's ${v0}.`,
      );
    log(`${repo}#${pr}: ${bot} posted green from ${WORKFLOW} at v0 (${v0}).`);
  } finally {
    try {
      if (pr) api(`repos/${repo}/pulls/${pr}`, "PATCH", { state: "closed" });
    } finally {
      api(`repos/${repo}/git/refs/heads/${branch}`, "DELETE");
    }
  }
}

if (import.meta.main) {
  const { values } = parseArgs({
    options: { repo: { type: "string" }, app: { type: "string" } },
  });
  try {
    if (!/^[\w.-]+\/[\w.-]+$/.test(values.repo ?? ""))
      throw Error("Give --repo OWNER/REPO.");
    if (!/^[\w-]+$/.test(values.app ?? ""))
      throw Error("Give --app with the repo's gate App slug.");
    check(values.repo!, values.app!);
  } catch (e) {
    console.error((e as Error).message);
    process.exitCode = 1;
  }
}
