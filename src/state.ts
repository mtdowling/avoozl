import { randomUUID } from "node:crypto";
import type { Approval } from "./source.ts";
import type { Destination } from "./policy.ts";
import type { CheckEvidence, GitHub, RepairSource } from "./github.ts";
export interface Evidence {
  task: string;
  repository: string;
  head: string;
  commit: string;
  url: string;
  at: string;
  base?: string;
  checks?: CheckEvidence[];
  reviews?: { login: string; head: string; at: string; role?: string }[];
}
export interface Assignment {
  epic: string;
  task: string;
  title: string;
  acceptance: string[];
  spec: string;
  authors?: string[];
  tracking: string;
  approval: Approval;
  authorities: Record<string, Approval>;
  destination: Destination;
  prerequisites: Evidence[];
  feedback?: string[];
  existingHead?: string;
  branch: string;
  lease: string;
  start: string;
  attempt: string;
  issue: number;
  specIssue: number;
}
export interface Attempt {
  assignment: Assignment;
  session: string;
  actor?: string;
  host: "local" | "remote";
  leaseSha?: string;
  requested?: string;
  ack?: string;
  run?: string;
  providerDetail?: string;
  providerWait?: "running" | "human";
  publishRequests?: Record<string, string>;
  published?: { number: number; repo: string; branch: string; head: string };
  retries?: number;
  repairs?: Record<string, NonNullable<Attempt["repair"]>>;
  repair?: {
    finding: string;
    sources?: RepairSource[];
    head: string;
    at: string;
    attempt: string;
    sent?: boolean;
    detail?: string;
  };
  merged?: Evidence;
}
export interface Phase {
  kind: string;
  since: string;
  prWaitSince?: string;
  owner: string;
  next: string;
  head?: string;
  last: string;
  until: string;
}
export interface TaskState {
  issue?: number;
  issueIntent?: string;
  issueClosed?: boolean;
  history?: { kind: string; since: string; end: string }[];
  events?: Record<string, Record<string, string | null>>;
  ready?: string;
  firstDispatch?: string;
  attempt?: Attempt;
  phase?: Phase;
  humanMs?: number;
  incidents?: Record<string, { since: string; published?: string }>;
  finished?: Evidence;
}
export interface Journal {
  version: 1;
  epic: string;
  tracking: string;
  specIssues: Record<string, { number?: number; intent?: string }>;
  tasks: Record<string, TaskState>;
  progress?: { branch: string; head: string; requested?: boolean };
  activatedAt?: string;
  lastSweep?: string;
  freeze?: Record<string, string>;
  integrated?: Record<string, Evidence>;
  integrationRequests?: Record<string, string>;
  finalWaits?: Record<string, Phase>;
  completed?: boolean;
  completedTip?: string;
  publicationTask?: string;
  paused?: boolean;
  incident?: string;
}
export interface Snapshot {
  sha: string | null;
  state: Journal;
}
export class Ledger {
  hub: GitHub;
  repo: string;
  epic: string;
  branch: string;
  constructor(hub: GitHub, repo: string, epic: string) {
    this.hub = hub;
    this.repo = repo;
    this.epic = epic;
    this.branch = `avoozl-run/${epic}`;
  }
  read(): Snapshot {
    const sha = this.hub.ref(this.repo, this.branch);
    if (!sha)
      return {
        sha: null,
        state: {
          version: 1,
          epic: this.epic,
          tracking: this.repo,
          specIssues: Object.create(null),
          tasks: Object.create(null),
        },
      };
    const raw = this.hub.commit(this.repo, sha).message,
      marker = "Avoozl epic state v1\n\n";
    if (!raw.startsWith(marker)) throw Error("Unrecognized epic state commit.");
    const state = JSON.parse(
      raw.slice(raw.indexOf("\n", marker.length) + 1),
    ) as Journal;
    state.tasks = Object.assign(Object.create(null), state.tasks);
    state.specIssues = Object.assign(Object.create(null), state.specIssues);
    if (
      state.version !== 1 ||
      state.epic !== this.epic ||
      state.tracking !== this.repo
    )
      throw Error("State belongs to a different epic.");
    return { sha, state };
  }
  save(before: Snapshot, state: Journal, base: string): Snapshot {
    const parent = before.sha ?? base,
      tree = this.hub.commit(this.repo, parent).tree.sha;
    const sha = this.hub.newCommit(
      this.repo,
      tree,
      [parent],
      `Avoozl epic state v1\n\n${randomUUID()}\n${JSON.stringify(state)}`,
    );
    try {
      if (!before.sha) this.hub.createRef(this.repo, this.branch, sha);
      else
        this.hub.api(
          `repos/${this.repo}/git/refs/heads/${this.branch}`,
          "PATCH",
          { sha, force: false },
        );
    } catch (e) {
      const observed = this.read();
      if (observed.sha === sha) return observed;
      if (observed.sha !== before.sha) throw new Contention();
      throw e;
    }
    return { sha, state };
  }
}
export class Contention extends Error {
  constructor() {
    super("Another pass advanced the epic. Read the latest state.");
  }
}
export const attemptId = () => randomUUID();
