import { createHash, randomUUID } from "node:crypto";
import type { Approval } from "./source.ts";
import type { ClaimRecord } from "./claims.ts";
import type { Destination } from "./policy.ts";
import type { CheckEvidence, GitHub, RepairSource } from "./github.ts";
import {
  epicShape,
  landedShape,
  pruned,
  storable,
  taskShape,
} from "./stored.ts";
import { fromBot } from "./github-api.ts";
import type { BoardRecord, ProjectItem, TaskRow } from "./projects-sync.ts";
import type { BuildSample } from "./queue-cap.ts";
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
  /** The person whose merge accepted the landing, when checks or reviews didn't. */
  acceptedBy?: string;
  /** What that merge accepted without, as check names or `reviews`, `changes` and `base`. */
  unmet?: string[];
  /** MQ7.2: the queued commit a queue merge came from. */
  queued?: string;
  /** MQ25.3: the member PR and head a train landing verified for the task. */
  member?: { url: string; head: string };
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
  /**
   * SK3.2: the top PR of the chain this task stacks on: its task ID,
   * branch, head and URL. The task's PR targets `branch`.
   */
  stack?: { task: string; branch: string; head: string; url: string };
  feedback?: string[];
  /** CS2.5: text for the worker, rebuilt each pass. */
  commentRule?: string;
  /**
   * PH3.1, §D5: the hook text an entry's events select, set only on the
   * copy a pass sends or returns, never on `attempt.assignment`.
   */
  prompt?: string;
  existingHead?: string;
  branch: string;
  /** A claim made before IS4 holds an `avoozl-lease/` ref of this name. */
  lease?: string;
  /** IS5.1: the claim's generation. */
  generation?: number;
  start: string;
  attempt: string;
  /** The task's own issue, only for a task saved before IS1. */
  issue?: number;
  specIssue: number;
  /** MT3.4, MT3.7: a member's lead task, whose attempt the member follows. */
  lead?: string;
  /** MT3.1: the lead's claim generation the member joined. */
  leadGeneration?: number;
  /**
   * MT4.1: the members after the lead, in list order, rebuilt each pass and
   * set only on the copy a pass sends or returns.
   */
  members?: SetMember[];
}
/** MT4.1: one member of a set, as the lead's assignment lists it. */
export interface SetMember {
  task: string;
  title: string;
  acceptance: string[];
  generation: number;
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
  id: string; // <task>/<lens>/<head>/<text>
  task: string;
  spec: string;
  title: string;
  /** The task's acceptance lines in spec order; the reviewer rules on each. */
  acceptance: string[];
  /** MT6.1: a set's members after the lead, in list order. */
  members?: Omit<SetMember, "generation">[];
  lens: string;
  brief: string;
  pullUrl: string;
  head: string;
  /** LH1: the lens's verdicts on earlier heads of the PR, newest first. */
  previous: LensVerdict[];
  writer: { login?: string; session?: string };
}
/** LH1.2: one lens verdict on an earlier head, read from its status. */
export interface LensVerdict {
  head: string;
  state: "success" | "failure";
  reviewUrl: string;
  at: string;
  /** BU10.4: the reviewed head a carried verdict came from. */
  carried?: string;
}
export interface Attempt {
  assignment: Assignment;
  /** An adopted PR's claim has no session (IS6.2). */
  session?: string;
  actor?: string;
  /** `adopted`: a PR Avoozl found on the task's branch, owned by its author. */
  host: "local" | "remote" | "adopted";
  leaseSha?: string;
  /** IS4: the claim comment that held this attempt's task before IS5.1. */
  claim?: number;
  /** IS5.1: the claim commit this attempt's claim ref points at. */
  claimSha?: string;
  /** IS3: the digest of the task text the claim records. */
  text?: string;
  requested?: string;
  ack?: string;
  run?: string;
  providerWait?: "running" | "human";
  publishRequests?: Record<string, string>;
  published?: { number: number; repo: string; branch: string; head: string };
  /** SK3.4: the stacked PR a pass linked into the stack, once per PR. */
  linked?: { number: number; at: string };
  /** SK6.3: the generation of the claim below when this attempt stacked on it. */
  under?: number;
  /** SK7.7: the head a pass last asked dismissed reviewers to review again. */
  rerequested?: string;
  /** SK6.5: the new base a PR moved onto after a hold, until its rebase. */
  moved?: string;
  /** SK7.4, SK7.7: the PR head a pass last read in a stack, and the start it was built on. */
  seen?: { head: string; start: string };
  /** SK7.4, SK7.7: the head before `seen`, and the start it was built on. */
  prior?: { head: string; start: string };
  /** SK4.1: the set of stack heads and base head a pass last rebased. */
  rebase?: string;
  /**
   * SK4.4: `<PR head>..<head it must hold>` where a stack rebase stopped on
   * this attempt's branch, and the paths both sides changed.
   */
  rebaseConflict?: { pair: string; paths: string[] };
  retries?: number;
  repairs?: Record<string, Repair>;
  repair?: Repair;
  /** BU1.4: `<PR head>..<base head>` to when Avoozl asked GitHub to update. */
  updates?: Record<string, string>;
  /** BU4.3: `<PR head>..<base head>` to when a pass escalated its conflict. */
  conflicts?: Record<string, string>;
  /** BU6: the head GitHub may auto-merge, the PR's node ID and when. */
  armed?: {
    head: string;
    id: string;
    at: string;
    number?: number;
    url?: string;
  };
  /**
   * MQ3.2, MQ3.4: the head a pass asked GitHub to add to the merge queue,
   * when, the request's UUID, and its last result. `detail` is GitHub's
   * message on a failure, kept while the result stands.
   */
  enqueue?: {
    head: string;
    at: string;
    /** MQ6.1: the PR, for a pass that reads no PR. */
    number?: number;
    url?: string;
    id?: string;
    uuid?: string;
    state: string;
    detail?: string;
  };
  /**
   * SK5.1, SK5.3: the stack merge a pass asked GitHub for, on the attempt of
   * the PR it named: the heads from the bottom up to that PR, the request's
   * UUID, and its last result, with GitHub's message on a failure.
   */
  stackMerge?: {
    heads: string[];
    head: string;
    at: string;
    number: number;
    url: string;
    uuid?: string;
    state: string;
    detail?: string;
  };
  /**
   * MQ6: the head a pass saw in the merge queue and when, when a pass took
   * it out, and GitHub's reason when GitHub removed it.
   */
  queue?: {
    head: string;
    at: string;
    /** The PR's number, URL and node ID, for a pass that reads no PR. */
    number?: number;
    url?: string;
    id?: string;
    dequeued?: string;
    removed?: { reason: string; at: string };
  };
  /**
   * MQ12.4, MQ13: the head a pass jumped to the front of the merge queue,
   * when, its reason, and GitHub's answer: `pending` until it answers, then
   * `accepted`, `refused` for a login without the permission, or `failed`.
   * `dequeued` is when a queued PR left the queue for the jump, `detail` is
   * GitHub's refusal, and `back` its answer to the add back: `added`, or
   * its refusal.
   */
  jump?: {
    head: string;
    at: string;
    reason: string;
    state: string;
    dequeued?: string;
    detail?: string;
    back?: string;
  };
  /**
   * MQ20.5, MQ21.2: when the attempt's PR first had a row that would land on
   * a queue base with a cap, kept across heads for its place in line.
   */
  lineAt?: string;
  /** MQ21.3: the head a pass let into a full queue as one entry over its cap. */
  overCap?: { head: string; at: string };
  /** MQ24.3: a head that found no sibling lanes to train with, so it lands alone. */
  trainless?: string;
  /** GP7.4: the head whose gate first disagreed, when, and when it was rerun. */
  gate?: { head: string; at: string; sent?: string };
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
  /** MT8.5: a lead's steers; `task` names the member a steer named. */
  steers?: { name: string; url: string; task?: string }[];
  /** CS7: the `stop` comment holding this task, and when its worker was told. */
  stopped?: { comment: number; url: string; at: string; sent?: string };
  /** IF1.3, IF4.3: the waiting tasks holding this claimed task, since when, when its worker was told, and when its claim gave way. */
  held?: {
    tasks: string[];
    at: string;
    sent?: string;
    ended?: string;
    /** SK6.5: a held stacked task's PR and the base it had, for the base change after the hold. */
    pull?: { number: number; base: string };
    /** SK6.4: the stack a pass unstacked for this hold. */
    unstack?: number;
  };
  /** IS5.6: when a pass told the worker of a claim with pushed work that its task text changed, and when that claim gave way. */
  revised?: { sent?: string; ended?: string };
  /** IS5.6: the newest `revised` release. Lens statuses posted before it judged older task text, whatever claim follows. */
  revisedAt?: string;
  /** RC4.2: when a pass stopped a removed task's worker and turned its auto-merge off. */
  removed?: string;
  /** CS7.1: the comment ID of the last `resume` that undid a stop. */
  resumed?: number;
  /**
   * IS7.3, IS5.9: the session whose claim a reassignment, or a vanished
   * claim ref, released, until it hears.
   */
  reassigned?: {
    session: string;
    actor: string;
    at: string;
    reason?: "vanished";
  };
  /** IS5.3: the task's last released claim, with its reason. */
  released?: ClaimRecord;
  /** PJ3.6, PJ4.2: the task PR's items by board URL, for that PR only. */
  projects?: {
    pull: string;
    boards: Record<string, ProjectItem>;
    /** Earlier PRs of the task, whose items no pass writes again. */
    replaced?: string[];
  };
  /** PJ11.1: the task's draft row by board URL. */
  rows?: Record<string, TaskRow>;
  /** MT3.4: a lead's members, in list order. */
  members?: string[];
  /** MT3.2: when a lead's claim began to claim its members, until a pass recorded them. */
  claiming?: string;
  /** MT5.5: when a pass first read a changed list of tasks from the set's PR body. */
  listed?: string;
  /** MT5.5: the tasks the body listed at `listed`. */
  listing?: string[];
}
/**
 * SI4.1: sync `n` merges `base`, the final base head, into `into`, the
 * integration head. `head` is the merge commit pushed to
 * `avoozl-sync/<key>/<n>`, unset until the push. `done` is set once the
 * sync PR's merge holds `head`. `conflict` holds both heads of a merge that
 * conflicted, which pushed nothing.
 */
export interface SyncRecord {
  n: number;
  into?: string;
  base?: string;
  head?: string;
  done?: boolean;
  conflict?: { into: string; base: string };
}
export interface Journal {
  version: 1;
  epic: string;
  tracking: string;
  /**
   * CS3.2: `handled` is the highest spec issue comment ID a pass handled.
   * IS4.5: `reopened` is the newest approved commit of the spec or a spec
   * it includes, or of an untick of an open task, a pass last reopened at.
   */
  specIssues: Record<
    string,
    {
      number?: number;
      intent?: string;
      handled?: number;
      reopened?: string;
      /** PJ4.2: the spec issue's items by board URL. */
      projects?: Record<string, ProjectItem>;
      /** PJ3.2: a task of the spec was claimed or landed. */
      started?: boolean;
    }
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
  /**
   * SI7.1: each final PR's landing decision on a queue base, by key: the
   * head the pass recorded and its MQ3.1 auto-merge or MQ3.2 queue request.
   */
  finalQueue?: Record<
    string,
    {
      head: string;
      at: string;
      number?: number;
      uuid?: string;
      state: string;
      detail?: string;
    }
  >;
  /** SI7.3, MQ20.5: when each final PR first had a row that would land. */
  finalLineAt?: Record<string, string>;
  /**
   * SI5: each integration's rounds, by key: its number, frozen head, the
   * tasks that head holds and, once verified, its receipt.
   */
  rounds?: Record<
    string,
    { n: number; head: string; tasks: string[]; receipt?: Evidence }[]
  >;
  /** SI5.3: sync PR merge commits a verified round doesn't hold yet. */
  syncMerges?: Record<string, string[]>;
  /** SI4: each same-repository integration's newest sync, by key. */
  syncs?: Record<string, SyncRecord>;
  finalWaits?: Record<string, Phase>;
  /** BU5.3: each open spec PR's update pairs, by PR number. */
  specPulls?: Record<string, { updates?: Record<string, string> }>;
  completed?: boolean;
  completedTip?: string;
  publicationTask?: string;
  paused?: boolean;
  incident?: string;
  /** IS9.4: when a pass moved the epic off its branch, leases and task issues. */
  migrated?: string;
  /** IS9.4: `<repository>:<ref>` for each ref no pass reads again. */
  retired?: string[];
  /** PJ2.5: the URL of the board a pass created or found for the epic. */
  epicBoard?: string;
  /** PJ2.5: set while the created board's visibility write hasn't taken. */
  epicBoardUnset?: boolean;
  /** PJ1.5: in a private tracker, whether each board URL read as public. */
  boardChecks?: Record<string, boolean>;
  /**
   * MQ14.1-MQ14.3: by lowercase repository, the login that last jumped a PR
   * there, and when GitHub accepted or refused that login's jump.
   */
  jumps?: Record<
    string,
    { login: string; accepted?: string; refused?: string }
  >;
  /** PJ4.6, PJ5.2: each board's rest after an error and missing fields. */
  boards?: Record<string, BoardRecord>;
  /** MQ19.1: by lowercase `<repository>:<base>`, the newest slow queue builds. */
  capSamples?: Record<string, BuildSample[]>;
  /** MQ24, MQ25: each train of sibling lane PRs, by `<spec>/<group>/<n>`. */
  trains?: Record<string, TrainRecord>;
}
/** MQ24.3: one lane PR a train holds, at the head the train merged. */
export interface TrainMember {
  /** The PR's lead: its own task, or its set's lead (MT1). */
  task: string;
  number: number;
  url: string;
  head: string;
  branch: string;
  id?: string;
}
/** MQ24.5, MQ25: a train PR from one merge of its members' heads. */
export interface TrainRecord {
  spec: string;
  group: string;
  n: number;
  repository: string;
  base: string;
  branch: string;
  /** In PR number order; the first member's head starts the train head. */
  members: TrainMember[];
  /** MQ25.2: a digest of the member heads, so a set of heads trains once. */
  heads: string;
  at: string;
  /** The pushed train head. */
  head?: string;
  number?: number;
  url?: string;
  id?: string;
  /** MQ24.6: when a pass added the train PR to the queue. */
  added?: string;
  /** MQ3.4: the train's `merge-async` request. */
  enqueue?: { uuid?: string; state: string; detail?: string };
  /** MQ25.2: when a pass saw the train PR in the queue. */
  queued?: string;
  /** MQ24.4, MQ25.2: why no train lands from these heads. */
  broken?: { at: string; why: string };
  /** MQ25.3: when the train's landing gave its members their receipts. */
  landed?: string;
}
export interface Snapshot {
  sha: string | null;
  state: Journal;
  /** Each state comment by key, with the issue a spec's comment is on. */
  comments?: Record<string, { id: number; body: string; issue?: number }>;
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
/** IS1.2: a state comment on a spec issue holds some of the spec's tasks. */
interface SpecRecord {
  version: 1;
  epic: string;
  spec: string;
  tasks: Record<string, TaskState>;
}
/** A task state kept on its own task issue before IS1. */
interface TaskRecord {
  version: 1;
  epic: string;
  task: string;
  state: TaskState;
}
type Record1 = EpicRecord | SpecRecord | TaskRecord;
const isSpec = (r: Record1): r is SpecRecord => "spec" in r;
const isEpic = (r: Record1) => !("spec" in r) && !("task" in r);
const byId = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
function epicSummary(state: Journal) {
  const tasks = Object.values(state.tasks),
    landed = tasks.filter((t) => t.finished).length,
    claimed = tasks.filter((t) => t.attempt && !t.finished).length,
    flags = [state.paused && "paused", state.completed && "completed"];
  return [
    `**Avoozl state** for epic \`${state.epic}\`: ${[`${tasks.length} tasks`, `${landed} landed`, `${claimed} claimed`, ...flags.filter(Boolean)].join(", ")}.`,
    "Avoozl edits this comment. Task states are in the state comments on each spec issue.",
  ].join("\n");
}
function taskLine(task: string, t: TaskState) {
  const parts = [`phase \`${t.phase?.kind ?? "none"}\``];
  if (t.finished) parts.push(`landed ${t.finished.commit.slice(0, 9)}`);
  else if (t.attempt) parts.push(`attempt \`${t.attempt.assignment.attempt}\``);
  return `- \`${task}\`: ${parts.join(", ")}`;
}
// IS1.4: a readable summary, then the state in an HTML comment.
function specComment(
  epic: string,
  spec: string,
  tasks: Record<string, TaskState>,
) {
  const ids = Object.keys(tasks).sort(byId),
    record: SpecRecord = {
      version: 1,
      epic,
      spec,
      tasks: Object.fromEntries(ids.map((id) => [id, tasks[id]])),
    };
  return fromBot(
    [
      `**Avoozl state** for spec \`${spec}\`:`,
      ...ids.map((id) => taskLine(id, tasks[id])),
      "",
      "Avoozl edits this comment.",
      "",
      stateBlock(record),
    ].join("\n"),
  );
}
// IS1.3: a task state that alone would pass the limit sheds its oldest wait
// history first, and never its claim, attempts or verified landing.
function fit(epic: string, spec: string, task: string, state: TaskState) {
  let kept = state;
  while (specComment(epic, spec, { [task]: kept }).length > stateLimit) {
    const history = kept.history ?? [];
    if (!history.length)
      throw Error(`State for task ${task} exceeds ${stateLimit} characters.`);
    kept = { ...kept, history: history.slice(Math.ceil(history.length / 10)) };
  }
  return kept;
}
function epicComment(state: Journal) {
  const record: EpicRecord = { ...state, tasks: {} },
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
/** The state comments of one spec, in comment order, as a save lays them out. */
interface Group {
  key?: string;
  id?: number;
  issue: number;
  first?: string;
  tasks: string[];
}
// IS1, D1, D2: the epic's state is one comment on the root spec issue, and
// each spec's task states are packed in task ID order into state comments on
// that spec's issue. No branch, ref or task issue holds it.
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
  /** This epic's state comments on an issue, oldest first. */
  private scan(issue: number) {
    const comments = this.hub
      .list<Comment>(`repos/${this.repo}/issues/${issue}/comments`)
      .sort((a, b) => a.id - b.id);
    this.threads[issue] = comments;
    const found: { comment: Comment; record: Record1 }[] = [];
    for (const comment of comments) {
      if (!comment.body.includes(open) || !this.trusted(comment.user.login))
        continue;
      const record = parseState<Record1>(comment.body);
      if (record?.version === 1 && record.epic === this.epic)
        found.push({ comment, record });
    }
    return found;
  }
  private specIssue() {
    this.issue ??= this.hub.trackingIssue(
      this.repo,
      `<!-- avoozl-spec:${this.epic} -->`,
    )?.number;
    return this.issue;
  }
  // IS9.1: an epic with no epic comment may still have the state an earlier
  // pass kept as JSON in the newest commit message on `avoozl-run/<epic>`.
  // Only its IS3 fields carry over, and the first save moves it to comments.
  private journal(): Journal | undefined {
    const sha = this.hub.ref(this.repo, `avoozl-run/${this.epic}`);
    if (!sha) return undefined;
    const raw = this.hub.commit(this.repo, sha).message,
      marker = "Avoozl epic state v1\n\n";
    if (!raw.startsWith(marker)) throw Error("Unrecognized epic state commit.");
    const old = JSON.parse(
      raw.slice(raw.indexOf("\n", marker.length) + 1),
    ) as Journal;
    if (
      old.version !== 1 ||
      old.epic !== this.epic ||
      old.tracking !== this.repo
    )
      throw Error("State belongs to a different epic.");
    const state = pruned(old, epicShape, this.repo);
    state.tasks = Object.assign(Object.create(null), state.tasks);
    state.specIssues = Object.assign(Object.create(null), state.specIssues);
    delete state.migrated;
    return state;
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
      root = issue ? this.scan(issue) : [],
      epic = root.find((f) => isEpic(f.record));
    if (!epic)
      return {
        sha: null,
        // Only an epic that opened its spec issue can have a journal.
        state: (issue && this.journal()) || state,
        comments,
        threads: { ...this.threads },
      };
    const record = epic.record as EpicRecord;
    if (record.tracking !== this.repo)
      throw Error("State belongs to a different epic.");
    comments.epic = { id: epic.comment.id, body: epic.comment.body };
    Object.assign(state, record, {
      specIssues: Object.assign(Object.create(null), record.specIssues),
      tasks: Object.create(null),
    });
    const issues = [
        ...new Set([
          issue!,
          ...Object.values(record.specIssues).flatMap((s) =>
            s.number ? [s.number] : [],
          ),
        ]),
      ],
      legacy = Object.entries(record.tasks ?? {});
    this.hub.prefetch(
      [
        ...issues.slice(1),
        ...legacy.flatMap(([, t]) => (t.issue ? [t.issue] : [])),
      ].map((n) => `repos/${this.repo}/issues/${n}/comments`),
    );
    for (const n of issues)
      for (const { comment, record: r } of n === issue ? root : this.scan(n)) {
        if (!isSpec(r) || !r.tasks || typeof r.tasks !== "object") continue;
        comments[`spec:${comment.id}`] = {
          id: comment.id,
          body: comment.body,
          issue: n,
        };
        // SK10.3: a field no longer stored, such as early start's, drops
        // here, so the next save keeps the rest.
        for (const [id, t] of Object.entries(r.tasks))
          if (!(id in state.tasks))
            state.tasks[id] = pruned(t, taskShape, this.repo);
      }
    // An epic saved before IS1 names each task's issue, or holds the task's
    // state itself. Its first save here moves them onto the spec issues.
    for (const [id, t] of legacy) {
      if (id in state.tasks) continue;
      const found = t.issue
        ? this.scan(t.issue).find(
            (f) => "task" in f.record && f.record.task === id,
          )
        : undefined;
      if (found)
        comments[`task:${id}`] = {
          id: found.comment.id,
          body: found.comment.body,
        };
      // IS9.3: only its IS3 fields carry over.
      state.tasks[id] = pruned(
        found ? { ...(found.record as TaskRecord).state, issue: t.issue } : t,
        taskShape,
        this.repo,
      );
    }
    return {
      sha: fingerprint(comments),
      state,
      comments,
      threads: { ...this.threads },
    };
  }
  // D2: reread each comment before replacing it. A changed or newly posted
  // comment means another pass wrote first. `specs` names each task's spec;
  // a task it doesn't name stays where it is.
  save(
    before: Snapshot,
    state: Journal,
    _base?: string,
    specs: Record<string, string> = {},
  ): Snapshot {
    // IS3.3: every comment body is checked before the first GitHub call.
    const kept: Journal["tasks"] = Object.create(null);
    // IS11.2: a landed task keeps a short form. A state saved in the full
    // form reads the same, and this save shortens it.
    for (const [id, t] of Object.entries(state.tasks))
      kept[id] = storable(
        t,
        t.finished ? landedShape : taskShape,
        this.repo,
        `tasks.${id}`,
      );
    const epicPart = storable({ ...state, tasks: {} }, epicShape, this.repo);
    const issue = state.specIssues[this.epic]?.number ?? this.specIssue();
    // Until the spec issue exists there is nowhere to keep state.
    if (!issue)
      return { sha: null, state: { ...epicPart, tasks: kept }, comments: {} };
    this.issue = issue;
    const prior = before.comments ?? {},
      home = (spec: string) => state.specIssues[spec]?.number ?? issue,
      groups = new Map<string, Group[]>(),
      placed = new Map<string, string>(),
      gone: Group[] = [];
    for (const [key, c] of Object.entries(prior)) {
      const r = key.startsWith("spec:") && parseState<SpecRecord>(c.body);
      if (!r) continue;
      const ids = Object.keys(r.tasks).sort(byId),
        g = { key, id: c.id, issue: c.issue!, first: ids[0], tasks: ids };
      // A spec whose issue opened later moves its tasks there.
      if (g.issue !== home(r.spec)) {
        gone.push(g);
        continue;
      }
      if (!groups.has(r.spec)) groups.set(r.spec, []);
      groups.get(r.spec)!.push(g);
      for (const id of ids) placed.set(id, r.spec);
    }
    for (const gs of groups.values()) gs.sort((a, b) => a.id! - b.id!);
    const specOf = (id: string) =>
      specs[id] ??
      placed.get(id) ??
      kept[id].attempt?.assignment.spec ??
      this.epic;
    const tasks: Journal["tasks"] = Object.create(null);
    for (const id of Object.keys(kept).sort(byId)) {
      const spec = specOf(id);
      tasks[id] = fit(this.epic, spec, id, kept[id]);
      if (!groups.has(spec)) groups.set(spec, []);
      const gs = groups.get(spec)!;
      if (gs.some((g) => g.tasks.includes(id))) continue;
      // A new task joins the comment whose ID range covers it.
      const g =
        gs.findLast((g) => g.first !== undefined && g.first <= id) ??
        gs[0] ??
        (gs[0] = { issue: home(spec), tasks: [] });
      g.tasks.push(id);
    }
    const body = (spec: string, ids: string[]) =>
      specComment(
        this.epic,
        spec,
        Object.fromEntries(ids.map((id) => [id, tasks[id]])),
      );
    // IS1.3: a full comment passes its last tasks on, so a new comment
    // starts only when the last one is full.
    for (const [spec, gs] of groups)
      for (const g of gs)
        g.tasks = g.tasks
          .filter((id) => id in tasks && specOf(id) === spec)
          .sort(byId);
    for (const [spec, gs] of groups)
      for (let k = 0; k < gs.length; k++) {
        const g = gs[k];
        while (g.tasks.length > 1 && body(spec, g.tasks).length > stateLimit)
          (gs[k + 1] ??= { issue: g.issue, tasks: [] }).tasks.unshift(
            g.tasks.pop()!,
          );
        // IS11.4: a comment with room takes back the next one's first
        // tasks, so a spec that fits again goes back to fewer comments. A
        // comment it empties passes the turn to the one after it.
        for (let j = k + 1; j < gs.length; j++) {
          const next = gs[j];
          while (
            next.tasks.length &&
            body(spec, [...g.tasks, next.tasks[0]]).length <= stateLimit
          )
            g.tasks.push(next.tasks.shift()!);
          if (next.tasks.length) break;
        }
      }
    const path = `repos/${this.repo}/issues`,
      comments: NonNullable<Snapshot["comments"]> = {};
    if (prior.epic) comments.epic = prior.epic;
    const known = new Set(Object.values(prior).map((c) => c.id));
    const live = (id: number, body: string) => {
      if (this.hub.api<Comment>(`${path}/comments/${id}`).body !== body)
        throw new Contention();
    };
    const write = (
      key: string | undefined,
      on: number,
      text: string,
      fresh: () => boolean,
    ) => {
      const body = fromBot(text),
        old = key ? prior[key] : undefined;
      if (old?.body === body) return old;
      if (old) {
        live(old.id, old.body);
        this.hub.api(`${path}/comments/${old.id}`, "PATCH", { body });
        return { ...old, body };
      }
      if (!fresh()) throw new Contention();
      const made = this.hub.api<Comment>(`${path}/${on}/comments`, "POST", {
        body,
      });
      known.add(made.id);
      return { id: made.id, body, issue: on };
    };
    for (const [spec, gs] of groups)
      for (const g of gs) {
        if (!g.tasks.length) {
          if (g.key) gone.push(g);
          continue;
        }
        const c = write(g.key, g.issue, body(spec, g.tasks), () =>
          this.scan(g.issue).every(
            (f) =>
              !isSpec(f.record) ||
              f.record.spec !== spec ||
              known.has(f.comment.id),
          ),
        );
        comments[`spec:${c.id}`] = c;
      }
    // A comment left with no tasks goes once its tasks are kept elsewhere.
    for (const g of gone) {
      live(g.id!, prior[g.key!].body);
      this.hub.deleteComment(this.repo, g.id!);
    }
    const saved: Journal = { ...epicPart, tasks };
    comments.epic = write("epic", issue, epicComment(saved), () =>
      this.scan(issue).every((f) => !isEpic(f.record)),
    );
    return { sha: fingerprint(comments), state: saved, comments };
  }
}
export class Contention extends Error {
  constructor() {
    super("Another pass advanced the epic. Read the latest state.");
  }
}
export const attemptId = () => randomUUID();
