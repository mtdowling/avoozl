import type { TestContext } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  GitHub,
  GitHubHttpError,
  type CheckRunRead,
  type JobRead,
  type WorkflowRunRead,
  type MergeAsync,
  type PullFact,
  type QueueEntry,
  type QueueRule,
} from "../src/github.ts";
import { git } from "../src/source.ts";
import { compile, revision } from "../src/plan.ts";
import { type SpecFolder } from "../src/spec/folders.ts";
import { policy } from "../src/policy.ts";
import { runPass, type Context } from "../src/pass.ts";
import { Ledger, parseState } from "../src/state.ts";
import type { ClaimRecord } from "../src/claims.ts";
import { acceptedMark } from "../src/commands.ts";
import type { Destination } from "../src/policy.ts";
import type { Journal } from "../src/state.ts";

/** The gate App's ID and bot login in fixtures. */
export const GATE_APP = 77,
  APP_LOGIN = "avoozl-gate[bot]";
export const slug = "test/sdk",
  now = "2026-01-01T12:00:00.000Z";

export const atMinute = (n: number) =>
  new Date(Date.parse(now) + n * 60000).toISOString();

export const markdown = [
  "---",
  "repo: sdk",
  "---",
  "# Mapping",
  "## Tasks",
  "- [ ] `design` Define union mapping",
  "  - Review the mapping.",
  "- [ ] `build` Build the mapping (**PARALLEL**)",
  "  - [ ] `generate` Generate unions",
  "    - The generator emits a union.",
  "  - [ ] `fixtures` Write fixtures",
  "    - Fixtures compile.",
  "- [ ] `release` Authorize release (**MANUAL**)",
  "  - The owner signs the release.",
].join("\n");

export const folder = {
  name: "mapping",
  exists: true,
  flat: true,
  files: { "mapping.md": markdown },
};

export const settings = policy({
  specsPath: "specs",
  specsBranch: "main",
  runner: "driver",
  repositories: {
    sdk: {
      repository: slug,
      base: "main",
      checks: ["test"],
      reviews: 0,
      landing: "auto",
    },
  },
  tasks: { design: { landing: "human", reviews: 1 } },
  unattended: true,
});

type Ticket = NonNullable<ReturnType<GitHub["trackingIssue"]>>;

export class Forge extends GitHub {
  /** PJ11.2: a fake clock, so a spaced mutation waits no real time. */
  ms = 0;
  override msNow() {
    return this.ms;
  }
  override pause(ms: number) {
    this.ms += ms;
  }
  branches = new Map([["main", "base"]]);
  commits = new Map([
    [
      "base",
      {
        sha: "base",
        tree: { sha: "tree" },
        parents: [] as { sha: string }[],
        message: "",
      },
    ],
  ]);
  tickets: Ticket[] = [];
  pulls = new Map<string, PullFact>();
  comments: {
    body: string;
    id: number;
    issue: number;
    user: { login: string; type?: string };
    created_at?: string;
    performed_via_github_app?: { id: number };
  }[] = [];
  /** The gate App's ID, whose comments are Avoozl's answers. */
  app: number | undefined = GATE_APP;
  override gateAppId() {
    return this.app;
  }
  /** While set, posted comments come from the gate App. */
  asApp = false;
  /** Posts a writer's command and the App's receipt, as the workflow does. */
  command(issue: number, body: string, login: string) {
    const made = this.post(issue, body, login),
      [, word, task] = body.split("\n")[0].trim().split(/\s+/);
    this.asApp = true;
    this.post(
      issue,
      `Avoozl accepted this command for \`${task}\`.\n${acceptedMark(made.id, word, task)}`,
    );
    this.asApp = false;
    return made;
  }
  /** When the next comment is posted. */
  clock = now;
  /** Issue events, as `/issues/N/events` lists them. */
  events: {
    issue: number;
    event: string;
    assignee?: { login: string };
    label?: { name: string };
    actor: { login: string };
    created_at: string;
  }[] = [];
  writes = 0;
  get notices() {
    return this.comments.filter((c) => c.body.includes("avoozl-attention"));
  }
  stateComments(issue?: number) {
    return this.comments.filter(
      (c) =>
        c.body.includes("<!-- avoozl:state ") &&
        (issue === undefined || c.issue === issue),
    );
  }
  serial = 0;
  commentSerial = 0;
  poster = "driver";
  /** Runs just before a comment is posted, to interleave another writer. */
  beforeComment?: (body: string) => void;
  /** Posts a comment as another writer. */
  post(issue: number, body: string, login = this.poster) {
    const made = {
      id: ++this.commentSerial,
      issue,
      user: this.asApp ? { login: APP_LOGIN, type: "Bot" } : { login },
      body,
      created_at: this.clock,
      ...(this.asApp && this.app
        ? { performed_via_github_app: { id: this.app } }
        : {}),
    };
    this.comments.push(made);
    return made;
  }
  claimComments(issue?: number) {
    return this.comments.filter(
      (c) =>
        c.body.includes("<!-- avoozl:claim ") &&
        (issue === undefined || c.issue === issue),
    );
  }
  lostIssue = false;
  race?: () => void;
  override ref(_repo: string, name: string) {
    return this.branches.get(name) ?? null;
  }
  override commit(_repo: string, sha: string) {
    return this.commits.get(sha)!;
  }
  override newCommit(
    _repo: string,
    tree: string,
    parents: string[],
    message: string,
  ) {
    const sha = String(++this.serial);
    this.commits.set(sha, {
      sha,
      tree: { sha: tree },
      parents: parents.map((sha) => ({ sha })),
      message,
    });
    return sha;
  }
  override createRef(_repo: string, name: string, sha: string) {
    if (this.branches.has(name)) throw Error("HTTP 422");
    this.branches.set(name, sha);
  }
  /** Claim refs in the tracker, by full ref name (IS5.1). */
  claimRefs = new Map<string, string>();
  /** Each claim ref call, as `<method> <ref or prefix>`. */
  refCalls: string[] = [];
  /** Runs just before a claim ref is created, to interleave another writer. */
  beforeClaimRef?: (ref: string) => void;
  /** Answers each claim ref create with this error once the ref is made. */
  lostRef?: Error;
  /** Errors the next claim ref creates throw, in order, making no ref. */
  refusals: Error[] = [];
  /** Claims `task` in another session at `generation`, as its pass would. */
  claimElsewhere(
    task: string,
    generation: number,
    over: Record<string, unknown> = {},
  ) {
    const record = {
      task,
      generation,
      session: "two",
      attempt: `other-${generation}`,
      start: "base",
      login: "carol",
      branch: branch(task),
      at: now,
      ...over,
    };
    const sha = this.newCommit(
      slug,
      "4b825dc642cb6eb9a060e54bf8d69288fbee4904",
      [],
      `Claim mapping/${task} generation ${generation}\n\n<!-- avoozl:claim ${JSON.stringify(record)} -->`,
    );
    this.claimRefs.set(`refs/avoozl/claims/mapping/${task}/${generation}`, sha);
    return sha;
  }
  /** The records the live claim refs' commits hold, by ref name order. */
  claimRecords() {
    return [...this.claimRefs]
      .sort(([a], [b]) => (a < b ? -1 : 1))
      .map(
        ([, sha]) =>
          parseState<Record<string, unknown>>(
            this.commits.get(sha)!.message,
            "claim",
          )!,
      );
  }
  /** Deletes `task`'s live claim refs, as another writer may. */
  dropClaim(task: string) {
    for (const r of [...this.claimRefs.keys()])
      if (r.startsWith(`refs/avoozl/claims/mapping/${task}/`))
        this.claimRefs.delete(r);
  }
  /** The newest live claim of `task`: its generation, claim commit and record. */
  liveClaim(task: string) {
    const [top] = [...this.claimRefs]
      .flatMap(([ref, sha]) => {
        const m = /^refs\/avoozl\/claims\/.+\/([^/]+)\/(\d+)$/.exec(ref);
        return m && m[1] === task ? [{ generation: +m[2], sha }] : [];
      })
      .sort((a, b) => b.generation - a.generation);
    if (!top) return undefined;
    const record = parseState<ClaimRecord>(
      this.commits.get(top.sha)!.message,
      "claim",
    )!;
    return { ...record, ...top };
  }
  /** The live claim refs, as `<task>/<generation>`. */
  get liveClaims() {
    return [...this.claimRefs.keys()]
      .map((r) => r.slice("refs/avoozl/claims/mapping/".length))
      .sort();
  }
  private claimApi(endpoint: string, method: string, input: unknown) {
    const listed = endpoint.split("/git/matching-refs/")[1],
      one = endpoint.split("/git/ref/")[1],
      gone = endpoint.split("/git/refs/avoozl/")[1];
    if (listed?.startsWith("avoozl/")) {
      this.refCalls.push(`list refs/${listed}`);
      return [...this.claimRefs]
        .filter(([r]) => r.startsWith(`refs/${listed}`))
        .map(([ref, sha]) => ({ ref, object: { sha } }));
    }
    if (one?.startsWith("avoozl/")) {
      this.refCalls.push(`read refs/${one}`);
      const sha = this.claimRefs.get(`refs/${one}`);
      if (!sha) throw new GitHubHttpError(404, "Not Found (HTTP 404)");
      return { ref: `refs/${one}`, object: { sha } };
    }
    if (gone && method === "DELETE") {
      this.refCalls.push(`delete refs/avoozl/${gone}`);
      if (!this.claimRefs.delete(`refs/avoozl/${gone}`))
        throw new GitHubHttpError(422, "Reference does not exist (HTTP 422)");
      return null;
    }
    const made = input as { ref?: string; sha: string } | undefined;
    if (
      method === "POST" &&
      endpoint.endsWith("/git/refs") &&
      made?.ref?.startsWith("refs/avoozl/")
    ) {
      this.refCalls.push(`create ${made.ref}`);
      this.beforeClaimRef?.(made.ref);
      const refusal = this.refusals.shift();
      if (refusal) throw refusal;
      if (this.claimRefs.has(made.ref))
        throw new GitHubHttpError(422, "Reference already exists (HTTP 422)");
      this.claimRefs.set(made.ref, made.sha);
      if (this.lostRef) throw this.lostRef;
      return { ref: made.ref, object: { sha: made.sha } };
    }
    return undefined;
  }
  override api<T>(endpoint: string, method = "GET", input?: unknown): T {
    const claimed = this.claimApi(endpoint, method, input);
    if (claimed !== undefined) return claimed as T;
    const prefix = endpoint.split("/git/matching-refs/heads/")[1];
    if (prefix)
      return [...this.branches.entries()]
        .filter(([branch]) => branch.startsWith(prefix))
        .map(([branch, sha]) => ({
          ref: "refs/heads/" + branch,
          object: { sha },
        })) as T;
    if (method === "GET" && /\/issues\/\d+$/.test(endpoint))
      return structuredClone(
        this.tickets[Number(endpoint.split("/").at(-1)) - 1],
      ) as T;
    const body = input as { sha: string; body: string };
    if (endpoint.includes("/git/refs/heads/")) {
      this.race?.();
      const branch = endpoint.split("/git/refs/heads/")[1];
      if (this.commit("", body.sha).parents[0].sha !== this.ref("", branch))
        throw Error("HTTP 422");
      this.branches.set(branch, body.sha);
      return null as T;
    }
    const issue = /\/issues\/(\d+)\/comments$/.exec(endpoint),
      comment = /\/issues\/comments\/(\d+)$/.exec(endpoint),
      found = comment && this.comments.find((c) => c.id === +comment[1]);
    if (issue && method === "POST") {
      this.writes++;
      this.beforeComment?.(body.body);
      return structuredClone(this.post(+issue[1], body.body)) as T;
    }
    const label = /\/issues\/(\d+)\/labels\/([^/]+)$/.exec(endpoint);
    if (label && method === "DELETE") {
      this.writes++;
      const t = this.tickets[+label[1] - 1];
      t.labels = t.labels.filter(
        (l) => l.name !== decodeURIComponent(label[2]),
      );
      return null as T;
    }
    const assignees = /\/issues\/(\d+)\/assignees$/.exec(endpoint);
    if (assignees && method === "POST") {
      const t = this.tickets[+assignees[1] - 1];
      for (const login of (input as { assignees: string[] }).assignees)
        if (!t.assignees.some((a) => a.login === login))
          t.assignees.push({ login });
      return structuredClone(t) as T;
    }
    if (found && method === "DELETE") {
      this.comments = this.comments.filter((c) => c !== found);
      return null as T;
    }
    if (found && method === "PATCH") {
      this.writes++;
      found.body = body.body;
      return structuredClone(found) as T;
    }
    if (found) return structuredClone(found) as T;
    if (comment && method === "GET")
      throw new GitHubHttpError(404, "Not Found (HTTP 404)");
    const compared = /\/compare\/(.+)$/.exec(endpoint);
    // An unlisted compare reads as cut short, so nothing carries.
    if (compared && method === "GET")
      return structuredClone(
        this.compares.get(compared[1]) ?? { total_commits: 1, commits: [] },
      ) as T;
    const status = /\/statuses\/([^/]+)$/.exec(endpoint);
    if (status && method === "POST") {
      this.statuses.set(status[1], [
        { ...(input as { context: string; state: string }), created_at: now },
        ...(this.statuses.get(status[1]) ?? []),
      ]);
      return null as T;
    }
    // SK6.5, SK7.7: each base change and review request.
    if (
      /\/pulls\/\d+(\/requested_reviewers)?$/.test(endpoint) &&
      method !== "GET"
    ) {
      this.pullEdits.push(`${method} ${endpoint} ${JSON.stringify(input)}`);
      return {} as T;
    }
    if (/\/stacks(\/\d+\/(add|unstack))?$/.test(endpoint)) {
      this.stackCalls.push(
        `${method} ${endpoint}${input ? ` ${JSON.stringify(input)}` : ""}`,
      );
      if (method === "GET" && this.stacksError)
        throw new GitHubHttpError(
          this.stacksError,
          `Refused (HTTP ${this.stacksError})`,
        );
      return (method === "GET" ? [] : {}) as T;
    }
    // MQ3.2, MQ3.4: each merge-async request and result read, with GitHub's
    // answers by UUID. A result GitHub no longer has answers 404.
    const queued = /\/pulls\/\d+\/merge-async(?:\/(.+))?$/.exec(endpoint);
    if (queued) {
      this.mergeAsync.push({ method, endpoint, input });
      if (!queued[1]) return structuredClone(this.asyncAnswer) as T;
      const result = this.asyncResults.get(queued[1]);
      if (!result) throw new GitHubHttpError(404, "Not Found");
      return structuredClone(result) as T;
    }
    throw Error(endpoint);
  }
  mergeAsync: { method: string; endpoint: string; input?: unknown }[] = [];
  asyncAnswer: MergeAsync = { status: "pending", details: { uuid: "uuid-1" } };
  asyncResults = new Map<string, MergeAsync>();
  /** GitHub's compare answers, by `<base>...<head>`. */
  compares = new Map<string, unknown>();
  reviews: {
    id: number;
    user: { login: string; type: string };
    state: string;
    commit_id: string;
    submitted_at: string;
  }[] = [];
  /** Each PR's commits, oldest first, as `/pulls/N/commits` lists them. */
  pullCommits = new Map<number, string[]>();
  /** Each commit's statuses, newest first. */
  statuses = new Map<
    string,
    {
      context: string;
      state: string;
      created_at: string;
      target_url?: string;
      description?: string;
      creator?: { login: string };
    }[]
  >();
  /** SK1.1: the base's branch rules, by type. */
  rules: { type: string }[] = [];
  /** SK1.1: the HTTP status GitHub answers the stacks list with, if not 200. */
  stacksError = 0;
  /** SK1.2, SK3.4, SK6.4: each stacks list read and stack write, as `<method> <endpoint> <body>`. */
  stackCalls: string[] = [];
  /** SK6.5, SK7.7: each PR edit and review request, as `<method> <endpoint> <body>`. */
  pullEdits: string[] = [];
  /** SK7.4, SK7.7: each PR's newest force push, by number. */
  forcePushes = new Map<number, { before: string; after: string }>();
  forcePushReads: number[] = [];
  /** A slow check's diagnosis reads, by commit or run, and each read made. */
  checkRunReads = new Map<string, CheckRunRead[]>();
  workflowRunReads = new Map<string, WorkflowRunRead[]>();
  jobReads = new Map<number, JobRead[]>();
  delayReads: string[] = [];
  override commitCheckRuns(_repo: string, sha: string) {
    this.delayReads.push(`check-runs ${sha}`);
    return structuredClone(this.checkRunReads.get(sha) ?? []);
  }
  override workflowRuns(_repo: string, sha: string) {
    this.delayReads.push(`runs ${sha}`);
    return structuredClone(this.workflowRunReads.get(sha) ?? []);
  }
  override runJobs(_repo: string, id: number) {
    this.delayReads.push(`jobs ${id}`);
    return structuredClone(this.jobReads.get(id) ?? []);
  }
  override forcePushed(_repo: string, number: number) {
    this.forcePushReads.push(number);
    return this.forcePushes.get(number) ?? null;
  }
  override list<T>(endpoint: string): T[] {
    if (endpoint.includes("/rules/branches/"))
      return structuredClone(this.rules) as T[];
    if (endpoint.endsWith("/issues?state=open"))
      return structuredClone(
        this.tickets.filter((t) => t.state === "open"),
      ) as T[];
    const events = /\/issues\/(\d+)\/events$/.exec(endpoint);
    if (events)
      return structuredClone(
        this.events.filter((e) => e.issue === +events[1]),
      ) as T[];
    if (endpoint.endsWith("/reviews"))
      return structuredClone(this.reviews) as T[];
    const commits = /\/pulls\/(\d+)\/commits$/.exec(endpoint);
    if (commits)
      return (this.pullCommits.get(+commits[1]) ?? []).map((sha) => ({
        sha,
      })) as T[];
    const statuses = /\/commits\/([^/]+)\/statuses$/.exec(endpoint);
    if (statuses)
      return structuredClone(this.statuses.get(statuses[1]) ?? []) as T[];
    const issue = /\/issues\/(\d+)\/comments$/.exec(endpoint);
    if (issue)
      return structuredClone(
        this.comments.filter((c) => c.issue === +issue[1]),
      ) as T[];
    throw Error(endpoint);
  }
  override writer() {
    return true;
  }
  files = new Map<string, string>();
  override file(_repo: string, path: string) {
    return this.files.get(path) ?? null;
  }
  override hasLabel(_repo?: string, _name?: string) {
    return true;
  }
  override trackingIssue(_repo: string, marker: string, known?: number) {
    return structuredClone(
      known
        ? this.tickets[known - 1]
        : this.tickets.find((t) => t.body?.split("\n").includes(marker)),
    );
  }
  override openIssue(
    _repo: string,
    title: string,
    body: string,
    assignees: string[],
    labels: string[] = [],
  ) {
    const t = {
      number: this.tickets.length + 1,
      state: "open",
      body,
      user: { login: "driver" },
      assignees: assignees.map((login) => ({ login })),
      labels: labels.map((name) => ({ name })),
      html_url: title,
    };
    this.tickets.push(t);
    if (this.lostIssue) {
      this.lostIssue = false;
      throw Error("lost issue response");
    }
    return t;
  }
  issueWrites: string[] = [];
  override updateIssue(
    _repo: string,
    id: number,
    fields: Record<string, unknown>,
  ) {
    this.issueWrites.push(`${"body" in fields ? "body" : "edit"} #${id}`);
    return Object.assign(this.tickets[id - 1], fields);
  }
  unrelated = new Set<string>();
  /** Commits with work of their own: no other commit contains them. */
  ahead = new Set<string>();
  /** `<ancestor>..<tip>` pairs where a rewrite left `ancestor` out of `tip`. */
  rewritten = new Set<string>();
  override compare(_repo: string, ancestor: string, tip: string) {
    return (
      !this.rewritten.has(`${ancestor}..${tip}`) &&
      !this.unrelated.has(tip) &&
      (ancestor === tip || !this.ahead.has(ancestor))
    );
  }
  pushed = new Map<string, { failed: string[]; missing: string[] }>();
  override checks(d: Destination, head: string) {
    const r = this.pushed.get(head) ?? { failed: [], missing: d.checks };
    return {
      runs: [],
      statuses: [],
      sources: [],
      missing: r.missing,
      failed: r.failed,
      checkEvidence: d.checks
        .filter((name) => !r.failed.includes(name) && !r.missing.includes(name))
        .map((name) => ({ name, head, at: now, runs: [] })),
    };
  }
  override strictBase() {
    return true;
  }
  /** MQ1.1: the base's `merge_queue` rule, by base. */
  queues = new Map<string, QueueRule>();
  override queueRule(_repo: string, base: string) {
    return this.queues.get(base);
  }
  /** MQ4.1: the queue's ruleset has bypass actors. */
  queueBypass = false;
  override queueBypassFree() {
    return !this.queueBypass;
  }
  /** MQ11.3: entries of PRs no task owns, by number. */
  outsiders = new Map<number, QueueEntry>();
  /** MQ3.6: a PR read here holds its queue entry in `queue`, if any. */
  override queueEntries(_repo: string, _base: string) {
    return new Map<number, QueueEntry>([
      ...this.outsiders,
      ...[...this.pulls.values()].flatMap((p): [number, QueueEntry][] =>
        p.queue ? [[p.number, p.queue]] : [],
      ),
    ]);
  }
  /**
   * MQ18.3: as a snapshot's open PR read, every open PR into the base when
   * each PR read holds its entry in `queue`; undefined otherwise.
   */
  /** MQ18.2: open PRs no task owns, which only a snapshot's PR read lists. */
  people: { number: number; head: string; autoMerge: boolean }[] = [];
  override openQueue() {
    const open = [...this.pulls.values()].filter((p) => p.open);
    if (!open.length || open.some((p) => p.queue === undefined))
      return undefined;
    return [
      ...[...this.outsiders.keys()].map((number) => ({
        number,
        head: `outsider-${number}`,
        queued: true,
        autoMerge: false,
      })),
      ...this.people.map((p) => ({ ...p, queued: false })),
      ...open.map((p) => ({
        number: p.number,
        head: p.head,
        queued: !!p.queue,
        autoMerge: !!p.autoMerge,
      })),
    ];
  }
  /** MQ14.1: what `viewerPermission` reads, and each repository it was read for. */
  permission: string | null = "ADMIN";
  permissionReads: string[] = [];
  override viewerPermission(repo: string) {
    this.permissionReads.push(repo);
    return this.permission;
  }
  /** MQ13: each `enqueuePullRequest`, as `<id> <head> jump|add`. */
  queueAdds: string[] = [];
  /** GitHub's refusal of each next `enqueuePullRequest`, in order; null takes it. */
  queueAnswers: (Error | null)[] = [];
  override queueAdd(id: string, head: string, jump: boolean) {
    this.queueAdds.push(`${id} ${head} ${jump ? "jump" : "add"}`);
    const refusal = this.queueAnswers.shift();
    if (refusal) throw refusal;
    for (const p of this.pulls.values())
      if (p.id === id)
        p.queue = jump
          ? { position: 1, state: "QUEUED", jump }
          : { position: this.outsiders.size + 1, state: "QUEUED" };
  }
  /** BU9.4: whether any rule on the base requires up-to-date branches. */
  strict = true;
  override strictRule() {
    return this.strict;
  }
  override observe(
    _d: Destination,
    b: string,
    start: string,
    binding?: Parameters<GitHub["observe"]>[3],
    _from?: string,
    claimed = true,
  ) {
    const p = this.pulls.get(b) ?? null;
    // As GitHub.observe: an unbound PR that does not extend the claim's
    // start belongs to an earlier claim.
    return p && claimed && !binding && !this.compare("", start, p.head)
      ? null
      : p;
  }
  /** The head of a PR in any state from branch `b`. */
  override pullFrom(_repo: string, b: string) {
    return this.pulls.get(b)?.head ?? null;
  }
  override rebuilds(_d: Destination, b: string) {
    return [...this.pulls.entries()]
      .filter(
        ([k, p]) =>
          /^-\d+$/.test(k.slice(b.length)) &&
          k.startsWith(b) &&
          (p.open || p.merged),
      )
      .map(([k]) => k);
  }
  /** Open PRs into the destination base, for adoption (IS6). */
  open: ReturnType<GitHub["taskPulls"]> = [];
  override taskPulls() {
    return structuredClone(this.open);
  }
  override mergeBase() {
    return "base";
  }
  specs: ReturnType<GitHub["specPulls"]> = [];
  override specPulls() {
    return structuredClone(this.specs);
  }
  /** Whether the base's rules require the App's `avoozl/gate`. */
  gate = false;
  override gated() {
    return this.gate;
  }
  override gateRule(): "strict" | "loose" | false {
    return this.gate && "strict";
  }
  /** The newest `avoozl/gate` state on each head. */
  gates = new Map<string, string>();
  override gateStatus(_repo: string, head: string) {
    return this.gates.get(head) ?? null;
  }
  dispatches: string[] = [];
  override dispatchGate(repo: string) {
    this.dispatches.push(repo);
  }
  autoMerges: string[] = [];
  override armMerge(_d: Destination, p: PullFact) {
    this.autoMerges.push(`arm ${p.id} ${p.head}`);
    p.autoMerge = true;
  }
  override disarmMerge(id: string) {
    this.autoMerges.push(`disarm ${id}`);
    for (const p of this.pulls.values()) if (p.id === id) p.autoMerge = false;
  }
  /** MQ6.1: each dequeue, which takes the PR out of its queue. */
  dequeues: string[] = [];
  override dequeue(id: string) {
    this.dequeues.push(id);
    for (const p of this.pulls.values()) if (p.id === id) p.queue = null;
  }
  /** MQ6.4: GitHub's removal reason by PR number, and each read of it. */
  removals = new Map<number, { reason: string; at: string }>();
  removalReads: number[] = [];
  override queueRemoval(_repo: string, number: number) {
    this.removalReads.push(number);
    return this.removals.get(number) ?? null;
  }
  override merge(_d: Destination, p: PullFact) {
    p.merged = now;
    p.contained = true;
    p.commit = "landed-" + p.head;
    p.open = false;
    p.merger = { login: "driver", type: "User" };
  }
}

export function setup(spec: SpecFolder = folder, hub: Forge = new Forge()) {
  const plan = compile(spec.name, [spec]),
    approval = {
      sha: "approved",
      actor: "owner",
      via: "merged PR",
      revision: revision(spec),
      pull: 11,
      path: "specs/mapping.md",
      at: now,
    };
  assert.deepEqual(plan.diagnostics, []);
  const c: Context = {
    repo: slug,
    hub,
    ledger: new Ledger(hub, slug, spec.name),
    policy: settings,
    plan,
    approvals: { [spec.name]: approval },
    tip: "base",
    login: "driver",
    now,
    session: "one",
    land: "*",
    manual: {},
  };
  return { c, hub };
}

/**
 * MQ3.6: design's PR #11 sits at position 1 of `main`'s squash merge
 * queue. `dest` adds to the destination and `rule` to the queue rule.
 */
export function queuedDesign(
  dest: Record<string, unknown> = {},
  rule: Record<string, unknown> = {},
) {
  const { c, hub } = setup();
  c.policy = policy({
    ...settings,
    repositories: {
      sdk: {
        ...settings.repositories.sdk,
        method: "squash",
        landing: "auto",
        ...dest,
      },
    },
    tasks: {},
  });
  hub.strictBase = () => false;
  hub.queues.set("main", {
    merge_method: "SQUASH",
    grouping_strategy: "ALLGREEN",
    ...rule,
  });
  runPass(c, true);
  const pr = pull("design", {
    queue: { position: 1, state: "AWAITING_CHECKS" },
  });
  hub.pulls.set(branch("design"), pr);
  assert.equal(designRow(runPass(c, true)).phase.kind, "merge-queue");
  return { c, hub, pr };
}
export function pull(id: string, over: Partial<PullFact> = {}): PullFact {
  return {
    number: 11,
    title: "Map " + id,
    id: "PR_" + id,
    url: `https://github.com/${slug}/pull/11`,
    branch: branch(id),
    head: "head-" + id,
    created: now,
    merged: null,
    commit: null,
    incorporated: true,
    contained: false,
    open: true,
    draft: false,
    missing: [],
    failed: [],
    sources: [],
    reviewed: true,
    reviewers: [],
    changes: false,
    queueAt: null,
    startAt: null,
    finishAt: null,
    reviewAt: null,
    ...over,
  };
}

/** A REST pull request on `slug` from `author`, open unless `merged`. */
export function restPull({
  number = 17,
  ref = "work",
  sha = "head",
  merged = false,
  ...over
}: {
  number?: number;
  ref?: string;
  sha?: string;
  merged?: boolean;
  [field: string]: unknown;
} = {}) {
  return {
    number,
    head: { ref, sha, repo: { full_name: slug } },
    base: { ref: "main", repo: { full_name: slug } },
    state: merged ? "closed" : "open",
    merged,
    merged_at: merged ? now : null,
    merge_commit_sha: merged ? "merge" : null,
    created_at: now,
    html_url: "pr",
    draft: false,
    user: { login: "author" },
    requested_reviewers: [],
    ...over,
  };
}

/** design's PR #11 waits only on `test` in a gate repository. */
export function waitingDesign(sdk: Record<string, unknown> = {}) {
  const { c, hub } = setup();
  c.policy = policy({
    ...settings,
    tasks: {},
    repositories: { sdk: { ...settings.repositories.sdk, ...sdk } },
  });
  hub.gate = true;
  runPass(c, true);
  const pr = pull("design", { missing: ["test"] });
  hub.pulls.set(branch("design"), pr);
  return { c, hub, pr };
}

/** The `design` row of a pass. */
export const designRow = (r: ReturnType<typeof runPass>) =>
  r.rows.find((row) => row.task === "design")!;

/** The owner merges a spec revision whose markdown `edit` rewrites. */
export function revise(
  c: Context,
  edit: (text: string) => string,
  at?: string,
): Context {
  const next = { ...folder, files: { "mapping.md": edit(markdown) } };
  assert.notEqual(revision(next), revision(folder));
  return {
    ...c,
    plan: compile(next.name, [next]),
    approvals: {
      mapping: {
        ...c.approvals.mapping!,
        sha: "revised",
        revision: revision(next),
        ...(at && { at }),
      },
    },
  };
}

/**
 * The owner merges `specs`, the mapping spec first, at minute 5, and the
 * next pass runs at minute 6.
 */
export function mergeLater(c: Context, specs: SpecFolder[]): Context {
  const later: Context = {
    ...c,
    now: atMinute(6),
    plan: compile("mapping", specs),
    approvals: {
      mapping: {
        ...c.approvals.mapping!,
        sha: "revised",
        revision: revision(specs[0]),
        at: atMinute(5),
      },
    },
  };
  assert.deepEqual(later.plan.diagnostics, []);
  return later;
}

/** `pr` as an open PR from its branch into the base, for adoption (IS6). */
export const openFrom = (pr: PullFact, author: string) => ({
  number: pr.number,
  url: pr.url,
  repo: slug,
  branch: pr.branch,
  head: pr.head,
  author,
});

/**
 * Opens `pr` for its task: claimed by a pass that then reads the PR, or,
 * when `adopted`, a PR by `author` that the pass adopts (IS6).
 */
export function openTask(
  c: Context,
  hub: Forge,
  pr: PullFact,
  adopted: boolean,
  author = "bob",
) {
  if (adopted) hub.open = [openFrom(pr, author)];
  else runPass(c, true);
  hub.pulls.set(pr.branch, pr);
  runPass(c, true);
}

export const branch = (id: string) => `avoozl/mapping/${id}`;

/** A Git repository whose `commit` writes specs/mapping.md, removed after the test. */
export function specRepo(t: TestContext, prefix: string) {
  const root = mkdtempSync(join(tmpdir(), `avoozl-${prefix}-`));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  git(root, ["init", "-q", "-b", "main"]);
  git(root, ["config", "user.name", "Tester"]);
  git(root, ["config", "user.email", "tester@example.invalid"]);
  mkdirSync(join(root, "specs"));
  const commit = (text: string) => {
    writeFileSync(join(root, "specs/mapping.md"), text);
    git(root, ["add", "."]);
    git(root, ["commit", "-qm", "Edit"]);
    return git(root, ["rev-parse", "HEAD"]).trim();
  };
  return { root, commit };
}

export const approve = (login: string, commit_id: string, type = "User") => ({
  id: 1,
  user: { login, type },
  state: "APPROVED",
  commit_id,
  submitted_at: now,
});

/** A pass accepts a person's merge of design's behind head, naming `base`. */
export function acceptsBehindMerge(c: Context) {
  const row = runPass(c, true).rows[0];
  assert.equal(row.phase.kind, "done");
  assert.equal(row.phase.next, "Accepted owner's merge without `base`.");
  assert.deepEqual(c.ledger.read().state.tasks.design.finished?.unmet, [
    "base",
  ]);
}

/** Claims the ready tasks, then merges `design`'s PR at `now`. */
export function mergeDesign(c: Context, hub: Forge) {
  runPass(c, true);
  hub.pulls.set(
    branch("design"),
    pull("design", {
      merged: now,
      contained: true,
      commit: "merged-design",
      open: false,
    }),
  );
}
/** Design landed, and generate and fixtures are claimed at generation 1. */
export function started() {
  const { c, hub } = setup();
  c.policy = { ...settings, tasks: { design: { landing: "auto" } } };
  mergeDesign(c, hub);
  assert.deepEqual(
    runPass(c, true).assignments.map((a) => a.task),
    ["generate", "fixtures"],
  );
  return { c, hub, spec: hub.tickets[0].number };
}

/** Progress PR #7 on o/r, whose GitHub calls land in `calls`. */
export function progressHub(
  calls: string[],
  fact: () => Partial<PullFact> = () => ({}),
) {
  const hub = {
    list: () => [
      {
        number: 7,
        head: { ref: "avoozl-progress/ship/x", repo: { full_name: "o/r" } },
        base: { ref: "main" },
        state: "open",
        merged_at: null,
        html_url: "https://github.com/o/r/pull/7",
      },
    ],
    commit: () => ({ parents: [{ sha: "tip" }] }),
    observe: () => ({
      ...pull("progress", { number: 7, id: "PR_7", pending: [] }),
      ...fact(),
    }),
    strictBase: () => true,
    updateBranch: () => calls.push("update"),
    armMerge: (_d: unknown, p: PullFact) => calls.push(`arm ${p.head}`),
    disarmMerge: (id: string) => calls.push(`disarm ${id}`),
    merge: () => calls.push("merge"),
  } as unknown as GitHub;
  const dest = policy({
    specsPath: "specs",
    specsBranch: "main",
    runner: "driver",
    repositories: {
      self: { repository: "o/r", base: "main", checks: ["test"], reviews: 0 },
    },
  }).repositories.self;
  const journal = () =>
    ({
      epic: "ship",
      progress: {
        branch: "avoozl-progress/ship/x",
        head: "h",
        requested: true,
      },
    }) as Journal;
  return { hub, dest, journal };
}

/** The journal follows `progress`, an open tracker PR on `tracked`. */
export function openProgress(
  c: Context,
  hub: Forge,
  tracked: string,
  progress: PullFact,
) {
  hub.commits.set("progress-head", {
    sha: "progress-head",
    tree: { sha: "tree" },
    parents: [{ sha: "base" }],
    message: "",
  });
  const list = hub.list.bind(hub);
  hub.list = (<T>(endpoint: string): T[] =>
    endpoint.includes("/pulls?")
      ? ([
          {
            number: 7,
            head: {
              ref: tracked,
              sha: "progress-head",
              repo: { full_name: slug },
            },
            base: { ref: "main" },
            state: "open",
            merged_at: null,
            html_url: progress.url,
          },
        ] as T[])
      : list<T>(endpoint)) as typeof hub.list;
  const snap = c.ledger.read(),
    state = structuredClone(snap.state);
  state.progress = { branch: tracked, head: "progress-head", requested: true };
  c.ledger.save(snap, state, "base");
}

/** A PR behind main that merges cleanly, with no pending check. */
export const behindPull = (id: string, over: Partial<PullFact> = {}) =>
  pull(id, {
    incorporated: false,
    behind: true,
    baseHead: "moved",
    mergeable: true,
    pending: [],
    ...over,
  });

/** BU5, BU8: spec PR #36 and progress PR #7, both behind main. */
export function behindSpecAndProgress(c: Context, hub: Forge) {
  hub.specs = [
    {
      number: 36,
      branch: "spec/mapping-limits",
      head: "spec-head",
      paths: ["specs/mapping.md"],
      added: false,
    },
  ];
  hub.pulls.set(
    "spec/mapping-limits",
    behindPull("spec", {
      number: 36,
      url: `https://github.com/${slug}/pull/36`,
      head: "spec-head",
    }),
  );
  const tracked = "avoozl-progress/mapping/0123456789abcdef",
    progress = behindPull("progress", {
      number: 7,
      id: "PR_7",
      url: `https://github.com/${slug}/pull/7`,
      head: "progress-head",
    });
  hub.pulls.set(tracked, progress);
  openProgress(c, hub, tracked, progress);
  c.edits = () => [
    { path: "specs/mapping.md", mode: "100644", content: "ticked" },
  ];
}

/** BU2.7: a conflicting design PR gets one conflict round over two passes, and no update. */
export function oneConflictRound(c: Context, pr: PullFact, updates: number[]) {
  pr.mergeable = false;
  const conflict = runPass(c, true);
  assert.equal(conflict.rows[0].phase.kind, "repair");
  assert.ok(conflict.actions.includes("Requested a conflict round for design"));
  runPass(c, true);
  const rounds = Object.values(
    c.ledger.read().state.tasks.design.attempt?.repairs ?? {},
  ).filter((r) => r.sources?.[0]?.kind === "conflict");
  assert.equal(rounds.length, 1);
  assert.deepEqual(updates, []);
}
