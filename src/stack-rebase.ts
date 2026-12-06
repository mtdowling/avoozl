import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ghAuth, ghToken } from "./github-api.ts";
import type { PullFact } from "./github.ts";
import { hash } from "./plan.ts";
import { lensCheck } from "./policy.ts";
import type { Attempt } from "./state.ts";

/** SK4.1: an open PR in a stack that a writing pass read and controls. */
export interface StackMember {
  task: string;
  repository: string;
  attempt: Attempt;
  pull: PullFact & { stack: NonNullable<PullFact["stack"]> };
}
/** SK4.1: one stack to rebase, bottom first, and its set of heads. */
export interface StackPlan {
  key: string;
  repository: string;
  members: StackMember[];
  rebase: Omit<StackRebase, "remote" | "env">;
}

// SK4.1: lenses run once the rest passed, and the gate mirrors the row.
const machineOnly = (name: string) =>
  name === "avoozl/gate" || name.startsWith(lensCheck(""));

/**
 * SK4.1, SK4.7: the stacks a writing pass rebases: every PR in the stack
 * was read on this pass, one misses the head it must hold, the head below
 * each such PR passed every required check other than lenses, and no task
 * in the stack has an open round. A stack whose bottom GitHub is rebasing
 * after a merge is left alone until each PR's base is the branch below and
 * the bottom's the stack's base. Each set of heads rebases once.
 */
export function stacksToRebase(members: StackMember[]): StackPlan[] {
  const byStack = new Map<string, StackMember[]>();
  for (const m of members) {
    const id = `${m.repository.toLowerCase()}#${m.pull.stack.number}`;
    byStack.set(id, [...(byStack.get(id) ?? []), m]);
  }
  return [...byStack.values()].flatMap((found) => {
    const ms = found.sort(
        (x, y) => x.pull.stack.position - y.pull.stack.position,
      ),
      { size, base } = ms[0].pull.stack,
      bottom = ms[0].pull;
    const whole =
      ms.length === size &&
      ms.every((m) => m.pull.stack.size === size) &&
      // SK4.7: GitHub moves the rest of a stack after its bottom merged.
      ms.every((m, i) => m.pull.base === (i ? ms[i - 1].pull.branch : base)) &&
      // Each PR's base head is the head read below it.
      ms.every((m, i) => !i || m.pull.baseHead === ms[i - 1].pull.head);
    if (!whole || !bottom.baseHead) return [];
    const misses = ms.filter((m) => m.pull.behind);
    if (!misses.length) return [];
    // shortcut: the bottom's base head is a landed commit, so its own checks
    // aren't read; read them if a base ever takes pushes past the gate.
    const green = misses.every((m) => {
      const below = ms[ms.indexOf(m) - 1]?.pull;
      return !below || [...below.failed, ...below.missing].every(machineOnly);
    });
    // SK4.1: a worker mid-round could be pushing to a branch the rebase moves.
    // shortcut: a round stays open until its head moves or it closes, so a
    // round the worker answered with a comment alone holds the rebase until
    // the next push.
    const open = ms.some(
      (m) => m.attempt.repair?.head === m.pull.head && !m.attempt.repair.closed,
    );
    const key = hash(
      [
        bottom.baseHead,
        ...ms.map((m) => `${m.pull.branch}@${m.pull.head}`),
      ].join(" "),
    );
    // SK4.7: GitHub rebases the rest of a stack it is merging.
    const merging = ms.some(
      ({ attempt: { stackMerge: m }, pull }) =>
        !!m &&
        ["pending", "enqueued"].includes(m.state) &&
        m.heads.includes(pull.head),
    );
    if (!green || open || merging || ms.some((m) => m.attempt.rebase === key))
      return [];
    return [
      {
        key,
        repository: ms[0].repository,
        members: ms,
        rebase: {
          base,
          baseHead: bottom.baseHead,
          bottom: !!bottom.behind,
          branches: ms.map((m) => ({
            branch: m.pull.branch,
            head: m.pull.head,
          })),
        },
      },
    ];
  });
}

/**
 * SK4.4: a branch can stop on a branch below it that this run rewrote, a
 * head GitHub doesn't have, so no worker could resolve it. The branches
 * below it then rebase and push alone, and the stopped branch, now behind
 * the pushed head below, gets its conflict round on a later pass. Returns
 * the last rebase's answer and the branches it covered.
 */
export function rebaseBelowConflicts(
  s: StackPlan["rebase"],
  behind: boolean[],
  rebase: (s: StackPlan["rebase"]) => StackRebaseResult,
) {
  // The first branch the run rewrites stops only on a head GitHub has.
  const first = behind.indexOf(true);
  for (;;) {
    const r = rebase(s);
    if (!("conflict" in r)) return { r, s };
    const { branch } = r.conflict,
      at = s.branches.findIndex((b) => b.branch === branch);
    if (at <= first) return { r, s };
    s = { ...s, branches: s.branches.slice(0, at) };
  }
}

/** SK4.2: rebases on GitHub with the login the pass's own calls use. */
export function githubStackRebase(
  repository: string,
  s: StackPlan["rebase"],
): StackRebaseResult {
  return rebaseStack({
    ...s,
    remote: `https://github.com/${repository}.git`,
    env: { ...process.env, GH_TOKEN: ghToken() },
  });
}

/** SK4.2: one stack branch and the head the pass read for it. */
export interface StackBranch {
  branch: string;
  head: string;
}
/** SK4.2: the stack a pass rebases, bottom first, with the base it read. */
export interface StackRebase {
  /** The Git remote the clone fetches from and pushes to. */
  remote: string;
  base: string;
  baseHead: string;
  branches: StackBranch[];
  /** Whether the bottom misses the base head, so it rebases onto it first. */
  bottom: boolean;
  /** SK6.5: the commit the bottom's own commits start after, when its base changed. */
  from?: string;
  /** The environment `git` and `gh stack` run with, holding the pass's login. */
  env?: NodeJS.ProcessEnv;
}
/** SK4.3, SK4.4: what a stack rebase did. */
export type StackRebaseResult =
  /** The branches it pushed, each with its new head. */
  | { pushed: StackBranch[] }
  /** The branch whose rebase stopped and the paths both sides changed. */
  | { conflict: { branch: string; paths: string[] } }
  /** Why it pushed nothing, such as a lease GitHub refused. */
  | { refused: string };

/** Runs one command in `cwd`, returning its exit status and output. */
export type Run = (
  command: string,
  args: string[],
  cwd: string,
  env?: NodeJS.ProcessEnv,
) => { status: number; output: string };

export const run: Run = (command, args, cwd, env) => {
  const r = spawnSync(command, args, {
    cwd,
    env: env ?? process.env,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    timeout: 300000,
    maxBuffer: 64 * 1024 * 1024,
  });
  if (r.error) throw r.error;
  return { status: r.status ?? 1, output: `${r.stdout}${r.stderr}`.trim() };
};

/**
 * SK4.2-SK4.4, §D4: rebases a stack in a private clone that fetches each
 * branch by the head read and the base by the base head read, and fetches
 * nothing after. The bottom rebases onto the base head with `git rebase`
 * when it misses it, then `gh stack rebase --no-trunk` rebases each branch
 * onto the one below. One atomic push leases each rebased branch at its
 * read head, so a push the pass didn't see fails it and rewrites nothing.
 */
export function rebaseStack(
  s: StackRebase,
  exec: Run = run,
): StackRebaseResult {
  const dir = mkdtempSync(join(tmpdir(), "avoozl-stack-"));
  const step = (command: string, ...args: string[]) =>
      exec(command, args, dir, s.env),
    must = (command: string, ...args: string[]) => {
      const r = step(command, ...args);
      if (r.status) throw Error(`${command} ${args[0]} failed: ${r.output}`);
      return r.output;
    },
    tracking = (b: string) => `refs/remotes/origin/${b}`,
    // The branch a stopped rebase was rewriting, from Git's own state.
    stopped = () => {
      for (const d of ["rebase-merge", "rebase-apply"]) {
        const f = join(dir, ".git", d, "head-name");
        if (existsSync(f))
          return readFileSync(f, "utf8")
            .trim()
            .replace(/^refs\/heads\//, "");
      }
    },
    conflict = (abort: string[]): StackRebaseResult => {
      const branch = stopped(),
        paths = step("git", "diff", "--name-only", "--diff-filter=U")
          .output.split("\n")
          .filter(Boolean);
      step(abort[0], ...abort.slice(1));
      if (!branch) return { refused: "The rebase failed with no conflict." };
      return { conflict: { branch, paths } };
    };
  try {
    must("git", "init", "--quiet");
    must("git", "remote", "add", "origin", s.remote);
    must(
      "git",
      ...ghAuth,
      "fetch",
      "--quiet",
      "--no-tags",
      "origin",
      ...s.branches.map((b) => `${b.head}:${tracking(b.branch)}`),
      `${s.baseHead}:${tracking(s.base)}`,
    );
    must("git", "branch", "--quiet", s.base, tracking(s.base));
    for (const b of s.branches)
      must("git", "branch", "--quiet", b.branch, tracking(b.branch));
    const bottom = s.branches[0].branch;
    must("git", "checkout", "--quiet", bottom);
    if (
      s.bottom &&
      step(
        "git",
        "rebase",
        "--quiet",
        ...(s.from ? ["--onto", s.baseHead, s.from] : [s.baseHead]),
      ).status
    )
      return conflict(["git", "rebase", "--abort"]);
    must(
      "gh",
      "stack",
      "init",
      "--base",
      s.base,
      ...s.branches.map((b) => b.branch),
    );
    if (step("gh", "stack", "rebase", "--no-trunk").status)
      return conflict(["gh", "stack", "rebase", "--abort"]);
    // SK4.2: a remote-tracking branch that moved means something fetched.
    for (const b of s.branches)
      if (must("git", "rev-parse", tracking(b.branch)) !== b.head)
        return { refused: `${b.branch} no longer names ${b.head}.` };
    const moved = s.branches.flatMap((b) => {
      const head = must("git", "rev-parse", `refs/heads/${b.branch}`);
      return head === b.head ? [] : [{ branch: b.branch, head, read: b.head }];
    });
    if (!moved.length) return { pushed: [] };
    // SK4.3: never `gh stack push`, which leases at the tip it fetches.
    const pushed = step(
      "git",
      ...ghAuth,
      "-c",
      "push.pushOption=pull.stacked",
      "push",
      "--quiet",
      "origin",
      "--atomic",
      ...moved.map(
        (m) => `--force-with-lease=refs/heads/${m.branch}:${m.read}`,
      ),
      ...moved.map((m) => `refs/heads/${m.branch}:refs/heads/${m.branch}`),
    );
    if (pushed.status) return { refused: pushed.output };
    return { pushed: moved.map(({ branch, head }) => ({ branch, head })) };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
