import { createHash, randomUUID } from "node:crypto";
import type { Approval } from "./source.ts";
import type { Destination } from "./policy.ts";
import type { CheckEvidence, GitHub, RepairSource } from "./github.ts";
import { epicShape, storable, taskShape } from "./stored.ts";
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
// IS3.2: title, acceptance and feedback are task text. A state comment
// leaves them out, and a pass refills them from the approved plan.
export interface Assignment {
  epic: string;
  task: string;
  title: string;
  acceptance: string[];
  spec: string;
  authors?: string[];
  /** SF5.1: the files an authoring task writes, rebuilt each pass. */
  writes?: string[];
  tracking: string;
  approval: Approval;
  authorities: Record<string, Approval>;
  destination: Destination;
  prerequisites: Evidence[];
  feedback?: string[];
  /** CS2.5: text for the worker, rebuilt each pass. */
  commentRule?: string;
  existingHead?: string;
  branch: string;
  /** A claim made before IS4 holds an `avoozl-lease/` ref of this name. */
  lease?: string;
  /** IS4.1: the claim comment's generation on the task issue. */
  generation?: number;
  start: string;
  attempt: string;
  issue: number;
  specIssue: number;
}
// IS3.2: finding and detail are text for the worker and the status row. A
// state comment leaves them out, so a repair is matched by its key.
export interface Repair {
  key: string;
  finding?: string;
  sources?: RepairSource[];
  head: string;
  at: string;
  attempt: string;
  sent?: boolean;
  detail?: string;
  /** CS6.2: when a lookup closed this steering round's hold. */
  closed?: string;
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
  /** An adopted PR's claim has no session (IS6.2). */
  session?: string;
  actor?: string;
  /** `adopted`: a PR Avoozl found on the task's branch, owned by its author. */
  host: "local" | "remote" | "adopted";
  leaseSha?: string;
  /** IS4: the ID of the claim comment that holds this attempt's task. */
  claim?: number;
  requested?: string;
  ack?: string;
  run?: string;
  providerWait?: "running" | "human";
  publishRequests?: Record<string, string>;
  published?: { number: number; repo: string; branch: string; head: string };
  retries?: number;
  repairs?: Record<string, Repair>;
  repair?: Repair;
  /** BU1.4: `<PR head>..<base head>` to when Avoozl asked GitHub to update. */
  updates?: Record<string, string>;
  /** BU4.3: `<PR head>..<base head>` to when a pass escalated its conflict. */
  conflicts?: Record<string, string>;
  /** BU6: the head GitHub may auto-merge, the PR's node ID and when. */
  armed?: { head: string; id: string; at: string };
  merged?: Evidence;
  reviews?: Record<string, string>; // Lens review ID to when a worker accepted it.
  /** CS7.5: when a resume asked for a new attempt on this claim. */
  restart?: string;
}
export interface Phase {
  kind: string;
  since: string;
  prWaitSince?: string;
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
  /** CS3.2: the highest comment ID a pass handled on each task PR, by number. */
  handled?: Record<string, number>;
  /** CS5.1: handled `steer` commands not yet sent in a round. */
  steers?: { name: string; url: string }[];
  /** CS7: the `stop` comment holding this task, and when its worker was told. */
  stopped?: { comment: number; url: string; at: string; sent?: string };
  /** CS7.1: the comment ID of the last `resume` that undid a stop. */
  resumed?: number;
  /** IS7.3: the session whose claim a reassignment released, until it hears. */
  reassigned?: { session: string; actor: string; at: string };
}
export interface Journal {
  version: 1;
  epic: string;
  tracking: string;
  /** CS3.2: `handled` is the highest spec issue comment ID a pass handled. */
  specIssues: Record<
    string,
    { number?: number; intent?: string; handled?: number }
  >;
  tasks: Record<string, TaskState>;
  /** BU6: `armed` is the progress PR head GitHub may auto-merge. */
  progress?: {
    branch: string;
    head: string;
    requested?: boolean;
    armed?: string;
  };
  activatedAt?: string;
  heartbeat?: string;
  freeze?: Record<string, string>;
  integrated?: Record<string, Evidence>;
  integrationRequests?: Record<string, string>;
  finalWaits?: Record<string, Phase>;
  /** BU5.3: each open spec PR's update pairs, by PR number. */
  specPulls?: Record<string, { updates?: Record<string, string> }>;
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
  /** CS8.2: each issue's comments as the read found them, by issue number. */
  threads?: Record<number, Comment[]>;
}
interface Comment {
  id: number;
  body: string;
  user: { login: string };
}
const open = "<!-- avoozl:state ",
  close = " -->";
const opener = (name: string) => `<!-- avoozl:${name} `;
export const stateLimit = 60000;
// D1: JSON holds no "--" outside strings, and strings write "-", "<" and
// ">" as escapes, so the block cannot end its HTML comment early.
export function stateBlock(value: unknown, name = "state") {
  const json = JSON.stringify(value).replace(/"(?:[^"\\]|\\.)*"/g, (s) =>
    s.replace(
      /[-<>]/g,
      (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, "0")}`,
    ),
  );
  return `${opener(name)}${json}${close}`;
}
export function parseState<T>(body: string, name = "state"): T | undefined {
  const start = opener(name),
    at = body.lastIndexOf(start),
    end = body.lastIndexOf(close);
  if (at < 0 || end < at + start.length) return undefined;
  try {
    return JSON.parse(body.slice(at + start.length, end)) as T;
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
  private threads: Record<number, Comment[]> = {};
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
    this.threads[issue] = comments;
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
    this.threads = {};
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
    if (!epic)
      return { sha: null, state, comments, threads: { ...this.threads } };
    const record = epic.record as EpicRecord;
    if (record.tracking !== this.repo)
      throw Error("State belongs to a different epic.");
    comments.epic = { id: epic.comment.id, body: epic.comment.body };
    Object.assign(state, record, {
      specIssues: Object.assign(Object.create(null), record.specIssues),
      tasks: Object.create(null),
    });
    this.hub.prefetch(
      Object.values(record.tasks).flatMap((t) =>
        t.issue ? [`repos/${this.repo}/issues/${t.issue}/comments`] : [],
      ),
    );
    for (const [id, t] of Object.entries(record.tasks)) {
      const key = `task:${id}`,
        found = t.issue ? this.find(t.issue, key) : undefined;
      if (found)
        comments[key] = { id: found.comment.id, body: found.comment.body };
      state.tasks[id] = found
        ? { ...(found.record as TaskRecord).state, issue: t.issue }
        : t;
    }
    return {
      sha: fingerprint(comments),
      state,
      comments,
      threads: { ...this.threads },
    };
  }
  // D2: reread each comment before replacing it. A changed or newly posted
  // comment means another pass wrote first.
  save(before: Snapshot, state: Journal, _base?: string): Snapshot {
    // IS3.3: every comment body is checked before the first GitHub call.
    const tasks: Journal["tasks"] = Object.create(null),
      bodies: [string, number, string][] = [];
    for (const [id, t] of Object.entries(state.tasks)) {
      const kept = storable(t, taskShape, this.repo, `tasks.${id}`);
      if (!t.issue) {
        tasks[id] = kept;
        continue;
      }
      const { body, state: shed } = taskComment(this.epic, id, kept);
      bodies.push([`task:${id}`, t.issue, body]);
      tasks[id] = shed;
    }
    const saved: Journal = {
      ...storable({ ...state, tasks: {} }, epicShape, this.repo),
      tasks,
    };
    const issue = state.specIssues[this.epic]?.number ?? this.specIssue();
    // Until the spec issue exists there is nowhere to keep state.
    if (!issue) return { sha: null, state: saved, comments: {} };
    this.issue = issue;
    const path = `repos/${this.repo}/issues`,
      prior = before.comments ?? {},
      comments = { ...prior };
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
    bodies.push(["epic", issue, epicComment(saved)]);
    for (const [key, on, body] of bodies) write(key, on, body);
    return { sha: fingerprint(comments), state: saved, comments };
  }
}
export class Contention extends Error {
  constructor() {
    super("Another pass advanced the epic. Read the latest state.");
  }
}
export const attemptId = () => randomUUID();
