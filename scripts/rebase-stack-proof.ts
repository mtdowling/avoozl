// ES9.1: lands a prerequisite PR by GitHub's rebase merge, then a dependent
// PR stacked on it as ES3 to ES5 describe, also by rebase merge, and prints
// the base's log after each landing with the three answers ES9.1 asks for.
// Run it on a scratch repository you own that allows rebase merges and
// requires no checks. It works on new branches under rebase-proof/<run>/ and
// keeps the run's base branch as evidence.
//
//   node scripts/rebase-stack-proof.ts --repo OWNER/SCRATCH
import { execFileSync } from "node:child_process";
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { applyBranchUpdate } from "../src/branch-updates.ts";
import { ghAuth, git } from "../src/github-api.ts";
import { GitHub, type PullFact } from "../src/github.ts";
import type { Destination } from "../src/policy.ts";

/** The facts ES9.1 asks about, read from a clone that holds every head. */
export interface Verdict {
  /** The base's commits after the prerequisite's, oldest first, as `sha subject`. */
  commits: string[];
  /** Commits among them that change no file. */
  empty: string[];
  /** Merge commits among them. */
  merges: string[];
  /** Commits whose patch is already on the base or appears twice. */
  repeated: string[];
  /** Whether those commits carry exactly the dependent's own patches. */
  onlyDependent: boolean;
  /** Whether the base's tree matches the dependent's last head. */
  tree: boolean;
}

const run = (dir: string, args: string[], input?: string) =>
  execFileSync("git", ["-C", dir, ...args], {
    encoding: "utf8",
    input,
    stdio: ["pipe", "pipe", "pipe"],
  });
const revs = (dir: string, range: string[], merges = true) =>
  run(dir, [
    "rev-list",
    "--reverse",
    ...(merges ? [] : ["--no-merges"]),
    ...range,
  ])
    .split("\n")
    .filter(Boolean);
/** `git patch-id --stable` of one commit, or null when it changes nothing. */
const patchId = (dir: string, sha: string) =>
  run(
    dir,
    ["patch-id", "--stable"],
    run(dir, ["diff-tree", "-p", "--no-commit-id", sha]),
  ).split(" ")[0] || null;

/**
 * Judges the base after both landings. `start` is the base before the
 * prerequisite landed, `landed` the base after it, `after` the base after the
 * dependent, and `prerequisite` and `dependent` the PRs' last heads.
 */
export function judge(
  dir: string,
  heads: {
    start: string;
    prerequisite: string;
    landed: string;
    dependent: string;
    after: string;
  },
): Verdict {
  const { start, prerequisite, landed, dependent, after } = heads;
  const oneline = (sha: string) =>
    run(dir, ["log", "-1", "--format=%h %s", sha]).trim();
  const commits = revs(dir, [`${landed}..${after}`]);
  const parents = (sha: string) =>
    run(dir, ["rev-list", "--parents", "-1", sha]).trim().split(" ").length - 1;
  const merges = commits.filter((c) => parents(c) > 1);
  const empty = commits.filter((c) => parents(c) === 1 && !patchId(dir, c));
  // The patches the prerequisite's landing put on the base.
  const before = new Set(
    revs(dir, [`${start}..${landed}`], false)
      .map((c) => patchId(dir, c))
      .filter((id) => id !== null),
  );
  const seen = new Set<string>();
  const repeated = commits.filter((c) => {
    const id = parents(c) === 1 ? patchId(dir, c) : null;
    if (!id) return false;
    const again = before.has(id) || seen.has(id);
    seen.add(id);
    return again;
  });
  // The dependent's own commits: neither the prerequisite's nor the base's.
  const own = revs(dir, [dependent, `^${prerequisite}`, `^${landed}`], false)
    .map((c) => patchId(dir, c))
    .filter((id) => id !== null)
    .sort();
  const landedIds = commits
    .map((c) => patchId(dir, c))
    .filter((id) => id !== null)
    .sort();
  const tree = (sha: string) => run(dir, ["rev-parse", `${sha}^{tree}`]).trim();
  return {
    commits: commits.map(oneline),
    empty: empty.map(oneline),
    merges: merges.map(oneline),
    repeated: repeated.map(oneline),
    onlyDependent:
      empty.length === 0 &&
      merges.length === 0 &&
      repeated.length === 0 &&
      own.join() === landedIds.join(),
    tree: tree(after) === tree(dependent),
  };
}

const pause = (ms: number) =>
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

interface Pull {
  number: number;
  html_url: string;
  state: string;
  merged: boolean;
  mergeable: boolean | null;
  rebaseable?: boolean | null;
  head: { sha: string };
  base: { ref: string };
}

/** Runs ES9.1 on `repo` and returns the report as Markdown. */
export function proof(repo: string, log = console.error) {
  const hub = new GitHub();
  const id = new Date().toISOString().replace(/\D/g, "").slice(0, 14);
  const prefix = `rebase-proof/${id}`;
  const branch = {
    base: `${prefix}/base`,
    pre: `${prefix}/pre`,
    dep: `${prefix}/dep`,
  };
  const dir = mkdtempSync(join(tmpdir(), "avoozl-rebase-proof-"));
  const sh = (...args: string[]) => git(dir, [...ghAuth, ...args]).trim();
  const commit = (path: string, text: string, message: string) => {
    writeFileSync(join(dir, path), text);
    sh("add", path);
    sh("commit", "--quiet", "-m", message);
    return sh("rev-parse", "HEAD");
  };
  const push = (name: string) =>
    sh("push", "--quiet", "origin", `HEAD:${name}`);
  const pull = (n: number) => hub.api<Pull>(`repos/${repo}/pulls/${n}`);
  const open = (head: string, base: string, title: string) =>
    hub.api<Pull>(`repos/${repo}/pulls`, "POST", {
      head,
      base,
      title,
      body: `ES9.1 rebase stack proof run ${id}.`,
    });
  /** Waits until GitHub has computed mergeability, or `done` holds. */
  const settle = (n: number, done = (p: Pull) => p.mergeable !== null) => {
    for (let i = 0; i < 30; i++) {
      const p = pull(n);
      if (done(p)) return p;
      pause(2000);
    }
    throw Error(`PR #${n} didn't settle in a minute.`);
  };
  const rebase = (p: Pull, title: string) => {
    const d = { repository: repo, method: "rebase" } as Destination;
    hub.merge(d, { number: p.number, head: p.head.sha, title } as PullFact);
  };
  const baseLog = (since: string) => {
    sh("fetch", "--quiet", "origin", branch.base);
    return sh("log", "--format=%h %p | %s", "--graph", `${since}..FETCH_HEAD`);
  };
  const report: string[] = [`Scratch repository: ${repo}, run ${id}.`, ""];
  const section = (title: string, lines: string) =>
    report.push(`### ${title}`, "", "```text", lines, "```", "");
  try {
    sh("clone", "--quiet", `https://github.com/${repo}.git`, ".");
    sh("checkout", "--quiet", "-b", "proof");
    const root = sh("rev-parse", "HEAD");
    const start = commit(`proof-${id}.txt`, "base\n", `Start proof ${id}`);
    push(branch.base);

    // The prerequisite: two commits on its own branch, PR into the base.
    commit(`pre-${id}.txt`, "one\n", "Add the prerequisite");
    commit(`pre-${id}.txt`, "one\ntwo\n", "Extend the prerequisite");
    push(branch.pre);
    const pre = open(branch.pre, branch.base, `Prerequisite ${id}`);
    log(`Opened ${pre.html_url}.`);

    // ES3.1, ES3.3: the dependent starts at the prerequisite's head, with
    // the prerequisite's branch as its PR base.
    commit(`dep-${id}.txt`, "a\n", "Add the dependent");
    commit(`dep-${id}.txt`, "a\nb\n", "Extend the dependent");
    push(branch.dep);
    const dep = open(branch.dep, branch.pre, `Dependent ${id}`);
    log(`Opened ${dep.html_url}.`);

    // ES4.1: the prerequisite's head moves, and BU1 merges it into the
    // dependent's branch on GitHub.
    sh("checkout", "--quiet", "-b", "pre-fix", sh("rev-parse", "HEAD~2"));
    const preHead = commit(
      `pre-${id}.txt`,
      "one\ntwo\nthree\n",
      "Fix the prerequisite",
    );
    push(branch.pre);
    const depHead = settle(dep.number).head.sha;
    if (
      !applyBranchUpdate(hub, {
        repository: repo,
        base: branch.pre,
        baseHead: preHead,
        number: dep.number,
        head: depHead,
      })
    )
      throw Error(
        "GitHub refused the dependent's update from the prerequisite.",
      );
    settle(dep.number, (p) => p.head.sha !== depHead);
    log("Merged the prerequisite's new head into the dependent.");

    // The prerequisite lands by rebase merge.
    rebase(settle(pre.number), `Prerequisite ${id}`);
    const landed = hub.ref(repo, branch.base)!;
    section("Base after the prerequisite landed", baseLog(root));

    // ES5.1, §D3: GitHub's automatic branch deletion should move the
    // dependent's base. When the branch stays, the pass changes it once.
    // Deleting the branch by hand closes the dependent instead.
    const based = (p: Pull) => p.base.ref === branch.base || p.state !== "open";
    const auto = hub.api<{ delete_branch_on_merge: boolean }>(
      `repos/${repo}`,
    ).delete_branch_on_merge;
    let retarget = "GitHub moved it when it deleted the prerequisite's branch";
    if (!auto) {
      hub.retarget(repo, dep.number, branch.base);
      retarget = "one base change moved it, since the branch stays";
    }
    const moved = settle(dep.number, based);
    if (moved.state !== "open") throw Error(`PR #${dep.number} closed.`);
    if (!auto) hub.api(`repos/${repo}/git/refs/heads/${branch.pre}`, "DELETE");
    log(`Dependent base is ${branch.base} (${retarget}).`);

    // ES5.2: BU1 merges the base into the dependent before it lands.
    const stacked = settle(dep.number);
    if (
      !applyBranchUpdate(hub, {
        repository: repo,
        base: branch.base,
        baseHead: landed,
        number: dep.number,
        head: stacked.head.sha,
      })
    )
      throw Error("GitHub refused the dependent's update from the base.");
    const last = settle(
      dep.number,
      (p) => p.head.sha !== stacked.head.sha && p.mergeable !== null,
    );
    log(
      `Dependent head ${last.head.sha}: mergeable ${last.mergeable}, rebaseable ${last.rebaseable}.`,
    );

    // The dependent lands by rebase merge, which ES9.1 asks about.
    let accepted = "yes";
    try {
      rebase(last, `Dependent ${id}`);
    } catch (e) {
      accepted = `no: ${(e as Error).message}`;
    }
    const after = hub.ref(repo, branch.base)!;
    section("Base after the dependent landed", baseLog(root));
    sh("fetch", "--quiet", "origin", branch.dep);
    const v = judge(dir, {
      start,
      prerequisite: preHead,
      landed,
      dependent: last.head.sha,
      after,
    });
    const answer = (ok: boolean, detail: string) =>
      `${ok ? "yes" : "no"}${detail ? `: ${detail}` : ""}`;
    report.push(
      "### ES9.1 answers",
      "",
      `- GitHub accepts the dependent's rebase merge: ${accepted}.`,
      `- The base's commits after the prerequisite's carry only the dependent's changes, with no repeated or empty commits: ${answer(
        accepted === "yes" && v.onlyDependent,
        [
          `${v.commits.length} commits (${v.commits.join("; ")})`,
          v.empty.length ? `empty ${v.empty.join("; ")}` : "",
          v.merges.length ? `merges ${v.merges.join("; ")}` : "",
          v.repeated.length ? `repeated ${v.repeated.join("; ")}` : "",
        ]
          .filter(Boolean)
          .join(", "),
      )}.`,
      `- The base's tree then matches the dependent's last head ${last.head.sha.slice(0, 9)}: ${answer(accepted === "yes" && v.tree, "")}.`,
      "",
      `PRs: ${pre.html_url} and ${dep.html_url}. For the dependent's new base, ${retarget}.`,
    );
    if (accepted === "yes")
      hub.api(`repos/${repo}/git/refs/heads/${branch.dep}`, "DELETE");
    return report.join("\n");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

const argv1 = process.argv[1];
if (
  argv1 &&
  realpathSync(argv1) === realpathSync(fileURLToPath(import.meta.url))
)
  try {
    const { values } = parseArgs({ options: { repo: { type: "string" } } });
    if (!values.repo || !/^[\w.-]+\/[\w.-]+$/.test(values.repo))
      throw Error("Name the scratch repository with --repo OWNER/NAME.");
    console.log(proof(values.repo));
  } catch (e) {
    console.error((e as Error).message);
    process.exitCode = 1;
  }
