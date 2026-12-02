// GitHub as far as pull request landing reads and writes it, for tests: a
// fake over a bare origin that a merge moves, and the early review calls
// (pf-6.4). Shared by the pull request landing tests and the workflow kit.
import fs from "node:fs";
import path from "node:path";
import { digest } from "../../model.ts";
import type { Edge, Task } from "../../types.ts";
import { Store } from "../store/store.ts";
import { git } from "./delivery-fixture.ts";
import { snapshot } from "./fixtures.ts";
import { partialFake } from "./partial-fake.ts";
import { found } from "./view-shapes.ts";
import type { LandOptions } from "../landing/direct-landing.ts";

export type Github = NonNullable<LandOptions["github"]>;
// A pull request on the fake.
export interface FakePull {
  number: number;
  state: string;
  head: { ref: string; sha: string };
  base: { sha: string };
  mergeable: boolean;
  draft: boolean;
  merged_at?: string;
  merged_by?: { login: string };
  merge_commit_sha?: string;
  node_id?: string;
  title?: string;
  body?: string;
}
// What the fake records, its pull requests, and how a test sets the check.
export interface Extras {
  calls: {
    created: number;
    merged: { number: number; sha: string; method?: string }[];
    statuses: Record<string, unknown>[];
    deleted: string[];
    ready: number[];
    updated: string[];
  };
  pulls: FakePull[];
  setChecks: (value: string) => void;
  // When check runs began, and when the pull request left draft (early
  // review's D14 reads both).
  setTimes: (times: { started?: string; readyAt?: string | null }) => void;
}

// GitHub as far as pull request landing reads and writes it. A merge moves
// the bare origin's main to the head (a fast-forward stands in for it).
export function fakeGithub(w: { origin: string }) {
  const pulls: FakePull[] = [],
    calls: Extras["calls"] = {
      created: 0,
      merged: [],
      statuses: [],
      deleted: [],
      ready: [],
      updated: [],
    };
  let conclusion = "pending",
    started: string | undefined,
    readyAt: string | null = null;
  const pullOf = (n: number) => found(pulls.find((p) => p.number === n));
  const github = partialFake<Github & Extras>({
    calls,
    pulls,
    setChecks: (value) => (conclusion = value),
    setTimes: (times) => {
      if ("started" in times) started = times.started;
      if ("readyAt" in times) readyAt = times.readyAt ?? null;
    },
    pullRequestHeads: async (_repo: string, branches: string[]) =>
      Object.fromEntries(
        branches.map((branch) => {
          const open = pulls.find(
            (p) => p.state === "open" && p.head.ref === branch,
          );
          return [branch, open ? { number: open.number } : null];
        }),
      ),
    updatePullRequest: async (
      _repo: string,
      n: number,
      { body }: { body: string },
    ) => {
      pullOf(n).body = body;
      calls.updated.push(body);
    },
    markPullRequestReadyForReview: async (nodeId: string) => {
      const pull = pulls.find((p) => p.node_id === nodeId);
      if (pull) pull.draft = false;
      calls.ready.push(Number(pull?.number));
    },
    pullRequestReadyAt: async () => readyAt,
    currentUser: async () => ({ login: "bot" }),
    branchHead: async () => ({ oid: git(w.origin, "rev-parse", "main") }),
    listPullRequests: async (_repo, { head }) =>
      pulls.filter((p) => `acme:${p.head.ref}` === head),
    pullRequest: async (_repo, n) => {
      const pull = pullOf(n);
      // GitHub reads the head from the pushed branch.
      if (pull.state === "open")
        pull.head.sha = git(w.origin, "rev-parse", pull.head.ref);
      return structuredClone(pull);
    },
    createPullRequest: async (_repo, input) => {
      calls.created += 1;
      const pull: FakePull = {
        number: pulls.length + 1,
        state: "open",
        head: {
          ref: String(input.head),
          sha: git(w.origin, "rev-parse", String(input.head)),
        },
        base: { sha: git(w.origin, "rev-parse", "main") },
        mergeable: true,
        draft: Boolean(input.draft),
        node_id: `N${pulls.length + 1}`,
        title: String(input.title),
        body: String(input.body),
      };
      pulls.push(pull);
      return structuredClone(pull);
    },
    // Only the signed-in login has rights; the local operator is not a
    // GitHub login.
    permission: async (_repo, login) => ({
      permission: login === "bot" ? "write" : "none",
    }),
    branchRules: async () => [
      {
        type: "required_status_checks",
        parameters: { required_status_checks: [{ context: "build" }] },
      },
    ],
    branch: async () => ({ protection: { enabled: false } }),
    branchProtection: async () => null,
    checkRuns: async () => [
      {
        name: "build",
        status: conclusion === "pending" ? "in_progress" : "completed",
        conclusion: conclusion === "pending" ? null : conclusion,
        started_at: started,
        output:
          conclusion === "failure"
            ? {
                title: "build failed",
                summary: "Running 12 tests\nError: expected 3 rows, got 2",
              }
            : { title: null, summary: null },
      },
    ],
    commitStatus: async () => ({ statuses: [] }),
    createCommitStatus: async (
      _repo: string,
      sha: string,
      input: Record<string, unknown>,
    ) => calls.statuses.push({ sha, ...input }),
    pullRequestReviews: async () => [],
    deleteBranch: async (_repo: string, branch: string) =>
      calls.deleted.push(branch),
    mergePullRequest: async (
      _repo: string,
      n: number,
      { sha, method }: { sha: string; method?: string },
    ) => {
      const pull = pullOf(n);
      if (pull.head.sha !== sha) return { merged: false };
      git(w.origin, "update-ref", "refs/heads/main", sha);
      Object.assign(pull, {
        state: "closed",
        merged_at: "2026-11-17T00:00:00Z",
        merged_by: { login: "bot" },
        merge_commit_sha: sha,
      });
      calls.merged.push({ number: n, sha, method });
      return { merged: true };
    },
  });
  return github;
}

// A person merges the pull request on GitHub: origin's main moves to its head.
export const mergeOnGitHub = (w: { origin: string }, pull: FakePull) => {
  git(w.origin, "update-ref", "refs/heads/main", pull.head.sha);
  Object.assign(pull, {
    state: "closed",
    merged_at: "2026-11-18T00:00:00Z",
    merged_by: { login: "mona" },
    merge_commit_sha: pull.head.sha,
  });
};

// The workspace database at `file` of a `pr` repository `app` (acme/app) at
// `checkout`, holding `tasks` and spec `s`, whose plan row gets `plan`.
export function landingStore(
  file: string,
  { root, checkout }: { root: string; checkout: string },
  {
    tasks,
    edges = [],
    plan = {},
  }: { tasks: Task[]; edges?: Edge[]; plan?: Record<string, unknown> },
) {
  const store = new Store(file);
  store.initialize({ ...snapshot(), tasks, edges });
  store.put("repositories", {
    id: "app",
    root: fs.realpathSync.native(checkout),
    baseBranch: "main",
    landing: "pr",
    github: "acme/app",
    worktreeRoot: path.join(root, "wt"),
  });
  store.put("plans", { id: "s", spec: "s", hash: digest("plan s"), ...plan });
  return store;
}
