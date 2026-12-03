import { createHash, randomUUID } from "node:crypto";
import type { Approval } from "./source.ts";
import type { Destination } from "./policy.ts";
import type { CheckEvidence, GitHub, RepairSource } from "./github.ts";
import { fromBot } from "./github-api.ts";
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
  /** The shadow repository and branch a final integration PR came from. */
  source?: string;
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
/** A request to run one lens on one task PR head. */
export interface LensReview {
  id: string; // <task>/<lens>/<head>
  task: string;
  lens: string;
  brief: string;
  pullUrl: string;
  head: string;
  writer: { login?: string; session?: string };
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
  reviews?: Record<string, string>; // Lens review ID to when a worker accepted it.
}
export interface Phase {
  kind: string;
  since: string;
  prWaitSince?: string;
  owner: string;
  next: string;
  head?: string;
  last: string;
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
  heartbeat?: string;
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
  comments?: Record<string, { id: number; body: string }>;
}
interface Comment {
  id: number;
  body: string;
  user: { login: string };
}
const open = "<!-- avoozl:state ",
  close = " -->";
export const stateLimit = 60000;
// D1: JSON holds no "--" outside strings, and strings write "-", "<" and
// ">" as escapes, so the block cannot end its HTML comment early.
export function stateBlock(value: unknown) {
  const json = JSON.stringify(value).replace(/"(?:[^"\\]|\\.)*"/g, (s) =>
    s.replace(
      /[-<>]/g,
      (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, "0")}`,
    ),
  );
  return `${open}${json}${close}`;
}
export function parseState<T>(body: string): T | undefined {
  const at = body.lastIndexOf(open),
    end = body.lastIndexOf(close);
  if (at < 0 || end < at + open.length) return undefined;
  try {
    return JSON.parse(body.slice(at + open.length, end)) as T;
  } catch {
    return undefined;
  }
}
type EpicRecord = Journal;
interface TaskRecord {
  version: 1;
  epic: string;
  task: string;
  state: TaskState;
}
function epicSummary(state: Journal) {
  const tasks = Object.values(state.tasks),
    landed = tasks.filter((t) => t.finished).length,
    claimed = tasks.filter((t) => t.attempt && !t.finished).length,
    flags = [state.paused && "paused", state.completed && "completed"];
  return [
    `**Avoozl state** for epic \`${state.epic}\`: ${[`${tasks.length} tasks`, `${landed} landed`, `${claimed} claimed`, ...flags.filter(Boolean)].join(", ")}.`,
    "Avoozl edits this comment. Each task issue holds its own task state.",
  ].join("\n");
}
function taskSummary(task: string, t: TaskState) {
  const parts = [`phase \`${t.phase?.kind ?? "none"}\``];
  if (t.attempt) parts.push(`attempt \`${t.attempt.assignment.attempt}\``);
  if (t.finished) parts.push(`landed ${t.finished.commit}`);
  return [
    `**Avoozl state** for task \`${task}\`: ${parts.join(", ")}.`,
    "Avoozl edits this comment.",
  ].join("\n");
}
// IS1.4: an oversized task comment sheds its oldest wait history first and
// never drops its claim, attempts or verified landing.
export function taskComment(epic: string, task: string, state: TaskState) {
  let kept = state;
  for (;;) {
    const record: TaskRecord = { version: 1, epic, task, state: kept },
      body = `${taskSummary(task, kept)}\n\n${stateBlock(record)}`;
    if (body.length <= stateLimit) return { body, state: kept };
    const history = kept.history ?? [];
    if (!history.length)
      throw Error(`State for task ${task} exceeds ${stateLimit} characters.`);
    kept = {
      ...kept,
      history: history.slice(Math.ceil(history.length / 10)),
    };
  }
}
export function epicComment(state: Journal) {
  const tasks: Journal["tasks"] = {};
  for (const [id, t] of Object.entries(state.tasks))
    tasks[id] = t.issue ? { issue: t.issue } : t;
  const record: EpicRecord = { ...state, tasks },
    body = `${epicSummary(state)}\n\n${stateBlock(record)}`;
  if (body.length > stateLimit)
    throw Error(
      `State for epic ${state.epic} exceeds ${stateLimit} characters.`,
    );
  return body;
}
const fingerprint = (comments: NonNullable<Snapshot["comments"]>) =>
  comments.epic
    ? createHash("sha256")
        .update(
          JSON.stringify(
            Object.entries(comments)
              .sort(([a], [b]) => (a < b ? -1 : 1))
              .map(([key, c]) => [key, c.body]),
          ),
        )
        .digest("hex")
    : null;
// IS1: an epic keeps its state in one comment on its spec issue and one
// comment on each task issue. No branch or ref holds it.
export class Ledger {
  hub: GitHub;
  repo: string;
  epic: string;
  private issue?: number;
  private writers = new Map<string, boolean>();
  constructor(hub: GitHub, repo: string, epic: string) {
    this.hub = hub;
    this.repo = repo;
    this.epic = epic;
  }
  private trusted(login: string) {
    if (!this.writers.has(login))
      this.writers.set(login, this.hub.writer(this.repo, login));
    return this.writers.get(login)!;
  }
  private find(issue: number, key: string) {
    const comments = this.hub
      .list<Comment>(`repos/${this.repo}/issues/${issue}/comments`)
      .sort((a, b) => a.id - b.id);
    for (const comment of comments) {
      if (!comment.body.includes(open) || !this.trusted(comment.user.login))
        continue;
      const record = parseState<EpicRecord | TaskRecord>(comment.body);
      if (
        record?.version === 1 &&
        record.epic === this.epic &&
        ("task" in record ? `task:${record.task}` : "epic") === key
      )
        return { comment, record };
    }
    return undefined;
  }
  private specIssue() {
    this.issue ??= this.hub.trackingIssue(
      this.repo,
      `<!-- avoozl-spec:${this.epic} -->`,
    )?.number;
    return this.issue;
  }
  read(): Snapshot {
    const state: Journal = {
        version: 1,
        epic: this.epic,
        tracking: this.repo,
        specIssues: Object.create(null),
        tasks: Object.create(null),
      },
      comments: NonNullable<Snapshot["comments"]> = {},
      issue = this.specIssue(),
      epic = issue ? this.find(issue, "epic") : undefined;
    if (!epic) return { sha: null, state, comments };
    const record = epic.record as EpicRecord;
    if (record.tracking !== this.repo)
      throw Error("State belongs to a different epic.");
    comments.epic = { id: epic.comment.id, body: epic.comment.body };
    Object.assign(state, record, {
      specIssues: Object.assign(Object.create(null), record.specIssues),
      tasks: Object.create(null),
    });
    for (const [id, t] of Object.entries(record.tasks)) {
      const key = `task:${id}`,
        found = t.issue ? this.find(t.issue, key) : undefined;
      if (found)
        comments[key] = { id: found.comment.id, body: found.comment.body };
      state.tasks[id] = found
        ? { ...(found.record as TaskRecord).state, issue: t.issue }
        : t;
    }
    return { sha: fingerprint(comments), state, comments };
  }
  // D2: reread each comment before replacing it. A changed or newly posted
  // comment means another pass wrote first.
  save(before: Snapshot, state: Journal, _base?: string): Snapshot {
    const issue = state.specIssues[this.epic]?.number ?? this.specIssue();
    // Until the spec issue exists there is nowhere to keep state.
    if (!issue) return { sha: null, state, comments: {} };
    this.issue = issue;
    const path = `repos/${this.repo}/issues`,
      prior = before.comments ?? {},
      comments = { ...prior },
      saved: Journal = { ...state, tasks: Object.create(null) };
    const write = (key: string, on: number, text: string) => {
      // Compare what GitHub will hold, so an unchanged record is not rewritten.
      const body = fromBot(text),
        old = prior[key];
      if (old?.body === body) return;
      if (old) {
        const live = this.hub.api<Comment>(`${path}/comments/${old.id}`);
        if (live.body !== old.body) throw new Contention();
        this.hub.api(`${path}/comments/${old.id}`, "PATCH", { body });
        comments[key] = { id: old.id, body };
        return;
      }
      if (this.find(on, key)) throw new Contention();
      const made = this.hub.api<Comment>(`${path}/${on}/comments`, "POST", {
        body,
      });
      comments[key] = { id: made.id, body };
    };
    // Task comments go first, so the epic comment never names a task issue
    // before that issue holds the task's state.
    for (const [id, t] of Object.entries(state.tasks)) {
      if (!t.issue) {
        saved.tasks[id] = t;
        continue;
      }
      const { body, state: kept } = taskComment(this.epic, id, t);
      write(`task:${id}`, t.issue, body);
      saved.tasks[id] = kept;
    }
    write("epic", issue, epicComment(state));
    return { sha: fingerprint(comments), state: saved, comments };
  }
}
export class Contention extends Error {
  constructor() {
    super("Another pass advanced the epic. Read the latest state.");
  }
}
export const attemptId = () => randomUUID();
