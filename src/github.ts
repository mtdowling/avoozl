import {
  fetched,
  ghAuth,
  git,
  GitHubApi,
  GitHubHttpError,
} from "./github-api.ts";
export { GitHubHttpError, SetupNeeded } from "./github-api.ts";
import {
  defaultLabels,
  lensCheck,
  requiredChecks,
  type CheckSource,
  type Destination,
  type Labels,
} from "./policy.ts";
import {
  OPEN_PULLS,
  restAnswers,
  type PullNode,
  type PullPage,
} from "./pull-batch.ts";
import type { LensVerdict } from "./state.ts";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
/** GP1.1: the gate's commit status context, as `GATE` in gate.ts. */
const GATE = "avoozl/gate";
/** BU10.3: a carried lens status's description, naming the reviewed head. */
export const carriedText = (head: string) =>
  `Carried from ${head}: only clean base merges since.`;
/** BU10.4: the reviewed head a lens status description says it carries. */
export const carriedFrom = (text?: string | null) =>
  /^Carried from (\S+):/.exec(text ?? "")?.[1];
interface Commit {
  sha: string;
  message: string;
  tree: { sha: string };
  parents: { sha: string }[];
}
export interface Issue {
  number: number;
  id?: number;
  node_id?: string;
  body: string | null;
  state: string;
  state_reason?: string | null;
  user: { login: string };
  assignees: { login: string }[];
  labels: { name: string }[];
  pull_request?: unknown;
  html_url: string;
}
interface Pull {
  number: number;
  title: string;
  state: string;
  draft: boolean;
  merged: boolean;
  merged_at: string | null;
  merge_commit_sha: string | null;
  head: { ref: string; sha: string; repo: { full_name: string } | null };
  base: { ref: string; repo: { full_name: string } };
  created_at: string;
  user: { login: string };
  merged_by?: { login: string; type: string } | null;
  html_url: string;
  requested_reviewers: { login: string }[];
  mergeable?: boolean | null;
  body?: string | null;
  node_id?: string;
  auto_merge?: unknown;
  /** MQ3.6: the PR's merge queue entry, which only the batched read holds. */
  merge_queue_entry?: QueueEntry | null;
  /** SK3.4: the stack GitHub holds the PR in, if any. */
  stack?: RestStack | null;
}
/** SK2.4, SK3.4: a PR's `stack` field, as a PR read returns it. */
export interface RestStack {
  number: number;
  /** The PR's place in the stack, 1 at the bottom. */
  position: number;
  size: number;
  base: { ref: string };
}
/** SK2: the stack a PR is in, from the PR read. */
export interface PullStack {
  number: number;
  position: number;
  size: number;
  /** The stack's base branch, which its bottom PR targets. */
  base: string;
}
/** MQ6.4, MQ7.4: the `fields` of a PR's newest timeline event of `type`. */
const lastEvent = (type: string, item: string, fields: string) =>
  `query($owner: String!, $name: String!, $number: Int!) {
  repository(owner: $owner, name: $name) {
    pullRequest(number: $number) {
      timelineItems(last: 1, itemTypes: [${type}]) {
        nodes { ... on ${item} { ${fields} } }
      }
    }
  }
}`;
const ENQUEUER = lastEvent(
  "ADDED_TO_MERGE_QUEUE_EVENT",
  "AddedToMergeQueueEvent",
  "actor { __typename login }",
);
const REMOVAL = lastEvent(
  "REMOVED_FROM_MERGE_QUEUE_EVENT",
  "RemovedFromMergeQueueEvent",
  "createdAt reason",
);
const FORCE_PUSH = lastEvent(
  "HEAD_REF_FORCE_PUSHED_EVENT",
  "HeadRefForcePushedEvent",
  "beforeCommit { oid } afterCommit { oid }",
);
interface Review {
  user: { login: string };
  state: string;
  commit_id: string;
  submitted_at: string;
  id: number;
}
export interface RepairSource {
  comments?: string[];
  kind: "review" | "check" | "conflict" | "comment" | "members";
  /**
   * For a `comment` or a steer's `members`, the steering author's login.
   * For a pass's own `members` round (MT7.5, MT8.1, MT8.4), the first
   * member it drops.
   */
  name: string;
  /** MT6.5, MT7.1: for `members`, the member to drop and each later one. */
  tasks?: string[];
  head: string;
  url: string;
  /** BU2.1: for a `conflict`, the base head that doesn't merge cleanly. */
  base?: string;
  /** BU2.1: for a `conflict`, the paths both sides changed. */
  paths?: string[];
}
export interface CheckEvidence {
  name: string;
  head: string;
  at: string | null;
  runs?: {
    url: string;
    startedAt: string | null;
    completedAt: string | null;
  }[];
}
/** A check run on a commit, as a slow check's diagnosis reads it. */
export interface CheckRunRead {
  id: number;
  name: string;
  status: string;
  conclusion: string | null;
  started_at: string | null;
  completed_at: string | null;
  details_url: string | null;
  html_url: string;
  app?: { slug: string } | null;
}
/** A workflow run's latest attempt on a commit. */
export interface WorkflowRunRead {
  id: number;
  name: string;
  head_branch: string;
  head_sha: string;
  event: string;
  status: string;
  conclusion?: string | null;
  run_attempt: number;
  created_at: string;
  run_started_at?: string;
  html_url: string;
}
/** A job of a workflow run's latest attempt. */
export interface JobRead {
  id: number;
  name: string;
  status: string;
  created_at: string;
  started_at: string | null;
  completed_at: string | null;
  labels: string[];
  html_url: string;
}
/** MQ1.3: the `merge_queue` rule's parameters Avoozl checks. */
export interface QueueRule {
  merge_method: string;
  grouping_strategy: string;
  /** MQ19.2, MQ19.3: the queue's Build concurrency and merge floor. */
  max_entries_to_build?: number;
  min_entries_to_merge?: number;
}
/** MQ4.2: one queue entry's PR head and queued commit, for the gate. */
export interface QueuedCommit {
  number: number;
  head: string;
  /** The queued commit, once GitHub built it. */
  commit?: string;
  state: string;
}
const MERGE_QUEUE = `query($owner: String!, $name: String!, $branch: String!) {
  repository(owner: $owner, name: $name) {
    mergeQueue(branch: $branch) {
      entries(first: 100) {
        nodes { state headCommit { oid } pullRequest { number headRefOid } }
      }
    }
  }
}`;
/** MQ3.6: a PR's place in its base's merge queue. */
export interface QueueEntry {
  position: number;
  state: string;
  /** MQ12.1: the entry jumped the queue. Only the base's entries read holds it. */
  jump?: boolean;
  /** MQ11.3: GitHub started to build the entry's queued commit. */
  built?: boolean;
}
/** MQ3.4: GitHub's answer to a `merge-async` request. */
export interface MergeAsync {
  status: "pending" | "merged" | "enqueued" | "failed";
  details: { message?: string; uuid?: string };
}
export interface PullFact {
  sources?: RepairSource[];
  number: number;
  /** The PR title, which GitHub's squash commit title starts with. */
  title: string;
  /** GitHub's node ID, which auto-merge takes. */
  id?: string;
  /** BU6: GitHub has auto-merge turned on for the PR. */
  autoMerge?: boolean;
  /**
   * MQ3.6: the PR's merge queue entry, null when it is in no queue, and
   * missing when the PR read didn't hold it.
   */
  queue?: QueueEntry | null;
  url: string;
  /** The PR's head branch. */
  branch: string;
  /** SK2.1: the PR's base branch. */
  base?: string;
  /** SK2.4, SK3.4: the stack GitHub holds the PR in, or null for none. */
  stack?: PullStack | null;
  head: string;
  baseHead?: string;
  checkEvidence?: CheckEvidence[];
  reviewEvidence?: { login: string; head: string; at: string; role?: string }[];
  created: string;
  merged: string | null;
  commit: string | null;
  incorporated: boolean;
  /** BU1.1: the head doesn't contain the destination base head. */
  behind?: boolean;
  /** GitHub's mergeability of the base into the head; null while unknown. */
  mergeable?: boolean | null;
  /** BU1.3: required checks still running on the head. */
  pending?: string[];
  contained: boolean;
  open: boolean;
  draft: boolean;
  missing: string[];
  failed: string[];
  /** Required contexts whose latest status is pending, with its time. */
  pendingSince?: Record<string, string>;
  /** IS5.6: when each required lens's latest status was posted. */
  lensAt?: Record<string, string>;
  reviewed: boolean;
  /** SK7.7: each reviewer whose latest review approved, or was dismissed, on another head. */
  stale?: { login: string; head: string }[];
  reviewers: string[];
  author?: string;
  /** IS6.7: the PR body, read for closing keywords. */
  body?: string | null;
  merger?: { login: string; type: string } | null;
  /** The person whose merge accepted the PR on a human-landing destination. */
  acceptedBy?: string;
  /** The landing conditions that merge accepted without, as check names or `reviews`, `changes` and `base`. */
  unmet?: string[];
  /** MQ7.2: the queued commit a queue merge came from. */
  queued?: string;
  changes: boolean;
  queueAt: string | null;
  startAt: string | null;
  finishAt: string | null;
  reviewAt: string | null;
}
/** GitHub's own squash commit title: the PR title and its number. */
const squashTitle = (p: PullFact) => `${p.title} (#${p.number})`;
export class GitHub extends GitHubApi {
  /** GP9.2, GP9.5: the tracker policy's label names. */
  labels: Labels = defaultLabels;
  private mutated = -Infinity;
  /**
   * PJ11.2: GitHub asks for a second between mutation requests, so this
   * waits until one has passed since the last Projects mutation.
   */
  spaceMutation() {
    const wait = this.mutated + 1000 - this.msNow();
    if (wait > 0) this.pause(wait);
    this.mutated = this.msNow();
  }
  msNow() {
    return Date.now();
  }
  pause(ms: number) {
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
  }
  ref(repo: string, branch: string) {
    return (
      this.optional<{ object: { sha: string } }>(
        `repos/${repo}/git/ref/heads/${branch}`,
      )?.object.sha ?? null
    );
  }
  commit(repo: string, sha: string) {
    return this.api<Commit>(`repos/${repo}/git/commits/${sha}`);
  }
  /** A file's text at a ref, or null when it doesn't exist. */
  file(repo: string, path: string, ref: string) {
    const f = this.optional<{ content: string; encoding: string }>(
      `repos/${repo}/contents/${path.split("/").map(encodeURIComponent).join("/")}?ref=${encodeURIComponent(ref)}`,
    );
    if (!f) return null;
    if (f.encoding !== "base64")
      throw Error(`Unrecognized encoding of ${path}.`);
    return Buffer.from(f.content, "base64").toString("utf8");
  }
  newCommit(repo: string, tree: string, parents: string[], message: string) {
    return this.api<Commit>(`repos/${repo}/git/commits`, "POST", {
      tree,
      parents,
      message,
    }).sha;
  }
  createRef(repo: string, branch: string, sha: string) {
    this.api(`repos/${repo}/git/refs`, "POST", {
      ref: `refs/heads/${branch}`,
      sha,
    });
  }
  /** Whether repo is a fork whose parent or network root is upstream. */
  forkOf(repo: string, upstream: string) {
    const r = this.api<{
      fork: boolean;
      parent?: { full_name: string };
      source?: { full_name: string };
    }>(`repos/${repo}`);
    return (
      r.fork &&
      [r.parent?.full_name, r.source?.full_name].some(
        (n) => n?.toLowerCase() === upstream.toLowerCase(),
      )
    );
  }
  /** Push sha from one repository's branch to a branch of another, without force. */
  push(from: string, branch: string, sha: string, to: string, target: string) {
    try {
      fetched(from, branch, (dir) =>
        git(dir, [
          ...ghAuth,
          "push",
          "--quiet",
          `https://github.com/${to}.git`,
          `${sha}:refs/heads/${target}`,
        ]),
      );
    } catch (e) {
      const err = e as Error & { stderr?: string };
      throw Error(String(err.stderr || err.message).trim());
    }
  }
  /**
   * SI4.1: merges `theirs` into `ours`, both commits on branches of `repo`,
   * with `git merge --no-ff` in a private clone and pushes the merge to
   * `target` without force. Returns the merge commit, or null when the
   * merge conflicts, with nothing pushed. A clone with no Git identity
   * commits as `login`'s GitHub noreply address.
   */
  syncMerge(
    repo: string,
    ours: { branch: string; sha: string },
    theirs: { branch: string; sha: string },
    target: string,
    message: string,
    login: string,
  ): string | null {
    return this.mergeHeads(repo, [ours, theirs], target, () => message, login);
  }
  /**
   * MQ24.4, MQ24.5: a train head: the first member's head with each other
   * member's head merged in order with `--no-ff`, pushed to `target`
   * without force. Null when a merge conflicts, with nothing pushed.
   */
  trainMerge(
    repo: string,
    heads: { branch: string; sha: string; number: number }[],
    target: string,
    login: string,
  ): string | null {
    return this.mergeHeads(
      repo,
      heads,
      target,
      (i) => `Merge #${heads[i].number} into ${target}`,
      login,
    );
  }
  /**
   * Merges each head after the first into it in order, in a private clone,
   * and pushes the result to `target` without force (SI4.1, MQ24.4).
   */
  private mergeHeads(
    repo: string,
    heads: { branch: string; sha: string }[],
    target: string,
    message: (i: number) => string,
    login: string,
  ): string | null {
    const dir = mkdtempSync(join(tmpdir(), "avoozl-sync-")),
      url = `https://github.com/${repo}.git`,
      [ours, ...rest] = heads;
    try {
      git(dir, ["init", "--quiet"]);
      git(dir, [
        ...ghAuth,
        "fetch",
        "--quiet",
        "--no-tags",
        url,
        ...heads.map((h) => `refs/heads/${h.branch}`),
      ]);
      git(dir, ["checkout", "--quiet", "--detach", ours.sha]);
      let who: string[] = [];
      try {
        git(dir, ["config", "user.email"]);
      } catch {
        who = [
          "-c",
          `user.name=${login}`,
          "-c",
          `user.email=${login}@users.noreply.github.com`,
        ];
      }
      for (const [i, theirs] of rest.entries())
        try {
          git(dir, [
            ...who,
            "merge",
            "--quiet",
            "--no-ff",
            "-m",
            message(i + 1),
            theirs.sha,
          ]);
        } catch (e) {
          if (git(dir, ["ls-files", "--unmerged"]).trim()) return null;
          throw e;
        }
      const merge = git(dir, ["rev-parse", "HEAD"]).trim();
      try {
        git(dir, [
          ...ghAuth,
          "push",
          "--quiet",
          url,
          `${merge}:refs/heads/${target}`,
        ]);
      } catch (e) {
        const err = e as Error & { stderr?: string };
        throw Error(String(err.stderr || err.message).trim());
      }
      return merge;
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }
  /**
   * SI4.1, SI4.5: the head of the newest PR, open, closed or merged, from
   * `branch` into `base` of `repo`, or null when no PR came from it.
   */
  pullFrom(repo: string, branch: string, base: string) {
    return (
      this.list<Pull>(
        `repos/${repo}/pulls?state=all&head=${encodeURIComponent(`${repo.split("/")[0]}:${branch}`)}&base=${encodeURIComponent(base)}`,
      ).find(
        (p) =>
          p.head.ref === branch &&
          p.head.repo?.full_name.toLowerCase() === repo.toLowerCase() &&
          p.base.ref === base,
      )?.head.sha ?? null
    );
  }
  compare(repo: string, ancestor: string, tip: string) {
    if (ancestor === tip) return true;
    const local = this.clone;
    if (local && local.repo.toLowerCase() === repo.toLowerCase()) {
      const has = (sha: string) => {
        try {
          git(local.root, ["cat-file", "-e", `${sha}^{commit}`]);
          return true;
        } catch {
          return false;
        }
      };
      if (has(ancestor) && has(tip))
        try {
          git(local.root, ["merge-base", "--is-ancestor", ancestor, tip]);
          return true;
        } catch (e) {
          if ((e as { status?: number }).status === 1) return false;
          throw e;
        }
    }
    const result = this.api<{ status: string }>(
      `repos/${repo}/compare/${ancestor}...${tip}`,
    );
    return result.status === "ahead" || result.status === "identical";
  }
  /**
   * A full clone of `repo` that answers `compare()` for commits it holds,
   * with no API call.
   */
  clone?: { repo: string; root: string };
  writer(repo: string, login: string) {
    const data = this.optional<{
      permission: string;
      user?: { permissions?: { push: boolean } };
    }>(`repos/${repo}/collaborators/${encodeURIComponent(login)}/permission`);
    return (
      data?.user?.permissions?.push === true ||
      ["admin", "maintain", "write"].includes(data?.permission ?? "")
    );
  }
  /**
   * GP9.5: whether the label is on the issue. The workflow removes a
   * non-writer's label, so its presence is enough.
   */
  stopped(issue: Issue) {
    return issue.labels.some((l) => l.name === this.labels.paused);
  }
  private apps = new Map<string, number | undefined>();
  /**
   * GP9.4: the App whose receipts count in `repo`, from the workflow's
   * `AVOOZL_APP_ID` or else the repository variable of that name.
   */
  gateAppId(repo: string): number | undefined {
    const env = process.env.AVOOZL_APP_ID;
    if (env) return Number(env);
    const key = repo.toLowerCase();
    if (!this.apps.has(key)) {
      const v = this.optional<{ value: string }>(
        `repos/${repo}/actions/variables/AVOOZL_APP_ID`,
      );
      this.apps.set(key, v && /^\d+$/.test(v.value) ? +v.value : undefined);
    }
    return this.apps.get(key);
  }
  /**
   * IS7.1: whether a writer removed `login` from the issue's assignees after
   * the time `since` gives and it is not assigned again. A claim of a login
   * that was never assigned, or that only went quiet, stays. `since` is
   * asked only once such an event is found, so its read costs nothing else.
   */
  unassigned(
    repo: string,
    issue: Issue,
    login: string,
    since: () => string | undefined,
  ) {
    const is = (l: string) => l.toLowerCase() === login.toLowerCase();
    if (issue.assignees.some((a) => is(a.login))) return false;
    let after: number | undefined;
    return this.list<{
      event: string;
      assignee?: { login: string } | null;
      actor: { login: string } | null;
      created_at: string;
    }>(`repos/${repo}/issues/${issue.number}/events`).some(
      (e) =>
        e.event === "unassigned" &&
        !!e.assignee &&
        is(e.assignee.login) &&
        !!e.actor &&
        Date.parse(e.created_at) >
          (after ??= Date.parse(since() ?? "") || -Infinity) &&
        this.writer(repo, e.actor.login),
    );
  }
  /** GP9.2: the gate App's bot login, whose spec issues count as a writer's. */
  gateApp?: string;
  /** GP9.2: every issue with the spec label, oldest first, without PRs. */
  specIssues(repo: string) {
    return this.list<Issue>(
      `repos/${repo}/issues?labels=${encodeURIComponent(this.labels.spec)}&state=all&sort=created&direction=asc`,
    ).filter((i) => !i.pull_request);
  }
  trackingIssue(
    repo: string,
    marker: string,
    known?: number,
  ): Issue | undefined {
    const trusted = (i: Issue) =>
      !i.pull_request &&
      i.body?.split(/\r?\n/).includes(marker) &&
      (i.user.login === this.gateApp || this.writer(repo, i.user.login));
    if (known) {
      const issue = this.api<Issue>(`repos/${repo}/issues/${known}`);
      if (!trusted(issue))
        throw Error(`Tracking marker or author changed on issue #${known}.`);
      return issue;
    }
    return this.specIssues(repo).find(trusted);
  }
  /** Whether `repo` has the label, as an issue list filter needs. */
  hasLabel(repo: string, name: string) {
    return !!this.optional(`repos/${repo}/labels/${encodeURIComponent(name)}`);
  }
  openIssue(
    repo: string,
    title: string,
    body: string,
    assignees: string[],
    labels: string[] = [],
  ) {
    return this.api<Issue>(`repos/${repo}/issues`, "POST", {
      title,
      body,
      assignees,
      ...(labels.length ? { labels } : {}),
    });
  }
  deleteComment(repo: string, id: number) {
    this.api(`repos/${repo}/issues/comments/${id}`, "DELETE");
  }
  updateIssue(repo: string, number: number, fields: Record<string, unknown>) {
    return this.api<Issue>(`repos/${repo}/issues/${number}`, "PATCH", fields);
  }
  mergedPull(
    repo: string,
    sha: string,
    base: string,
    hint?: number,
    mergeCommit = false,
  ) {
    const pulls = this.list<{ number: number }>(
      `repos/${repo}/commits/${sha}/pulls`,
    );
    // A newly merged PR can be absent from GitHub's commit index. A title
    // supplies a lookup hint only. GitHub must verify the exact merge SHA.
    const indexed = new Set(pulls.map((p) => p.number));
    if (!indexed.size && hint) pulls.push({ number: hint });
    if (!pulls.length && mergeCommit) {
      const closed = this.list<Pull>(
        `repos/${repo}/pulls?state=closed&base=${encodeURIComponent(base)}`,
      );
      pulls.push(
        ...closed.filter((p) => p.merged_at && p.merge_commit_sha === sha),
      );
    }
    for (const { number } of pulls) {
      const p = this.optional<
        Pull & {
          merged_by: { login: string; type: string } | null;
          commits: number;
        }
      >(`repos/${repo}/pulls/${number}`);
      if (
        p?.merged &&
        (indexed.has(number) || p.merge_commit_sha === sha) &&
        p.merged_at &&
        p.merge_commit_sha &&
        p.base.ref === base &&
        p.base.repo.full_name.toLowerCase() === repo.toLowerCase()
      )
        return {
          sha: p.merge_commit_sha,
          at: p.merged_at,
          number,
          merger: p.merged_by,
          head: p.head.sha,
          commits: p.commits,
        };
    }
    return null;
  }
  /** A human sign-off: an eligible merger, or an approval of the head by someone other than the author. */
  manualSigner(
    repo: string,
    pull: {
      number: number;
      head: string;
      at?: string | null;
      merger?: { login: string; type: string } | null;
      author?: string;
    },
    allowed: string[],
    runner: string,
  ) {
    const eligible = (user: { login: string; type: string } | null) =>
      user?.type === "User" &&
      user.login.toLowerCase() !== runner.toLowerCase() &&
      (!allowed.length ||
        allowed.some(
          (login) => login.toLowerCase() === user.login.toLowerCase(),
        ));
    if (eligible(pull.merger ?? null)) return true;
    const reviews = this.list<
      Review & { user: { login: string; type: string } }
    >(`repos/${repo}/pulls/${pull.number}/reviews`);
    const latest = new Map<string, string>();
    for (const r of reviews) {
      if (
        r.commit_id === pull.head &&
        (!pull.at || Date.parse(r.submitted_at) <= Date.parse(pull.at)) &&
        eligible(r.user) &&
        r.user.login.toLowerCase() !== pull.author?.toLowerCase() &&
        ["APPROVED", "CHANGES_REQUESTED", "DISMISSED"].includes(r.state)
      )
        latest.set(r.user.login, r.state);
    }
    return [...latest].some(
      ([login, state]) =>
        state === "APPROVED" &&
        (allowed.length > 0 || this.writer(repo, login)),
    );
  }
  /** One pass's rules reads, by endpoint, while `oneRulesRead` runs. */
  private ruleReads?: Map<string, unknown[]>;
  /**
   * MQ1.1: runs `body` with each base's rules read at most once, so the
   * queue rule costs no read beyond the strict-check and gate reads.
   */
  oneRulesRead<T>(body: () => T): T {
    if (this.ruleReads) return body();
    this.ruleReads = new Map();
    try {
      return body();
    } finally {
      this.ruleReads = undefined;
    }
  }
  private branchRules<T>(repo: string, base: string): T[] {
    const endpoint = `repos/${repo}/rules/branches/${encodeURIComponent(base)}`;
    if (!this.ruleReads) return this.list<T>(endpoint);
    if (!this.ruleReads.has(endpoint))
      this.ruleReads.set(endpoint, this.list<T>(endpoint));
    return this.ruleReads.get(endpoint) as T[];
  }
  strictBase(repo: string, base: string) {
    const branch = encodeURIComponent(base),
      classic = this.optional<{
        required_status_checks?: { strict: boolean };
        enforce_admins?: { enabled: boolean };
      }>(`repos/${repo}/branches/${branch}/protection`);
    if (
      classic?.required_status_checks?.strict &&
      classic.enforce_admins?.enabled
    )
      return true;
    // Active rules apply to the branch. Refuse automatic merge if the actor can bypass a ruleset.
    const rules = this.branchRules<{
      type: string;
      ruleset_id: number;
      parameters?: { strict_required_status_checks_policy: boolean };
    }>(repo, base);
    return rules.some(
      (r) =>
        r.type === "required_status_checks" &&
        r.parameters?.strict_required_status_checks_policy &&
        this.api<{ bypass_actors?: unknown[] }>(
          `repos/${repo}/rulesets/${r.ruleset_id}?includes_parents=true`,
        ).bypass_actors?.length === 0,
    );
  }
  /**
   * BU9.4: whether any rule on the base requires a branch to be up to date
   * before merging, whoever may bypass it. Rules it can't read count.
   */
  strictRule(repo: string, base: string) {
    const branch = encodeURIComponent(base);
    try {
      return (
        !!this.optional<{ required_status_checks?: { strict: boolean } }>(
          `repos/${repo}/branches/${branch}/protection`,
        )?.required_status_checks?.strict ||
        // Only a required status checks rule carries this parameter.
        this.branchRules<{
          parameters?: { strict_required_status_checks_policy?: boolean };
        }>(repo, base).some(
          (r) => !!r.parameters?.strict_required_status_checks_policy,
        )
      );
    } catch (e) {
      if (e instanceof GitHubHttpError) return true;
      throw e;
    }
  }
  /**
   * MQ1.1: the base's `merge_queue` rule, from the same rules read as
   * `gated()` and `strictBase()`. None when the rules can't be read, so
   * the base keeps today's landing.
   */
  queueRule(repo: string, base: string) {
    try {
      return this.branchRules<{ type: string; parameters?: QueueRule }>(
        repo,
        base,
      ).find((r) => r.type === "merge_queue")?.parameters;
    } catch (e) {
      if (e instanceof GitHubHttpError) return undefined;
      throw e;
    }
  }
  /**
   * SK1.1: whether the base's rules include `non_fast_forward`, from the
   * same rules read as the queue and gate rules. False when unreadable.
   */
  fastForwardOnly(repo: string, base: string) {
    try {
      return this.branchRules<{ type: string }>(repo, base).some(
        (r) => r.type === "non_fast_forward",
      );
    } catch (e) {
      if (e instanceof GitHubHttpError) return false;
      throw e;
    }
  }
  /**
   * SK1.1: whether GitHub answers the stacks list with 200. A 404, or any
   * other refusal, turns stacking off for the run.
   */
  stacksOn(repo: string) {
    try {
      this.api<unknown[]>(`repos/${repo}/stacks`);
      return true;
    } catch (e) {
      if (e instanceof GitHubHttpError) return false;
      throw e;
    }
  }
  /**
   * SK3.4: links PR `number` above PR `below`: a new stack of both when
   * `below` is in none, else onto `below`'s stack.
   */
  linkStack(
    repo: string,
    below: { number: number; stack?: PullStack | null },
    number: number,
  ) {
    if (below.stack)
      this.api(`repos/${repo}/stacks/${below.stack.number}/add`, "POST", {
        pull_requests: [number],
      });
    else
      this.api(`repos/${repo}/stacks`, "POST", {
        pull_requests: [below.number, number],
      });
  }
  /**
   * MQ4.2: whether the base has a merge queue whose rules require
   * `avoozl/gate`, from one rules read. False when it can't be read.
   */
  queueGated(repo: string, base: string) {
    try {
      const rules = this.branchRules<{
        type: string;
        parameters?: { required_status_checks?: { context: string }[] };
      }>(repo, base);
      return (
        rules.some((r) => r.type === "merge_queue") &&
        rules.some(
          (r) =>
            r.type === "required_status_checks" &&
            !!r.parameters?.required_status_checks?.some(
              (c) => c.context === GATE,
            ),
        )
      );
    } catch (e) {
      if (e instanceof GitHubHttpError) return false;
      throw e;
    }
  }
  /**
   * MQ4.4: the base's merge queue entries, from one GraphQL read. GraphQL
   * reads aren't kept in a snapshot, so each call reads GitHub now.
   * shortcut: reads the first 100 entries; page if a queue grows past that.
   */
  mergeQueue(repo: string, base: string): QueuedCommit[] {
    const [owner, name] = repo.split("/");
    const nodes =
      this.api<{
        data: {
          repository: {
            mergeQueue: {
              entries: {
                nodes: {
                  state: string;
                  headCommit: { oid: string } | null;
                  pullRequest: { number: number; headRefOid: string } | null;
                }[];
              };
            } | null;
          } | null;
        };
      }>("graphql", "POST", {
        query: MERGE_QUEUE,
        variables: { owner, name, branch: base },
      }).data.repository?.mergeQueue?.entries.nodes ?? [];
    return nodes.flatMap((n) =>
      n.pullRequest
        ? [
            {
              number: n.pullRequest.number,
              head: n.pullRequest.headRefOid,
              commit: n.headCommit?.oid,
              state: n.state,
            },
          ]
        : [],
    );
  }
  published(d: Destination, url: string) {
    const match =
      /^https:\/\/github\.com\/([^/]+\/[^/]+)\/pull\/([1-9]\d*)$/.exec(url);
    if (!match || match[1].toLowerCase() !== d.repository.toLowerCase())
      throw Error("Published PR names a different destination.");
    const p = this.api<Pull>(`repos/${d.repository}/pulls/${match[2]}`),
      repo = p.head.repo?.full_name;
    if (
      !repo ||
      !(d.publishedHeads.length ? d.publishedHeads : [d.repository]).some(
        (n) => n.toLowerCase() === repo.toLowerCase(),
      ) ||
      p.base.ref !== d.base ||
      p.base.repo.full_name.toLowerCase() !== d.repository.toLowerCase()
    )
      throw Error(
        "Published PR is outside the configured source or destination.",
      );
    return { number: p.number, repo, branch: p.head.ref, head: p.head.sha };
  }
  /**
   * GP3.2: every open PR into `repo`. A snapshot reads them with one
   * GraphQL query per 25 PRs, and keeps the PR, check run, status and
   * review answers it holds for later reads.
   */
  openPulls<T = Pull>(
    repo: string,
    sources: Record<string, CheckSource>[] = [],
  ): T[] {
    const endpoint = `repos/${repo}/pulls?state=open`;
    if (!this.snapshotted) return this.list<T>(endpoint);
    const [owner, name] = repo.split("/"),
      nodes: PullNode[] = [];
    let after: string | null = null,
      more = true;
    while (more) {
      const page: PullPage["repository"] = this.api<{ data: PullPage }>(
        "graphql",
        "POST",
        { query: OPEN_PULLS, variables: { owner, name, after } },
      ).data.repository;
      if (!page) throw Error(`GitHub has no repository ${repo}.`);
      nodes.push(...page.pullRequests.nodes);
      more = page.pullRequests.pageInfo.hasNextPage;
      after = page.pullRequests.pageInfo.endCursor;
    }
    this.remember(restAnswers(repo, nodes, sources));
    return this.list<T>(endpoint);
  }
  /**
   * IS6.1: open PRs into the destination base from the destination or a
   * `publishedHeads` repository.
   */
  taskPulls(d: Destination) {
    const sources = [d.repository, ...d.publishedHeads].map((n) =>
      n.toLowerCase(),
    );
    return this.list<Pull>(
      `repos/${d.repository}/pulls?state=open&base=${encodeURIComponent(d.base)}`,
    ).flatMap((p) =>
      p.head.repo &&
      sources.includes(p.head.repo.full_name.toLowerCase()) &&
      p.base.ref === d.base &&
      p.base.repo.full_name.toLowerCase() === d.repository.toLowerCase()
        ? [
            {
              number: p.number,
              url: p.html_url,
              repo: p.head.repo.full_name,
              branch: p.head.ref,
              head: p.head.sha,
              author: p.user.login,
            },
          ]
        : [],
    );
  }
  /**
   * MQ18.2, MQ18.3: every open PR into the base with whether it is in the
   * merge queue and has auto-merge on, from the open PR read, or undefined
   * where that read holds no queue entries, as outside a snapshot.
   */
  openQueue(d: Pick<Destination, "repository" | "base">) {
    if (!this.snapshotted) return undefined;
    const pulls = this.list<Pull>(
      `repos/${d.repository}/pulls?state=open&base=${encodeURIComponent(d.base)}`,
    );
    if (pulls.some((p) => p.merge_queue_entry === undefined)) return undefined;
    return pulls.map((p) => ({
      number: p.number,
      head: p.head.sha,
      queued: !!p.merge_queue_entry,
      autoMerge: !!p.auto_merge,
    }));
  }
  /** IS6.5: the merge base of `head` with the branch `base`. */
  mergeBase(repo: string, base: string, head: string) {
    return this.api<{ merge_base_commit: { sha: string } }>(
      `repos/${repo}/compare/${encodeURIComponent(base)}...${head}`,
    ).merge_base_commit.sha;
  }
  // A slow check's diagnosis reads these REST lists, because GraphQL has no
  // job creation time, runner labels or run attempt.
  /** The latest check runs on `sha`. */
  commitCheckRuns(repo: string, sha: string) {
    return this.list<CheckRunRead>(
      `repos/${repo}/commits/${sha}/check-runs?filter=latest`,
      "check_runs",
    );
  }
  /** Every workflow run on `sha`, on any branch or queue ref. */
  workflowRuns(repo: string, sha: string) {
    return this.list<WorkflowRunRead>(
      `repos/${repo}/actions/runs?head_sha=${sha}`,
      "workflow_runs",
    );
  }
  /** The jobs of run `id`'s latest attempt. */
  runJobs(repo: string, id: number) {
    return this.list<JobRead>(
      `repos/${repo}/actions/runs/${id}/jobs?filter=latest`,
      "jobs",
    );
  }
  /** Required check results on one commit; any finished after `before` count as missing. */
  checks(d: Destination, head: string, link: string, before: string | null) {
    const path = `repos/${d.repository}`,
      repo = d.repository;
    const required = requiredChecks(d);
    // GP4.1: a check counts only from the producer the policy names.
    const from = (name: string) => d.checkSources?.[name];
    const runs = this.list<{
      name: string;
      head_sha: string;
      status: string;
      conclusion: string | null;
      started_at: string | null;
      completed_at: string | null;
      id: number;
      app?: { id: number } | null;
    }>(`${path}/commits/${head}/check-runs?filter=latest`, "check_runs").filter(
      (r) => {
        const source = from(r.name);
        return (
          r.head_sha === head &&
          required.includes(r.name) &&
          (!source || ("app" in source && r.app?.id === source.app))
        );
      },
    );
    const statuses = this.list<{
      context: string;
      state: string;
      created_at: string;
      target_url?: string | null;
      creator?: { login: string } | null;
    }>(`${path}/commits/${head}/statuses`).filter((s) => {
      const source = from(s.context);
      return (
        !source ||
        ("creator" in source &&
          s.creator?.login.toLowerCase() === source.creator)
      );
    });
    const sources: RepairSource[] = [];
    const checkEvidence: CheckEvidence[] = [];
    const runUrl = (id: number) => `https://github.com/${repo}/runs/${id}`;
    const missing: string[] = [],
      failed: string[] = [];
    for (const key of required) {
      const found = runs.filter((r) => r.name === key),
        status = statuses.find((s) => s.context === key);
      const observations = [
        ...found.map((r) => ({
          state: r.status === "completed" ? r.conclusion : "pending",
          url: runUrl(r.id),
        })),
        ...(status
          ? [
              {
                state: status.state,
                url: status.target_url || link,
              },
            ]
          : []),
      ];
      const failures = observations.filter(
          (o) => !["pending", "success", null].includes(o.state),
        ),
        states = observations.map((o) => o.state);
      if (failures.length) {
        failed.push(key);
        for (const { url } of failures)
          sources.push({ kind: "check", name: key, head, url });
      } else if (
        !states.length ||
        states.some((s) => s !== "success") ||
        (before &&
          [
            ...found.map((r) => r.completed_at),
            ...(status ? [status.created_at] : []),
          ].some((t) => !t || t > before!))
      )
        missing.push(key);
      else
        checkEvidence.push({
          name: key,
          head,
          at: found[0]?.completed_at ?? status?.created_at ?? null,
          runs: found.map((r) => ({
            url: runUrl(r.id),
            startedAt: r.started_at ?? null,
            completedAt: r.completed_at ?? null,
          })),
        });
    }
    return { runs, statuses, sources, checkEvidence, missing, failed };
  }
  /**
   * MQ7.4: who last added PR `number` to the merge queue, with GitHub's
   * actor type (`User`, `Bot`, ...), or null. A bot's or App's enqueue
   * keeps its own type, so it never counts as a person's.
   */
  enqueuer(repo: string, number: number) {
    const actor = this.lastEvent<{
      actor?: { __typename: string; login: string };
    }>(ENQUEUER, repo, number)?.actor;
    return actor ? { login: actor.login, type: actor.__typename } : null;
  }
  /** MQ6.4: PR `number`'s newest removal from the queue, or null. */
  queueRemoval(repo: string, number: number) {
    const e = this.lastEvent<{ reason?: string; createdAt?: string }>(
      REMOVAL,
      repo,
      number,
    );
    return e?.createdAt ? { reason: e.reason ?? "", at: e.createdAt } : null;
  }
  /**
   * SK7.4, SK7.7: the heads before and after PR `number`'s newest force
   * push, which only a stack rebase or its conflict round makes.
   */
  forcePushed(repo: string, number: number) {
    const e = this.lastEvent<{
      beforeCommit?: { oid: string } | null;
      afterCommit?: { oid: string } | null;
    }>(FORCE_PUSH, repo, number);
    return e?.beforeCommit && e.afterCommit
      ? { before: e.beforeCommit.oid, after: e.afterCommit.oid }
      : null;
  }
  private lastEvent<T>(query: string, repo: string, number: number) {
    const [owner, name] = repo.split("/");
    return this.api<{
      data: {
        repository: {
          pullRequest: { timelineItems: { nodes: T[] } } | null;
        } | null;
      };
    }>("graphql", "POST", { query, variables: { owner, name, number } }).data
      .repository?.pullRequest?.timelineItems.nodes[0];
  }
  /**
   * BU8.6: branches `<branch>-2`, `<branch>-3` and on whose PR into the
   * destination base is open or merged, for a claim branch whose PR closed
   * unmerged. Probing stops at the first suffix with no PR.
   */
  rebuilds(d: Destination, branch: string) {
    const repo = d.repository,
      owner = repo.split("/")[0],
      found: string[] = [];
    // shortcut: probes at most up to `-9`, one list call each; read matching
    // PRs another way if rebuilds ever chain longer.
    for (let n = 2; n < 10; n++) {
      const ref = `${branch}-${n}`,
        rows = this.list<Pull>(
          `repos/${repo}/pulls?state=all&head=${encodeURIComponent(`${owner}:${ref}`)}&base=${encodeURIComponent(d.base)}`,
        ).filter(
          (p) =>
            p.head.ref === ref &&
            p.head.repo?.full_name.toLowerCase() === repo.toLowerCase() &&
            p.base.ref === d.base &&
            p.base.repo.full_name.toLowerCase() === repo.toLowerCase(),
        );
      if (!rows.length) break;
      if (rows.some((p) => p.state === "open" || p.merged_at)) found.push(ref);
    }
    return found;
  }
  observe(
    d: Destination,
    branch: string,
    start: string,
    binding?: { number: number; repo: string; branch: string; head: string },
    from = d.repository,
    claimed = true,
  ): PullFact | null {
    const repo = d.repository,
      base = d.base,
      path = `repos/${repo}`,
      owner = from.split("/")[0];
    const candidates = binding
      ? [{ number: binding.number }]
      : this.list<Pull>(
          `${path}/pulls?state=all&head=${encodeURIComponent(`${owner}:${branch}`)}&base=${encodeURIComponent(base)}`,
        ).filter(
          (p) =>
            p.head.ref === branch &&
            p.head.repo?.full_name.toLowerCase() === from.toLowerCase() &&
            p.base.ref === base &&
            p.base.repo.full_name.toLowerCase() === repo.toLowerCase() &&
            // A claim's branch starts at its recorded start commit, so a PR
            // whose head does not extend it belongs to an earlier claim that
            // reused the branch name.
            (!claimed || this.compare(repo, start, p.head.sha)),
        );
    if (!candidates.length) return null;
    if (candidates.length !== 1)
      throw Error(`Multiple PRs claim ${repo}:${branch}.`);
    const p = this.api<Pull>(`${path}/pulls/${candidates[0].number}`),
      head = p.head.sha;
    if (
      p.head.ref !== (binding?.branch ?? branch) ||
      p.head.repo?.full_name.toLowerCase() !==
        (binding?.repo ?? from).toLowerCase() ||
      p.base.ref !== base ||
      p.base.repo.full_name.toLowerCase() !== repo.toLowerCase()
    )
      throw Error("PR destination changed during observation.");
    this.prefetch([
      `${path}/commits/${head}/check-runs?filter=latest`,
      `${path}/commits/${head}/statuses`,
      `${path}/pulls/${p.number}/reviews`,
    ]);
    const { runs, statuses, sources, checkEvidence, missing, failed } =
      this.checks(d, head, `${p.html_url}/checks?sha=${head}`, p.merged_at);
    const required = requiredChecks(d),
      pendingSince: Record<string, string> = {},
      lensAt: Record<string, string> = {},
      pending: string[] = [];
    for (const key of required) {
      const status = statuses.find((s) => s.context === key);
      if (status?.state === "pending") pendingSince[key] = status.created_at;
      if (status && key.startsWith(lensCheck("")))
        lensAt[key] = status.created_at;
      if (
        status?.state === "pending" ||
        runs.some((r) => r.name === key && r.status !== "completed")
      )
        pending.push(key);
    }
    const reviews = this.list<Review>(`${path}/pulls/${p.number}/reviews`).sort(
        (a, b) => a.id - b.id,
      ),
      latest = new Map<string, Review>();
    for (const r of reviews) {
      const login = r.user.login.toLowerCase();
      if (
        ["APPROVED", "CHANGES_REQUESTED", "DISMISSED"].includes(r.state) &&
        (!p.merged_at || r.submitted_at <= p.merged_at) &&
        login !== p.user.login.toLowerCase() &&
        this.writer(repo, login)
      )
        latest.set(login, r);
    }
    const requests = [...latest.values()].filter(
      (r) => r.state === "CHANGES_REQUESTED",
    );
    for (const review of requests) {
      const comments = this.list<{ id: number }>(
        `${path}/pulls/${p.number}/reviews/${review.id}/comments`,
      );
      sources.push({
        kind: "review",
        name: review.user.login,
        head: review.commit_id,
        url: `${p.html_url}#pullrequestreview-${review.id}`,
        ...(comments.length
          ? {
              comments: comments.map(
                (comment) => `${p.html_url}#discussion_r${comment.id}`,
              ),
            }
          : {}),
      });
    }
    const eligible = [...latest.values()].filter(
      (r) =>
        r.state === "APPROVED" &&
        r.commit_id === head &&
        (!d.reviewers.length ||
          d.reviewers.some(
            (n) => n.toLowerCase() === r.user.login.toLowerCase(),
          )),
    );
    const baseHead = this.ref(repo, base);
    if (!baseHead) throw Error(`Missing destination ${repo}:${base}.`);
    const merged = p.merged_at ? p.merge_commit_sha : null,
      previous = merged ? this.commit(repo, merged).parents[0]?.sha : baseHead;
    // A rebase lands new commits whose first parent is another rebased
    // commit, not the base. A landed tree equal to the head's shows the head
    // already held the base it landed on.
    const holdsBase =
      (!!previous && this.compare(repo, previous, head)) ||
      (!!merged &&
        this.commit(repo, merged).tree.sha ===
          this.commit(repo, head).tree.sha);
    const times = (a: (string | null)[]) =>
      a.filter((s): s is string => !!s).sort();
    return {
      number: p.number,
      title: p.title,
      ...(p.node_id ? { id: p.node_id } : {}),
      autoMerge: !!p.auto_merge,
      ...(p.merge_queue_entry !== undefined
        ? { queue: p.merge_queue_entry }
        : {}),
      url: p.html_url,
      branch: p.head.ref,
      base: p.base.ref,
      stack: p.stack
        ? {
            number: p.stack.number,
            position: p.stack.position,
            size: p.stack.size,
            base: p.stack.base.ref,
          }
        : null,
      head,
      baseHead: previous,
      checkEvidence,
      reviewEvidence: eligible.map((r) => ({
        login: r.user.login,
        role: Object.entries(d.reviewRoles).find(([, names]) =>
          names.includes(r.user.login.toLowerCase()),
        )?.[0],
        head: r.commit_id,
        at: r.submitted_at,
      })),
      created: p.created_at,
      merged: p.merged_at,
      commit: merged,
      incorporated:
        head !== start && holdsBase && this.compare(repo, start, head),
      behind: !merged && !holdsBase,
      mergeable: p.mergeable ?? null,
      pending,
      contained: !!merged && this.compare(repo, merged, baseHead),
      open: p.state === "open",
      draft: p.draft,
      missing,
      failed,
      pendingSince,
      lensAt,
      reviewed:
        eligible.length >= d.reviews &&
        Object.values(d.reviewRoles).every((names) =>
          eligible.some((r) => names.includes(r.user.login.toLowerCase())),
        ),
      stale: [...latest.values()].flatMap((r) =>
        ["APPROVED", "DISMISSED"].includes(r.state) && r.commit_id !== head
          ? [{ login: r.user.login, head: r.commit_id }]
          : [],
      ),
      sources,
      changes: requests.length > 0,
      reviewers: p.requested_reviewers.map((r) => r.login),
      author: p.user.login,
      body: p.body ?? null,
      merger: p.merged_by ?? null,
      queueAt:
        times(
          statuses
            .filter(
              (s) => required.includes(s.context) && s.state === "pending",
            )
            .map((s) => s.created_at),
        )[0] ?? null,
      startAt: times(runs.map((r) => r.started_at))[0] ?? null,
      finishAt: times(runs.map((r) => r.completed_at)).at(-1) ?? null,
      reviewAt: times(eligible.map((r) => r.submitted_at)).at(-1) ?? null,
    };
  }
  /**
   * BU2.1: GitHub names no conflicting paths, so these are the paths both
   * sides changed since their merge base, which hold every conflict.
   * shortcut: a compare lists at most 300 files per side; read the merge
   * locally if a conflict ever touches more.
   */
  conflictPaths(repo: string, base: string, head: string) {
    const theirs = new Set(this.changedPaths(repo, head, base));
    return this.changedPaths(repo, base, head)
      .filter((p) => theirs.has(p))
      .sort();
  }
  /**
   * The paths `to` changed since its merge base with `from`, with each
   * rename's old path, from one compare read.
   */
  /**
   * MT8.4: the messages of the commits `to` has past `from`.
   * shortcut: a compare lists at most 250 commits; page it if a set's
   * branch ever holds more.
   */
  commitMessages(repo: string, from: string, to: string) {
    return (
      this.api<{ commits?: { commit: { message: string } }[] }>(
        `repos/${repo}/compare/${from}...${to}`,
      ).commits ?? []
    ).map((c) => c.commit.message);
  }
  changedPaths(repo: string, from: string, to: string) {
    return this.heldPaths(repo, from, to).paths;
  }
  /**
   * MQ11.1, §D7: whether `to` holds `from`, and the paths `changedPaths`
   * names, from one compare read.
   */
  heldPaths(repo: string, from: string, to: string) {
    const c = this.api<{
      status?: string;
      files?: { filename: string; previous_filename?: string }[];
    }>(`repos/${repo}/compare/${from}...${to}`);
    return {
      holds: c.status === "ahead" || c.status === "identical",
      paths: [
        ...new Set(
          (c.files ?? []).flatMap((f) => [
            f.filename,
            ...(f.previous_filename ? [f.previous_filename] : []),
          ]),
        ),
      ],
    };
  }
  /**
   * MQ11.5, §D7: one PR with its node ID, head, base and the base's head,
   * from one GraphQL read, or null when GitHub has no such PR.
   */
  namedPull(repo: string, number: number) {
    const [owner, name] = repo.split("/");
    const p = this.api<{
      data: {
        repository: {
          pullRequest: {
            id: string;
            url: string;
            state: string;
            isDraft: boolean;
            headRefName: string;
            headRefOid: string;
            baseRefName: string;
            baseRef: { target: { oid: string } | null } | null;
          } | null;
        } | null;
      };
    }>("graphql", "POST", {
      query:
        "query($owner: String!, $name: String!, $number: Int!) { repository(owner: $owner, name: $name) { pullRequest(number: $number) { id url state isDraft headRefName headRefOid baseRefName baseRef { target { oid } } } } }",
      variables: { owner, name, number },
    }).data.repository?.pullRequest;
    if (!p) return null;
    return {
      repository: repo,
      number,
      id: p.id,
      url: p.url,
      state: p.state,
      draft: p.isDraft,
      branch: p.headRefName,
      head: p.headRefOid,
      base: p.baseRefName,
      baseHead: p.baseRef?.target?.oid,
    };
  }
  /**
   * BU3.2: whether `login` commented on PR `number` after pushing work on
   * top of `from`. The push time is the committer date of the first commit
   * built on `from`, since GitHub records no push time on a PR.
   * shortcut: a compare lists at most 250 commits; page it if a round's push
   * ever holds more.
   */
  resolution(
    repo: string,
    number: number,
    from: string,
    head: string,
    login: string,
  ) {
    const commits =
      this.api<{
        commits?: {
          parents: { sha: string }[];
          commit: { committer: { date: string } | null };
        }[];
      }>(`repos/${repo}/compare/${from}...${head}`).commits ?? [];
    const pushed = commits.find((c) => c.parents.some((p) => p.sha === from))
      ?.commit.committer?.date;
    if (!pushed) return false;
    return this.list<{ user: { login: string } | null; created_at: string }>(
      `repos/${repo}/issues/${number}/comments`,
    ).some(
      (c) =>
        c.user?.login.toLowerCase() === login.toLowerCase() &&
        Date.parse(c.created_at) >= Date.parse(pushed),
    );
  }
  /**
   * BU5.1: open PRs into `base` from a `spec/` branch of `repo` whose
   * changed files all sit under `specsPath`.
   */
  specPulls(repo: string, base: string, specsPath: string) {
    const under = (name?: string) => !name || name.startsWith(`${specsPath}/`);
    return this.list<Pull>(
      `repos/${repo}/pulls?state=open&base=${encodeURIComponent(base)}`,
    )
      .filter(
        (p) =>
          p.head.ref.startsWith("spec/") &&
          p.head.repo?.full_name.toLowerCase() === repo.toLowerCase(),
      )
      .flatMap((p) => {
        const files = this.list<{
          filename: string;
          status: string;
          previous_filename?: string;
        }>(`repos/${repo}/pulls/${p.number}/files`);
        return files.length &&
          files.every((f) => under(f.filename) && under(f.previous_filename))
          ? [
              {
                number: p.number,
                branch: p.head.ref,
                head: p.head.sha,
                paths: files.map((f) => f.filename),
                added: files.every((f) => f.status === "added"),
              },
            ]
          : [];
      });
  }
  /**
   * BU1.1-BU1.2: GitHub merges the base into the PR branch on the server,
   * and answers 422 when the head is no longer `head`.
   */
  updateBranch(repo: string, number: number, head: string) {
    this.api(`repos/${repo}/pulls/${number}/update-branch`, "PUT", {
      expected_head_sha: head,
    });
  }
  merge(d: Destination, p: PullFact) {
    const result = this.api<{ merged: boolean; message: string }>(
      `repos/${d.repository}/pulls/${p.number}/merge`,
      "PUT",
      {
        sha: p.head,
        merge_method: d.method,
        // A rebase keeps each commit's own message.
        ...(d.method === "rebase"
          ? {}
          : { commit_title: squashTitle(p), commit_message: "" }),
      },
    );
    if (!result.merged) throw Error(result.message);
  }
  /**
   * MQ3.2: GitHub adds the PR to the base's merge queue, pinned to the head
   * the pass checked. It sets no `jump` (MQ3.3), method, title or
   * `bypass_rules`. A 409 answers the pending request's UUID (SK5.3).
   */
  enqueue(d: Destination, p: PullFact): MergeAsync {
    return this.requestMerge(d, p, { merge_action: "merge_queue" });
  }
  /**
   * SK5.1, SK5.2: GitHub merges the stack up to PR `p`, all or nothing, as
   * `gh stack merge` asks, pinned to the head the pass tested. A queue base
   * takes the run into its queue with no method. Never `bypass_rules`.
   */
  mergeStack(d: Destination, p: PullFact, queue: boolean): MergeAsync {
    return this.requestMerge(
      d,
      p,
      queue
        ? { merge_action: "merge_queue" }
        : { merge_method: "squash", merge_action: "direct_merge" },
    );
  }
  private requestMerge(
    d: Destination,
    p: PullFact,
    body: Record<string, string>,
  ): MergeAsync {
    try {
      return this.api<MergeAsync>(
        `repos/${d.repository}/pulls/${p.number}/merge-async`,
        "PUT",
        { ...body, sha: p.head },
      );
    } catch (e) {
      // A server error says nothing of the request, so the next pass asks again.
      if (!(e instanceof GitHubHttpError) || e.status >= 500) throw e;
      if (e.status === 409) {
        const uuid = (
          JSON.parse(e.text ?? "null") as Partial<MergeAsync> | null
        )?.details?.uuid;
        if (uuid) return { status: "pending", details: { uuid } };
      }
      return { status: "failed", details: { message: e.message } };
    }
  }
  /** MQ3.4: a `merge-async` request's result, or null once GitHub drops it. */
  enqueueResult(d: Destination, number: number, uuid: string) {
    return this.optional<MergeAsync>(
      `repos/${d.repository}/pulls/${number}/merge-async/${uuid}`,
    );
  }
  /**
   * MQ3.6, §D7: every entry of the base's merge queue, by PR number, in one
   * read, for a pass whose PR reads don't hold them.
   * shortcut: reads the first 100 entries, past GitHub's largest default
   * queue; page it if a queue grows beyond that.
   */
  queueEntries(repo: string, base: string): Map<number, QueueEntry> {
    const [owner, name] = repo.split("/");
    const nodes =
      this.api<{
        data: {
          repository: {
            mergeQueue: {
              entries: {
                nodes: (QueueEntry & {
                  pullRequest: { number: number } | null;
                  headCommit?: { oid: string } | null;
                })[];
              };
            } | null;
          } | null;
        };
      }>("graphql", "POST", {
        query:
          "query($owner: String!, $name: String!, $base: String!) { repository(owner: $owner, name: $name) { mergeQueue(branch: $base) { entries(first: 100) { nodes { position state jump headCommit { oid } pullRequest { number } } } } } }",
        variables: { owner, name, base },
      }).data.repository?.mergeQueue?.entries.nodes ?? [];
    return new Map(
      nodes.flatMap(({ pullRequest, position, state, jump, headCommit }) =>
        pullRequest
          ? [
              [
                pullRequest.number,
                {
                  position,
                  state,
                  ...(jump ? { jump } : {}),
                  ...(headCommit ? { built: true } : {}),
                },
              ],
            ]
          : [],
      ),
    );
  }
  /**
   * MQ4.1: whether the ruleset holding the base's `merge_queue` rule has no
   * bypass actors. False when there is none, or it can't be read.
   */
  queueBypassFree(repo: string, base: string) {
    try {
      const rule = this.branchRules<{ type: string; ruleset_id: number }>(
        repo,
        base,
      ).find((r) => r.type === "merge_queue");
      return (
        !!rule &&
        this.api<{ bypass_actors?: unknown[] }>(
          `repos/${repo}/rulesets/${rule.ruleset_id}?includes_parents=true`,
        ).bypass_actors?.length === 0
      );
    } catch (e) {
      if (e instanceof GitHubHttpError) return false;
      throw e;
    }
  }
  /**
   * GP7.1: whether the base's rules require `avoozl/gate` from the App the
   * repository's `AVOOZL_APP_ID` names, with strict checks.
   */
  gated(repo: string, base: string) {
    return this.gateRule(repo, base) === "strict";
  }
  /**
   * GP7.1, MQ4.1: whether the base's rules require `avoozl/gate` from the
   * App the repository's `AVOOZL_APP_ID` names: `strict` with strict
   * checks, `loose` without, and false when not or when either can't be
   * read.
   */
  gateRule(repo: string, base: string): "strict" | "loose" | false {
    try {
      const app = this.optional<{ value: string }>(
        `repos/${repo}/actions/variables/AVOOZL_APP_ID`,
      )?.value?.trim();
      if (!app) return false;
      const gates = this.branchRules<{
        type: string;
        parameters?: {
          strict_required_status_checks_policy?: boolean;
          required_status_checks?: {
            context: string;
            integration_id?: number;
          }[];
        };
      }>(repo, base).filter(
        (r) =>
          r.type === "required_status_checks" &&
          !!r.parameters?.required_status_checks?.some(
            (c) => c.context === GATE && String(c.integration_id) === app,
          ),
      );
      return gates.some(
        (r) => !!r.parameters?.strict_required_status_checks_policy,
      )
        ? "strict"
        : gates.length
          ? "loose"
          : false;
    } catch (e) {
      if (e instanceof GitHubHttpError) return false;
      throw e;
    }
  }
  /**
   * LH1: the lens's verdicts on the PR's commits before `head`, newest
   * first, at most five. Each commit counts its newest lens status, and a
   * pending one, or one with no review link, is left out. Reads only.
   */
  lensHistory(d: Destination, pull: number, lens: string, head: string) {
    const path = `repos/${d.repository}`,
      previous: LensVerdict[] = [],
      commits = this.list<{ sha: string }>(`${path}/pulls/${pull}/commits`)
        .map((c) => c.sha)
        .reverse();
    for (const sha of commits.slice(commits.indexOf(head) + 1)) {
      if (previous.length === 5) break;
      const v = this.lensVerdict(d, lens, sha);
      if (v) previous.push(v);
    }
    return previous;
  }
  /** LH1.1: lens `lens`'s newest verdict on commit `sha`, if it has one. */
  lensVerdict(
    d: Destination,
    lens: string,
    sha: string,
  ): LensVerdict | undefined {
    const context = lensCheck(lens),
      source = d.checkSources?.[context];
    const s = this.list<{
      context: string;
      state: string;
      created_at: string;
      target_url?: string | null;
      description?: string | null;
      creator?: { login: string } | null;
    }>(`repos/${d.repository}/commits/${sha}/statuses`).find(
      (s) =>
        s.context === context &&
        (!source ||
          ("creator" in source &&
            s.creator?.login.toLowerCase() === source.creator)),
    );
    const carried = carriedFrom(s?.description);
    if ((s?.state === "success" || s?.state === "failure") && s.target_url)
      return {
        head: sha,
        state: s.state,
        reviewUrl: s.target_url,
        at: s.created_at,
        ...(carried ? { carried } : {}),
      };
  }
  /**
   * SK7.4: whether head `to[1]` against base `to[0]` holds the change head
   * `from[1]` held against base `from[0]`, with no ancestry or merge
   * condition.
   */
  sameDiff(repo: string, from: [string, string], to: [string, string]) {
    return this.change(repo, ...from).same(this.change(repo, ...to));
  }
  /**
   * BU10.2: whether `to` holds exactly the change `from` held, measured
   * against the base head `base`, when every commit `to` adds merges.
   * `to` must keep every commit of `from`, so a force-moved head fails,
   * and no head in `resolved` (one a conflict round started from) may sit
   * in between. Each side's files and patches, with hunk line numbers
   * dropped, must match. A compare that lists fewer commits or files than
   * the PR has fails.
   */
  sameChange(
    repo: string,
    base: string,
    from: string,
    to: string,
    resolved: Set<string>,
  ) {
    const a = this.change(repo, base, from),
      b = this.change(repo, base, to),
      kept = new Set(a.commits.map((c) => c.sha)),
      now = new Set(b.commits.map((c) => c.sha)),
      added = b.commits.filter((c) => !kept.has(c.sha));
    return (
      [...kept].every((sha) => now.has(sha)) &&
      added.every((c) => c.parents.length > 1 && !resolved.has(c.sha)) &&
      !resolved.has(from) &&
      a.same(b)
    );
  }
  /**
   * BU10.6: whether the squash commit `landed`, whose parent is `base`,
   * holds exactly the change the PR head `head` held against `base`, by
   * BU10.2's file and patch match.
   */
  landedChange(repo: string, base: string, head: string, landed: string) {
    const a = this.change(repo, base, head),
      b = this.change(repo, base, landed);
    return (
      b.commits.length === 1 && b.commits[0].parents.length === 1 && a.same(b)
    );
  }
  /**
   * SI7.2: whether `head` holds a merge commit that branch `base` lacks. A
   * compare GitHub cut short counts as holding one.
   */
  holdsMerge(repo: string, base: string, head: string) {
    const c = this.api<{
      total_commits: number;
      commits: { parents: { sha: string }[] }[];
    }>(`repos/${repo}/compare/${encodeURIComponent(base)}...${head}`);
    return (
      c.commits.length < c.total_commits ||
      c.commits.some((x) => x.parents.length > 1)
    );
  }
  /** BU10.2: a head's change against `base`, and whether it matches another's. */
  private change(repo: string, base: string, head: string) {
    const c = this.api<{
      total_commits: number;
      commits: { sha: string; parents: { sha: string }[] }[];
      files?: {
        filename: string;
        previous_filename?: string;
        status: string;
        changes: number;
        patch?: string;
      }[];
    }>(`repos/${repo}/compare/${base}...${head}`);
    const files = c.files ?? [],
      whole =
        c.commits.length === c.total_commits &&
        files.length < 300 &&
        files.every((f) => f.patch !== undefined || !f.changes),
      patch = JSON.stringify(
        files
          .map((f) => [
            f.filename,
            f.previous_filename ?? "",
            f.status,
            (f.patch ?? "").replace(/^@@ [^\n]*@@/gm, "@@"),
          ])
          .sort(),
      );
    return {
      commits: c.commits,
      same: (o: { whole: boolean; patch: string }) =>
        whole && o.whole && patch === o.patch,
      whole,
      patch,
    };
  }
  /** GP7.4: the state of the newest `avoozl/gate` status on `head`, or null. */
  gateStatus(repo: string, head: string) {
    return (
      this.list<{ context: string; state: string }>(
        `repos/${repo}/commits/${head}/statuses`,
      ).find((s) => s.context === GATE)?.state ?? null
    );
  }
  /** GP7.4: runs the caller workflow on the default branch. */
  dispatchGate(repo: string) {
    const ref = this.api<{ default_branch: string }>(
      `repos/${repo}`,
    ).default_branch;
    this.api(`repos/${repo}/actions/workflows/avoozl.yml/dispatches`, "POST", {
      ref,
    });
  }
  private mutate(query: string, variables: Record<string, string | boolean>) {
    try {
      this.api("graphql", "POST", { query, variables });
    } catch (e) {
      // gh exits non-zero on a GraphQL error answered with HTTP 200.
      if ((e as Error).constructor !== Error) throw e;
      throw new GitHubHttpError(422, (e as Error).message);
    }
  }
  /**
   * BU6: GitHub merges the PR once its required checks pass, only while its
   * head is still `p.head`.
   */
  armMerge(d: Destination, p: PullFact) {
    this.mutate(
      'mutation($id: ID!, $head: GitObjectID!, $method: PullRequestMergeMethod!, $title: String!) { enablePullRequestAutoMerge(input: { pullRequestId: $id, expectedHeadOid: $head, mergeMethod: $method, commitHeadline: $title, commitBody: "" }) { clientMutationId } }',
      {
        id: p.id!,
        head: p.head,
        method: d.method.toUpperCase(),
        title: squashTitle(p),
      },
    );
  }
  /** BU7: GitHub stops waiting to merge the PR. */
  disarmMerge(id: string) {
    this.mutate(
      "mutation($id: ID!) { disablePullRequestAutoMerge(input: { pullRequestId: $id }) { clientMutationId } }",
      { id },
    );
  }
  /** MQ24.5: opens a PR from `head` into `base` of `repo`. */
  openPull(
    repo: string,
    head: string,
    base: string,
    title: string,
    body: string,
  ) {
    return this.api<{ number: number; node_id: string; html_url: string }>(
      `repos/${repo}/pulls`,
      "POST",
      { title, head, base, body },
    );
  }
  /** MQ25.2, MQ25.4: one comment that says why, then the close when `open`. */
  closePull(repo: string, number: number, comment: string, open = true) {
    this.api(`repos/${repo}/issues/${number}/comments`, "POST", {
      body: comment,
    });
    if (open)
      this.api(`repos/${repo}/pulls/${number}`, "PATCH", { state: "closed" });
  }
  /** MQ25.2, MQ25.4: deletes a branch of `repo` with one call. */
  deleteBranch(repo: string, branch: string) {
    this.api(`repos/${repo}/git/refs/heads/${branch}`, "DELETE");
  }
  /** MQ6.1: GitHub takes the PR out of its base's merge queue. */
  dequeue(id: string) {
    this.mutate(
      "mutation($id: ID!) { dequeuePullRequest(input: { id: $id }) { clientMutationId } }",
      { id },
    );
  }
  /**
   * MQ14.1: the login's base role on the repository, such as `ADMIN` or
   * `WRITE`, or null, as a workflow's `GITHUB_TOKEN` reads it.
   */
  viewerPermission(repo: string) {
    const [owner, name] = repo.split("/");
    return (
      this.api<{
        data: { repository: { viewerPermission: string | null } | null };
      }>("graphql", "POST", {
        query:
          "query($owner: String!, $name: String!) { repository(owner: $owner, name: $name) { viewerPermission } }",
        variables: { owner, name },
      }).data.repository?.viewerPermission ?? null
    );
  }
  /**
   * MQ13: adds the PR at `head` to its base's merge queue, at the front
   * with `jump`. GitHub's refusal throws a GitHubHttpError with its message.
   */
  queueAdd(id: string, head: string, jump: boolean) {
    this.mutate(
      "mutation($id: ID!, $head: GitObjectID!, $jump: Boolean!) { enqueuePullRequest(input: { pullRequestId: $id, expectedHeadOid: $head, jump: $jump }) { clientMutationId } }",
      { id, head, jump },
    );
  }
}
