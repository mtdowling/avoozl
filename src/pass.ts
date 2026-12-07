import { RateLimited } from "./poll-cache.ts";
import { ghStack } from "./stacks.ts";
import {
  githubStackRebase,
  rebaseBelowConflicts,
  stacksToRebase,
  type StackMember,
  type StackPlan,
} from "./stack-rebase.ts";
import {
  covered,
  queueMismatch,
  updateCandidate,
  workflowUpdates,
  type UpdateCandidate,
} from "./branch-updates.ts";
import { branchName } from "./branch.ts";
import { authorize, owns } from "./identity.ts";
import { rankReady } from "./spec/ranking.ts";
import { progressPR, type Edit } from "./progress.ts";
import { refreshChecklist, withRevision } from "./checklist.ts";
import {
  eligible as verified,
  landing,
  verifyLanding,
  receipt,
  integrate,
  queueFinal,
  type FinalLine,
  type Integration,
} from "./integration.ts";
import {
  ClaimRefs,
  moveLive,
  generationOf,
  attemptClaim,
  released as releaseRecord,
  spent as spentRefs,
  storedGeneration,
  taskText,
  type ClaimRecord,
  type Reason,
} from "./claims.ts";
import { migrate } from "./migrate.ts";
import { removedNotice, removedTasks, settleRemoved } from "./removed.ts";
import { ensureSpecLabel, specIssueBody } from "./spec-issues.ts";
import {
  carriedText,
  GitHubHttpError,
  SetupNeeded,
  type GitHub,
  type Issue,
  type PullFact,
  type QueueEntry,
  type QueueRule,
  type RepairSource,
} from "./github.ts";
import { hash, type Leaf, type Plan } from "./plan.ts";
import {
  type Destination,
  type Policy,
  defaultQueueJumpUnblocks,
  defaultReviewRounds,
  lensCheck,
  promptPaths,
  target,
  type PromptEvent,
} from "./policy.ts";
import {
  firstJump,
  jumpReason,
  jumpText,
  passed,
  permissionRefusal,
  waitingOn,
  type Jump,
} from "./queue-jump.ts";
import {
  admit,
  build,
  capOf,
  finalFate,
  heldText,
  lowestMeasured,
  type Cap,
  type Place,
  type QueueLoad,
  type Rank,
  type Samples,
  type Unit,
} from "./queue-cap.ts";
import { isCiSpeed } from "./spec/order.ts";
import {
  brokenText,
  headsKey,
  landedText,
  nextTrain,
  openTrains,
  pickTrains,
  trainBranch,
  trainText,
  trainAlias,
  type LaneCandidate,
} from "./trains.ts";
import { joins, listedTasks, pickMembers } from "./task-sets.ts";
import { type Approval } from "./source.ts";
import {
  alarm,
  heartbeatMinutes,
  minutes,
  performance,
  phase,
  recordPhase,
  unscheduled,
  type Scheduled,
} from "./health.ts";
import {
  type Assignment,
  type Attempt,
  type Evidence,
  type Journal,
  type LensReview,
  type LensVerdict,
  type Ledger,
  type Phase,
  type Repair,
  type SetMember,
  type TrainRecord,
  type Snapshot,
  type TaskState,
  attemptId,
  Contention,
} from "./state.ts";
import { updateNotices } from "./notice.ts";
import { syncIntegrations } from "./sync.ts";
import { diagnoseRows, type Delay } from "./delay.ts";
import { epicBoard, epicBoardUrl, syncBoards } from "./epic-boards.ts";
import { branchTemplate, closedIssues, taskBranch } from "./adopt.ts";
import { StoredField } from "./stored.ts";
import {
  keepItems,
  rowBody,
  rowTitle,
  specStatus,
  taskStatus,
  type PullItem,
  type TaskRow,
  type Wanted,
  type WantedRow,
  type Warning,
} from "./projects-sync.ts";
import { fromRow } from "./gate.ts";
import type { HostResult, Worker } from "./host.ts";
import {
  commentRule,
  receipts,
  type Command,
  type ThreadComment,
} from "./commands.ts";
export interface Context {
  repo: string;
  policy: Policy;
  plan: Plan;
  tip: string;
  approvals: Record<string, Approval | null>;
  /** The newest commit that changed each unapproved spec with no merged PR. */
  unmerged?: Record<string, string>;
  manual: Record<string, Evidence>;
  /** The newest commit that unticked each open task's box, by task ID. */
  unticked?: Record<string, { commit: string; at: string }>;
  hub: GitHub;
  ledger: Pick<Ledger, "read" | "save">;
  login: string;
  now: string;
  session?: string;
  worker?: Worker;
  scheduled?: boolean;
  destination?: string;
  mine?: boolean;
  land?: string;
  /** DR1: the leaf task IDs a pass advances; every task when unset. */
  only?: string[];
  edits?: (ids: Set<string>) => Edit[];
  onUpdateCandidate?: (candidate: UpdateCandidate) => void;
  /** SK1.1: whether `gh stack --version` succeeds on this machine. */
  stackTool?: () => boolean;
  /** SK4.2, SK4.3: rebases and pushes one stack of `repository`. */
  stackRebase?: typeof githubStackRebase;
  /**
   * MQ19.4, MQ19.5: by epic, the build samples of each merged epic's state,
   * from the reads that found the epics. A pass takes the lowest cap they
   * measure as its fallback, and puts back its own epic's samples.
   */
  samples?: Map<string, Samples | undefined>;
}
/** SK5.1: a PR in a stack whose row is `landing`, ready to land with those below. */
interface StackLanding {
  /** The task whose PR is below it, for a PR above the bottom. */
  below?: string;
  /** The heads from the bottom PR up to this one. */
  heads: string[];
  /** SK5.3: a request already covers these heads. */
  sent: boolean;
  /** Whether this pass may land it, with its claim still held. */
  may: () => boolean;
  /** Asks GitHub to merge the stack up to this PR, pinned to its head. */
  send: (heads: string[]) => void;
}
export interface Row {
  task: string;
  spec: string;
  definition: Leaf;
  approval: Approval | null;
  claim?: {
    attempt: string;
    start: string;
    branch: string;
    generation: number;
    host: string;
    session: string;
    actor: string;
    destination: Assignment["destination"];
  };
  phase: Scheduled;
  notice: string | null;
  pullUrl?: string;
  checks?: Evidence["checks"];
  feedback?: RepairSource[];
  artifact?: Evidence;
  events?: TaskState["events"];
  dispatch?: string;
  acknowledged?: string;
  /** Where a slow required check spent its time, advisory only. */
  delay?: Delay[];
  /** MQ21.1: the row's place in its capped queue base's line, for the gate. */
  line?: Place;
}
export interface Report {
  epic: string;
  trackingIssues: { number: number; spec?: string; task?: string }[];
  rows: Row[];
  actions: string[];
  assignments: Assignment[];
  reviews: LensReview[];
  /** CS1: counted commands this pass handled, for the pass to act on. */
  commands: Command[];
  done: boolean;
  integrations: Integration[];
  /** MQ24.7, MQ25.1: each open train PR, whose row the gate posts on its head. */
  trains?: Integration[];
  /** BU5.4: conflicting spec PRs, for the driver to rebuild. */
  specPulls: {
    number: number;
    url: string;
    branch: string;
    head: string;
    base: string;
    paths: string[];
  }[];
  waits: (Pick<Row, "task" | "phase" | "notice"> & { source?: string })[];
  progress?: ReturnType<typeof progressPR>;
  publication: { task: string; authorized: boolean } | null;
  wake: string;
  performance: ReturnType<typeof performance>;
  diagnostics: Plan["diagnostics"];
  /** IS9.4: refs no pass reads since the epic moved onto its spec issues. */
  retired: string[];
  /** PJ4.6, PJ5.2: what Projects sync couldn't write. */
  warnings?: Warning[];
  /** MQ18, MQ21.1: each capped queue base a row waited on, for the gate. */
  queueCaps?: QueueLoad[];
}
const marker = (type: string, key: string) => `<!-- avoozl-${type}:${key} -->`;
function trackingIssues(state: Journal): Report["trackingIssues"] {
  const issues: Report["trackingIssues"] = [];
  for (const [spec, { number }] of Object.entries(state.specIssues))
    if (number) issues.push({ spec, number });
  for (const [task, { issue }] of Object.entries(state.tasks))
    if (issue) issues.push({ task, number: issue });
  return issues;
}
// BU2.2-BU2.5, §D2: the worker resolves what keeps both sides' intent and
// explains each path; a choice between outcomes goes to the owner.
// IS7.3, IS5.9: what the holder's session hears once its claim was let go.
const releasedBy = (reason: "reassigned" | "vanished") =>
  `Released ${reason === "vanished" ? "because its claim ref vanished" : "by reassignment of the spec issue"}. Stop working on this task; its branch and PR stay with the next holder.`;
function conflictBrief(s: RepairSource, branch: string, stack = false) {
  // SK4.4: a stacked branch rebases its own commits and pushes alone, leased.
  if (stack)
    return [
      `${branch} at ${s.head} doesn't rebase onto ${s.name} at ${s.base} cleanly (${s.url}).`,
      `Both sides changed: ${s.paths?.length ? s.paths.join(", ") : "no listed path"}.`,
      `Start from ${s.head}, rebase only your own commits onto ${s.base} and resolve each conflict that is clear-cut, keeping the intent of both sides: keep both changes, reapply one side's change to code the other side moved or renamed, or drop a change the other side already made in another way.`,
      `Run the destination's checks and push your branch alone with \`git push origin --atomic --force-with-lease=${branch}:${s.head} ${branch}\`.`,
      "Then post one PR comment that names each resolved path and says how you resolved it, including any base line you dropped and why.",
      "If any path needs a choice between outcomes the two sides want, push nothing and report blocked, naming those paths.",
    ].join(" ");
  return [
    `${s.name} at ${s.base} doesn't merge cleanly into ${branch} at ${s.head} (${s.url}).`,
    `Both sides changed: ${s.paths?.length ? s.paths.join(", ") : "no path GitHub listed"}.`,
    `Merge ${s.name} into the existing branch and resolve each conflict that is clear-cut, keeping the intent of both sides: keep both changes, reapply one side's change to code the other side moved or renamed, or drop a change the other side already made in another way.`,
    "Run the destination's checks and push without force.",
    "Then post one PR comment that names each resolved path and says how you resolved it, including any base line you dropped and why.",
    "If any path needs a choice between outcomes the two sides want, push nothing and report blocked, naming those paths.",
  ].join(" ");
}
// CS5.6, CS5.7: the source holds only the author, URL and head, so the worker
// reads the input on GitHub.
const steerLine = (s: RepairSource) =>
  `Steering from ${s.name} at ${s.head} (${s.url}): push a change for it, or reply on that comment's thread saying why you made none`;
// RL4.2: a lens verdict or a person's requested changes. CI checks,
// conflicts and steers alone are mechanical or the owner's own input.
const lensFailure = (name: string) => name.startsWith(lensCheck(""));
const reviewSource = (s: RepairSource) =>
  s.kind === "review" || (s.kind === "check" && lensFailure(s.name));
/** RL4.2: the review rounds an attempt sent, across every head and PR. */
const reviewRounds = (at: Attempt) =>
  Object.values(at.repairs ?? {}).filter(
    (r) => r.sent !== false && !!r.sources?.some(reviewSource),
  ).length;
/**
 * IS5.6, MT6.6: the time before which a lens status judged other text or
 * another list of a set's tasks: the later of a `revised` claim and the
 * set's `listed` time. Zero when neither is set.
 */
const lensSince = (rec: TaskState) =>
  Math.max(
    0,
    ...[rec.revisedAt, rec.listed].flatMap((t) => (t ? [Date.parse(t)] : [])),
  );
/** CS6.1: an attempt's last round that carries a steer. */
const lastSteer = (at?: Attempt) =>
  Object.values(at?.repairs ?? {})
    .filter((r) => r.sources?.some((s) => s.kind === "comment"))
    .sort((x, y) => x.at.localeCompare(y.at))
    .at(-1);
// BU1.1-BU1.4: GitHub merges the base into a clean branch, once per pair of
// heads, after pending required checks finish. Returns the row's next step.
function updateBase(
  c: Context,
  store: { updates?: Record<string, string> },
  pull: PullFact,
  { repository, base }: Pick<Destination, "repository" | "base">,
  canWrite: boolean,
  flush: () => void,
  done: () => void,
) {
  const key = `${pull.head}..${pull.baseHead}`,
    pending = pull.pending ?? [];
  if (pending.length)
    return `Waiting for ${pending.join(", ")} on ${pull.url} before merging ${base} into it.`;
  if (store.updates?.[key])
    return `Requested a merge of ${base} at ${pull.baseHead} into ${pull.url}; required checks rerun on the new head.`;
  if (!canWrite)
    return `Merge ${base} at ${pull.baseHead} into ${pull.url} on a writing pass.`;
  // Pairs for older heads can't recur, so only this head's stay.
  store.updates = Object.fromEntries(
    Object.entries(store.updates ?? {}).filter(([k]) =>
      k.startsWith(`${pull.head}..`),
    ),
  );
  store.updates[key] = c.now;
  flush();
  try {
    c.hub.updateBranch(repository, pull.number, pull.head);
    done();
  } catch (e) {
    if (!(e instanceof GitHubHttpError)) throw e;
    return `GitHub refused to update ${pull.url} at ${pull.head}: ${e.message}`;
  }
  return `Requested a merge of ${base} at ${pull.baseHead} into ${pull.url}; required checks rerun on the new head.`;
}
// GP7.1-GP7.2: GitHub merges a PR on its own only where the base's rules
// require the App's `avoozl/gate`, which is green only when every landing
// condition holds on the head. Each destination's answer is read once a pass.
/**
 * A destination with the fields a claim may change under: GP4.2's check
 * sources, RL4.1's `reviewRounds` and MT2.1's `tasksPerPull`, read from
 * the policy on each pass.
 */
function verifiedBy({
  checkSources: _sources,
  reviewRounds: _rounds,
  tasksPerPull: _cap,
  ...rest
}: Destination) {
  return JSON.stringify(rest);
}
// GP2.6: the destination a spec or progress PR lands under. Lenses review
// task PRs only, so it needs only the destination's checks.
function specsDestination(policy: Policy, repo: string) {
  const d = Object.values(policy.repositories).find(
    (d) =>
      d.repository.toLowerCase() === repo.toLowerCase() &&
      d.base === policy.specsBranch,
  );
  return d && { ...d, lenses: undefined };
}
export function runPass(c: Context, write: boolean): Report {
  const report: Report = {
    epic: c.plan.name,
    trackingIssues: [],
    rows: [],
    actions: [],
    assignments: [],
    reviews: [],
    commands: [],
    done: false,
    integrations: [],
    specPulls: [],
    waits: [],
    publication: null,
    wake: c.policy.unattended
      ? "next external runner pass"
      : "reopen a harness and run advance",
    performance: [],
    diagnostics: c.plan.diagnostics,
    retired: [],
  };
  // DR1.1: a selection names leaves of this epic, checked before any write.
  const leaves = new Set(
      c.plan.tasks.filter((t) => !t.linked).map((t) => t.id),
    ),
    unknown = (c.only ?? []).filter((id) => !leaves.has(id));
  if (unknown.length)
    throw Error(
      `--only names no leaf task of ${c.plan.name}: ${unknown.join(", ")}.`,
    );
  try {
    return c.hub.oneRulesRead(() => advance(c, write, report));
  } catch (e) {
    if (!(e instanceof StoredField)) throw e;
    // IS3.3: a refused write stops the pass and names the field.
    const p = phase(
      undefined,
      "configuration",
      c.policy.runner || "repository writer",
      e.message,
      c.now,
      c.policy.sweepMinutes,
    );
    report.waits.push({
      task: e.field,
      phase: p,
      notice: alarm(p, c.now, c.policy),
    });
    return { ...report, done: false };
  }
}
function advance(c: Context, write: boolean, report: Report): Report {
  if (write) authorize(c);
  const { hub, policy, plan, repo, now } = c;
  const driver = policy.runner || "repository writer";
  // MQ1.1: each base's merge queue rule, read once a pass.
  const queues = new Map<string, QueueRule | undefined>(),
    queueOf = (d: Pick<Destination, "repository" | "base">) => {
      const key = `${d.repository}:${d.base}`.toLowerCase();
      if (!queues.has(key))
        queues.set(key, hub.queueRule(d.repository, d.base));
      return queues.get(key);
    },
    // MQ3.6, §D7: each queue base's entries, read once a pass.
    entries = new Map<string, Map<number, QueueEntry>>(),
    entriesOf = (d: Pick<Destination, "repository" | "base">) => {
      const key = `${d.repository}:${d.base}`.toLowerCase();
      if (!entries.has(key))
        entries.set(key, hub.queueEntries(d.repository, d.base));
      return entries.get(key)!;
    },
    entryOf = (d: Pick<Destination, "repository" | "base">, n: number) =>
      entriesOf(d).get(n) ?? null,
    // MQ1.3: the setting a queue rule Avoozl can't land through differs on.
    refusedBy = (d: Destination) => {
      const q = queueOf(d);
      return q && queueMismatch(q, d);
    };
  // MQ2.3: the gate's planned branch updates name no PR into a queue base.
  const heard = c.onUpdateCandidate;
  if (heard)
    c = {
      ...c,
      onUpdateCandidate: (u) => {
        if (!queueOf(u)) heard(u);
      },
    };
  // DR1.4: a selection authorizes no final integration or progress merge.
  const finals = (!c.session || c.land === "*") && !c.only;
  let snap: Snapshot = c.ledger.read(),
    state: Journal = structuredClone(snap.state);
  const read = snap;
  let saveError: unknown,
    stored = JSON.stringify(snap.state);
  // IS1.2: each task's state lives on its own spec's issue.
  const specs = Object.fromEntries(plan.tasks.map((t) => [t.id, t.spec]));
  const flush = () => {
    try {
      const next = JSON.stringify(state);
      if (next === stored) return;
      snap = c.ledger.save(snap, state, c.tip, specs);
      stored = next;
    } catch (e) {
      saveError = e;
      throw e;
    }
  };
  state.tasks = Object.assign(Object.create(null), state.tasks);
  state.specIssues = Object.assign(Object.create(null), state.specIssues);
  const canWrite = write && !state.paused;
  // IS5.10: the tracker's claim refs, read once when a task needs them.
  const refs = new ClaimRefs(hub, repo);
  // IS5.3: a release records the claim and its reason on the task's state.
  // The claim ref goes once the state is saved, at the end of the pass.
  const letGo = (rec: TaskState, claim: ClaimRecord, reason?: Reason) => {
    rec.released = releaseRecord(claim, reason, now);
  };
  // An epic that was never saved has nothing to migrate (IS9).
  const fresh = !state.activatedAt;
  state.activatedAt ??= now;
  if (plan.diagnostics.length)
    return { ...report, trackingIssues: trackingIssues(state) };
  const publicationTask =
    state.publicationTask ??
    plan.tasks.find((t) => t.id === policy.publicationTask)?.id;
  if (publicationTask) {
    if (
      !plan.tasks.some((t) => t.id === publicationTask && t.manual) ||
      plan.tasks.some((t) => t.requires.includes(publicationTask))
    )
      throw Error("The publication task must be a final manual leaf.");
    state.publicationTask = publicationTask;
    report.publication = { task: publicationTask, authorized: false };
  }
  const visibility = new Map<string, boolean>();
  function isPrivate(name: string) {
    if (!visibility.has(name))
      visibility.set(
        name,
        hub.api<{ private: boolean }>(`repos/${name}`).private,
      );
    return visibility.get(name);
  }
  const specIssues = new Map<string, Issue>(),
    authority = (spec: string) => [...(plan.parents[spec] ?? []), spec];
  const active = (i: Issue) => !hub.stopped(i);
  for (const name of plan.specs) {
    const approval = c.approvals[name];
    if (!approval || authority(name).some((n) => !c.approvals[n])) continue;
    const slot = (state.specIssues[name] ??= {}),
      key = marker("spec", name),
      issue = hub.trackingIssue(repo, key, slot.number);
    if (issue) {
      if (slot.number && issue.number !== slot.number)
        throw Error(`Tracking issue for ${name} changed.`);
      slot.number = issue.number;
      specIssues.set(name, issue);
    } else if (
      canWrite &&
      // GP9.2: the workflow opens it after the spec's push.
      !policy.workflowSpecIssues &&
      !slot.intent &&
      !slot.number &&
      plan.tasks.some(
        (t) => authority(t.spec).includes(name) && !state.tasks[t.id]?.finished,
      ) &&
      authority(name)
        .slice(0, -1)
        .every((n) => {
          const parent = specIssues.get(n);
          return parent && active(parent);
        })
    ) {
      // A tracker labeled just now may hold this spec's issue unlabeled.
      const found = ensureSpecLabel(hub, repo)
        ? hub.trackingIssue(repo, key)
        : undefined;
      if (found) {
        slot.number = found.number;
        specIssues.set(name, found);
        state.specIssues[name] = slot;
        continue;
      }
      slot.intent = now;
      state.specIssues[name] = slot;
      flush();
      const i = hub.openIssue(
        repo,
        `Run spec ${name}`,
        specIssueBody(plan, name, repo, approval),
        [],
        [hub.labels.spec],
      );
      slot.number = i.number;
      specIssues.set(name, i);
      report.actions.push(`Opened spec issue #${i.number}`);
      flush();
    }
    state.specIssues[name] = slot;
  }
  // IS9: the first writing pass moves an older epic's claims and task
  // issues onto its spec issues. Later passes read none of them.
  if (canWrite && !state.migrated && fresh) state.migrated = now;
  else if (canWrite && !state.migrated) {
    report.actions.push(
      ...migrate(
        hub,
        repo,
        refs,
        state,
        plan.tasks
          .filter((t) => !t.linked)
          .map((t) => ({
            task: t,
            dest: target(policy, t.id, t.repo),
            specIssue: specIssues.get(t.spec)?.number,
          })),
        now,
      ),
    );
    flush();
  }
  report.retired = state.retired ?? [];
  // MT3.4, MT3.5: the lead whose set task `id` is a member of: its state
  // names the lead and the lead's claim generation, and the lead's state
  // lists it. A pass reads the claim refs themselves under IS5.4.
  const leadOf = (id: string) => {
    const a = state.tasks[id]?.attempt?.assignment,
      lead = a?.lead ? state.tasks[a.lead] : undefined;
    return lead?.attempt &&
      lead.members?.includes(id) &&
      generationOf(lead.attempt.assignment) === a!.leadGeneration
      ? a!.lead
      : undefined;
  };
  // CS3, GP9.4: the App's receipts above a thread's mark are handled once,
  // and the new mark rides in the state comment edit the pass already
  // makes. The workflow checked each command's author and task.
  function commands(
    thread: { repo: string; url: string },
    comments: ThreadComment[],
    mark?: number,
  ) {
    const found = receipts(
      thread,
      comments,
      hub.gateAppId(thread.repo),
      mark,
    ).flatMap((r) =>
      // A task that landed after its receipt takes no steer or stop.
      r.command.word !== "resume" && state.tasks[r.command.task]?.finished
        ? []
        : [r.command],
    );
    report.commands.push(...found);
    // MT8.5: a command naming a member acts on its whole set, through the
    // lead. MT6.5: a steer keeps the member it named, for the cap's drop.
    const acts = found.map((x) => ({ ...x, task: leadOf(x.task) ?? x.task }));
    // CS5.1: a steer waits on its task's state until a round carries it.
    acts.forEach((x, i) => {
      if (x.word === "steer")
        ((state.tasks[x.task] ??= {}).steers ??= []).push({
          name: x.author,
          url: x.url,
          ...(x.task !== found[i].task ? { task: found[i].task } : {}),
        });
    });
    for (const cmd of acts) stopOrResume(cmd);
    return Math.max(mark ?? 0, ...comments.map((c) => c.id)) || undefined;
  }
  // CS7.1, CS4.4: a stop holds only its task and a resume undoes it. Threads
  // are read one by one, so a command older than the task's last stop or
  // resume changes nothing.
  function stopOrResume({ word, task, id, url }: Command) {
    const rec = (state.tasks[task] ??= {});
    if (word === "stop" && !rec.stopped && id > (rec.resumed ?? 0))
      rec.stopped = { comment: id, url, at: now };
    else if (word === "resume" && rec.stopped && id > rec.stopped.comment) {
      // CS7.5: a task whose attempt ran restarts on the same branch and claim.
      if (rec.attempt?.ack) rec.attempt.restart = now;
      delete rec.stopped;
      rec.resumed = id;
    }
  }
  // CS8.3: one paged read of an open task PR's conversation per pass.
  const readPulls = new Set<string>();
  function pullCommands(
    rec: TaskState,
    repository: string,
    p: { number: number; url: string },
  ) {
    const key = `${repository}#${p.number}`;
    if (!canWrite || readPulls.has(key)) return;
    readPulls.add(key);
    const mark = commands(
      { repo: repository, url: p.url },
      hub.list<ThreadComment>(
        `repos/${repository}/issues/${p.number}/comments`,
      ),
      rec.handled?.[p.number],
    );
    if (mark) (rec.handled ??= {})[p.number] = mark;
  }
  // CS1.1, CS8.2: the epic's spec issue comments come from the ledger's read.
  // shortcut: a linked child spec's issue costs one read here; share the
  // claim read if child specs grow common.
  const threads = snap.threads ?? {};
  if (canWrite)
    for (const [name, issue] of specIssues) {
      const mark = commands(
        { repo, url: `https://github.com/${repo}/issues/${issue.number}` },
        threads[issue.number] ??
          hub.list<ThreadComment>(
            `repos/${repo}/issues/${issue.number}/comments`,
          ),
        state.specIssues[name].handled,
      );
      if (mark) state.specIssues[name].handled = mark;
    }
  const done = new Map<string, Evidence>();
  const implementation = plan.tasks.filter((t) => t.id !== publicationTask);
  function verifyIntegration() {
    if (!implementation.every((t) => done.has(t.id))) return false;
    const issue = specIssues.get(plan.name);
    report.integrations = integrate(
      hub,
      policy,
      state,
      done,
      Boolean(canWrite && issue && active(issue)),
      flush,
      finals,
      now,
      true,
      finalLine,
    );
    return report.integrations.every((i) => i.state === "merged");
  }
  // A traversal of dependencies also handles a parent whose linked child occurs earlier in the parsed array.
  const byId = new Map(plan.tasks.map((t) => [t.id, t])),
    ordered: Leaf[] = [],
    visited = new Set<string>();
  function visit(t: Leaf) {
    if (visited.has(t.id)) return;
    visited.add(t.id);
    for (const id of t.requires) {
      const parent = byId.get(id);
      if (parent) visit(parent);
    }
    ordered.push(t);
  }
  const edges = plan.tasks.flatMap((t) =>
    t.requires.map((from) => ({ from, to: t.id })),
  );
  for (const { task } of rankReady(plan.tasks, {
    edges,
    open: (id) => !state.tasks[id]?.finished,
  }))
    visit(task);
  // PH2.1, PH2.2, §D6: lens briefs and prompt hooks read the tracker at the
  // plan's commit, each path at most once and only when an entry needs it.
  const texts = new Map<string, string | null>();
  function trackerText(path: string) {
    if (!texts.has(path)) texts.set(path, hub.file(repo, path, c.tip));
    return texts.get(path)!;
  }
  function brief(lens: string) {
    const path = policy.lenses[lens],
      text = trackerText(path);
    if (text === null) throw Error(`Add the brief ${path} for lens ${lens}.`);
    return text;
  }
  // PH3.1, PH3.3: the hooks a request's events select, in event order.
  const events: Record<RepairSource["kind"], PromptEvent> = {
    check: "repair.checks",
    review: "repair.review",
    conflict: "repair.conflict",
    comment: "repair.steer",
    // MT8.1: a `members` round selects the steer hook.
    members: "repair.steer",
  };
  function prompt(t: Leaf, start: boolean, sources: RepairSource[] = []) {
    const chosen = new Set<PromptEvent>(sources.map((s) => events[s.kind]));
    if (start) chosen.add("start");
    const parts = promptPaths(policy, t.id, t.repo)
      .filter((h) => chosen.has(h.event))
      .map(({ event, path }) => {
        const text = trackerText(path);
        // PH2.3: as a missing lens brief does, a bad hook fails the pass.
        if (text === null)
          throw Error(`Add the file ${path} for prompt hook ${event}.`);
        if (Buffer.byteLength(text) > 16384)
          throw Error(
            `Shorten ${path} for prompt hook ${event} to 16 KiB or less.`,
          );
        return text.trimEnd();
      })
      // A file of only whitespace adds no blank paragraph.
      .filter(Boolean);
    return parts.length ? parts.join("\n\n") : undefined;
  }
  let claims = 0;
  // MT3.2: the leads whose members this pass claimed. Their `claiming` mark
  // waits for a later pass, whose claim ref list holds a lost answer's ref.
  const claimedSets = new Set<string>();
  // PJ3: the PR each task's row read, so its board item shows a draft.
  // SK2, SK8.2: a dependent decides whether it stacks from these reads, with
  // no read of its prerequisites' PRs.
  const rowReads = new Map<
    string,
    { pull: PullFact | null; dest?: Destination }
  >();
  // SK1.1, SK1.2: whether each destination stacks, decided once a run, so
  // the stacks list is read at most once per destination.
  const stacking = new Map<string, boolean>(),
    // §D3: the top PRs a task stacks on in this pass.
    tops = new Set<string>(),
    // SK6.3: the tasks held in this pass, so the tasks above them hold too.
    sinking = new Set<string>(),
    stackTool = c.stackTool ?? ghStack,
    // SK4.1: the open stacked PRs this pass read and controls.
    stackMembers: StackMember[] = [],
    // SK6.5: the one-PR stacks of PRs moved onto a new base after a hold.
    moves: StackPlan[] = [];
  // SK5.1: each PR in a stack whose row is `landing` on this pass, by task,
  // with the heads from the bottom up to it. The stack merges after the loop.
  const stackReady = new Map<string, StackLanding>(),
    // SK5.3: the heads of each failed request, by its bottom's task.
    stackFailed: string[][] = [];
  // MT9.1: the rows of members whose lead's row comes after the loop.
  const followers: (() => void)[] = [];
  function stacks(d: Destination) {
    if (d.method !== "squash" || d.landing === "human") return false;
    const key = `${d.repository}:${d.base}`.toLowerCase();
    if (!stacking.has(key))
      stacking.set(
        key,
        hub.fastForwardOnly(d.repository, d.base) &&
          stackTool() &&
          hub.stacksOn(d.repository),
      );
    return stacking.get(key)!;
  }
  // IS6.1 / D4: one read of open PRs per destination base for each pass.
  const openPulls = new Map<string, ReturnType<GitHub["taskPulls"]>>();
  function pullsInto(d: Destination) {
    const key = `${d.repository}:${d.base}`.toLowerCase();
    if (!openPulls.has(key)) openPulls.set(key, hub.taskPulls(d));
    return openPulls.get(key)!;
  }
  function taskPulls(d: Destination, t: Leaf) {
    return pullsInto(d).filter((p) =>
      taskBranch(branchTemplate(d), t.spec, t.key ?? t.id, p.branch),
    );
  }
  const same = (a?: string, b?: string) =>
    !!a && !!b && a.toLowerCase() === b.toLowerCase();
  const deliveryOrder = publicationTask
    ? [
        ...ordered.filter((t) => t.id !== publicationTask),
        byId.get(publicationTask)!,
      ]
    : ordered;
  let integrated = false;
  // BU8: each base's line holds the first PR in landing order that is about
  // to land or whose update is under way. Behind PRs wait in `queued` until
  // the pass knows every holder.
  const rules = new Map<string, boolean>(),
    strictRules = new Map<string, boolean>(),
    lines = new Map<string, string>(),
    hold = (key: string, url: string) => lines.set(key, lines.get(key) ?? url),
    queued: {
      key: string;
      index: number;
      url: string;
      update: () => string;
      emit: (kind: string, next: string) => void;
    }[] = [];
  // MQ11.1, §D7: each queue base's failing required checks on its head,
  // read once a pass while a PR into it could jump.
  const reds = new Map<string, string[]>(),
    redOn = (d: Destination, head: string) => {
      const key = `${d.repository}:${d.base}:${head}`.toLowerCase();
      if (!reds.has(key))
        reds.set(
          key,
          hub
            .checks(
              d,
              head,
              `https://github.com/${d.repository}/commit/${head}`,
              null,
            )
            .failed.filter((n) => d.checks.includes(n)),
        );
      return reds.get(key)!;
    };
  // MQ14.1: each repository's viewerPermission, read at most once a pass.
  const permissions = new Map<string, string | null>();
  // MQ14.1-MQ14.3: whether this pass's login may jump a PR in `repo`; a
  // queued PR needs ADMIN or an accepted jump, since a refusal costs it its
  // place.
  function mayJump(repo: string, queued: boolean) {
    const key = repo.toLowerCase();
    if (!permissions.has(key)) permissions.set(key, hub.viewerPermission(repo));
    const role = permissions.get(key),
      seen = state.jumps?.[key],
      mine = seen && same(seen.login, c.login) ? seen : undefined;
    if (role === null) return false;
    if (role === "ADMIN") return true;
    if (mine?.refused) return false;
    return !queued || !!mine?.accepted;
  }
  // MQ11.1: the unlanded tasks that wait on each task.
  const waiting = (id: string | string[]) =>
    waitingOn(plan.tasks, id, (x) => !done.has(x) && !state.tasks[x]?.finished);
  // MQ12.2: the PRs that could jump on this pass, by queue base, settled
  // after every row is read. MQ15.1: the landing-ready PRs into each base.
  const jumps = new Map<
      string,
      {
        jump: Jump;
        slot: Row;
        inFlight: () => boolean;
        go: () => boolean;
        skip: () => void;
      }[]
    >(),
    ready = new Map<string, Set<number>>();
  // A row settled after every row is read holds its task's place in
  // report.rows, and `fill` puts the row it later makes there.
  const slot = () => {
      const s = { task: "" } as Row;
      report.rows.push(s);
      return s;
    },
    fill = (s: Row) => {
      const made = report.rows.pop()!;
      report.rows[report.rows.indexOf(s)] = made;
      return made;
    };
  // MQ18.4, MQ19.3, MQ19.4: each queue base's cap, decided once a pass.
  const lineKey = (d: Pick<Destination, "repository" | "base">) =>
      `${d.repository}:${d.base}`.toLowerCase(),
    caps = new Map<string, Cap | undefined>(),
    // MQ19.4, MQ19.5: the lowest cap the run's epic states measured for
    // base `key`, under the rule this pass already read for it. Bases this
    // pass doesn't use cost nothing.
    othersMeasured = (key: string, rule: QueueRule) =>
      lowestMeasured(
        [...(c.samples?.values() ?? [])].map((s) =>
          s?.[key] ? { [key]: s[key] } : undefined,
        ),
        policy,
        { queueRule: () => rule },
        now,
      ).get(key),
    capFor = (d: Destination) => {
      const key = lineKey(d);
      if (!caps.has(key)) {
        const rule = queueOf(d);
        caps.set(
          key,
          rule &&
            capOf(
              d.queueCap ?? "auto",
              rule,
              state.capSamples?.[key] ?? [],
              now,
              othersMeasured(key, rule),
            ),
        );
      }
      return caps.get(key);
    };
  // MQ18.2, MQ18.3: a queue base's entries: every PR in its queue, each
  // request from a pass still pending, and each PR GitHub is about to add
  // because the gate passed its head with auto-merge on.
  const countOf = (d: Destination) => {
    const n = new Set<number>(),
      key = lineKey(d),
      gated = !!hub.gateRule(d.repository, d.base),
      green = (head: string) =>
        gated && hub.gateStatus(d.repository, head) === "success",
      open = hub.openQueue(d);
    if (open) {
      for (const p of open)
        if (p.queued || (p.autoMerge && green(p.head))) n.add(p.number);
    } else {
      for (const k of entriesOf(d).keys()) n.add(k);
      // shortcut: outside a snapshot the PR list holds no entries, so only
      // this epic's PRs about to enter count; read every open PR's
      // auto-merge if another epic's or a person's ever overfills a queue.
      for (const { pull: p, dest: to } of rowReads.values())
        if (
          p?.open &&
          to &&
          lineKey(to) === key &&
          !n.has(p.number) &&
          p.autoMerge &&
          green(p.head)
        )
          n.add(p.number);
    }
    for (const r of Object.values(state.tasks)) {
      const a = r.attempt,
        to = a?.assignment.destination;
      if (r.finished || !a || !to || lineKey(to) !== key) continue;
      if (a.enqueue?.state === "pending" && a.enqueue.number)
        n.add(a.enqueue.number);
      const stack = a.stackMerge;
      if (stack?.state === "pending")
        for (const { pull: p } of rowReads.values())
          if (p && stack.heads.includes(p.head)) n.add(p.number);
    }
    // SI7.3: a final PR's pending queue request, by integration or round
    // key.
    for (const [k, r] of Object.entries(state.finalQueue ?? {})) {
      const to = policy.integrations[k.split("/")[0]];
      if (r.state === "pending" && r.number && to && lineKey(to) === key)
        n.add(r.number);
    }
    // MQ25.5: a train's pending queue request is one entry.
    for (const [k, tr] of Object.entries(state.trains ?? {})) {
      const r = state.finalQueue?.[trainAlias(k)];
      if (r?.state === "pending" && r.number && lineKey(tr) === key)
        n.add(r.number);
    }
    return n;
  };
  // SI7.3: each capped base's entries a pass let in and the units its
  // line held, which a final PR ranks among.
  const heldUnits = new Map<string, { taken: number; held: Unit[] }>();
  // SI7.3, MQ21.1: a final PR takes one place in its base's line, ranked
  // after `base-red` PRs with no waiting tasks. shortcut: integrations
  // settle after the task rows, so a final PR never takes a slot a task PR
  // ranked below it took in the same pass; rank it among them if that
  // ever keeps a final PR waiting.
  const finalLine: FinalLine = (d, number, url, since, by) => {
    const cap = queueOf(d) && capFor(d);
    if (!cap) return;
    const key = lineKey(d),
      counted = countOf(d);
    if (counted.has(number)) return;
    // MQ21.1: the gate reads the line of a base only a final PR waits on.
    if (!heldUnits.has(key))
      (report.queueCaps ??= []).push({
        base: key,
        cap: cap.cap,
        source: cap.source,
        counted: [...counted],
        over: false,
        ...(cap.unmeasured ? { unmeasured: cap.unmeasured } : {}),
      });
    const load = heldUnits.get(key) ?? { taken: counted.size, held: [] },
      { unit, place } = finalFate(
        load.held,
        load.taken,
        cap.cap,
        number,
        since,
        by,
      );
    heldUnits.set(key, load);
    if (!place) {
      load.taken++;
      return;
    }
    load.held.push(unit);
    return {
      text: heldText(url, d.base, load.taken, cap, place),
      line: {
        base: key,
        number,
        stack: number,
        size: 1,
        rank: unit.rank,
        over: false,
      },
    };
  };
  // MQ20, MQ21: the PRs whose rows would land on a capped queue base, by
  // base, settled after every row is read.
  interface Waiter {
    dest: Destination;
    task: string;
    number: number;
    url: string;
    slot: Row;
    /** MQ21.2: its place in line, read only when the line matters. */
    rank: () => Rank;
    /** MQ21.4: the GitHub stack it is in. */
    stack?: number;
    /** MQ21.3: it entered over the cap on this head. */
    over: boolean;
    /** The row it would have had, entering as MQ3 or a jump says. */
    go: () => void;
    /** MQ20.1, MQ20.2: its `queue-full` row and MQ3.1's auto-merge call. */
    hold: (text: string) => void;
    /** MQ21.3: records it as the queue's entry over the cap. */
    overCap: () => void;
    /** GP7.4: the gate check its row gets once made. */
    after?: (shown: Row) => void;
  }
  const waiters = new Map<string, Waiter[]>();
  // MQ24, MQ25: each open train of the epic by its members' leads, and its
  // PR, read at most once a pass.
  const riders = new Map<string, [string, TrainRecord]>();
  for (const [k, tr] of openTrains(state.trains))
    for (const m of tr.members) riders.set(m.task, [k, tr]);
  const trainReads = new Map<string, PullFact | null>(),
    // MQ24.7: the train PR gets the destination's checks, with no lens or
    // review of its own.
    checksOnly = (d: Destination): Destination => ({
      ...d,
      lenses: [],
      reviews: 0,
      reviewers: [],
      reviewRoles: {},
    }),
    trainPull = (k: string, tr: TrainRecord, d: Destination) => {
      if (!trainReads.has(k))
        trainReads.set(
          k,
          tr.number === undefined || !tr.head
            ? null
            : hub.observe(
                checksOnly(d),
                tr.branch,
                tr.members[0].head,
                {
                  number: tr.number,
                  repo: tr.repository,
                  branch: tr.branch,
                  head: tr.head,
                },
                tr.repository,
                false,
              ),
        );
      return trainReads.get(k)!;
    };
  // MQ25.2: the leads whose rows are `train` on the head their train holds,
  // and why a train must break.
  const riding = new Map<
      string,
      { slot: Row; red: boolean; show: (next: string) => void }
    >(),
    trainBreaks = new Map<string, string>();
  // MQ25.3: the members of each merged train, read in delivery order.
  interface Landed {
    task: string;
    dest: Destination;
    start: string;
    pull: PullFact;
    slot: Row;
    land: (proof: PullFact) => void;
    /** After the receipts are saved: the task's own issue closes. */
    after: () => void;
    show: (kind: string, next: string) => void;
  }
  const trainLandings = new Map<string, Landed[]>();
  // MQ24.3: the PRs that could join a train, settled after every row.
  interface Lane extends LaneCandidate {
    task: string;
    tasks: string[];
    dest: Destination;
    pull: PullFact;
    at: Attempt;
    slot: Row;
    show: (kind: string, owner: string, next: string) => void;
  }
  const lanes: Lane[] = [];
  // MQ25.7: the train PR each member task's checklist line names.
  const trainUrls = new Map<string, string>();
  // MQ24, MQ25: after every row, each open train breaks, lands or waits
  // for the queue, and sibling lanes fold into a new train.
  function settleTrains() {
    const trainTasks = (tr: TrainRecord) =>
        tr.members.flatMap((m) => [
          m.task,
          ...plan.tasks
            .filter((o) => o.id !== m.task && leadOf(o.id) === m.task)
            .map((o) => o.id),
        ]),
      named = (tr: TrainRecord) => tr.url ?? tr.branch;
    // MQ25.2: the break is saved before its calls, which run once.
    const breakTrain = (tr: TrainRecord, why: string, tp?: PullFact | null) => {
      if (!canWrite) return;
      tr.broken = { at: now, why: why.slice(0, 200) };
      flush();
      try {
        if (tp?.queue && tr.id) hub.dequeue(tr.id);
        if (tr.number !== undefined)
          hub.closePull(tr.repository, tr.number, brokenText(why), !!tp?.open);
        if (tr.head) hub.deleteBranch(tr.repository, tr.branch);
      } catch (e) {
        if (!(e instanceof GitHubHttpError)) throw e;
        report.actions.push(`GitHub refused a call: ${e.message}`);
      }
      report.actions.push(`Broke the train ${named(tr)}: ${why}`);
    };
    for (const [k, tr] of openTrains(state.trains)) {
      const d = target(
          policy,
          tr.members[0].task,
          byId.get(tr.members[0].task)?.repo,
        ),
        tp = trainPull(k, tr, d),
        landed = trainLandings.get(k) ?? [];
      for (const m of trainTasks(tr)) if (tr.url) trainUrls.set(m, tr.url);
      // MQ25.3: one verified landing from the head the pass pushed, with
      // each member's own claim start.
      if (tp?.merged && landed.length) {
        const [first, ...rest] = landed,
          verdict = verifyLanding(
            hub,
            checksOnly(first.dest),
            first.start,
            tp,
            policy.runner,
            tr.head,
          ),
          off = rest.find(
            (l) =>
              l.start === tp.head ||
              !hub.compare(d.repository, l.start, tp.head),
          ),
          proof = verdict.proof;
        if (!proof || off) {
          for (const l of landed) {
            l.show(
              verdict.wait && !off ? "checks" : "conflict",
              off
                ? `Train head ${tp.head} doesn't descend from ${l.task}'s claim start ${off.start}.`
                : verdict.reason!,
            );
            fill(l.slot);
          }
          continue;
        }
        for (const l of landed) l.land(proof);
        tr.landed = now;
        if (canWrite) {
          flush();
          for (const l of landed) l.after();
          // MQ25.4: members GitHub didn't mark merged close, and branches
          // GitHub didn't delete go.
          for (const m of tr.members) {
            const own = landed.find((l) => l.task === m.task)?.pull;
            if (own && !own.merged && own.open)
              hub.closePull(
                tr.repository,
                m.number,
                landedText(tp.url, tp.commit!),
              );
          }
          for (const b of [...tr.members.map((m) => m.branch), tr.branch])
            if (hub.ref(tr.repository, b)) hub.deleteBranch(tr.repository, b);
          report.actions.push(`Verified the train ${tp.url}`);
        }
        for (const l of landed) {
          l.show("done", `Verified the merge of the train ${tp.url}.`);
          fill(l.slot);
        }
        continue;
      }
      // MQ25.2: what breaks the train, first found first.
      const off = tr.members.find((m) => !riding.has(m.task)),
        offRow = off && report.rows.find((r) => r.task === off.task),
        sent = state.finalQueue?.[trainAlias(k)];
      let why = trainBreaks.get(k);
      if (!why && off)
        why = rowReads.get(off.task)?.pull?.queue
          ? `${off.url} is in the ${tr.base} merge queue`
          : `${off.task}'s row is ${offRow?.phase.kind ?? "gone"}`;
      if (!why && (!tp || tr.number === undefined))
        why = "the pass stopped before it opened the train PR";
      if (!why && tp && !tp.open) why = `${tp.url} was closed`;
      if (!why && tp?.failed.length)
        why = `required checks failed on ${tp.head}: ${tp.failed.join(", ")}`;
      if (!why && sent?.state === "failed")
        why = `GitHub didn't add it to the ${tr.base} merge queue${sent.detail ? `: ${sent.detail}` : ""}`;
      if (canWrite && tp?.queue && !tr.queued) {
        tr.queued = now;
        flush();
      }
      // MQ6.4: a train seen in the queue that left it unmerged was removed.
      if (!why && tp && !tp.queue && tr.queued) {
        const gone = hub.queueRemoval(tr.repository, tp.number);
        why = `GitHub removed it from the ${tr.base} merge queue${gone?.reason ? `: ${gone.reason}` : ""}`;
      }
      const entry: Integration = {
        repository: tr.repository,
        from: tr.branch,
        to: tr.base,
        head: tr.head ?? "",
        state: "ready",
        wait: "landing",
        owner: driver,
        next: "",
        ...(tr.url ? { url: tr.url } : {}),
      };
      if (why) {
        breakTrain(tr, why, tp);
        Object.assign(entry, { state: "waiting", wait: "train", next: why });
      } else if (tp!.missing.length)
        Object.assign(entry, {
          state: "waiting",
          wait: "checks",
          next: `Waiting for ${tp!.missing.join(", ")} on the train head ${tp!.head}.`,
        });
      else {
        // MQ24.6, MQ25.5: the train enters as MQ3 says, one place in line
        // ranked by its members.
        const tasks = trainTasks(tr),
          by = {
            red: tr.members.some((m) => riding.get(m.task)?.red),
            ciSpeed: tasks.some((id) => isCiSpeed(byId.get(id)?.title ?? "")),
            waiting: waiting(tasks),
          },
          rule = queueOf(d);
        if (rule)
          queueFinal(hub, d, rule, tp!, entry, state, trainAlias(k), now, {
            send: canWrite,
            save: flush,
            line: (x, n, u, s) => finalLine(x, n, u, s, by),
          });
      }
      if (tr.url) (report.trains ??= []).push(entry);
      for (const m of tr.members) {
        const r = riding.get(m.task);
        if (!r) continue;
        r.show(
          why
            ? `The train ${named(tr)} broke: ${why}. ${m.url} lands on its own from the next pass.`
            : `${m.url} lands in the train ${named(tr)}. ${entry.next || "Verify the train's merged commit on the destination."}`,
        );
        fill(r.slot);
      }
    }
    // MQ24.3-MQ24.5: sibling lanes fold into a new train once per set of heads.
    const tried = new Set(
        Object.values(state.trains ?? {}).map((t) => t.heads),
      ),
      alone: Lane[] = [];
    const picked = pickTrains(lanes).filter((g) => {
      if (!tried.has(headsKey(g.map((l) => l.pull.head)))) return true;
      alone.push(...g);
      return false;
    });
    alone.push(...lanes.filter((l) => !picked.some((g) => g.includes(l))));
    for (const g of picked) {
      const first = g[0],
        d = first.dest,
        n = nextTrain(state.trains, first.spec, first.group),
        k = `${first.spec}/${first.group}/${n}`,
        tr: TrainRecord = {
          spec: first.spec,
          group: first.group,
          n,
          repository: d.repository,
          base: d.base,
          branch: trainBranch(first.spec, first.group, n),
          members: g.map((l) => ({
            task: l.task,
            number: l.pull.number,
            url: l.pull.url,
            head: l.pull.head,
            branch: l.pull.branch,
            ...(l.pull.id ? { id: l.pull.id } : {}),
          })),
          heads: headsKey(g.map((l) => l.pull.head)),
          at: now,
        };
      (state.trains ??= {})[k] = tr;
      flush();
      // MQ24.5: no member may enter the queue beside its train.
      for (const l of g)
        if (l.pull.autoMerge && l.pull.id) hub.disarmMerge(l.pull.id);
      let why: string | undefined;
      try {
        const head = hub.trainMerge(
          d.repository,
          g.map((l) => ({
            branch: l.pull.branch,
            sha: l.pull.head,
            number: l.pull.number,
          })),
          tr.branch,
          c.login,
        );
        if (head) {
          tr.head = head;
          flush();
          const text = trainText(
              first.spec,
              first.group,
              g.map((l) => ({ url: l.pull.url, tasks: l.tasks })),
            ),
            made = hub.openPull(
              d.repository,
              tr.branch,
              d.base,
              text.title,
              text.body,
            );
          Object.assign(tr, {
            number: made.number,
            url: made.html_url,
            id: made.node_id,
          });
          flush();
          report.actions.push(
            `Opened the train ${tr.url} for ${g.map((l) => l.pull.url).join(", ")}`,
          );
        } else why = "the lane heads conflict";
      } catch (e) {
        if (!(e instanceof GitHubHttpError)) throw e;
        why = `GitHub refused it: ${e.message}`;
      }
      if (why) {
        // MQ24.4: no train from these heads; each member lands alone.
        breakTrain(tr, why);
        alone.push(...g);
        continue;
      }
      (report.trains ??= []).push({
        repository: tr.repository,
        from: tr.branch,
        to: tr.base,
        head: tr.head!,
        state: "waiting",
        wait: "checks",
        owner: driver,
        next: `Waiting for the checks on the train head ${tr.head}.`,
        url: tr.url!,
      });
      for (const l of g) {
        for (const id of l.tasks) trainUrls.set(id, tr.url!);
        l.show(
          "train",
          driver,
          `${l.pull.url} lands in the train ${tr.url}. Waiting for the checks on the train head ${tr.head}.`,
        );
        fill(l.slot);
      }
    }
    // MQ24.3: a head that found no train lands alone from the next pass.
    // shortcut: it waits one pass; settle its own row here if that delay
    // ever matters.
    for (const l of alone) {
      l.at.trainless = l.pull.head;
      l.show(
        "train",
        driver,
        `No sibling lane trains with ${l.pull.url} at ${l.pull.head}; it enters the ${l.dest.base} merge queue on its own from the next pass.`,
      );
      fill(l.slot);
    }
    if (alone.length) flush();
  }
  // MT8.1, §D5: a set task's prerequisites outside `set` with no verified
  // landing. A prerequisite after the lead in delivery order has no row
  // yet, so its stored landing counts.
  const outside = (id: string, set: string[]) =>
    byId
      .get(id)
      ?.requires.filter(
        (x) => !set.includes(x) && !done.has(x) && !state.tasks[x]?.finished,
      ) ?? [];
  // MT7.5, MT8.1, MT8.4, §D5: the members of `lead`'s set, from `kept` in
  // list order, that must go: the first one a revision removed, that lost
  // its claim, or that waits outside the set, and every member after it.
  const dropFrom = (
    lead: string,
    kept = state.tasks[lead]?.members ?? [],
  ): { why: "removed" | "lost" | "blocked"; tasks: string[] } | undefined => {
    const set = [lead, ...kept],
      // MT7.5: the member's claim ref no longer holds its claim.
      lost = (id: string) => {
        const at = state.tasks[id]?.attempt;
        return (
          leadOf(id) !== lead ||
          !refs.holds(
            byId.get(id)!.spec,
            id,
            generationOf(at!.assignment),
            at!.claimSha,
          )
        );
      },
      i = kept.findIndex(
        (id) => !byId.has(id) || lost(id) || outside(id, set).length > 0,
      );
    if (i < 0) return undefined;
    const id = kept[i];
    return {
      why: !byId.has(id) ? "removed" : lost(id) ? "lost" : "blocked",
      tasks: kept.slice(i),
    };
  };
  for (const t of deliveryOrder) {
    const rec = (state.tasks[t.id] ??= {});
    state.tasks[t.id] = rec;
    // MT3.8: a prerequisite in a member's own set is no wait.
    const lead = leadOf(t.id),
      inSet = lead ? [lead, ...state.tasks[lead].members!] : [];
    // BU7: auto-merge stays on only while this pass still lands the PR.
    let keep = false,
      observed: PullFact | null = null,
      landsAt: Destination | undefined,
      // MQ20, MQ21: this task's PR waits for the cap's settlement.
      waited: Waiter | undefined;
    // DR1.2, DR1.3: an unselected task still holds and stops, but this pass
    // claims, dispatches, repairs, reviews, updates and lands none of it.
    // MT9.8: `--only` or `--land` naming any task of a claimed set selects,
    // or lets land, the whole set.
    const group = lead
        ? inSet
        : [t.id, ...(rec.members ?? []).filter((id) => leadOf(id) === t.id)],
      chosen = !c.only || group.some((id) => c.only!.includes(id)),
      landsSet = c.land === "*" || (!!c.land && group.includes(c.land)),
      skip = `Select ${t.id} with --only to advance it.`;
    const chain = authority(t.spec),
      approved = chain.every((n) => !!c.approvals[n]),
      issue = specIssues.get(t.spec),
      waits = t.requires.filter((id) => !done.has(id) && !inSet.includes(id)),
      // A recovered landing must follow every prerequisite's landing.
      after = (p: { merged: string | null }) =>
        !!p.merged &&
        t.requires.every(
          (id) => Date.parse(done.get(id)!.at) <= Date.parse(p.merged!),
        );
    // A box unticked after a landing must have been ticked at or after it,
    // so a person reopened the task. Under `progress: pull` an open box alone
    // only lags the landing.
    const untick = !t.manual && !t.checked ? c.unticked?.[t.id] : undefined;
    let attempt = rec.attempt;
    const writes = t.writes?.map((w) => `${policy.specsPath}/${w}`);
    // IS3.2: a stored assignment holds no task text, so the pass refills it
    // from the approved plan.
    if (attempt)
      Object.assign(attempt.assignment, {
        title: t.title,
        acceptance: t.acceptance,
        commentRule,
        ...(writes ? { writes } : {}),
      });
    // IS3.2: a runner's detail is never stored. A row that shows it asks the
    // runner with lookup unless this pass already heard from it.
    let detail: string | undefined, heard: HostResult | undefined;
    const hear = (reply: HostResult) => {
      heard = reply;
      detail = reply.detail;
      return reply;
    };
    const runnerReply = () => {
      if (!heard && c.worker && attempt?.host === "remote" && attempt.run)
        hear(c.worker.call("lookup", attempt.assignment, attempt.run));
      return heard;
    };
    const runnerDetail = () => (runnerReply(), detail);
    // PH3.1, PH3.6, §D5: the copy of `a` a request sends or a pass returns,
    // with the hook text its events select, rebuilt on each pass.
    // MT4.1: a lead's copy also lists its members, rebuilt from the plan.
    const inLead = () =>
      (rec.members ?? []).filter((id) => byId.has(id) && leadOf(id) === t.id);
    const entry = (a: Assignment, start: boolean, round?: Repair) => {
      const text = prompt(t, start, round?.sources),
        members = inLead().map(
          (id): SetMember => ({
            task: id,
            title: byId.get(id)!.title,
            acceptance: byId.get(id)!.acceptance,
            generation: generationOf(state.tasks[id].attempt!.assignment),
          }),
        );
      return text === undefined && !members.length
        ? a
        : {
            ...a,
            ...(members.length ? { members } : {}),
            ...(text === undefined ? {} : { prompt: text }),
          };
    };
    // CS5.1: each waiting steer as a `comment` source on the head the pass read.
    const steering = (head: string, own = false): RepairSource[] =>
      // MT6.5: `own` leaves out the steers that named a member.
      (rec.steers ?? [])
        .filter((s) => !own || !s.task)
        .map(({ name, url }) => ({ kind: "comment", name, url, head }));
    // CS5.2, CS5.3: a round of only steers, for a task with no PR yet. The
    // caller sends and stores it; the steers it holds stop waiting.
    function steerRound(head: string): Repair {
      const sources = steering(head),
        finding = sources.map(steerLine).join(". "),
        round: Repair = {
          key: hash(finding),
          finding,
          sources,
          head,
          at: now,
          attempt: attemptId(),
        };
      attempt!.repair = (attempt!.repairs ??= {})[round.key] = round;
      delete rec.steers;
      return round;
    }
    // BU2.6, CS5.4: with `replace`, a run the host proves gone gets the round
    // as a new assignment on the same branch and claim.
    function sendRound(round: Repair, head: string, replace: boolean) {
      const at = attempt!,
        a = at.assignment;
      // MQ5.2, MQ6.1: the round's push needs the PR out of the queue.
      dequeue();
      let reply = c.worker!.call(
        "repair",
        entry(a, false, round),
        at.run,
        round,
      );
      if (replace && reply.state === "not-started") {
        reply = c.worker!.call(
          "dispatch",
          entry(
            { ...a, attempt: round.attempt, existingHead: head },
            true,
            round,
          ),
          undefined,
          round,
        );
        if (reply.state === "accepted") {
          at.run = reply.id;
          at.providerWait = reply.wait;
        }
      }
      round.sent = reply.state === "accepted";
      round.detail = reply.detail;
      flush();
    }
    // MT7.5, MT8.1, MT8.4, §D5: one round, keyed on its members, that has
    // the lead's worker drop `tasks` from PR `p`. It is no review round.
    function membersRound(tasks: string[], finding: string, p: PullFact) {
      const at = attempt!,
        key = hash(`members ${tasks.join(" ")}`);
      let round = at.repairs?.[key];
      if (
        round ||
        !canWrite ||
        !chosen ||
        !(owns(c, at) || (at.host === "remote" && !!c.worker))
      )
        return round;
      const source: RepairSource = {
        kind: "members",
        name: tasks[0],
        tasks,
        head: p.head,
        url: p.url,
      };
      // PH2.3: a bad hook fails before the round is stored.
      prompt(t, at.host === "remote", [source]);
      round = {
        key,
        finding,
        sources: [source],
        head: p.head,
        at: now,
        attempt: attemptId(),
      };
      if (at.host === "remote") round.sent = false;
      at.repair = (at.repairs ??= {})[key] = round;
      flush();
      if (c.worker && at.host === "remote") sendRound(round, p.head, true);
      report.actions.push(`Requested a members round for ${t.id}`);
      return round;
    }
    let pullUrl: string | undefined, feedback: RepairSource[] | undefined;
    let checks: Evidence["checks"];
    const note = () => rowReads.set(t.id, { pull: observed, dest: landsAt });
    // SK3.5: a stacked task's PR targets the top PR's branch until the task
    // that PR belongs to lands.
    const pullInto = (d: Destination, a?: Assignment) =>
      a?.stack && !done.has(a.stack.task) ? { ...d, base: a.stack.branch } : d;
    // SK2, §D2, §D3: the top PR an unclaimed task stacks on, from the rows
    // its unlanded prerequisites read on this pass. A read-only pass reads
    // the same rows and records, so it reaches the same answer (SK2.7).
    // SK6.5: with `held`, the top a held stacked task's new claim stacks on.
    function stackOn(dest: Destination, held = false) {
      if ((attempt && !held) || !waits.length) return;
      const reads = waits.map((id) => ({ id, ...rowReads.get(id) }));
      // SK2.1: every unlanded prerequisite has an open PR in this repository.
      if (
        !reads.every(
          (r) =>
            r.pull?.open && r.dest && same(r.dest.repository, dest.repository),
        )
      )
        return;
      const place = (p: PullFact) => p.stack?.position ?? 1,
        top = reads.reduce((x, y) => (place(y.pull!) > place(x.pull!) ? y : x)),
        gone = rec.released;
      // MT7.4, §D5: a dropped member never stacks on its set's PR.
      if (
        gone?.reason === "dropped" &&
        gone.lead &&
        [top.id, leadOf(top.id)].includes(gone.lead)
      )
        return;
      const p = top.pull!,
        s = p.stack,
        // A paused task's row reads no PR, and a paused dependent's row
        // is `paused`. A held one still reads its PR.
        quiet = (id: string) => {
          const r = state.tasks[id];
          return !r?.stopped && !(r?.held && !r.held.ended);
        };
      const ok =
        // SK2.1: one chain, whose bottom targets the destination base.
        (s ? s.base : p.base) === dest.base &&
        reads.every(
          (r) => r === top || (!!s && r.pull!.stack?.number === s.number),
        ) &&
        // A fork's branch can't be a base.
        same(
          state.tasks[top.id]?.attempt?.published?.repo ?? dest.repository,
          dest.repository,
        ) &&
        // SK2.4: a stack is one linear chain.
        // shortcut: a released claim whose own PR still sits above the top
        // waits until the top lands or a hold above unstacks it (SK6.4);
        // read the task's own PR here if that wait ever matters.
        (!s || s.position === s.size) &&
        // SK2.5
        (s?.size ?? 1) < 3 &&
        // SK2.2: pending or failed checks and lenses don't stop the start.
        !p.draft &&
        !p.changes &&
        // SK2.3
        !t.manual &&
        !t.authors &&
        // A manual prerequisite has no PR.
        reads.every(({ id }) => !byId.get(id)!.authors && quiet(id)) &&
        (held || quiet(t.id));
      // §D3: one task stacks on a top. The claim order picks it, and a
      // read-only pass picks the same one.
      const taken =
        tops.has(p.url) ||
        plan.tasks.some(
          (o) =>
            o.id !== t.id &&
            state.tasks[o.id]?.attempt?.assignment.stack?.url === p.url,
        );
      // SK1.2: the stacks list is read only for a task that could stack.
      if (ok && !taken && stacks(dest)) {
        tops.add(p.url);
        return { task: top.id, pull: p };
      }
    }
    // Turns auto-merge off, and returns whether GitHub did.
    function disarm(id: string) {
      try {
        hub.disarmMerge(id);
        report.actions.push(`Turned off auto-merge for ${t.id}`);
        return true;
      } catch (e) {
        if (!(e instanceof GitHubHttpError)) throw e;
        report.actions.push(
          `GitHub refused to turn off auto-merge for ${t.id}: ${e.message}`,
        );
        return false;
      }
    }
    // BU7, MQ6.1: whether this pass may take attempt `at`'s PR off landing.
    function lets(at: Attempt) {
      return at.host === "adopted"
        ? !c.session || landsSet
        : owns(c, at) || (at.host === "remote" && !!c.worker);
    }
    // MQ6.1, MQ6.3: a pass that controls the attempt takes the observed PR
    // out of its base's merge queue, once per head. A PR in no queue, merged
    // or closed needs no call. GitHub refuses pushes to a queued PR, so a
    // round's dispatch calls this first. A pass that read no PR, as on a
    // paused spec, takes out the PR of the attempt's newest queue record:
    // the head a pass saw queued, asked the queue to add, or armed, which
    // GitHub may have added since.
    function dequeue() {
      const at = rec.attempt,
        q = at?.queue,
        last = [q, at?.enqueue, at?.armed]
          .filter((r) => !!r)
          .sort((x, y) => Date.parse(y.at) - Date.parse(x.at))[0],
        p = observed
          ? observed.open
            ? observed
            : undefined
          : last?.id && last.url && last.number
            ? {
                head: last.head,
                id: last.id,
                url: last.url,
                number: last.number,
                queue: undefined,
              }
            : undefined,
        d = landsAt;
      if (
        !write ||
        !at ||
        !p?.id ||
        !d ||
        (q?.head === p.head && q.dequeued) ||
        !lets(at)
      )
        return;
      // §D7: a PR read without its entry costs the base's entries read only
      // when this attempt may have put the PR in the queue.
      const entry =
        p.queue !== undefined
          ? p.queue
          : (q || at.armed || at.enqueue) && queueOf(d)
            ? entryOf(d, p.number)
            : null;
      if (!entry) return;
      try {
        hub.dequeue(p.id);
        report.actions.push(`Took ${p.url} out of the ${d.base} merge queue`);
      } catch (e) {
        if (!(e instanceof GitHubHttpError)) throw e;
        report.actions.push(
          `GitHub refused to take ${p.url} out of the ${d.base} merge queue: ${e.message}`,
        );
      }
      at.queue = { head: p.head, at: now, dequeued: now };
      flush();
    }
    function row(
      kind: string,
      owner: string,
      next: string,
      head?: string,
      observed?: string,
    ) {
      const p = phase(
          rec.phase,
          kind,
          owner,
          next,
          now,
          policy.sweepMinutes,
          head,
          observed,
        ),
        notice = alarm(p, now, policy);
      note();
      // MQ15.1: a `base-red` jump counts the other landing-ready PRs.
      const read = rowReads.get(t.id);
      if (
        (kind === "landing" || kind === "merge-queue") &&
        read?.pull &&
        read.dest
      ) {
        const key = `${read.dest.repository}:${read.dest.base}`.toLowerCase();
        ready.set(key, (ready.get(key) ?? new Set()).add(read.pull.number));
      }
      report.rows.push({
        task: t.id,
        spec: t.spec,
        definition: t,
        pullUrl: pullUrl ?? done.get(t.id)?.url,
        checks,
        feedback,
        approval: c.approvals[t.spec],
        claim: attempt
          ? {
              attempt: attempt.assignment.attempt,
              start: attempt.assignment.start,
              branch: attempt.assignment.branch,
              generation: generationOf(attempt.assignment),
              host: attempt.host,
              session: attempt.session ?? "",
              actor: attempt.actor ?? policy.runner,
              destination: attempt.assignment.destination,
            }
          : undefined,
        phase: p,
        notice,
        artifact: done.get(t.id),
        events: rec.events,
        dispatch: rec.attempt?.requested,
        acknowledged: rec.attempt?.ack,
      });
      if (canWrite) recordPhase(rec, p, now);
    }
    // CS7.2-CS7.4: a task stopped by command keeps its claim, branch, PR and
    // attempt, and its running worker gets one stop request.
    function halt(head?: string) {
      const stop = rec.stopped;
      if (!stop) return false;
      const running = !!attempt?.ack;
      let said: string | undefined;
      if (canWrite && running && !stop.sent) {
        if (attempt!.host === "remote" && c.worker && attempt!.run) {
          stop.sent = now;
          flush();
          said = c.worker.call(
            "stop",
            attempt!.assignment,
            attempt!.run,
            undefined,
            undefined,
            { reason: "command" },
          ).detail;
          report.actions.push(`Requested stop for ${t.id}`);
        } else if (owns(c, attempt!)) stop.sent = now;
      }
      row(
        "paused",
        driver,
        [
          `Stopped by ${stop.url}.`,
          // A laptop session gets the stop on the task's row.
          running && attempt!.host === "local"
            ? "Stop working on this task, and keep its branch and PR."
            : "",
          said ?? "",
          "A writer's resume command restarts it.",
        ]
          .filter(Boolean)
          .join(" "),
        head,
      );
      return true;
    }
    // IF1-IF3, §D1, §D3: a claimed task that gained a prerequisite with no
    // verified landing keeps its claim, branch and PR. Its running worker
    // gets one stop request, and its PR waits on a pending gate.
    // SK6.3: `tasks` names a removed prerequisite a stacked task held for.
    function park(dest: Destination, tasks = waits, fell = false) {
      const at = attempt!,
        a = at.assignment,
        list = tasks.join(", ");
      // SK6.3: the tasks above a held task hold too.
      sinking.add(t.id);
      // IF6.2: the held task's one PR read. BU7 below turns its auto-merge off.
      observed = hub.observe(
        pullInto(dest, a),
        a.branch,
        a.start,
        at.published,
      );
      if (observed) pullUrl = observed.url;
      const revised = Math.max(
        ...chain.map((n) => Date.parse(c.approvals[n]!.at)),
      );
      // IF3.5: a PR GitHub merged during the hold is no landing.
      if (observed?.merged && Date.parse(observed.merged) >= revised) {
        row(
          "conflict",
          driver,
          `${observed.url} merged while ${t.id} waited on ${list}. Reconcile it with those tasks.`,
          observed.head,
        );
        return;
      }
      if (observed?.open) pullCommands(rec, dest.repository, observed);
      // IF1.3: the hold rides on the state comment, changed only with its tasks.
      // SK6.5: a stacked PR's number and base go with it, for the base change.
      // MT8.1: a member's passive attempt holds no hold of its own; the set
      // drops it, or it rejoins the set's row once the prerequisite lands.
      if (canWrite && !lead && rec.held?.tasks.join() !== tasks.join()) {
        rec.held = {
          ...rec.held,
          tasks: [...tasks],
          at: rec.held?.at ?? now,
          ...(a.stack && observed?.open && observed.base
            ? { pull: { number: observed.number, base: observed.base } }
            : {}),
        };
        flush();
      }
      // SK6.4: a writing pass unstacks the stack a PR fell out of, once.
      const s = observed?.open ? observed.stack : undefined;
      if (
        canWrite &&
        fell &&
        s &&
        rec.held &&
        !plan.tasks.some((o) => state.tasks[o.id]?.held?.unstack === s.number)
      ) {
        rec.held.unstack = s.number;
        flush();
        try {
          hub.api(
            `repos/${dest.repository}/stacks/${s.number}/unstack`,
            "POST",
          );
          report.actions.push(`Unstacked stack ${s.number} for ${t.id}`);
        } catch (e) {
          if (!(e instanceof GitHubHttpError)) throw e;
          report.actions.push(
            `GitHub refused to unstack stack ${s.number}: ${e.message}`,
          );
        }
      }
      // IF2.1, IF2.5: one stop per hold, to a run this pass controls.
      const running = !!at.ack,
        remote = at.host === "remote" && !!c.worker && !!at.run;
      let said: string | undefined;
      if (
        canWrite &&
        running &&
        rec.held &&
        !rec.held.sent &&
        (remote || owns(c, at))
      ) {
        rec.held.sent = now;
        flush();
        if (remote) {
          said = c.worker!.call("stop", a, at.run, undefined, undefined, {
            reason: "prerequisite",
            waiting: [...tasks],
          }).detail;
          report.actions.push(`Requested stop for ${t.id}`);
        }
      }
      // IF2.3: a laptop session reads the stop on the task's row.
      const told =
        at.host === "adopted"
          ? `@${at.actor} holds ${observed?.url ?? a.branch}, so no worker is told to stop.`
          : !running
            ? ""
            : at.host === "local"
              ? `Commit your work, push it to ${a.branch} by name with no force push, then stop. Keep the branch and PR.`
              : (said ??
                runnerDetail() ??
                (rec.held?.sent
                  ? `Asked its run to commit, push to ${a.branch} and stop.`
                  : ""));
      row(
        "prerequisites",
        driver,
        [`Waits for verified landings of ${list}.`, told]
          .filter(Boolean)
          .join(" "),
        observed?.open ? observed.head : undefined,
      );
    }
    // IF4.1-IF4.6, §D2: a hold ends once its waiting tasks landed and its
    // worker stopped. The parked claim gives way to the next generation,
    // which keeps the branch, its commits and the PR. Returns whether the
    // task's row is done for this pass.
    function unpark(dest: Destination, p: PullFact | null) {
      const at = attempt!,
        list = rec.held!.tasks.join(", "),
        current = refs.current(t.spec, t.id, rec).current,
        head = p?.open ? p.head : undefined;
      // A newer claim is checked below like any other.
      if (!current || current.released || current.sha !== at.claimSha)
        return false;
      observed = p;
      // IF4.1, IF4.3: a run that ended its turn or is gone ends the hold, as
      // does the laptop session that owns the attempt passing again after it
      // was told to stop. A deleted claim ref released it already (IS5.9).
      const reply = at.ack && at.host === "remote" ? runnerReply() : undefined,
        stopped =
          !at.ack ||
          at.host === "adopted" ||
          (at.host === "local"
            ? owns(c, at)
            : reply?.state === "not-started" || reply?.wait === "human");
      if (!stopped || !canWrite) {
        // IF4.2: the gate stays pending while the worker still works.
        row(
          "prerequisites",
          driver,
          `${list} landed. ${stopped ? "Claim the task again on a writing pass." : "Waits for its worker to stop."}`,
          head,
        );
        return true;
      }
      // IF4.5: the branch takes the base by merge update before the new
      // attempt builds. A conflict or failed check goes to the new attempt.
      // SK6.5: a stacked branch is rebased after the new claim instead.
      if (
        at.host !== "adopted" &&
        !at.assignment.stack &&
        p?.open &&
        p.behind &&
        p.mergeable !== false &&
        p.baseHead &&
        !p.failed.some((n) => n !== "avoozl/gate") &&
        // MQ2.1: a queue base takes no update.
        !queueOf(dest)
      ) {
        if (!chosen) {
          row("prerequisites", driver, `${list} landed. ${skip}`, p.head);
          return true;
        }
        const workflow = workflowUpdates(policy, dest, at.published?.repo),
          update =
            workflow && c.onUpdateCandidate && updateCandidate(dest, p, false);
        if (update) c.onUpdateCandidate!(update);
        mergeBase(dest, p, at, workflow);
        return true;
      }
      authorized();
      letGo(rec, current, "held");
      releaseMembers("held");
      report.actions.push(`Released ${t.id} after ${list} landed`);
      // An adopted PR is adopted again for its author below.
      if (at.host === "adopted") delete rec.held;
      else rec.held!.ended = now;
      delete rec.attempt;
      attempt = undefined;
      flush();
      return false;
    }
    // BU1, BU8: GitHub merges the base into a clean branch, once per pair of
    // heads, after pending required checks finish: the branch updater in
    // workflow mode, else this pass in landing order.
    function mergeBase(
      dest: Destination,
      p: PullFact,
      at: Attempt,
      workflow: boolean,
    ) {
      if (workflow)
        return row(
          "base-update",
          "GitHub Actions",
          `Waiting for the branch updater on ${p.url}.`,
          p.head,
        );
      const line = `${dest.repository}:${dest.base}`.toLowerCase(),
        update = () =>
          updateBase(c, at, p, dest, canWrite, flush, () =>
            report.actions.push(`Requested a base update for ${t.id}`),
          );
      // BU8: a PR whose update is under way holds its line, and one that
      // needs an update waits for the line to clear.
      if (at.updates?.[`${p.head}..${p.baseHead}`]) hold(line, p.url);
      else if (canWrite && !p.pending?.length)
        return void queued.push({
          key: line,
          index: report.rows.length,
          url: p.url,
          update,
          emit: (kind, next) => row(kind, driver, next, p.head),
        });
      row("base-update", driver, update(), p.head);
    }
    // IS5.9, IS7.1-IS7.3: lets go of a claim its holder didn't release. The
    // holder's session hears it once, and a remote worker gets a stop.
    // Returns whether this pass's session held it, after its row.
    function giveUp(claim: ClaimRecord, reason: "reassigned" | "vanished") {
      const left = attempt!,
        mine = owns(c, left);
      letGo(rec, claim, reason);
      // IF4.3, IS5.6: a hold or a revised stop ends with its claim, so the
      // next claim keeps the branch and PR.
      if (rec.held) rec.held.ended ??= now;
      if (rec.revised) rec.revised.ended ??= now;
      if (!mine && left.host === "local" && left.session)
        rec.reassigned = {
          session: left.session,
          actor: left.actor ?? policy.runner,
          at: now,
          ...(reason === "vanished" ? { reason } : {}),
        };
      delete rec.attempt;
      attempt = undefined;
      flush();
      // IS5.4: the PR doesn't land under the claim that let go.
      if (left.armed) disarm(left.armed.id);
      if (left.host === "remote" && c.worker && left.run) {
        c.worker.call("stop", left.assignment, left.run);
        report.actions.push(`Requested stop for ${t.id}`);
      }
      if (mine) row("paused", driver, releasedBy(reason));
      return mine;
    }
    function authorized() {
      if (c.ledger.read().sha !== snap.sha) throw new Contention();
      if (
        hub.ref(repo, policy.specsBranch) !== c.tip ||
        chain.some((n) => {
          const id = specIssues.get(n)?.number;
          return !id || !active(hub.api<Issue>(`repos/${repo}/issues/${id}`));
        })
      )
        throw Error(
          "The spec revision or pause status changed during the pass. Reconcile the latest facts.",
        );
    }
    // MT3.7, §D2: a member's passive attempt on the lead `a`'s branch,
    // start and attempt ID, at its own generation and claim commit.
    function memberAttempt(
      a: Assignment,
      m: Leaf,
      generation: number,
      sha: string,
      text?: string,
    ): Attempt {
      const lead = attempt!;
      return {
        assignment: {
          epic: plan.name,
          task: m.id,
          title: m.title,
          acceptance: m.acceptance,
          commentRule,
          spec: m.spec,
          tracking: repo,
          approval: c.approvals[m.spec]!,
          authorities: Object.fromEntries(
            authority(m.spec).map((n) => [n, c.approvals[n]!]),
          ),
          prerequisites: m.requires.flatMap((id) => done.get(id) ?? []),
          destination: target(policy, m.id, m.repo),
          branch: a.branch,
          generation,
          start: a.start,
          attempt: a.attempt,
          specIssue: specIssues.get(m.spec)?.number ?? a.specIssue,
          lead: t.id,
          leadGeneration: a.generation,
        },
        ...(lead.session ? { session: lead.session } : {}),
        ...(lead.actor ? { actor: lead.actor } : {}),
        host: lead.host,
        claimSha: sha,
        ...(text ? { text } : {}),
      };
    }
    // MT3.1: member `m`'s claim ref at `generation`, naming the lead `a`'s
    // branch, start, ID and generation with its own text digest.
    function claimMember(a: Assignment, m: Leaf, generation: number) {
      return refs.claim(m.spec, {
        task: m.id,
        generation,
        ...(c.session ? { session: c.session } : {}),
        attempt: a.attempt,
        start: a.start,
        text: taskText(m),
        login: c.login,
        branch: a.branch,
        lead: t.id,
        leadGeneration: a.generation,
        at: now,
      });
    }
    // MT7.5, §D5: while the lead `a`'s claim holds, a member whose claim
    // ref is gone or holds another claim is claimed again for the set at
    // its next generation, when it still meets MT1.2 apart from that claim.
    // The first one that can't stops here, and the set drops it and the
    // members after it.
    function rejoin(a: Assignment) {
      const set = [t.id, ...rec.members!];
      for (const id of rec.members!) {
        const m = byId.get(id),
          r = state.tasks[id] ?? {},
          at = leadOf(id) === t.id ? r.attempt : undefined;
        if (!m) return;
        if (
          at &&
          refs.holds(m.spec, id, generationOf(at.assignment), at.claimSha)
        )
          continue;
        const gone = r.released?.generation ?? 0;
        if (
          // A member lands only with its set, and a stop or selection of
          // one acts on the whole set (MT8.5), so only these can change.
          outside(id, set).length ||
          // Another attempt's live claim isn't this set's to take.
          refs.of(m.spec, id).some((l) => l.generation > gone) ||
          !joins(policy, t, m, () => true)
        )
          return;
        authorized();
        state.tasks[id] = r;
        if (at) letGo(r, attemptClaim(at), "vanished");
        delete r.attempt;
        const generation = refs.current(m.spec, id, r).next,
          won = claimMember(a, m, generation);
        if ("holder" in won) return flush();
        r.attempt = memberAttempt(
          a,
          m,
          generation,
          won.claim.sha!,
          won.claim.text,
        );
        flush();
        report.actions.push(`Claimed ${id} again for ${t.id}'s set`);
      }
    }
    // MT7.2, MT7.3: the members this lead's attempt `a` dropped. A body
    // that names one again names a task outside the set.
    const dropped = (a: Assignment) =>
      Object.entries(state.tasks).flatMap(([id, r]) =>
        r.released?.reason === "dropped" &&
        r.released.lead === t.id &&
        r.released.attempt === a.attempt &&
        !r.attempt
          ? [id]
          : [],
      );
    // MT8.2, MT8.3: a lead's hold or revision ends with its members' claims,
    // so the lead's next claim takes them again at its own generation.
    function releaseMembers(reason: Reason) {
      for (const id of rec.members ?? []) {
        const r = state.tasks[id];
        if (leadOf(id) !== t.id || !r?.attempt) continue;
        letGo(r, attemptClaim(r.attempt), reason);
        delete r.attempt;
      }
    }
    // MT7.2, MT9.3, §D5: the body left member `id` out, so its claim goes
    // with reason `dropped`, and a member a revision removed goes as RC3
    // says (MT8.4).
    function dropMember(id: string) {
      const r = state.tasks[id];
      if (!r) return;
      if (!byId.has(id)) {
        const spec = r.attempt?.assignment.spec ?? t.spec;
        report.actions.push(
          ...settleRemoved(
            c,
            refs,
            state,
            {
              task: id,
              spec,
              claim: null,
              branch: null,
              pull: null,
              work: false,
            },
            true,
            flush,
          ),
        );
        return;
      }
      const claim = r.attempt ? attemptClaim(r.attempt) : r.released;
      if (claim) letGo(r, { ...claim, lead: t.id }, "dropped");
      delete r.attempt;
    }
    // MT3.1-MT3.4, §D2: claims each member after the lead `a` in list
    // order. Each claim record names the lead's branch, start, ID and
    // generation with the member's own text digest. A member another
    // attempt holds ends the set before it (MT3.2), and so does any other
    // failed create: one fresh read of its ref decides whether the create
    // made it. Each counts toward `maxClaims`, and the set that reaches it
    // still finishes (MT3.3). The lead's `claiming` mark, saved with its
    // claim, stays when a pass stops part way, so the next pass records
    // the members it claimed (`recoverMembers`).
    function claimMembers(a: Assignment) {
      const free = (m: Leaf) => {
          const r = state.tasks[m.id],
            gone = r?.released?.generation ?? 0,
            at = r?.attempt,
            kept =
              at && !(storedGeneration(at) && gone >= storedGeneration(at));
          return (
            !r?.finished &&
            !kept &&
            !r?.stopped &&
            !refs.of(m.spec, m.id).some((l) => l.generation > gone) &&
            (!c.only || c.only.includes(m.id))
          );
        },
        members: string[] = [];
      let unsure = false;
      claimedSets.add(t.id);
      for (const m of pickMembers(plan, policy, t, free)) {
        const r = (state.tasks[m.id] ??= {}),
          generation = refs.current(m.spec, m.id, r).next;
        let sha: string | undefined, text: string | undefined;
        try {
          const won = claimMember(a, m, generation);
          if ("holder" in won) break;
          ({ sha, text } = won.claim);
        } catch (e) {
          // A rate limit stops the pass, and the mark keeps the set.
          if (e instanceof RateLimited) throw e;
          try {
            sha = refs.confirm(m.spec, m.id, generation, a.attempt);
            text = taskText(m);
          } catch {
            // The ref may hold this claim, so the mark stays for the next pass.
            unsure = true;
          }
          report.actions.push(
            `Ended ${t.id}'s set ${sha ? "after" : "before"} ${m.id}: ${e instanceof Error ? e.message : String(e)}`,
          );
          if (sha) {
            r.attempt = memberAttempt(a, m, generation, sha, text);
            members.push(m.id);
            claims++;
          }
          break;
        }
        r.attempt = memberAttempt(a, m, generation, sha!, text);
        members.push(m.id);
        claims++;
        report.actions.push(`Claimed ${m.id} with ${t.id}`);
      }
      if (members.length) rec.members = members;
      else delete rec.members;
      if (!unsure) delete rec.claiming;
      flush();
    }
    // MT3.2, MT3.5: a pass that stopped or couldn't read a lost answer's ref while it claimed `a`'s members
    // left the `claiming` mark. Each next sibling whose live claim ref
    // names the lead and its generation is a member, in list order, and
    // the first one that doesn't ends the set.
    function recoverMembers(a: Assignment) {
      const members = [...(rec.members ?? [])];
      for (let last = members.at(-1) ?? t.id; ; ) {
        const m = byId.get(plan.next[last]);
        if (!m) break;
        const gone = state.tasks[m.id]?.released?.generation ?? 0,
          live = refs.of(m.spec, m.id).find((l) => l.generation > gone),
          r = live && refs.record(live.sha);
        if (!r || r.lead !== t.id || r.leadGeneration !== a.generation) break;
        (state.tasks[m.id] ??= {}).attempt = memberAttempt(
          a,
          m,
          live.generation,
          live.sha,
          r.text,
        );
        members.push((last = m.id));
        report.actions.push(`Recorded ${m.id} in ${t.id}'s set`);
      }
      if (members.length) rec.members = members;
      delete rec.claiming;
      flush();
    }
    try {
      if (t.linked) {
        row(
          "approval",
          "spec PR reviewers",
          `Merge the linked spec ${t.linked}.`,
        );
        continue;
      }
      const dest = target(policy, t.id, t.repo);
      landsAt = dest;
      // An authoring PR approves its linked specs, so it needs a human sign-off.
      const signed = (p: PullFact) =>
        !t.authors ||
        hub.manualSigner(
          dest.repository,
          {
            number: p.number,
            head: p.head,
            at: p.merged,
            merger: p.merger,
            author: p.author,
          },
          [],
          policy.runner,
        );
      if (
        dest.repository.toLowerCase() !== repo.toLowerCase() &&
        !dest.shareTaskText &&
        isPrivate(repo) &&
        !isPrivate(dest.repository)
      ) {
        row(
          "configuration",
          driver,
          "Approve sharing the task text before creating a public claim.",
        );
        continue;
      }
      // IS5.9: a stored claim whose ref is gone, or points at another
      // commit, counts as released. The next claim keeps the branch and PR.
      const stored = storedGeneration(attempt);
      const live =
        stored &&
        !rec.finished &&
        !(rec.released && rec.released.generation >= stored);
      // IS9.5: a claim comment from before IS5.1 gets its claim ref once,
      // before the check below, so a moved claim keeps its generation. The
      // ref records a claim the state already holds, and a retry after a
      // lost save finds its own commit (IS5.2), so no authorized() read.
      if (canWrite && moveLive(hub, repo, refs, t.spec, rec))
        report.actions.push(`Moved the claim on ${t.id} to a claim ref`);
      if (live && !refs.holds(t.spec, t.id, stored, attempt!.claimSha)) {
        if (!canWrite) {
          row(
            "claim",
            driver,
            attempt!.claim
              ? "Move the claim comment to a claim ref on a writing pass."
              : "Release the vanished claim on a writing pass.",
          );
          continue;
        }
        authorized();
        report.actions.push(`Released ${t.id}, whose claim ref vanished`);
        // IS5.4: its PR doesn't land on this pass, and its worker stops
        // before the next claim.
        if (!giveUp(attemptClaim(attempt!), "vanished"))
          row(
            "ready",
            driver,
            "Its claim ref vanished. Claim it again on the next pass, on its branch and PR.",
          );
        continue;
      }
      const assigned = attempt?.assignment;
      // A later spec revision keeps a claim whose own task text, as its claim
      // comment or lease records it, did not change. A claim with changed
      // text, or one not yet posted, is reconciled first.
      // MT8.3: a lead's text counts with each member's, so a member's
      // revised text revises the whole set, and a member follows its lead.
      const sameText = () =>
        !!lead ||
        (attempt!.text === taskText(t) &&
          (rec.members ?? []).every((id) => {
            const m = byId.get(id);
            return (
              !m ||
              leadOf(id) !== t.id ||
              state.tasks[id].attempt!.text === taskText(m)
            );
          }));
      // A verified landing keeps its receipt across a later spec revision or
      // policy change; the done check below still needs its commit on the
      // destination. A claim whose PR merged before its destination policy
      // changed is verified below under the current policy, on the same branch.
      const sameDest = () =>
        // GP4.2: check sources tighten how a head is verified, so a
        // change to them keeps the claim; each pass reads them from `dest`.
        // RL4.1: so does `reviewRounds`.
        verifiedBy(assigned!.destination) === verifiedBy(dest) ||
        (assigned!.destination.repository.toLowerCase() ===
          dest.repository.toLowerCase() &&
          assigned!.destination.base === dest.base &&
          !!hub.observe(
            pullInto(dest, assigned),
            assigned!.branch,
            assigned!.start,
            attempt!.published,
          )?.merged);
      const unrevised = () =>
        chain.every(
          (n) =>
            assigned!.authorities[n]?.revision === c.approvals[n]?.revision,
        );
      const textKept = () => unrevised() || sameText();
      let compatible =
        !assigned || !!rec.finished || (textKept() && sameDest());
      // A claim whose task text changed before any work was pushed
      // (no commit on its branch past its start and no open PR with one) has
      // nothing built for the old text. A writing pass releases it, and the
      // task is claimed again below for the new text, on the same branch.
      if (
        approved &&
        !compatible &&
        issue &&
        attempt?.claimSha &&
        !rec.finished &&
        !textKept() &&
        sameDest()
      ) {
        const a = attempt.assignment,
          open = hub.observe(
            pullInto(dest, a),
            a.branch,
            a.start,
            attempt.published,
          ),
          heads = [
            hub.ref(dest.repository, a.branch),
            open?.open ? open.head : null,
          ];
        const held = refs.current(t.spec, t.id, rec).current;
        if (
          heads.every((h) => !h || hub.compare(dest.repository, h, a.start))
        ) {
          if (!canWrite) {
            row(
              "ready",
              driver,
              "Claim the changed task text on a writing pass.",
            );
            continue;
          }
          authorized();
          if (held?.sha === attempt.claimSha) letGo(rec, held!, "revised");
          releaseMembers("revised");
          const left = attempt;
          delete rec.attempt;
          attempt = undefined;
          flush();
          report.actions.push(`Released ${t.id} for its changed task text`);
          if (left.host === "remote" && c.worker && left.run) {
            c.worker.call("stop", left.assignment, left.run);
            report.actions.push(`Requested stop for ${t.id}`);
          }
          compatible = true;
        } else if (held?.sha === attempt.claimSha) {
          // IS5.6, §D6: pushed work keeps its claim while its running worker
          // gets one `revised` stop. Once the attempt no longer works, as
          // IF4.1 defines it, the claim gives way, and the next one keeps the
          // branch, its PR and the old start.
          const at = attempt,
            running = !!at.ack,
            remote = at.host === "remote" && !!c.worker && !!at.run;
          if (open?.open) pullUrl = open.url;
          let said: string | undefined,
            told = false;
          if (
            canWrite &&
            running &&
            !rec.revised?.sent &&
            (remote || owns(c, at))
          ) {
            rec.revised = { sent: now };
            told = true;
            flush();
            if (remote) {
              said = c.worker!.call("stop", a, at.run, undefined, undefined, {
                reason: "revised",
              }).detail;
              report.actions.push(`Requested stop for ${t.id}`);
            }
          }
          const reply = remote && !told ? runnerReply() : undefined,
            stopped =
              // An adopted PR has no worker to stop.
              !running ||
              (!told &&
                (at.host === "local"
                  ? owns(c, at)
                  : reply?.state === "not-started" || reply?.wait === "human"));
          if (!stopped || !canWrite) {
            row(
              "claim",
              driver,
              stopped
                ? "Claim the changed task text on a writing pass."
                : at.host === "local"
                  ? `Its task text changed. Commit your work, push it to ${a.branch} by name with no force push, then stop. Keep the branch and PR.`
                  : `Its task text changed. ${
                      said ??
                      reply?.detail ??
                      (rec.revised?.sent
                        ? `Asked its run to commit, push to ${a.branch} and stop.`
                        : "Stop its worker on a writing pass.")
                    }`,
              open?.open ? open.head : undefined,
            );
            continue;
          }
          authorized();
          letGo(rec, held!, "revised");
          releaseMembers("revised");
          // RL2.5: kept on the task, so every later claim asks lenses again.
          rec.revisedAt = now;
          // An adopted PR is adopted again for its author below.
          if (at.host === "adopted") delete rec.revised;
          else rec.revised = { ...rec.revised, ended: now };
          delete rec.attempt;
          attempt = undefined;
          flush();
          report.actions.push(`Released ${t.id} for its changed task text`);
          compatible = true;
        }
      }
      if (!approved || !compatible) {
        // A spec whose approved text changed in a commit with no merged PR.
        const edited = approved
            ? undefined
            : chain.find((n) => !c.approvals[n] && c.unmerged?.[n]),
          sha = edited && c.unmerged![edited].slice(0, 9);
        row(
          "approval",
          "spec PR reviewers",
          sha
            ? `${edited}'s text changed in ${sha} on ${policy.specsBranch} without a merged PR. Revert ${sha}, or open a PR with the change; merging it approves the revision.`
            : compatible
              ? "Merge a PR with the material spec revision."
              : "Reconcile the changed assignment with its existing claim.",
        );
        continue;
      }
      // SK2, SK3.1: an unclaimed task with an unlanded prerequisite starts on
      // the top PR of its prerequisites' chain, claimed below.
      const startOn = stackOn(dest);
      // SK6.1, SK6.2: a stacked claim isn't held for a prerequisite whose
      // open PR is below its own in the stack, whatever its reviews, checks
      // and lenses say. SK6.3: it is held once the PR below falls out of the
      // stack: it closes unmerged, its claim gives way, its task is reopened
      // or removed, or its task is held.
      const on =
          attempt?.assignment.stack && !done.has(attempt.assignment.stack.task)
            ? attempt.assignment.stack
            : undefined,
        under = on && rowReads.get(on.task)?.pull,
        fell =
          !!on &&
          (!byId.has(on.task) ||
            storedGeneration(state.tasks[on.task]?.attempt) !==
              attempt!.under ||
            (!!under && !under.open && !under.merged) ||
            sinking.has(on.task)),
        below = (id: string) => {
          const p = rowReads.get(id)?.pull;
          return (
            id === on?.task ||
            (!!p?.open &&
              !!under?.stack &&
              p.stack?.number === under.stack.number)
          );
        },
        // SK6.5: a held stacked task's hold ends once its prerequisites
        // landed, or once it can stack on their new top PR.
        stackHeld =
          !!attempt?.assignment.stack &&
          !!attempt.claimSha &&
          !!rec.held &&
          !rec.held.ended,
        restack = stackHeld ? stackOn(dest, true) : undefined;
      if (
        stackHeld
          ? !!waits.length && !restack
          : !startOn && (fell || waits.some((id) => !on || !below(id)))
      ) {
        // IF1.1, IF1.2: only a current claim with no landing is held.
        if (attempt && (attempt.claimSha || attempt.leaseSha) && !rec.finished)
          park(dest, waits.length ? waits : [on!.task], fell);
        else row("prerequisites", driver, `Verify ${waits.join(", ")}.`);
        continue;
      }
      if (t.id === publicationTask && report.publication) {
        integrated = verifyIntegration();
        if (!integrated) {
          row(
            "prerequisites",
            driver,
            "Verify all implementation and final integration PRs before sign-off.",
          );
          continue;
        }
        const proof = c.manual[t.id];
        const landings = [
          ...done.values(),
          ...report.integrations.flatMap((i) => i.artifact ?? []),
        ];
        if (
          !t.checked ||
          !proof ||
          landings.some((p) => Date.parse(p.at) > Date.parse(proof.at))
        ) {
          row(
            "manual",
            policy.approvers.join(", ") || "manual task owner",
            "Record a fresh human sign-off after the verified integration.",
          );
          continue;
        }
        report.publication.authorized = true;
      }
      // A landed task reopens when a person unticks its box after the
      // landing, or when an approved revision changes its own text from the
      // text its claim recorded. A writing pass voids the landing once,
      // releases its spent claim and reopens the task's issue. The next claim
      // starts afresh for the current text, so a later pass finds no change.
      // shortcut: a landing recovered with no stored attempt has no recorded
      // text here and stays done; record one if that matters.
      const unticked =
        !!rec.finished &&
        !!untick &&
        Date.parse(untick.at) > Date.parse(rec.finished.at);
      const rewritten =
        !unticked &&
        !!rec.finished &&
        !t.manual &&
        !!assigned &&
        !unrevised() &&
        ((was) => was !== undefined && was !== taskText(t))(attempt!.text);
      if (unticked || rewritten) {
        const by = untick?.commit.slice(0, 9),
          why = unticked ? `${by} unticked it` : "its approved text changed";
        if (!canWrite) {
          row("ready", driver, `Reopen on a writing pass: ${why}.`);
          continue;
        }
        authorized();
        // IS5.3: the landed claim, whose ref went at the landing, is
        // recorded as released, so the next claim takes the next generation.
        const spent = refs.current(t.spec, t.id, rec).current;
        if (spent && spent.generation > (rec.released?.generation ?? 0))
          letGo(rec, spent, unticked ? "reopened" : "revised");
        if (rec.issue && rec.issueClosed) {
          hub.updateIssue(repo, rec.issue, { state: "open" });
          delete rec.issueClosed;
        }
        delete rec.finished;
        delete rec.attempt;
        attempt = undefined;
        flush();
        report.actions.push(
          unticked
            ? `Reopened ${t.id}, unticked in ${by}`
            : `Reopened ${t.id} for its changed task text`,
        );
      }
      if (rec.finished && !t.manual) {
        const tip = hub.ref(dest.repository, dest.base);
        if (!tip || !hub.compare(dest.repository, rec.finished.commit, tip)) {
          row(
            "conflict",
            driver,
            "Previously verified work is missing from its destination.",
            rec.finished.head,
          );
          continue;
        }
        done.set(t.id, rec.finished);
        row(
          "done",
          driver,
          "Verified landing recorded.",
          rec.finished.head,
          rec.finished.at,
        );
        continue;
      }
      if (
        t.manual &&
        rec.finished &&
        c.manual[t.id]?.commit === rec.finished.commit
      ) {
        done.set(t.id, rec.finished);
        row(
          "done",
          driver,
          "Verified human sign-off.",
          rec.finished.head,
          rec.finished.at,
        );
        continue;
      }
      const missingSpec = chain.find(
        (n) => !specIssues.has(n) && state.specIssues[n]?.intent,
      );
      if (missingSpec) {
        row(
          "dispatch-unknown",
          driver,
          `Look up the reserved spec issue for ${missingSpec}.`,
          undefined,
          state.specIssues[missingSpec].intent,
        );
        continue;
      }
      if (
        !issue &&
        !state.paused &&
        chain.every((n) => !specIssues.has(n) || active(specIssues.get(n)!))
      ) {
        row(
          "ready",
          driver,
          policy.workflowSpecIssues
            ? "The Avoozl workflow opens the spec issue after the spec's push."
            : "The runner will open the tracking issue on its next pass.",
        );
        continue;
      }
      if (
        !issue ||
        !chain.every((n) => {
          const i = specIssues.get(n);
          return i && active(i);
        }) ||
        state.paused
      ) {
        row(
          "paused",
          driver,
          "Check the tracking issue and any explicit pause on this epic.",
        );
        continue;
      }
      if (!rec.ready) rec.ready = now;
      // IS7.3, IS5.9: a session whose claim another pass released hears it once.
      const gone = rec.reassigned;
      if (gone && c.session === gone.session && same(c.login, gone.actor)) {
        if (canWrite) {
          delete rec.reassigned;
          flush();
        }
        row("paused", driver, releasedBy(gone.reason ?? "reassigned"));
        continue;
      }
      // IS7.1-IS7.2: a holder who left the spec issue's assignees gives up
      // the claim, so the next claim keeps its branch and PR. A holder that
      // only went quiet keeps it.
      // MT10.1, MT10.2: a live set's claims share its lead's holder, so the
      // lead's read covers its members.
      if (attempt?.claimSha && !lead) {
        const taken = refs.current(t.spec, t.id, rec).current;
        if (
          taken?.sha === attempt.claimSha &&
          hub.unassigned(
            repo,
            issue,
            taken.login,
            () => refs.record(taken.sha!)?.at,
          )
        ) {
          if (!canWrite) {
            row(
              "claim",
              driver,
              `Release the claim of @${taken.login}, who left the spec issue's assignees.`,
            );
            continue;
          }
          authorized();
          report.actions.push(
            `Released ${t.id} from @${taken.login} after reassignment`,
          );
          if (giveUp(taken, "reassigned")) continue;
        }
      }
      // CS7.2: a stopped or held task's open PR is still read, so a resume
      // posted there counts.
      const parked = !!rec.held && !rec.held.ended && !!attempt?.claimSha,
        open =
          (rec.stopped || parked) && attempt
            ? hub.observe(
                pullInto(dest, attempt.assignment),
                attempt.assignment.branch,
                attempt.assignment.start,
                attempt.published,
              )
            : null;
      if (open?.open) {
        pullUrl = open.url;
        pullCommands(rec, dest.repository, open);
      }
      // IF4.7: a held task stopped by command stays paused until a resume.
      if (halt(open?.head)) continue;
      // shortcut: only a claim ref gives way here, so a held pre-IS5
      // lease goes on under its old attempt; release it by hand if one occurs.
      if (parked && unpark(dest, open)) continue;
      if (t.manual) {
        const proof = c.manual[t.id];
        if (proof && t.checked) {
          rec.finished = proof;
          done.set(t.id, proof);
          row(
            "done",
            driver,
            "Human completion recorded.",
            proof.head,
            proof.at,
          );
        } else
          row(
            "manual",
            policy.approvers.join(", ") || "manual task owner",
            "Complete the manual task and commit its tick.",
          );
        continue;
      }
      const assign = (
        over: Pick<
          Assignment,
          | "branch"
          | "generation"
          | "start"
          | "existingHead"
          | "feedback"
          | "stack"
        >,
      ): Assignment => ({
        epic: plan.name,
        task: t.id,
        title: t.title,
        acceptance: t.acceptance,
        commentRule,
        spec: t.spec,
        ...(t.authors ? { authors: t.authors } : {}),
        ...(writes ? { writes } : {}),
        tracking: repo,
        approval: c.approvals[t.spec]!,
        authorities: Object.fromEntries(chain.map((n) => [n, c.approvals[n]!])),
        // SK3.2: a stacked task lists the other prerequisites' landings.
        prerequisites: t.requires.flatMap((id) => done.get(id) ?? []),
        destination: dest,
        ...over,
        attempt: attemptId(),
        // IS1.1: only a task saved before IS1 has an issue of its own.
        ...(rec.issue ? { issue: rec.issue } : {}),
        specIssue: issue.number,
      });
      // IS6.1-IS6.5: an open PR from the task's branch becomes its work.
      // IF4.4: a task whose hold ended is claimed again below, not adopted.
      // IS5.6: so is one whose claim gave way to its changed text.
      // SK3.1: nor is a stacked start, whose PR targets the top PR's branch.
      const found =
        attempt ||
        rec.held?.ended ||
        rec.revised?.ended ||
        startOn ||
        (c.destination && !same(dest.repository, c.destination))
          ? []
          : taskPulls(dest, t);
      if (found.length > 1) {
        row(
          "conflict",
          driver,
          `Close all but one PR from the task's branch: ${found.map((p) => p.url).join(", ")}.`,
        );
        continue;
      }
      // IS7.2: a PR author who left the assignees doesn't get the task back
      // by adoption. The next claim takes the PR's branch instead.
      const posted = refs.current(t.spec, t.id, rec),
        last = found.length === 1 && posted.current;
      if (
        found.length &&
        !(last && last.reassigned && same(last.login, found[0].author))
      ) {
        const p = found[0],
          current = posted.current?.released ? undefined : posted.current,
          rival =
            current && !same(current.login, p.author) && `@${current.login}`;
        if (rival) {
          row(
            "conflict",
            driver,
            `${p.url} by @${p.author} is from the task's branch, but ${rival} holds the task.`,
          );
          continue;
        }
        if (!canWrite || !chosen) {
          row(
            "ready",
            driver,
            chosen ? `Adopt ${p.url} on a writing pass.` : skip,
          );
          continue;
        }
        attempt = {
          assignment: assign({
            branch: p.branch,
            generation: current?.generation ?? posted.next,
            existingHead: p.head,
            start: hub.mergeBase(dest.repository, dest.base, p.head),
          }),
          // IS6.2: a claim the author already holds keeps its session.
          ...(current?.session
            ? { session: current.session, host: "local" as const }
            : { host: "adopted" as const }),
          actor: p.author,
          published: {
            number: p.number,
            repo: p.repo,
            branch: p.branch,
            head: p.head,
          },
          ...(current
            ? {
                claimSha: current.sha,
                ...(current.text ? { text: current.text } : {}),
              }
            : {}),
        };
        rec.attempt = attempt;
        flush();
        if (current) report.actions.push(`Adopted ${p.url} for ${t.id}`);
      }
      if (!attempt) {
        const named = branchName(dest, t.spec, t.key ?? t.id, c.login);
        // IS5.3: the task's newest claim ref holds it, else its last release.
        const old = posted.current && {
          ...posted.current,
          same: posted.current.text === taskText(t),
        };
        // §D6: a `revised` release keeps its branch, whose work was built
        // for the same task. IS5.9: so does a vanished claim.
        const kept =
          !!old &&
          (old.same || !!rec.revised?.ended || old.reason === "vanished");
        // A claim names its branch when it could not reuse the task's own.
        let branch = posted.current?.branch ?? named,
          existingHead = hub.ref(dest.repository, branch);
        // SK6.5, SK7.5: a released claim stacks again on its kept branch,
        // checked below as any kept branch is. A live earlier claim, or a
        // branch no claim made, waits for the prerequisites' landings.
        const stackTop = startOn ?? restack;
        if (stackTop && !old?.released && (old || existingHead)) {
          row("prerequisites", driver, `Verify ${waits.join(", ")}.`);
          continue;
        }
        // A claim whose branch was deleted after its PR merged keeps only its
        // record. Its merged PR for the same task text is verified here.
        // A reopened task's claim may keep its branch, so its PR is read too.
        const merged =
          old && (!existingHead || untick) && !old.released && old.start
            ? hub.observe(dest, branch, old.start)
            : null;
        // A claim whose PR merged before the task's box was unticked made the
        // landing a person reopened. It is spent, so the next claim is fresh,
        // as after a release. A claim with no merged PR is still live.
        // shortcut: a revision reopen releases only a claim ref, so a
        // pre-IS4 lease left behind still asks for an explicit release.
        const spent =
          !!untick &&
          !!merged?.merged &&
          Date.parse(merged.merged) < Date.parse(untick.at);
        const proof =
          merged &&
          !existingHead &&
          !spent &&
          old!.same &&
          // MT9.3: a member lands only when the merged body lists it.
          (!old!.lead ||
            listedTasks(merged.body, [old!.lead, t.id]).includes(t.id)) &&
          after(merged) &&
          signed(merged)
            ? landing(hub, dest, old!.start!, merged, policy.runner)
            : null;
        if (proof) {
          const evidence = receipt(t.id, dest.repository, proof);
          done.set(t.id, evidence);
          rec.finished = evidence;
          pullUrl = proof.url;
          row(
            "done",
            driver,
            "Recovered the verified landing from the claim's merged PR.",
            proof.head,
            proof.merged!,
          );
          continue;
        }
        // MT9.3, §D5: a member its set's merged body left out is released
        // `dropped`, and its next claim takes its own branch.
        if (
          old?.lead &&
          merged?.merged &&
          !existingHead &&
          !listedTasks(merged.body, [old.lead, t.id]).includes(t.id)
        ) {
          if (canWrite) {
            authorized();
            letGo(rec, old, "dropped");
            flush();
            report.actions.push(
              `Dropped ${t.id}, which ${merged.url} left out of ${old.lead}'s set`,
            );
          }
          row(
            "ready",
            driver,
            canWrite
              ? `Claim ${t.id} on its own branch: ${merged.url} left it out of ${old.lead}'s set.`
              : `Release ${t.id} dropped on a writing pass: ${merged.url} left it out of ${old.lead}'s set.`,
          );
          continue;
        }
        if (
          c.destination &&
          dest.repository.toLowerCase() !== c.destination.toLowerCase()
        ) {
          row(
            "ready",
            dest.repository,
            "Pick up this task from its SDK repository.",
          );
          continue;
        }
        // IS5.5: the spec issue's assignees decide who claims its tasks.
        const assignees = issue.assignees;
        if (
          (assignees.length || c.mine) &&
          !assignees.some(
            (u) => u.login.toLowerCase() === c.login.toLowerCase(),
          )
        ) {
          row(
            "ready",
            assignees.map((u) => u.login).join(", ") || "unassigned",
            "Available to the assigned GitHub developer.",
          );
          continue;
        }
        if (
          canWrite &&
          c.session &&
          dest.repository.toLowerCase() !== repo.toLowerCase() &&
          !hub.writer(dest.repository, c.login)
        ) {
          row(
            "ready",
            dest.repository,
            "A writer in the destination repository can claim this task.",
          );
          continue;
        }
        if (!chosen) {
          row("ready", driver, skip, undefined, rec.ready);
          continue;
        }
        if (claims >= policy.maxClaims) {
          row(
            "ready",
            driver,
            "Claim on the next bounded pass.",
            undefined,
            rec.ready,
          );
          continue;
        }
        if (!canWrite || (!c.worker && !c.session)) {
          row(
            "ready",
            driver,
            startOn && !canWrite
              ? `Stack on ${startOn.pull.url} at ${startOn.pull.head}, ahead of ${startOn.task}'s landing.`
              : "Claim from an interactive session or configured worker.",
            undefined,
            rec.ready,
          );
          continue;
        }
        const baseHead = hub.ref(dest.repository, dest.base);
        if (!baseHead) throw Error(`Missing ${dest.repository}:${dest.base}`);
        const generation = posted.next;
        // A released claim whose branch is gone has nothing to resume, so
        // the task is claimed afresh from the base for its current text.
        let fresh = (!!old?.released || spent) && !existingHead;
        // A spent claim is released first, so the claim below holds.
        if (spent && posted.current && !posted.current.released) {
          authorized();
          letGo(rec, posted.current, "reopened");
        }
        // So is a released claim whose kept branch can't be resumed for the
        // current text. A kept branch with no work past the base moves up to
        // it on claim. One with work is left alone, and the claim takes a new
        // branch named for its generation.
        if (
          existingHead &&
          (spent ||
            (old?.released &&
              !(
                old.start &&
                kept &&
                hub.compare(dest.repository, old.start, existingHead)
              )))
        ) {
          if (!hub.compare(dest.repository, existingHead, baseHead))
            branch = `${named}-${generation}`;
          existingHead = null;
          fresh = true;
        }
        if (fresh) {
          // Claimed below from the base head.
        } else if (existingHead || old) {
          if (
            !existingHead ||
            !old?.released ||
            !old.start ||
            !kept ||
            !hub.compare(dest.repository, old.start, existingHead)
          ) {
            row(
              "conflict",
              driver,
              "Inspect the existing claim and obtain an explicit release from its owner.",
            );
            continue;
          }
        } else {
          // A legacy runner may already have removed its claim after landing.
          // The approved revision can anchor a same-repository candidate.
          const pinned =
            dest.repository.toLowerCase() === repo.toLowerCase() && t.checked;
          const prior = hub.observe(
            dest,
            branch,
            pinned ? c.approvals[t.spec]!.sha : baseHead,
            undefined,
            dest.repository,
            false,
          );
          // A merged PR on the branch of an unticked task with no claim can't
          // be its landing, so the task is claimed afresh. The claim's start
          // keeps that PR from being read as the new attempt's.
          if (prior && !t.checked && prior.merged && !prior.open) {
            // Claimed below from the base head.
          } else if (prior) {
            const proof = pinned
              ? landing(
                  hub,
                  dest,
                  c.approvals[t.spec]!.sha,
                  prior,
                  policy.runner,
                )
              : null;
            if (
              proof &&
              signed(prior) &&
              chain.every((n) =>
                hub.compare(repo, c.approvals[n]!.sha, prior.head),
              ) &&
              after(prior)
            ) {
              const evidence = receipt(t.id, dest.repository, proof);
              done.set(t.id, evidence);
              rec.finished = evidence;
              row(
                "done",
                driver,
                "Recovered the verified landing from the completed claim PR.",
                prior.head,
                proof.merged!,
              );
            } else
              row(
                "conflict",
                driver,
                "Inspect the historical PR and reconcile its original approval and checked head.",
              );
            continue;
          }
        }
        // SK3.1, SK3.2: a stacked claim starts at the top PR's head.
        const top = stackTop?.pull,
          start = (!fresh && old?.start) || top?.head || baseHead;
        const assignment = assign({
          branch,
          // IS4.4: the next claim takes the generation after every claim
          // and release on the issue.
          generation,
          existingHead: existingHead ?? undefined,
          start,
          ...(top && {
            stack: {
              task: stackTop.task,
              branch: top.branch,
              head: top.head,
              url: top.url,
            },
          }),
        });
        attempt = {
          assignment,
          session: c.session ?? "external runner",
          actor: c.login,
          host: c.worker ? "remote" : "local",
          // SK6.3: the claim below, whose release holds this task.
          ...(top && {
            under: storedGeneration(state.tasks[stackTop.task]?.attempt),
          }),
        };
        rec.attempt = attempt;
        claims++;
        flush();
      }
      // MT3.7, §D2: a member's attempt is passive. It follows the lead's
      // attempt ID, and its row, PR and phase come from the lead's row. No
      // request, repair, review or merge starts from it (MT4.2).
      const setLead = leadOf(t.id);
      if (setLead) {
        const la = state.tasks[setLead].attempt!.assignment,
          a = attempt.assignment;
        if (
          canWrite &&
          (a.attempt !== la.attempt ||
            a.branch !== la.branch ||
            a.start !== la.start)
        ) {
          Object.assign(a, {
            attempt: la.attempt,
            branch: la.branch,
            start: la.start,
          });
          flush();
        }
        const follow = () => {
          const own = report.rows.find((r) => r.task === setLead),
            read = rowReads.get(setLead);
          observed = read?.pull ?? null;
          pullUrl = own?.pullUrl;
          checks = own?.checks;
          // MT8.1, MT8.4: a member the set still had to drop doesn't land
          // with a PR that merged first.
          if (state.tasks[setLead].finished)
            return row(
              "conflict",
              driver,
              `${pullUrl ?? "The set's PR"} merged before ${setLead}'s set dropped ${t.id}. Reconcile it with the set.`,
              own?.phase.head,
            );
          row(
            own?.phase.kind ?? "running",
            own?.phase.owner ?? driver,
            `In ${setLead}'s set. ${own?.phase.next ?? ""}`.trim(),
            own?.phase.head,
          );
        };
        // MT9.1, MT9.6: a lead whose row the pass settles after every row
        // is read, such as a base update or a jump, gives its members their
        // rows then, each placed after the rows of its set.
        if (report.rows.some((r) => r.task === setLead)) follow();
        else
          followers.push(() => {
            follow();
            const made = report.rows.pop()!,
              set = [setLead, ...(state.tasks[setLead].members ?? [])];
            report.rows.splice(
              report.rows.findLastIndex((r) => set.includes(r.task)) + 1,
              0,
              made,
            );
          });
        continue;
      }
      // IS6.6: the author owns the repairs and base updates of an adopted PR.
      const adopted = attempt.host === "adopted";
      const holder =
        attempt.host === "local"
          ? `${attempt.actor ?? policy.runner} (${attempt.session})`
          : adopted
            ? attempt.actor!
            : (attempt.run ?? attempt.session ?? driver);
      const controlsAttempt =
        owns(c, attempt) || (attempt.host === "remote" && !!c.worker);
      // An adopted PR with no session lands from the runner or a session
      // allowed to land the task, after the same verification.
      const lands = adopted ? !c.session || landsSet : controlsAttempt;
      const a = attempt.assignment,
        repository = dest.repository,
        // SK3.3, SK3.5: a stacked PR targets the top PR's branch.
        into = pullInto(dest, a);
      // IS5.4: the claim holds while its ref points at its claim commit.
      const held = (at: Attempt) =>
        refs.holds(t.spec, t.id, generationOf(at.assignment), at.claimSha);
      if (!attempt.leaseSha && !storedGeneration(attempt)) {
        if (!canWrite || !(controlsAttempt || adopted)) {
          row("claim", driver, "Reconcile the reserved claim.");
          continue;
        }
        // The claim commit carries the durable attempt ID, so a retry finds
        // it. Never adopt a moved branch. An adopted PR's branch is its own.
        const prev = adopted ? null : hub.ref(repository, a.branch);
        // A fresh claim moves a kept branch with no work up to its start.
        const behind =
          !!prev &&
          !a.existingHead &&
          prev !== a.start &&
          hub.compare(repository, prev, a.start);
        if (prev && !behind && prev !== (a.existingHead ?? a.start)) {
          row("conflict", driver, "Inspect the competing claim branch.");
          continue;
        }
        authorized();
        // IS5.1, IS5.2: a newer live claim holds the task already. An
        // adopted PR's claim names its author and no session (IS6.2).
        const seen = refs.current(t.spec, t.id, rec).current,
          won =
            seen && !seen.released && seen.generation > generationOf(a)
              ? { holder: seen }
              : refs.claim(t.spec, {
                  task: a.task,
                  generation: generationOf(a),
                  ...(!adopted && c.session ? { session: c.session } : {}),
                  attempt: a.attempt,
                  start: a.start,
                  text: taskText(t),
                  login: adopted ? attempt.actor! : c.login,
                  branch: a.branch,
                  at: now,
                });
        if ("holder" in won) {
          // IS4.2: another session holds this generation; this one stands down.
          delete rec.attempt;
          attempt = undefined;
          claims--;
          flush();
          row(
            "conflict",
            won.holder.login,
            `Claimed by @${won.holder.login} in another session.`,
          );
          continue;
        }
        a.generation = won.claim.generation;
        if (!prev && !adopted) hub.createRef(repository, a.branch, a.start);
        else if (behind)
          hub.api(`repos/${repository}/git/refs/heads/${a.branch}`, "PATCH", {
            sha: a.start,
            force: false,
          });
        attempt.claimSha = won.claim.sha;
        attempt.text = won.claim.text;
        // IF4.4, CS7.5: the claim after a hold starts a new attempt from the
        // branch head, on the same branch and PR.
        // IS5.6: so does the claim after a `revised` release.
        const moved = rec.held?.ended ? rec.held.pull : undefined;
        if (rec.held?.ended || rec.revised?.ended) {
          attempt.restart = now;
          delete rec.held;
          delete rec.revised;
        }
        // MT3.2: saved with the claim, so a pass that stops while it claims
        // the members leaves the set for the next pass to record.
        if (!adopted) rec.claiming = now;
        flush();
        report.actions.push(
          adopted
            ? `Adopted PR #${attempt.published!.number} for ${t.id}`
            : `Claimed ${t.id}`,
        );
        // MT1, MT3.1-MT3.3, §D2: the lead's claim takes the next leaves of
        // its list as members, each with its own claim ref in list order.
        // shortcut: an adopted PR's author built it for one task, so it
        // leads no set; let adoption take members if authors ask for it.
        if (!adopted) claimMembers(a);
        // SK6.5: a stacked PR moves to its new base once, after its hold,
        // and its own commits are rebased onto it below.
        if (moved && moved.base !== into.base) {
          attempt.moved = into.base;
          flush();
          try {
            hub.api(`repos/${repository}/pulls/${moved.number}`, "PATCH", {
              base: into.base,
            });
            report.actions.push(
              `Changed the base of PR #${moved.number} to ${into.base} for ${t.id}`,
            );
          } catch (e) {
            if (!(e instanceof GitHubHttpError)) throw e;
            report.actions.push(
              `GitHub refused to change the base of PR #${moved.number}: ${e.message}`,
            );
          }
        }
      }
      if (!held(attempt)) {
        row("conflict", driver, "Inspect the newer claim or explicit handoff.");
        continue;
      }
      if (rec.claiming && canWrite && !claimedSets.has(t.id)) recoverMembers(a);
      // CS7.5, §D4: a stopped run has ended, so a resumed task gets a new
      // attempt on the same branch and claim, which keeps its PR.
      if (attempt.restart && canWrite && controlsAttempt) {
        if (!chosen) {
          // DR1.3: the PR's commands still count while the restart waits.
          observed = hub.observe(into, a.branch, a.start, attempt.published);
          const head = observed?.open ? observed.head : undefined;
          if (observed?.open) {
            pullUrl = observed.url;
            pullCommands(rec, dest.repository, observed);
          }
          if (!halt(head)) row("ready", driver, skip, head);
          continue;
        }
        authorized();
        // PH2.3: a bad hook fails before the restart is spent.
        prompt(t, true, steering(a.start));
        Object.assign(a, {
          attempt: attemptId(),
          existingHead: hub.ref(repository, a.branch) ?? a.existingHead,
        });
        delete attempt.restart;
        delete attempt.ack;
        delete attempt.run;
        delete attempt.providerWait;
        delete attempt.retries;
        attempt.requested = now;
        // CS7.4: steers handled while the task was stopped go with it.
        const round = rec.steers?.length
          ? steerRound(a.existingHead ?? a.start)
          : undefined;
        if (round) feedback = round.sources;
        flush();
        let next = `${round ? `${round.finding}. ` : ""}Continue the task on its branch and PR.`;
        if (attempt.host === "local") {
          attempt.ack = now;
          report.assignments.push(entry(a, true, round));
        } else {
          const result = hear(
            c.worker!.call("dispatch", entry(a, true, round), undefined, round),
          );
          if (result.state === "accepted") {
            attempt.ack = now;
            attempt.run = result.id;
            attempt.providerWait = result.wait;
          } else next = result.detail ?? "Look up the restarted attempt.";
        }
        flush();
        report.actions.push(`Restarted ${t.id}`);
        row(
          !attempt.ack ? "dispatch-unknown" : round ? "repair" : "running",
          // A remote restart is owned by its new run.
          attempt.run ?? holder,
          next,
          undefined,
          attempt.requested,
        );
        continue;
      }
      let prBranch = a.branch,
        pull = hub.observe(into, prBranch, a.start, attempt.published);
      // SK4.7, SK4.8: a branch GitHub rebased after the PR below landed, or a
      // stack conflict round rebased, no longer holds the claim start, so an
      // unbound PR is found from the head it was rebased onto. A PR a pass
      // saw before may sit on the head of the branch below it, which GitHub
      // rebased too.
      const sent = attempt.repair?.sources?.[0],
        onto =
          (a.stack && done.get(a.stack.task)?.commit) ||
          (attempt.rebaseConflict && sent?.kind === "conflict" && sent.base) ||
          (!pull && attempt.seen && hub.ref(repository, into.base));
      if (!pull && onto) pull = hub.observe(into, prBranch, onto);
      // BU8.6: a person may close the claim branch's PR and rebuild it on
      // `<branch>-<n>`. A merged rebuild is the landing, and one open rebuild
      // is the task's PR. observe keeps only PRs that extend this claim's start.
      if (pull && !pull.open && !pull.merged && !attempt.published) {
        const found = hub.rebuilds(into, a.branch).flatMap((b) => {
            const p = hub.observe(into, b, a.start);
            return p && (p.open || p.merged) ? [{ b, p }] : [];
          }),
          merged = found.filter((f) => f.p.merged),
          pick = merged.length ? merged : found;
        if (pick.length > 1) {
          row(
            "conflict",
            driver,
            `${pick.map((f) => f.p.url).join(" and ")} each rebuild ${pull.url}; close all but one.`,
            pull.head,
          );
          continue;
        }
        if (pick[0]) ({ b: prBranch, p: pull } = pick[0]);
      }
      // IS6.3: another PR from the task's branch doesn't take a claimed task.
      // A PR by the holder of a local claim with none yet becomes its PR.
      // A remote host may publish from a fork, so its PR counts only once
      // the host names it.
      const rivals =
        pull?.merged || (attempt.host === "remote" && !pull)
          ? []
          : taskPulls(dest, t).filter(
              (p) =>
                p.number !== (pull?.number ?? attempt!.published?.number) &&
                !(same(p.repo, repository) && p.branch === a.branch),
            );
      if (
        rivals.length === 1 &&
        !pull &&
        !attempt.published &&
        attempt.host === "local" &&
        same(rivals[0].author, attempt.actor) &&
        canWrite
      ) {
        const { number, repo: from, branch, head } = rivals[0];
        attempt.published = { number, repo: from, branch, head };
        flush();
        pull = hub.observe(into, a.branch, a.start, attempt.published);
        report.actions.push(`Adopted ${rivals[0].url} for ${t.id}`);
      } else if (rivals.length) {
        row(
          "conflict",
          driver,
          `${rivals.map((p) => `${p.url} by @${p.author}`).join(", ")} ${rivals.length > 1 ? "are" : "is"} from the task's branch, but ${attempt.actor ? `@${attempt.actor}` : holder} holds the task${pull ? ` with ${pull.url}` : ""}.`,
          pull?.head,
        );
        continue;
      }
      const changedPublishedHead = !!(
        pull &&
        attempt.published &&
        pull.head !== attempt.published.head
      );
      if (
        (!pull || changedPublishedHead) &&
        canWrite &&
        c.worker &&
        attempt.host === "remote" &&
        attempt.ack &&
        attempt.run
      ) {
        const reply = hear(c.worker.call("lookup", a, attempt.run));
        if (reply.state === "failed") {
          row(
            "configuration",
            attempt.run,
            reply.detail ?? "Inspect the failed host task.",
          );
          continue;
        }
        if (reply.state === "accepted") {
          if (reply.id !== attempt.run)
            throw Error("The worker returned a different bound run.");
          attempt.providerWait = reply.wait;
          if (
            reply.publication &&
            dest.publication === "auto" &&
            !attempt.publishRequests?.[reply.publication]
          ) {
            authorized();
            (attempt.publishRequests ??= {})[reply.publication] = now;
            flush();
            const update = c.worker.call(reply.publication, a, attempt.run);
            if (update.state === "failed") {
              row(
                "configuration",
                attempt.run,
                update.detail ?? "Inspect the upstream publication.",
              );
              continue;
            }
            if (update.pullUrl) reply.pullUrl = update.pullUrl;
            report.actions.push(`Requested ${reply.publication} for ${t.id}`);
          }
          if (reply.pullUrl) {
            const candidate = hub.published(into, reply.pullUrl);
            if (
              attempt.published &&
              attempt.published.number !== candidate.number
            )
              throw Error("The host changed the bound PR.");
            const claim = hub.ref(repository, a.branch);
            if (!claim || !hub.compare(repository, claim, candidate.head))
              throw Error("Published work does not extend the claim branch.");
            if (claim !== candidate.head) {
              if (!held(attempt))
                throw Error(
                  "Claim changed before adopting the published head.",
                );
              hub.api(
                `repos/${repository}/git/refs/heads/${a.branch}`,
                "PATCH",
                {
                  sha: candidate.head,
                  force: false,
                },
              );
            }
            attempt.published = candidate;
            pull = hub.observe(into, a.branch, a.start, candidate);
            flush();
          }
        }
      }
      pullUrl = pull?.url;
      observed = pull;
      // MT5.4, MT5.5, MT10.3: the set's listed tasks come from the body the
      // open PR read returned, at no call. A writing pass records when it
      // first read a changed list.
      if (rec.members && pull?.open) {
        const set = [t.id, ...rec.members],
          listed = listedTasks(pull.body, set);
        if (canWrite && listed.join() !== (rec.listing ?? set).join()) {
          rec.listed = now;
          rec.listing = listed;
          flush();
        }
      }
      // MT9.3: the members the merged PR lands with the lead.
      let landsWith: string[] = [];
      // MT7, MT8, §D5: a set gets shorter only from its end, as its PR body
      // says. A heading that names no task of the plan or the set is no task.
      // A lead whose set dropped every member still checks its body (MT7.3).
      if (
        (rec.members?.length || dropped(a).length) &&
        pull &&
        (pull.open || pull.merged)
      ) {
        if (canWrite && chosen && pull.open && rec.members) rejoin(a);
        const set = [t.id, ...(rec.members ?? [])],
          headings = listedTasks(pull.body, set),
          body = headings.filter((id) => byId.has(id) || set.includes(id));
        // MT7.3: the body leaves out the lead, skips a member, or names a
        // task outside the set. Headings that name no task at all list no
        // lead either; only a body with no heading lists the set (MT5.4).
        if (!body.length || body.some((id, i) => id !== set[i])) {
          row(
            "conflict",
            driver,
            `The body of ${pull.url} lists ${headings.map((id) => `\`${id}\``).join(", ")}, but ${t.id}'s set is ${set.map((id) => `\`${id}\``).join(", ")}. List the lead and the members after it in order, leaving out only the last ones.`,
            pull.head,
          );
          continue;
        }
        // MT7.2: each member the body leaves out is released `dropped`.
        const left = set.slice(body.length);
        if (left.length && canWrite) {
          authorized();
          for (const id of left) dropMember(id);
          if (body.length > 1) rec.members = body.slice(1);
          else delete rec.members;
          flush();
          report.actions.push(`Dropped ${left.join(", ")} from ${t.id}'s set`);
        }
        let kept = body.slice(1),
          drop = dropFrom(t.id, kept);
        // MT8.4: a removed member with no commit on the branch has nothing
        // to revert, so it goes at once. Once a round went, the drop waits
        // for the body, with no read of the commits.
        let messages: string[] | undefined;
        const named = (id: string) => {
          messages ??= hub.commitMessages(repository, a.start, pull!.head);
          const word = new RegExp(
            `(^|[^\\w-])${id.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}([^\\w-]|$)`,
          );
          return messages.some((m) => word.test(m));
        };
        while (
          drop?.why === "removed" &&
          !attempt.repairs?.[hash(`members ${drop.tasks.join(" ")}`)] &&
          !named(drop.tasks[0])
        ) {
          const id = drop.tasks[0];
          if (canWrite) {
            authorized();
            dropMember(id);
            rec.members = rec.members?.filter((x) => x !== id);
            if (!rec.members?.length) delete rec.members;
            flush();
          }
          kept = kept.filter((x) => x !== id);
          drop = dropFrom(t.id, kept);
        }
        // A stopped set's row ended above, before its PR read (CS7.2).
        if (drop && pull.open) {
          const [first] = drop.tasks,
            list = drop.tasks.join(", "),
            why =
              drop.why === "removed"
                ? `A revision removed ${first}`
                : drop.why === "lost"
                  ? `${first} lost its claim, and the set can't claim it again`
                  : `A revision gave ${first} a prerequisite outside the set: ${outside(first, [t.id, ...kept]).join(", ")}`,
            finding = `${why}. Drop ${list} from ${t.id}'s set: revert each commit you made for ${drop.tasks.length > 1 ? "them" : "it"} with \`git revert\`, remove ${drop.tasks.length > 1 ? "their headings" : "its heading"} from the body of ${pull.url}, finish the tasks before ${first} and push without force`,
            round = membersRound(drop.tasks, finding, pull);
          feedback = round?.sources;
          if (round?.sent === false)
            row(
              "repair-failed",
              driver,
              round.detail ??
                runnerDetail() ??
                `Inspect the unacknowledged members round for ${pull.url}.`,
              pull.head,
            );
          else {
            if (round && canWrite && owns(c, attempt))
              report.assignments.push(entry(a, false, round));
            // MT8.1: until the drop, the PR waits as a held task's PR does.
            row(
              drop.why === "blocked" ? "prerequisites" : "repair",
              round ? holder : driver,
              round
                ? `${finding}.`
                : `${why}. Send ${holder} a round that drops ${list} on a writing pass.`,
              pull.head,
            );
          }
          continue;
        }
        landsWith = kept.filter((id) => !drop?.tasks.includes(id));
      }
      // SK3.4: a writing pass links the stacked PR above the top PR, once per
      // PR, reading membership from the PR reads this pass made.
      const stacked = into !== dest,
        top = stacked ? rowReads.get(a.stack!.task)?.pull : undefined;
      if (
        stacked &&
        canWrite &&
        chosen &&
        pull?.open &&
        !pull.stack &&
        top &&
        attempt.linked?.number !== pull.number
      ) {
        attempt.linked = { number: pull.number, at: now };
        flush();
        try {
          hub.linkStack(repository, top, pull.number);
          report.actions.push(`Linked ${pull.url} above ${top.url}`);
        } catch (e) {
          if (!(e instanceof GitHubHttpError)) throw e;
          report.actions.push(
            `GitHub refused to link ${pull.url} above ${top.url}: ${e.message}`,
          );
        }
      }
      // SK4.5: a PR in a stack, the bottom included, moves only by rebase.
      // SK6.5: so does a PR whose base changed after a hold.
      const inStack = stacked || !!pull?.stack || !!attempt.moved;
      // SK6.5: a PR moved onto a new base after a hold rebases its own
      // commits, from its start, onto that base alone, as a one-PR stack,
      // once per pair of heads. Its next pass finds it holding the base.
      if (
        attempt.moved &&
        pull?.open &&
        pull.baseHead &&
        canWrite &&
        chosen &&
        controlsAttempt
      ) {
        const key = hash(`${pull.baseHead} ${pull.branch}@${pull.head}`),
          open = attempt.repair?.head === pull.head && !attempt.repair.closed;
        if (!pull.behind) {
          delete attempt.moved;
          flush();
        } else if (!open && attempt.rebase !== key)
          moves.push({
            key,
            repository,
            members: [
              {
                task: t.id,
                repository,
                attempt,
                pull: {
                  ...pull,
                  stack: pull.stack ?? {
                    number: 0,
                    position: 1,
                    size: 1,
                    base: into.base,
                  },
                },
              },
            ],
            rebase: {
              base: into.base,
              baseHead: pull.baseHead,
              bottom: true,
              from: a.start,
              branches: [{ branch: pull.branch, head: pull.head }],
            },
          });
      }
      // SK4.8: a branch GitHub rebased after the PR below landed, or a stack
      // conflict round rebased, starts at the head it was rebased onto, read
      // from GitHub. Any other rewritten head that holds its base, such as
      // one GitHub rebased onto a PR below that didn't land, or a PR GitHub
      // left in no stack, starts at the base head it holds.
      if (
        (inStack || !!a.stack) &&
        pull?.open &&
        !pull.incorporated &&
        canWrite
      ) {
        const landed = a.stack && done.get(a.stack.task)?.commit,
          round = attempt.repair,
          sent = round?.sources?.[0],
          onto =
            landed && hub.compare(repository, landed, pull.head)
              ? landed
              : sent?.kind === "conflict" &&
                  sent.url === pull.url &&
                  round!.head !== pull.head &&
                  sent.base &&
                  hub.compare(repository, sent.base, pull.head)
                ? sent.base
                : // Not incorporated, yet holding its base and past its start,
                  // so the head no longer contains its start.
                  pull.baseHead && !pull.behind && pull.head !== a.start
                  ? pull.baseHead
                  : undefined;
        if (onto) {
          a.start = onto;
          pull.incorporated = !pull.behind && pull.head !== onto;
          flush();
          report.actions.push(
            `Recorded ${onto} as the start of ${t.id}'s rebased ${pull.url}`,
          );
        }
      }
      // SK7.4, SK7.7: the head before this one and the start it was built
      // on, whoever replaced it: Avoozl's stack rebase (SK4.3), a conflict
      // round (SK4.4) or GitHub after the PR below landed (SK4.7). A
      // rewritten head's own change is measured against that start.
      if (
        (inStack || !!a.stack) &&
        pull?.open &&
        canWrite &&
        attempt.seen?.head !== pull.head
      ) {
        if (attempt.seen) attempt.prior = attempt.seen;
        attempt.seen = { head: pull.head, start: a.start };
        flush();
      }
      // SK7.4, SK7.7: the PR's newest force push, read once a row. Only a
      // stack rebase, its conflict round or GitHub's rebase after a landing
      // force pushes.
      let forced: ReturnType<GitHub["forcePushed"]> | undefined;
      // SK7.7: a writing pass asks each reviewer whose approval of the head
      // the push replaced was dismissed to review again, once per head.
      // Only a PR in a stack, once stacked, or moved after a hold has a
      // prior head.
      const stale = pull?.open && attempt.prior ? pull.stale : [];
      if (
        canWrite &&
        chosen &&
        stale?.length &&
        attempt.rerequested !== pull!.head
      ) {
        const p = pull!;
        attempt.rerequested = p.head;
        flush();
        forced = hub.forcePushed(repository, p.number);
        const again = [
          ...new Set(
            stale.flatMap((r) =>
              forced?.after === p.head &&
              r.head === forced.before &&
              !p.reviewers.includes(r.login)
                ? [r.login]
                : [],
            ),
          ),
        ];
        if (again.length)
          try {
            hub.api(
              `repos/${repository}/pulls/${p.number}/requested_reviewers`,
              "POST",
              { reviewers: again },
            );
            report.actions.push(
              `Requested review again from ${again.join(", ")} on ${p.url}`,
            );
          } catch (e) {
            if (!(e instanceof GitHubHttpError)) throw e;
            report.actions.push(
              `GitHub refused to request review on ${p.url}: ${e.message}`,
            );
          }
      }
      // SK4.1: the stack step after every PR read sees this PR.
      if (
        inStack &&
        pull?.open &&
        pull.stack &&
        chosen &&
        controlsAttempt &&
        !attempt.moved
      )
        stackMembers.push({
          task: t.id,
          repository,
          attempt,
          pull: { ...pull, stack: pull.stack },
        });
      const workflow =
        !adopted &&
        !inStack &&
        workflowUpdates(policy, dest, attempt.published?.repo);
      const considerUpdate = (p: PullFact) => {
        if (!workflow || !c.onUpdateCandidate || !chosen) return;
        const candidate = updateCandidate(dest, p, false);
        if (
          candidate &&
          (!p.behind ||
            (p.head !== a.start && hub.compare(repository, a.start, p.head)))
        )
          c.onUpdateCandidate(candidate);
      };
      // An adopted PR's author pushes to it, so its head is the PR's head.
      if (
        pull &&
        attempt.published &&
        attempt.host !== "remote" &&
        pull.head !== attempt.published.head &&
        canWrite
      ) {
        attempt.published.head = pull.head;
        flush();
      }
      if (
        pull &&
        attempt.published &&
        attempt.host === "remote" &&
        pull.head !== attempt.published.head
      ) {
        // A branch update can start CI before the host confirms the new head.
        if (!pull.behind) considerUpdate(pull);
        row(
          "conflict",
          driver,
          "Wait for the bound host to confirm the updated published head.",
          pull.head,
        );
        continue;
      }
      // SK5.7: a stacked PR merged into a branch other than the stack's base
      // is no landing.
      if (pull?.merged && stacked && pull.base !== dest.base) {
        row(
          "conflict",
          driver,
          `${pull.url} merged into ${pull.base ?? into.base}, not ${dest.base}, so it isn't a landing. Inspect it.`,
          pull.head,
        );
        continue;
      }
      // SK5.4: in a stack merge, the squash commit of the PR below is this
      // squash commit's first parent, and holding that PR's head holds it.
      // A PR below verified on an earlier pass reads no PR, so its receipt
      // gives its squash commit and head.
      const read = a.stack && rowReads.get(a.stack.task)?.pull,
        beneath = read ?? (a.stack && done.get(a.stack.task));
      if (
        pull?.merged &&
        !pull.incorporated &&
        beneath?.commit &&
        pull.baseHead === beneath.commit &&
        hub.compare(repository, beneath.head, pull.head)
      )
        pull = {
          ...pull,
          behind: false,
          incorporated:
            pull.head !== a.start &&
            hub.compare(repository, a.start, pull.head),
        };
      // MQ25.3: a member of a train the queue merged lands only through the
      // train's verification after the loop, even when GitHub marks its own
      // PR merged. MQ25.6: a person's merge of a member breaks the train.
      const rider = riders.get(t.id),
        member = rider?.[1].members.find((m) => m.task === t.id);
      if (rider && member && pull?.number === member.number) {
        const [key, tr] = rider,
          tp = trainPull(key, tr, dest);
        if (tp?.merged) {
          keep = true;
          const p = pull;
          trainLandings.set(key, [
            ...(trainLandings.get(key) ?? []),
            {
              task: t.id,
              dest,
              start: a.start,
              pull: p,
              slot: slot(),
              // MT9.3: a set member's tasks land from the same proof.
              land: (proof) => {
                const evidence: Evidence = {
                  ...receipt(t.id, repository, proof),
                  member: { url: p.url, head: p.head },
                };
                done.set(t.id, evidence);
                rec.finished = evidence;
                for (const id of landsWith) {
                  const own = { ...evidence, task: id };
                  done.set(id, own);
                  state.tasks[id].finished = own;
                }
              },
              after: () => {
                if (!rec.issue) return;
                hub.updateIssue(repo, rec.issue, {
                  state: "closed",
                  state_reason: "completed",
                });
                rec.issueClosed = true;
              },
              show: (kind, next) =>
                row(kind, driver, next, p.head, tp.merged ?? undefined),
            },
          ]);
          continue;
        }
        if (pull.merged) trainBreaks.set(key, `${pull.url} merged on its own`);
      }
      if (pull?.merged) {
        const verdict = verifyLanding(
            hub,
            dest,
            a.start,
            pull,
            policy.runner,
            attempt.armed?.head ??
              attempt.enqueue?.head ??
              // SK5.4: a stack merge records the heads of every PR it lands
              // on the attempt of the PR it named.
              (plan.tasks.some((o) =>
                state.tasks[o.id]?.attempt?.stackMerge?.heads.includes(
                  pull!.head,
                ),
              )
                ? pull.head
                : undefined),
          ),
          proof = verdict.proof;
        // MQ7.4: the proof names the queue's enqueuer as the merger.
        if (!proof || !signed(proof)) {
          // MQ7.1: the recorded head outlives the merge until it verifies.
          keep = true;
          row(
            verdict.wait ? "checks" : "conflict",
            driver,
            proof
              ? `Inspect ${pull.url}, merged without a human sign-off of ${t.authors!.join(", ")}.`
              : verdict.reason!,
            pull.head,
          );
          continue;
        }
        const evidence = receipt(t.id, repository, proof);
        done.set(t.id, evidence);
        rec.finished = evidence;
        // MT9.3: each member the merged body lists and the set keeps lands
        // from the lead's proof, in the same state write.
        for (const id of landsWith) {
          const own = receipt(id, repository, proof);
          done.set(id, own);
          state.tasks[id].finished = own;
        }
        if (canWrite) {
          flush();
          if (rec.issue) {
            hub.updateIssue(repo, rec.issue, {
              state: "closed",
              state_reason: "completed",
            });
            rec.issueClosed = true;
          }
          report.actions.push(`Verified ${pull.url}`);
        }
        row(
          "done",
          driver,
          proof.acceptedBy
            ? `Accepted ${proof.acceptedBy}'s merge${proof.unmet ? ` without ${proof.unmet.map((u) => `\`${u}\``).join(", ")}` : ""}.`
            : "Verified merge.",
          pull.head,
          pull.merged,
        );
        continue;
      }
      if (pull) {
        rec.events ??= {};
        rec.events[pull.head] = {
          opened: pull.created,
          checkQueued: pull.queueAt,
          checkStarted: pull.startAt,
          checkFinished: pull.finishAt,
          reviewReceived: pull.reviewAt,
        };
        if (!pull.open) {
          row(
            "conflict",
            driver,
            "Inspect the closed, unmerged PR.",
            pull.head,
          );
          continue;
        }
        const at = attempt,
          line = `${repository}:${dest.base}`.toLowerCase(),
          // DR1.4: only a selected leaf lands, and only as `--land` allows.
          landable =
            chosen &&
            dest.landing !== "human" &&
            !(adopted && !lands) &&
            !(at.host === "local" && !(owns(c, at) && landsSet)),
          armable = () =>
            canWrite && lands && landable && covered(hub, dest, rules);
        // IS6.7: a PR that closes its spec issue doesn't land.
        const closesSpec = (p: PullFact) =>
          closedIssues(
            p.body,
            repository,
            repo,
            chain.flatMap((n) => specIssues.get(n)?.number ?? []),
          );
        // BU8.6: a conflict round belongs to the PR it was sent for, so a
        // rebuild on `<branch>-<n>` isn't held by the closed PR's round.
        const lastConflict = (p: PullFact) =>
          Object.values(at.repairs ?? {})
            .filter(
              (r) =>
                r.sources?.[0]?.kind === "conflict" &&
                r.sources[0].url === p.url,
            )
            .sort((x, y) => x.at.localeCompare(y.at))
            .at(-1);
        // BU3.2-BU3.3: a head after a conflict round lands only when it holds
        // the round's base head and the worker explained it after the push.
        const unresolvedConflict = (p: PullFact) => {
          const round = lastConflict(p);
          const sent = round?.sources![0],
            writer = at.actor ?? c.login;
          if (!round || !sent) return undefined;
          const why =
            !sent.base || !hub.compare(repository, sent.base, p.head)
              ? `doesn't contain ${sent.name} at ${sent.base}`
              : !hub.resolution(
                    repository,
                    p.number,
                    round.head,
                    p.head,
                    writer,
                  )
                ? `has no resolution comment from @${writer} after the push`
                : undefined;
          return (
            why &&
            `${p.url} at ${p.head} ${why}. Conflict round for ${sent.name} at ${sent.base} on ${round.head}: ${sent.paths?.join(", ") || "no listed path"}.`
          );
        };
        // BU9.1-BU9.5, §D7: a person's merge accepts a missing base, so on a
        // squash or rebase base with no strict rule, a clean PR that meets
        // every other human-merge condition keeps its head.
        const leftForMerge = (p: PullFact) => {
          // A failed check sends a repair first.
          if (
            dest.landing !== "human" ||
            dest.method === "merge" ||
            !p.behind ||
            // A conflict goes to BU2, or to a read that can't send a round.
            p.mergeable === false ||
            p.draft ||
            p.changes ||
            !p.reviewed ||
            // As IF4.5 and the branch updater: the gate only mirrors the row.
            p.missing.some((n) => n !== "avoozl/gate") ||
            !signed(p) ||
            unresolvedConflict(p) ||
            closesSpec(p).length
          )
            return false;
          if (!strictRules.has(line))
            strictRules.set(line, hub.strictRule(repository, dest.base));
          return !strictRules.get(line);
        };
        // BU6: GitHub merges an up-to-date head once its required checks
        // pass, pinned to the head this pass checked. Returns whether
        // auto-merge is on, or "off" when a person turned it off on this head.
        let refusal = "";
        const arm = (p: PullFact): boolean | "off" => {
          if (!armable() || !p.id) return false;
          if (at.armed?.head === p.head) return p.autoMerge || "off";
          authorized();
          if (at.armed && p.autoMerge) hub.disarmMerge(at.armed.id);
          at.armed = {
            head: p.head,
            id: p.id,
            at: now,
            number: p.number,
            url: p.url,
          };
          flush();
          try {
            hub.armMerge(dest, p);
          } catch (e) {
            if (!(e instanceof GitHubHttpError)) throw e;
            delete at.armed;
            flush();
            refusal = ` GitHub refused auto-merge: ${e.message}`;
            return false;
          }
          report.actions.push(`Turned on auto-merge for ${t.id}`);
          return true;
        };
        // MQ11.1-MQ11.3, MQ12.4, MQ16.1: the jump `p` could make into its
        // queue base, at `position` when queued. Its own checks pass before
        // it lands (MQ12.3), so a failing base check is one its head fixes
        // when the head holds the base head or changes a workflow.
        const redFor = (p: PullFact) => {
          const base = p.baseHead,
            check = base ? redOn(dest, base)[0] : undefined;
          return base &&
            check &&
            (!p.behind ||
              hub
                .changedPaths(repository, base, p.head)
                .some((f) => f.startsWith(".github/workflows/")))
            ? { check, baseHead: base }
            : undefined;
        };
        // MT9.6, §D6, MQ21.5: a set's tag and waiting tasks are those of any
        // of its tasks, leaving out its own.
        const set = [t.id, ...landsWith],
          ciSpeed = () => set.some((id) => isCiSpeed(byId.get(id)!.title));
        const jumpCase = (p: PullFact, position?: number) => {
          if (
            dest.queueJump === "off" ||
            at.jump?.head === p.head ||
            inStack ||
            !queueOf(dest)
          )
            return;
          const red = redFor(p),
            tagged = ciSpeed(),
            wait = waiting(set),
            threshold = dest.queueJumpUnblocks ?? defaultQueueJumpUnblocks;
          // §D7: a PR with no reason needs no read of the queue's entries.
          if (!red && !tagged && wait < threshold) return;
          // MQ11.3: a jump past no entry changes nothing.
          const moved = passed(entriesOf(dest), position);
          if (!moved.ahead) return;
          return jumpReason({
            number: p.number,
            ...moved,
            ...(red ? { red } : {}),
            ciSpeed: tagged,
            waiting: wait,
            threshold,
          });
        };
        // MQ12.3: the gate, where the base requires it, passed on the head.
        const gateGreen = (p: PullFact) =>
          !hub.gateRule(repository, dest.base) ||
          hub.gateStatus(repository, p.head) === "success";
        // CS1.1, CS8.3: one paged read of each open task PR's conversation.
        pullCommands(rec, dest.repository, pull);
        // CS7.2: a stop posted on the task's own PR holds it from here.
        if (halt(pull.head)) continue;
        // IS5.6, RL2.5: a lens verdict posted before a `revised` claim judged
        // the old text, so that lens runs again for the new text. MT6.6,
        // §D4: one posted before a set's `listed` time judged another list
        // of tasks, even on the same head.
        const judged = lensSince(rec);
        if (judged) {
          const stale = Object.entries(pull.lensAt ?? {}).flatMap(([n, t]) =>
            Date.parse(t) < judged ? [n] : [],
          );
          if (stale.length)
            Object.assign(pull, {
              missing: [...new Set([...pull.missing, ...stale])],
              failed: pull.failed.filter((n) => !stale.includes(n)),
              // A review source is named for a login, which has no `/`.
              sources: pull.sources?.filter((s) => !stale.includes(s.name)),
            });
        }
        feedback = pull.sources;
        checks = pull.checkEvidence;
        const prior = Object.values(attempt.repairs ?? {});
        const reviews = (feedback ?? []).filter(
          (source) => source.kind === "review",
        );
        // After a worker receives a review and pushes another head, GitHub
        // keeps that review open until the reviewer acts on the updated PR.
        const actionable = reviews.filter(
          (source) =>
            source.head === pull.head ||
            !prior.some(
              (repair) =>
                repair.sent !== false &&
                repair.head !== pull.head &&
                repair.sources?.some((sent) => sent.url === source.url),
            ),
        );
        // MT6.5, §D4: at a set's cap, with no steer of the lead's own, the
        // first member a steer names, in list order, drops with each member
        // after it in one `members` round, so that steer isn't a comment.
        const members = inLead(),
          capSteer = members
            .map((id) => rec.steers?.find((s) => s.task === id))
            .find((s) => !!s),
          capDrop =
            !!capSteer &&
            !rec.steers!.some((s) => !s.task) &&
            (dest.reviewRounds ?? defaultReviewRounds) > 0 &&
            reviewRounds(attempt) >=
              (dest.reviewRounds ?? defaultReviewRounds) &&
            (pull.failed.some(lensFailure) ||
              actionable.length > 0 ||
              (pull.changes && !reviews.length));
        // CS5.2: waiting steers go in this head's round with any failed
        // checks or requested changes, without waiting for a new head.
        const steers = steering(pull.head, capDrop),
          found =
            pull.failed.length ||
            actionable.length ||
            (pull.changes && !reviews.length);
        const steered = lastSteer(attempt);
        const steeringOpen =
          steered && !steered.closed && steered.head === pull.head;
        // BU9.2: the workflow's updater never gets a PR left for a merge.
        if (
          !steers.length &&
          !steeringOpen &&
          !actionable.length &&
          !leftForMerge(pull)
        )
          considerUpdate(pull);
        if (found || steers.length) {
          const reported = found
            ? [
                ...(pull.failed.length
                  ? [`Failed checks: ${[...pull.failed].sort().join(", ")}`]
                  : []),
                ...actionable.map(
                  (source) =>
                    `Changes requested by ${source.name} (${source.url})`,
                ),
              ].join(". ") || "Changes requested"
            : "";
          let finding = [reported, ...steers.map(steerLine)]
            .filter(Boolean)
            .join(". ");
          if (steers.length) feedback = [...(feedback ?? []), ...steers];
          // A round keeps the key of what GitHub reported, so a later pass on
          // the same head doesn't send those findings again. CS5.5: a round of
          // only steers has a key no later finding repeats. RL4.3: a failed
          // lens keys on its review link, so each new verdict is its own round.
          // shortcut: a lens round open when this keying shipped is sent once
          // more on its head; drop this note once no such round remains.
          const lensLinks = (feedback ?? []).flatMap((s) =>
              s.kind === "check" && lensFailure(s.name) ? [s.url] : [],
            ),
            key = hash([reported || finding, ...lensLinks].join(" ")),
            old =
              attempt.repairs?.[key] ??
              (attempt.repair?.key === key ? attempt.repair : undefined);
          const repeat =
            prior.find(
              (repair) =>
                repair.head !== pull.head &&
                repair.sources?.some(
                  (source) =>
                    source.kind === "check" &&
                    !lensFailure(source.name) &&
                    pull.failed.includes(source.name),
                ),
            ) ?? (old && old.head !== pull.head ? old : undefined);
          if (repeat) {
            row(
              "repair-failed",
              driver,
              `${finding} on ${repeat.head} and ${pull.head}. Inspect ${pull.url}.`,
              pull.head,
            );
            continue;
          }
          // RL4.3-RL4.5: past the cap no review round goes to the worker. The
          // PR holds with the unmet findings until the driver steers one more
          // round, accepts the lens verdict, or splits or drops the work.
          const cap = dest.reviewRounds ?? defaultReviewRounds,
            used = reviewRounds(attempt);
          // MT6.5, §D4: at a set's cap, the first member a steer names, with
          // each member after it, drops in one `members` round. The round
          // carries the review findings, so it counts as a review round.
          const cut = capDrop ? members.indexOf(capSteer!.task!) : -1,
            drop =
              cut < 0
                ? undefined
                : { name: capSteer!.name, url: capSteer!.url };
          if (
            !old &&
            !steers.length &&
            cap > 0 &&
            used >= cap &&
            (pull.failed.some(lensFailure) ||
              actionable.length ||
              (pull.changes && !reviews.length))
          ) {
            if (!drop) {
              const dropRule = members.length
                ? ` To drop a member and the members after it, post \`/avoozl steer MEMBER\` naming one of ${members.map((id) => `\`${id}\``).join(", ")}.`
                : "";
              row(
                "review-cap",
                driver,
                `${reported}. ${pull.url} used ${used} of ${cap} review rounds, so no round goes to its worker. Rule on it: post \`/avoozl steer ${t.id}\` on the PR for one more round, accept a lens verdict with \`avoozl review ${t.id} --lens ID --head ${pull.head} --verdict accept --body FILE\`, or split the rest into a spec task or drop it.${dropRule}`,
                pull.head,
              );
              continue;
            }
            const tasks = members.slice(cut);
            feedback = [
              ...(feedback ?? []),
              { kind: "members", ...drop, head: pull.head, tasks },
            ];
            finding = `${finding}. Drop ${tasks.map((id) => `\`${id}\``).join(", ")} from the set as ${drop.name} steered (${drop.url}): revert each commit for them with git revert, remove their headings from the PR body, and finish the tasks before them`;
          }
          if (!chosen) {
            row("repair", holder, `${finding}. ${skip}`, pull.head);
            continue;
          }
          let current = old ?? attempt.repair;
          if (canWrite && (!old || steers.length) && controlsAttempt) {
            // PH2.3: a bad hook fails before the round is stored.
            // A run the host proves gone gets the round as a dispatch.
            prompt(t, attempt.host === "remote" && steers.length > 0, feedback);
            const repair: Repair = {
              key,
              finding,
              sources: feedback,
              head: pull.head,
              at: now,
              attempt: attemptId(),
            };
            if (attempt.host === "remote") repair.sent = false;
            current = attempt.repair = (attempt.repairs ??= {})[key] = repair;
            delete rec.steers;
            flush();
            if (c.worker && attempt.host === "remote")
              sendRound(repair, pull.head, steers.length > 0);
            report.actions.push(`Requested repair for ${t.id}`);
          }
          if (current?.sent === false) {
            row(
              "repair-failed",
              driver,
              current.detail ??
                runnerDetail() ??
                `Inspect the unacknowledged repair for ${pull.url}.`,
              pull.head,
            );
            continue;
          }
          if (canWrite && owns(c, attempt))
            report.assignments.push(entry(a, false, current));
          row(
            "repair",
            holder,
            `${finding}. Repair ${pull.url} on its existing branch. ${(
              feedback ?? []
            )
              .filter((source) => source.kind === "check")
              .map((source) => source.url)
              .join(" ")}`.trim(),
            pull.head,
          );
          continue;
        }
        // CS6.1-CS6.3: a steering round holds landing, and keeps auto-merge
        // off, until the PR head moves or a lookup shows the run ended its
        // turn or is gone. A closed round never holds again.
        if (steeringOpen) {
          const reply = runnerReply();
          if (
            steered.sent !== false &&
            (reply?.state === "not-started" || reply?.wait === "human")
          ) {
            if (canWrite) {
              steered.closed = now;
              flush();
            }
          } else {
            feedback = steered.sources;
            if (steered.sent === false)
              row(
                "repair-failed",
                driver,
                steered.detail ??
                  detail ??
                  `Inspect the unacknowledged steering round for ${pull.url}.`,
                pull.head,
              );
            // CS6.4: the held row is `repair` and names the PR.
            else
              row(
                "repair",
                holder,
                `Landing of ${pull.url} waits for the worker to push for the steering or end its turn.`,
                pull.head,
              );
            continue;
          }
        }
        // SK3.6, SK5.5: a stacked head holds its base when it contains the
        // head of the PR below. Until it does, it waits for a stack rebase,
        // and no update-branch or merge round goes to it (SK4.5).
        // SK4.4: a stack rebase that stopped on this branch sends its conflict
        // round through BU2 to BU4.
        const rebaseStopped =
          inStack &&
          attempt.rebaseConflict?.pair === `${pull.head}..${pull.baseHead}`;
        if (inStack && pull.behind && !rebaseStopped) {
          row(
            "base-update",
            driver,
            stacked
              ? `${pull.url} at ${pull.head} doesn't contain ${a.stack!.branch} at ${pull.baseHead}, the head of ${a.stack!.task}'s PR below it. It waits for a stack rebase.`
              : `${pull.url} at ${pull.head} doesn't contain ${dest.base} at ${pull.baseHead}. It waits for a stack rebase.`,
            pull.head,
          );
          continue;
        }
        // MQ1.1: only a behind PR needs the rule here, to decide its update.
        // MQ1.3 holds a refused rule where the pass would write to land.
        const queue = pull.behind ? queueOf(dest) : undefined;
        // MQ2.1: the queue tests a clean head on the base, so it needs no
        // update. A conflict still goes through BU2 to BU4.
        const queueTests =
          !inStack && !!queue && pull.behind && pull.mergeable === true;
        if (!pull.incorporated && !queueTests) {
          if (!chosen) {
            row(
              "base-update",
              driver,
              `${pull.url} needs ${dest.base}. ${skip}`,
              pull.head,
            );
            continue;
          }
          const base = pull.baseHead;
          // BU2: a base that doesn't merge cleanly goes to the task's worker
          // at once, as one conflict repair per pair of PR head and base head.
          if (
            pull.behind &&
            (inStack ? rebaseStopped : pull.mergeable === false) &&
            base &&
            controlsAttempt
          ) {
            const conflictPaths = () =>
              rebaseStopped
                ? at.rebaseConflict!.paths
                : hub.conflictPaths(repository, base, pull.head);
            const pair = `${pull.head}..${base}`,
              key = hash(`conflict ${pair}`);
            let round = attempt.repairs?.[key];
            // BU4: a conflict the round didn't clear goes to the owner, and no
            // round runs again until the PR head or the base head moves.
            const last = lastConflict(pull),
              escalated = Object.values(attempt.conflicts ?? {})
                .sort()
                .at(-1);
            const blocked = "The worker reported blocked",
              pushed = "The conflict round's push still doesn't merge cleanly";
            const why = attempt.conflicts?.[pair]
              ? round
                ? blocked
                : pushed
              : round
                ? round.sent !== false && runnerReply()?.wait === "human"
                  ? blocked
                  : undefined
                : last &&
                    last.sent !== false &&
                    last.sources![0].base === base &&
                    !(escalated && escalated >= last.at)
                  ? pushed
                  : undefined;
            if (why) {
              if (canWrite && !attempt.conflicts?.[pair]) {
                (attempt.conflicts ??= {})[pair] = now;
                flush();
              }
              const paths = round?.sources![0].paths ?? conflictPaths();
              const said = why === blocked ? runnerDetail() : undefined;
              row(
                "conflict",
                driver,
                `${pull.url} at ${pull.head} doesn't ${inStack ? "rebase onto" : "merge"} ${into.base} at ${base} cleanly. ${why}${said ? `: ${said}` : ""}. Choose how to resolve ${paths.join(", ") || "the listed conflict"}, or push a new head.`,
                pull.head,
              );
              continue;
            }
            if (!round && canWrite) {
              const source: RepairSource = {
                kind: "conflict",
                name: into.base,
                head: pull.head,
                base,
                paths: conflictPaths(),
                url: pull.url,
              };
              // PH2.3: a bad hook fails before the round is stored, with
              // `start` for the dispatch a gone remote run gets instead.
              prompt(t, attempt.host === "remote", [source]);
              round = {
                key,
                finding: conflictBrief(source, prBranch, inStack),
                sources: [source],
                head: pull.head,
                at: now,
                attempt: attemptId(),
              };
              if (attempt.host === "remote") round.sent = false;
              attempt.repair = (attempt.repairs ??= {})[key] = round;
              flush();
              if (c.worker && attempt.host === "remote")
                sendRound(round, pull.head, true);
              report.actions.push(`Requested a conflict round for ${t.id}`);
            }
            const owner =
              attempt.host === "local"
                ? holder
                : (attempt.run ?? attempt.session ?? driver);
            if (!round) {
              row(
                "base-update",
                driver,
                `Send ${owner} a conflict round for ${pull.url} on a writing pass.`,
                pull.head,
              );
              continue;
            }
            feedback = round.sources;
            if (round.sent === false) {
              row(
                "repair-failed",
                driver,
                round.detail ??
                  runnerDetail() ??
                  `Inspect the unacknowledged conflict round for ${pull.url}.`,
                pull.head,
              );
              continue;
            }
            if (canWrite && owns(c, attempt))
              report.assignments.push(entry(a, false, round));
            row(
              "repair",
              owner,
              conflictBrief(round.sources![0], prBranch, inStack),
              pull.head,
            );
            continue;
          }
          // BU9.1-BU9.3: no update and no hold on the line; the person's merge
          // takes the head as it is.
          if (leftForMerge(pull)) {
            // A conflict is never left, so only an unknown answer waits, with
            // no update and no hold on the line.
            if (pull.mergeable === null)
              row(
                "base-update",
                driver,
                `Waiting for GitHub to say whether ${dest.base} at ${base} merges cleanly into ${pull.url}.`,
                pull.head,
              );
            else
              row(
                "human-merge",
                attempt.actor || driver,
                `Merge ${pull.url} at ${pull.head}. It misses ${dest.base} at ${base}, which a person's merge accepts.`,
                pull.head,
              );
            continue;
          }
          // MQ2.1: a queue base takes no update, so only GitHub's answer on
          // whether the base merges cleanly is awaited.
          if (queue && pull.behind && pull.mergeable === null) {
            row(
              "base-update",
              driver,
              `Waiting for GitHub to say whether ${dest.base} at ${base} merges cleanly into ${pull.url}.`,
              pull.head,
            );
            continue;
          }
          // BU1: GitHub merges the base into a clean branch, once per pair of
          // heads, after pending required checks finish.
          if (
            (workflow && pull.behind && pull.mergeable !== false) ||
            (pull.behind && base && controlsAttempt)
          ) {
            // BU7: an armed PR stays armed through GitHub's update, whose
            // only new commit merges the base; the rules hold it for checks.
            keep = !!at.armed && !pull.draft && armable();
            mergeBase(dest, pull, at, workflow && pull.mergeable !== false);
            continue;
          }
          row(
            "base-update",
            holder,
            "Integrate the current destination and rerun required checks.",
            pull.head,
          );
          continue;
        }
        if (pull.missing.length) {
          // Lenses run once every other check passed on a ready head. A
          // pending lens is requested again only after 30 minutes.
          const lenses = new Map(
            (dest.lenses ?? []).map((id) => [lensCheck(id), id]),
          );
          if (
            chosen &&
            !pull.draft &&
            pull.missing.every((name) => lenses.has(name))
          )
            for (const name of pull.missing) {
              const since = pull.pendingSince?.[name];
              if (since && minutes(since, now) < 30) continue;
              const lens = lenses.get(name)!,
                session =
                  attempt.host === "local" ? attempt.session : attempt.run,
                previous = c.hub.lensHistory(
                  dest,
                  pull.number,
                  lens,
                  pull.head,
                );
              // BU10: an approval carries over clean merges of the base, as
              // a status on the new head, and no review starts.
              // IS5.6, MT6.6: an approval of the old text or list doesn't carry.
              const judged = lensSince(rec),
                approves = (v?: LensVerdict) =>
                  v?.state === "success" &&
                  !(judged && Date.parse(v.at) < judged) &&
                  !!pull.baseHead;
              const last = previous[0];
              let carry =
                approves(last) &&
                c.hub.sameChange(
                  repository,
                  pull.baseHead!,
                  last.head,
                  pull.head,
                  new Set(
                    Object.values(attempt.repairs ?? {}).flatMap((r) =>
                      (r.sources ?? []).flatMap((s) =>
                        s.kind === "conflict" ? [s.head] : [],
                      ),
                    ),
                  ),
                )
                  ? last
                  : undefined;
              // SK7.4: a stack rebase replaced the head, so the PR's commits
              // no longer hold the head it replaced. Its approval carries when
              // that head's change against the start it was built on is the
              // new head's change against the branch below.
              const from = attempt.prior;
              if (!carry && from) {
                forced ??= c.hub.forcePushed(repository, pull.number);
                const before =
                  forced?.after === pull.head && forced.before === from.head
                    ? c.hub.lensVerdict(dest, lens, from.head)
                    : undefined;
                if (
                  approves(before) &&
                  c.hub.sameDiff(
                    repository,
                    [from.start, from.head],
                    [pull.baseHead!, pull.head],
                  )
                )
                  carry = before;
              }
              if (carry) {
                if (canWrite) {
                  c.hub.api(
                    `repos/${repository}/statuses/${pull.head}`,
                    "POST",
                    {
                      state: "success",
                      context: name,
                      target_url: carry.reviewUrl,
                      description: carriedText(carry.carried ?? carry.head),
                    },
                  );
                  report.actions.push(
                    `Carried ${lens} approval for ${t.id} from ${carry.carried ?? carry.head}`,
                  );
                }
                continue;
              }
              // MT6.1, MT6.2, §D4: a set gets one entry, the lead's, listing
              // the members its PR body lists in list order.
              const members = inLead()
                .filter((id) => !rec.listing || rec.listing.includes(id))
                .map((id) => {
                  const m = byId.get(id)!;
                  return { task: id, title: m.title, acceptance: m.acceptance };
                });
              // RL2.5: a revised title or acceptance gets a fresh review, and
              // MT6.2: so does a change of any task in the set or of its list.
              const text = hash(
                [
                  t.title,
                  ...t.acceptance,
                  ...members.flatMap((m) => [m.task, m.title, ...m.acceptance]),
                ].join("\n"),
              );
              const review: LensReview = {
                id: `${t.id}/${lens}/${pull.head}/${text.slice(0, 12)}`,
                task: t.id,
                spec: t.spec,
                title: t.title,
                acceptance: t.acceptance,
                ...(members.length ? { members } : {}),
                lens,
                brief: brief(lens),
                pullUrl: pull.url,
                head: pull.head,
                // LH1.5: the history stays out of the ID, so a sent request
                // isn't sent again.
                previous,
                writer: {
                  ...(attempt.actor ? { login: attempt.actor } : {}),
                  ...(session ? { session } : {}),
                },
              };
              report.reviews.push(review);
              const sent = attempt.reviews?.[review.id];
              if (canWrite && c.worker && (!sent || minutes(sent, now) >= 30)) {
                const reply = c.worker.call(
                  "review",
                  a,
                  attempt.run,
                  undefined,
                  review,
                );
                if (reply.state === "accepted") {
                  (attempt.reviews ??= {})[review.id] = now;
                  flush();
                  report.actions.push(`Requested ${lens} review for ${t.id}`);
                }
              }
            }
          // BU6, BU8: a head that waits only on checks holds its line, and
          // GitHub merges it once they pass when the rules cover the policy.
          let armed: boolean | "off" = false;
          // SK5.6: GitHub refuses auto-merge in a stack, and a stacked PR
          // holds no line on the destination base.
          if (
            !inStack &&
            !pull.changes &&
            pull.reviewed &&
            !pull.draft &&
            landable &&
            signed(pull) &&
            !unresolvedConflict(pull) &&
            !closesSpec(pull).length
          ) {
            // MQ1.3: auto-merge's rules read also gives the queue rule.
            const why = armable() && refusedBy(dest);
            if (why) {
              row("policy", driver, why, pull.head);
              continue;
            }
            hold(line, pull.url);
            // MQ13.1, §D11: a PR that could jump gets no auto-merge, so
            // GitHub doesn't add it at the back before the pass jumps it.
            const jump =
              armable() && jumpCase(pull) && mayJump(repository, false);
            if (jump)
              refusal = ` Avoozl jumps it to the front of the ${dest.base} merge queue once they pass.`;
            else armed = arm(pull);
            keep = armed !== false;
          }
          row(
            "checks",
            "CI",
            `Waiting for ${pull.missing.join(", ")} on ${pull.url}.${armed === true ? " GitHub merges it once they pass." : refusal}`,
            pull.head,
            pull.queueAt ?? pull.startAt ?? undefined,
          );
          continue;
        }
        if (pull.changes || !pull.reviewed || pull.draft) {
          const owners = reviews.length
            ? reviews.map((source) => source.name)
            : pull.reviewers.length
              ? pull.reviewers
              : dest.reviewers;
          row(
            "human-review",
            owners.join(", ") || "PR reviewers",
            `Review ${pull.url} at ${pull.head}.`,
            pull.head,
          );
          continue;
        }
        if (!signed(pull)) {
          row(
            "human-review",
            pull.reviewers.join(", ") || "PR reviewers",
            `Sign off ${t.authors!.join(", ")}: approve ${pull.url} at ${pull.head}.`,
            pull.head,
          );
          continue;
        }
        const unresolved = unresolvedConflict(pull);
        if (unresolved) {
          row("conflict", driver, unresolved, pull.head);
          continue;
        }
        // IS6.7: a task PR says `Part of` its spec issue, so its merge
        // leaves the spec issue open.
        const closing = closesSpec(pull);
        if (closing.length) {
          const refs = closing.map((n) =>
            same(repo, repository) ? `#${n}` : `${repo}#${n}`,
          );
          row(
            "repair",
            holder,
            `Write \`Part of ${refs.join(", ")}\` in place of the closing keyword in the body of ${pull.url}, so its merge leaves the spec issue open.`,
            pull.head,
          );
          continue;
        }
        // SK3.6: a stacked PR that passes on its own merits and holds the
        // head below waits while that PR lacks a landing. The gate passes
        // it, and GitHub checks the PRs below at merge time.
        // SK5.1: where the base requires the gate, it lands with the PR below
        // once that PR's row is `landing` and GitHub shows it in the stack.
        // MT9.7: a PR stacked on a set's PR lands with the set's lead.
        const below = stacked
            ? (leadOf(a.stack!.task) ?? a.stack!.task)
            : undefined,
          under = below ? stackReady.get(below) : undefined;
        if (
          stacked &&
          !(under && pull.stack && hub.gateRule(repository, dest.base))
        ) {
          row(
            "stacked",
            driver,
            `${pull.url} at ${pull.head} stacks on ${a.stack!.task}'s ${top?.url ?? a.stack!.url}, which lacks a landing.`,
            pull.head,
          );
          continue;
        }
        // A row made after the loop: a failed read there gives a
        // `configuration` row, as one in the loop does.
        const guard =
          <T, A extends unknown[]>(f: (...a: A) => T, failed: T) =>
          (...a: A) => {
            try {
              return f(...a);
            } catch (e) {
              if (
                e === saveError ||
                e instanceof Contention ||
                e instanceof SetupNeeded ||
                e instanceof RateLimited
              )
                throw e;
              row(
                "configuration",
                driver,
                e instanceof Error ? e.message : String(e),
              );
              return failed;
            }
          };
        // MQ20.1, MQ21.1: on a queue base with a cap, a PR whose row would
        // land waits for every row of the pass, which lets in the first PRs
        // in line that fit. `go` makes the row it would have had; `held`
        // makes its `queue-full` row. A pass that lands nothing still
        // ranks, so the gate's read-only passes hold the same PRs.
        const capped = queueOf(dest) && chosen ? capFor(dest) : undefined;
        const wait = (
          go: () => void,
          held: (text: string) => void,
          stack?: number,
        ) => {
          note();
          keep = true;
          // MQ20.5, §D7: the attempt's place in line, stored once.
          if (canWrite && !at.lineAt) {
            at.lineAt = now;
            flush();
          }
          const p = pull,
            key = lineKey(dest),
            w: Waiter = {
              dest,
              task: t.id,
              number: p.number,
              url: p.url,
              slot: slot(),
              rank: () => ({
                red: !!redFor(p),
                ciSpeed: ciSpeed(),
                waiting: waiting(set),
                since: at.lineAt ?? now,
                number: p.number,
              }),
              ...(stack !== undefined ? { stack } : {}),
              over: at.overCap?.head === p.head,
              go: guard(go, undefined),
              hold: guard(held, undefined),
              overCap: () => {
                if (!canWrite || at.overCap?.head === p.head) return;
                at.overCap = { head: p.head, at: now };
                flush();
              },
            };
          waited = w;
          waiters.set(key, [...(waiters.get(key) ?? []), w]);
        };
        // MQ3.4: GitHub's failure shows on the row, and its state comment
        // keeps it within an ID's 200 characters.
        const said = (message?: string) =>
          message
            ?.replace(/\p{Cc}+/gu, " ")
            .trim()
            .slice(0, 200) || undefined;
        const queueFailed = (message?: string) =>
          `GitHub didn't add ${pull.url} at ${pull.head} to the ${dest.base} merge queue${message ? `: ${message}` : ""}. Add it with Merge when ready, or push a new head.`;
        // MQ12.1, MQ12.2: a PR that could jump waits for every row of the
        // pass, which picks one jump per queue base. `go` makes the jump and
        // says whether GitHub took it; `skip` is the row without one.
        const defer = (jump: Jump, go: () => boolean, skip: () => void) => {
          note();
          jumps.set(line, [
            ...(jumps.get(line) ?? []),
            {
              jump,
              slot: slot(),
              inFlight: () => [...entriesOf(dest).values()].some((e) => e.jump),
              go: guard(go, false),
              skip: guard(skip, undefined),
            },
          ]);
        };
        // MQ13, MQ14.2, MQ15.1: one jump of `p`, recorded on the attempt
        // before GitHub answers. A queued PR leaves the queue first and goes
        // back once when the jump fails.
        // MQ13.3: the dequeued PR goes back once, at the back.
        const addBack = (
          p: Pick<PullFact, "id" | "head">,
          jumped: NonNullable<Attempt["jump"]>,
        ) => {
          try {
            hub.queueAdd(p.id!, p.head, false);
            jumped.back = "added";
          } catch (e) {
            if (!(e instanceof GitHubHttpError)) throw e;
            jumped.back = said(e.message) ?? "refused";
          }
        };
        const tryJump = (p: PullFact, j: Jump, queued: boolean) => {
          authorized();
          // IS5.4: one fresh read of the claim ref before the jump.
          if (!refs.check(t.spec, t.id, generationOf(a), at.claimSha)) return;
          const key = repository.toLowerCase(),
            jumped: NonNullable<Attempt["jump"]> = {
              head: p.head,
              at: now,
              reason: j.reason,
              state: "pending",
            },
            answer = (e: unknown) => {
              if (!(e instanceof GitHubHttpError)) throw e;
              return said(e.message) ?? "refused";
            };
          at.jump = jumped;
          flush();
          if (queued)
            try {
              // MQ13.3: saved before the call, so a pass that stops after
              // GitHub took the PR out, whatever it heard, adds it back.
              jumped.dequeued = now;
              flush();
              hub.dequeue(p.id!);
            } catch (e) {
              jumped.state = "failed";
              jumped.detail = answer(e);
              delete jumped.dequeued;
              flush();
              report.actions.push(
                `GitHub refused to take ${p.url} out of the ${dest.base} merge queue for a jump: ${jumped.detail}`,
              );
              return jumped;
            }
          try {
            hub.queueAdd(p.id!, p.head, true);
          } catch (e) {
            jumped.detail = answer(e);
            // MQ14.2: a refusal holds for this login in this repository.
            if (permissionRefusal(jumped.detail)) {
              jumped.state = "refused";
              (state.jumps ??= {})[key] = { login: c.login, refused: now };
            } else jumped.state = "failed";
            // MQ14.3: GitHub's answer and any refusal are saved before the
            // add back, so a pass that stops there keeps them.
            flush();
            if (queued) {
              addBack(p, jumped);
              flush();
            }
            report.actions.push(
              `GitHub refused to jump ${p.url} to the front of the ${dest.base} merge queue: ${jumped.detail}`,
            );
            return jumped;
          }
          jumped.state = "accepted";
          (state.jumps ??= {})[key] = { login: c.login, accepted: now };
          at.queue = {
            head: p.head,
            at: now,
            number: p.number,
            url: p.url,
            ...(p.id ? { id: p.id } : {}),
          };
          const others = new Set([
            ...(ready.get(line) ?? []),
            ...entriesOf(dest).keys(),
            // MQ15.1: the other candidates' rows come after this jump.
            ...(jumps.get(line) ?? []).map((x) => x.jump.number),
          ]);
          others.delete(p.number);
          const text = jumpText(dest.base, t.id, j, others.size);
          // MQ12.4, MQ15.1: the accepted jump is saved before its one comment.
          flush();
          hub.api(`repos/${repository}/issues/${p.number}/comments`, "POST", {
            body: `${text}.`,
          });
          report.actions.push(`${text}: ${p.url}`);
          return jumped;
        };
        // MQ13.3: a jump whose add back failed leaves the PR out of the queue.
        const lostJump = (j?: Attempt["jump"]) =>
          j?.back && j.back !== "added"
            ? `GitHub refused to jump ${pull.url} at ${pull.head} to the front of the ${dest.base} merge queue: ${j.detail}. It refused to add it back: ${j.back}. Add it with Merge when ready, or push a new head.`
            : undefined;
        // MQ3.6: a PR in its base's merge queue, whoever added it, lands.
        const queueBase = queueOf(dest),
          inQueue = queueBase
            ? pull.queue !== undefined
              ? pull.queue
              : entryOf(dest, pull.number)
            : null;
        if (inQueue) {
          keep = true;
          // MQ6.4: a head seen in the queue that later leaves it unmerged
          // was removed by a pass or by GitHub.
          if (canWrite && at.queue?.head !== pull.head) {
            at.queue = {
              head: pull.head,
              at: now,
              number: pull.number,
              url: pull.url,
              ...(pull.id ? { id: pull.id } : {}),
            };
            flush();
          }
          // MQ13.3: a jump a stopped pass left unsettled needs no add back
          // once the PR shows in the queue, so a later removal stays GitHub's.
          const unsettled = at.jump?.head === pull.head ? at.jump : undefined;
          if (canWrite && unsettled) {
            delete unsettled.dequeued;
            flush();
          }
          // MQ15.2: while the PR is in the queue, its row names its jump.
          const queuedRow = (said = "") => {
            const j = at.jump?.head === pull.head ? at.jump : undefined;
            row(
              "merge-queue",
              driver,
              `${pull.url} is at position ${inQueue.position} in the ${dest.base} merge queue, ${inQueue.state}.${
                said ||
                (j?.state === "accepted"
                  ? ` It jumped the queue for ${j.reason}.`
                  : j?.detail
                    ? ` GitHub refused its jump: ${j.detail}.`
                    : "")
              } Verify the merged commit on the destination.`,
              pull.head,
            );
          };
          // MQ13.2, MQ14.1: a queued PR behind other entries jumps only where
          // this login may, since a refusal costs it its place.
          const jump =
            canWrite && lands && landable && pull.id
              ? jumpCase(pull, inQueue.position)
              : undefined;
          if (jump && gateGreen(pull) && mayJump(repository, true)) {
            defer(
              jump,
              () => {
                const j = tryJump(pull, jump, true),
                  lost = lostJump(j);
                if (!j) queuedRow();
                else if (lost)
                  row("human-merge", at.actor || driver, lost, pull.head);
                else
                  queuedRow(
                    j.state === "accepted"
                      ? ` Avoozl jumped it to the front for ${j.reason}.`
                      : j.back === "added"
                        ? ` GitHub refused its jump: ${j.detail}. Avoozl added it back.`
                        : "",
                  );
                return j?.state === "accepted" || j?.state === "refused";
              },
              () => queuedRow(),
            );
            continue;
          }
          queuedRow();
          continue;
        }
        // MQ6.3, MQ6.4: a head that left the queue unmerged isn't added again.
        // MQ3.3 allows one request per head, so a new head re-enters it.
        if (queueBase) {
          // MQ21.3: the entry over the cap ends once its PR left the queue,
          // or a new head that never entered it.
          if (
            canWrite &&
            at.overCap &&
            (at.overCap.head !== pull.head || at.queue?.head === pull.head)
          ) {
            delete at.overCap;
            flush();
          }
          // MQ13.3, MQ13.4: the jump's own dequeue is no removal. A pass that
          // stopped after it, before GitHub's answer or the add back, left
          // the PR out of the queue, so this pass adds it back once. A PR it
          // couldn't add back waits for a person.
          const mine = at.jump?.head === pull.head ? at.jump : undefined;
          if (
            mine?.dequeued &&
            !mine.back &&
            mine.state !== "accepted" &&
            canWrite &&
            lands &&
            pull.id
          ) {
            if (mine.state === "pending") {
              mine.state = "failed";
              mine.detail = "the pass stopped before GitHub answered";
            }
            addBack(pull, mine);
            flush();
            if (mine.back === "added") {
              keep = true;
              report.actions.push(
                `Added ${pull.url} back to the ${dest.base} merge queue after its jump`,
              );
              row(
                "landing",
                driver,
                `GitHub didn't jump ${pull.url} at ${pull.head}: ${mine.detail}. Avoozl added it back to the ${dest.base} merge queue; verify the merged commit on the destination.`,
                pull.head,
              );
              continue;
            }
          }
          const lost = lostJump(mine);
          if (lost) {
            row("human-merge", attempt.actor || driver, lost, pull.head);
            continue;
          }
          const seen = at.queue?.head === pull.head ? at.queue : undefined,
            left =
              seen ??
              (at.enqueue?.head === pull.head && at.enqueue.state === "enqueued"
                ? { head: pull.head, at: at.enqueue.at }
                : undefined);
          // MQ6.4, §D7: GitHub's reason, read until a removal newer than the
          // head's entry shows, and then kept. An entry GitHub's reads don't
          // show yet has no such removal.
          if (left && !left.dequeued && !left.removed && canWrite) {
            const gone = hub.queueRemoval(repository, pull.number);
            if (gone && Date.parse(gone.at) >= Date.parse(left.at)) {
              at.queue = {
                ...left,
                removed: { reason: said(gone.reason) ?? "", at: gone.at },
              };
              flush();
            }
          }
          const out = at.queue?.head === pull.head ? at.queue : undefined;
          if (out?.dequeued || out?.removed) {
            const why = out.dequeued
              ? `Avoozl took ${pull.url} at ${pull.head} out of the ${dest.base} merge queue`
              : `GitHub removed ${pull.url} at ${pull.head} from the ${dest.base} merge queue${out.removed?.reason ? `: ${out.removed.reason}` : ""}`;
            row(
              "human-merge",
              attempt.actor || driver,
              `${why}. Add it with Merge when ready, or push a new head.`,
              pull.head,
            );
            continue;
          }
        }
        // MQ24.6: a member's row names its train while the train holds the
        // head its row would land on. BU7 turns the member's auto-merge off.
        if (rider && member && pull.number === member.number) {
          if (pull.head === member.head) {
            // The row waits for the train's own read after every row.
            note();
            const p = pull;
            riding.set(t.id, {
              slot: slot(),
              red: !!redFor(p),
              show: (next) => row("train", driver, next, p.head),
            });
            continue;
          }
          trainBreaks.set(
            rider[0],
            `${pull.url} moved to ${pull.head} from ${member.head}`,
          );
        }
        // MQ24.3: a PR whose row would land on a queue base, under a
        // parallel group, waits for every row of the pass, which folds
        // sibling lanes into a train. A head that found none lands alone.
        if (
          canWrite &&
          lands &&
          chosen &&
          queueBase &&
          dest.queueTrain &&
          t.lane &&
          !rider &&
          !stacked &&
          !pull.stack &&
          pull.id &&
          at.trainless !== pull.head &&
          !(at.enqueue?.head === pull.head && at.enqueue.state === "pending") &&
          !refusedBy(dest)
        ) {
          note();
          const p = pull;
          lanes.push({
            number: p.number,
            line,
            spec: t.spec,
            group: t.lane.group,
            child: t.lane.child,
            min: dest.queueTrain,
            task: t.id,
            tasks: [t.id, ...landsWith],
            dest,
            pull: p,
            at,
            slot: slot(),
            show: (kind, owner, next) => row(kind, owner, next, p.head),
          });
          continue;
        }
        if (!landable) {
          const human = () =>
            row(
              "human-merge",
              at.actor || driver,
              chosen ? `Merge ${pull.url}.` : skip,
              pull.head,
            );
          // MQ20.6: a person's merge waits for room too, as advice: the row
          // is the owner's, and no call stops Merge when ready.
          if (capped) {
            wait(human, (text) =>
              row("queue-full", at.actor || driver, text, pull.head),
            );
            continue;
          }
          human();
          continue;
        }
        // SK5.1-SK5.3, SK5.6: a PR in a stack lands only by the stack merge
        // after this loop, never by `PUT .../merge` or auto-merge.
        if (stacked || pull.stack) {
          if (canWrite && lands) {
            if (!queueBase && !hub.strictBase(repository, dest.base)) {
              row(
                "configuration",
                driver,
                "Enable strict, enforced destination checks before automatic merge.",
                pull.head,
              );
              continue;
            }
            const why = refusedBy(dest);
            if (why) {
              row("policy", driver, why, pull.head);
              continue;
            }
          }
          const p = pull,
            heads = [...(under?.heads ?? []), p.head];
          let sent = at.stackMerge;
          if (sent?.heads.join() !== heads.join()) sent = undefined;
          if (sent?.state === "pending" && sent.uuid && canWrite) {
            const result = hub.enqueueResult(dest, sent.number, sent.uuid);
            // SK5.3: GitHub keeps a result for a day; past that, the PR
            // reads above give the merge state.
            sent.state = result?.status ?? "expired";
            const detail = said(result?.details.message);
            if (detail) sent.detail = detail;
            flush();
          }
          // SK5.3: a failed request shows on the row of the PR it named, and
          // the next one waits for a new head in the chain.
          if (sent?.state === "failed" || sent?.state === "expired") {
            stackFailed.push(sent.heads);
            row(
              "human-merge",
              attempt.actor || driver,
              sent.state === "failed"
                ? `GitHub didn't merge the stack up to ${p.url} at ${p.head}${sent.detail ? `: ${sent.detail}` : ""}. Push a new head in the stack, or merge it by hand.`
                : `GitHub has no result for the merge of the stack up to ${p.url} at ${p.head}, which is still open. Push a new head in the stack, or merge it by hand.`,
              p.head,
            );
            continue;
          }
          stackReady.set(t.id, {
            ...(under ? { below } : {}),
            heads,
            sent: !!sent,
            may: () =>
              canWrite &&
              lands &&
              refs.check(t.spec, t.id, generationOf(a), at.claimSha),
            send: (all) => {
              authorized();
              const fresh = hub.observe(into, prBranch, a.start, at.published);
              if (
                !fresh?.open ||
                fresh.head !== p.head ||
                !verified(fresh) ||
                fresh.draft
              )
                return;
              const answer = hub.mergeStack(dest, fresh, !!queueBase),
                detail = said(answer.details.message);
              at.stackMerge = {
                heads: all,
                head: fresh.head,
                at: now,
                number: fresh.number,
                url: fresh.url,
                ...(answer.details.uuid ? { uuid: answer.details.uuid } : {}),
                state: answer.status,
                ...(detail ? { detail } : {}),
              };
              flush();
              report.actions.push(
                `Asked GitHub to merge the stack up to ${p.url}`,
              );
            },
          });
          const stackRow = () =>
            row(
              "landing",
              driver,
              sent?.state === "pending"
                ? `GitHub is merging the stack up to ${sent.url}.`
                : sent?.state === "enqueued"
                  ? `GitHub added the stack up to ${sent.url} to the ${dest.base} merge queue; verify the merged commits on the destination.`
                  : "Verify the merged commit on the destination.",
              p.head,
            );
          // MQ21.4: a stack takes one place in line and enters whole, so a
          // held one sends no request. One already sent goes on after the
          // loop, which knows every PR the request names.
          if (capped) {
            wait(
              stackRow,
              (text) => {
                stackReady.delete(t.id);
                row("queue-full", driver, text, p.head);
              },
              p.stack?.number ?? -p.number,
            );
            continue;
          }
          stackRow();
          continue;
        }
        if (canWrite && lands) {
          // MQ3.2: the queue tests each head on top of the base, so a queue
          // base needs no strict rule.
          if (!queueBase && !hub.strictBase(repository, dest.base)) {
            row(
              "configuration",
              driver,
              "Enable strict, enforced destination checks before automatic merge.",
              pull.head,
            );
            continue;
          }
          // MQ1.3: the strict-check read also gives the queue rule.
          const why = refusedBy(dest);
          if (why) {
            row("policy", driver, why, pull.head);
            continue;
          }
          hold(line, pull.url);
          // MQ3.3, MQ3.4: one queue request per head, whose result the next
          // pass reads once while it is pending.
          const sent =
            queueBase && at.enqueue?.head === pull.head
              ? at.enqueue
              : undefined;
          if (sent) {
            if (sent.state === "pending" && sent.uuid) {
              // SK5.3: GitHub keeps a result 24 hours; the PR's state, read
              // above, says the rest.
              const result = hub.enqueueResult(dest, pull.number, sent.uuid);
              sent.state = result?.status ?? "expired";
              const detail = said(result?.details.message);
              if (detail) sent.detail = detail;
              flush();
            }
            if (sent.state === "failed") {
              row(
                "human-merge",
                attempt.actor || driver,
                queueFailed(sent.detail),
                pull.head,
              );
              continue;
            }
            // MQ3.4: `enqueued` is no landing; the merge commit is.
            row(
              "landing",
              driver,
              sent.state === "pending"
                ? `GitHub is adding ${pull.url} to the ${dest.base} merge queue.`
                : sent.state === "enqueued"
                  ? `GitHub added ${pull.url} to the ${dest.base} merge queue; verify the merged commit on the destination.`
                  : "Verify the merged commit on the destination.",
              pull.head,
            );
            continue;
          }
          // MQ3.1, MQ3.2: the add a PR gets when it doesn't jump.
          const add = () => {
            // GP7.2: where the rules require the gate, GitHub merges the head
            // once the gate is green, and the pass only turns auto-merge on.
            if (armable()) {
              const on = arm(pull);
              if (on === "off") {
                row(
                  "human-merge",
                  at.actor || driver,
                  `Merge ${pull.url}; auto-merge was turned off on ${pull.head}.`,
                  pull.head,
                );
                return;
              }
              // shortcut: GitHub refuses auto-merge on a PR it could merge now,
              // so a head whose gate is already green gets the SHA-pinned merge,
              // which the same rules hold. Drop it if GitHub arms clean PRs.
              // MQ3.1: a repository that allows no auto-merge gets MQ3.2's
              // request on a queue base.
              if (
                on ||
                !(
                  /clean status/i.test(refusal) ||
                  (queueBase && /auto merge is not allowed/i.test(refusal))
                )
              ) {
                keep = on;
                row(
                  "landing",
                  driver,
                  on
                    ? `GitHub auto-merges ${pull.url} once avoozl/gate is green; verify the merged commit on the destination.`
                    : `Verify the merged commit on the destination.${refusal}`,
                  pull.head,
                );
                return;
              }
            }
            authorized();
            const fresh = hub.observe(into, prBranch, a.start, at.published);
            if (
              fresh?.open &&
              fresh.head === pull.head &&
              verified(fresh) &&
              !fresh.draft &&
              // IS5.4, §D3: one fresh read of the claim ref before the merge.
              refs.check(t.spec, t.id, generationOf(a), at.claimSha)
            ) {
              if (queueBase) {
                // MQ3.2: the queue merges by its own rule, so the request names
                // only the head this pass checked.
                const answer = hub.enqueue(dest, fresh);
                at.enqueue = {
                  head: fresh.head,
                  at: now,
                  number: fresh.number,
                  url: fresh.url,
                  ...(fresh.id ? { id: fresh.id } : {}),
                  ...(answer.details.uuid ? { uuid: answer.details.uuid } : {}),
                  state: answer.status,
                  ...(said(answer.details.message)
                    ? { detail: said(answer.details.message) }
                    : {}),
                };
                flush();
                report.actions.push(
                  `Asked GitHub to add ${pull.url} to the merge queue`,
                );
                if (answer.status === "failed") {
                  row(
                    "human-merge",
                    at.actor || driver,
                    queueFailed(at.enqueue.detail),
                    pull.head,
                  );
                  return;
                }
              } else {
                hub.merge(dest, fresh);
                report.actions.push(`Requested merge of ${pull.url}`);
              }
            }
            row(
              "landing",
              driver,
              "Verify the merged commit on the destination.",
              pull.head,
            );
          };
          const land = () => {
            // BU6: GitHub is already merging the head this pass checked.
            if (at.armed?.head === pull.head && pull.autoMerge) {
              keep = true;
              row(
                "landing",
                driver,
                `GitHub auto-merges ${pull.url}; verify the merged commit on the destination.`,
                pull.head,
              );
              return;
            }
            // MQ13.1: a PR that could jump enqueues with `jump` in place of
            // MQ3's add, once its checks and the gate pass on its head.
            const jump = pull.id ? jumpCase(pull) : undefined;
            if (!jump || !mayJump(repository, false)) return add();
            keep = true;
            if (!gateGreen(pull))
              return row(
                "landing",
                driver,
                `${pull.url} jumps the ${dest.base} merge queue for ${jump.reason} once avoozl/gate passes on ${pull.head}.`,
                pull.head,
              );
            defer(
              jump,
              () => {
                const j = tryJump(pull, jump, false);
                if (!j) {
                  row(
                    "landing",
                    driver,
                    "Verify the merged commit on the destination.",
                    pull.head,
                  );
                  return false;
                }
                if (j.state === "accepted") {
                  row(
                    "merge-queue",
                    driver,
                    `Avoozl jumped ${pull.url} to the front of the ${dest.base} merge queue for ${j.reason}. Verify the merged commit on the destination.`,
                    pull.head,
                  );
                  return true;
                }
                // MQ14.2: a PR whose jump GitHub refused lands as MQ3 says,
                // and MQ14.3: no other PR tries in this repository.
                add();
                return j.state === "refused";
              },
              add,
            );
          };
          if (capped) {
            // MQ20.2: no queue request; where the gate holds the PR,
            // auto-merge stays on, except for a PR MQ13.1 keeps it off for.
            wait(land, (text) => {
              if (
                armable() &&
                !(pull.id && jumpCase(pull) && mayJump(repository, false))
              )
                arm(pull);
              row("queue-full", driver, text, pull.head);
            });
            continue;
          }
          land();
          continue;
        }
        const verify = () =>
          row(
            "landing",
            driver,
            "Verify the merged commit on the destination.",
            pull.head,
          );
        if (capped) {
          wait(verify, (text) => row("queue-full", driver, text, pull.head));
          continue;
        }
        verify();
        continue;
      }
      // CS5.1, CS5.3: with no PR, a steer goes on the branch head, or on the
      // start with the first assignment.
      const branchHead = () =>
        (attempt!.ack && hub.ref(repository, a.branch)) || a.start;
      if (adopted) {
        row(
          "conflict",
          driver,
          "Inspect the adopted PR, which GitHub no longer lists.",
        );
        continue;
      }
      // SK3.3: the worker opens a stacked PR into the top PR's branch.
      const openPR = `Push the claim branch and open its PR${stacked ? ` into ${into.base}` : ""}.`;
      if (attempt.host === "local") {
        let round: Repair | undefined;
        if (canWrite && chosen && owns(c, attempt)) {
          authorized();
          // PH2.3: a bad hook fails before the steers become a round.
          prompt(t, true, steering(a.start));
          if (rec.steers?.length) round = steerRound(branchHead());
          if (!attempt.ack) {
            rec.firstDispatch ??= now;
            attempt.requested ??= now;
            attempt.ack = now;
          }
          flush();
          report.assignments.push(entry(a, true, round));
        }
        if (round) {
          feedback = round.sources;
          row("repair", holder, `${round.finding}. ${openPR}`, round.head);
          continue;
        }
        row("running", holder, openPR, undefined, attempt.ack);
        continue;
      }
      if (
        !attempt.ack &&
        attempt.host === "remote" &&
        c.worker &&
        canWrite &&
        chosen
      ) {
        let submit = !attempt.requested;
        if (attempt.requested) {
          const result = hear(c.worker.call("lookup", a, attempt.run));
          if (result.state === "accepted") {
            attempt.ack = now;
            attempt.run = result.id;
            attempt.providerWait = result.wait;
            flush();
          } else if (
            result.state === "not-started" &&
            !attempt.retries &&
            minutes(attempt.requested, now) >= 10
          ) {
            attempt.retries = 1;
            submit = true;
          } else if (result.state === "failed") {
            row(
              "configuration",
              driver,
              result.detail ?? "Inspect the failed worker request.",
            );
            continue;
          }
        }
        if (submit) {
          authorized();
          // CS5.3: steers go with the first assignment; a retry resends them.
          const round = rec.steers?.length
              ? steerRound(a.start)
              : attempt.repair,
            // PH2.3: a bad hook fails before the request counts as made.
            sent = entry(a, true, round);
          rec.firstDispatch ??= now;
          attempt.requested ??= now;
          flush();
          const result = hear(
            c.worker.call("dispatch", sent, undefined, round),
          );
          if (result.state === "accepted") {
            attempt.ack = now;
            attempt.run = result.id;
            attempt.providerWait = result.wait;
            flush();
          } else if (result.state === "failed") {
            row(
              "configuration",
              driver,
              result.detail ?? "Inspect the worker configuration.",
            );
            continue;
          }
          report.actions.push(`Requested worker for ${t.id}`);
        }
      }
      // CS5.2: a running worker gets waiting steers at once on its branch head.
      if (
        canWrite &&
        chosen &&
        c.worker &&
        controlsAttempt &&
        attempt.ack &&
        attempt.run &&
        rec.steers?.length
      ) {
        const head = branchHead();
        // PH2.3: a bad hook fails before the steers become a round.
        prompt(t, true, steering(head));
        const round = steerRound(head);
        round.sent = false;
        flush();
        sendRound(round, head, true);
        report.actions.push(`Requested repair for ${t.id}`);
        if (round.sent) {
          feedback = round.sources;
          row(
            "repair",
            attempt.run ?? attempt.session,
            `${round.finding}. ${openPR}`,
            head,
          );
          continue;
        }
      }
      // An unacknowledged steer round shows until a PR or a new round.
      const steered = attempt.repair?.sources?.every(
        (s) => s.kind === "comment",
      )
        ? attempt.repair
        : undefined;
      if (steered?.sent === false) {
        row(
          "repair-failed",
          driver,
          steered.detail ??
            runnerDetail() ??
            `Inspect the unacknowledged steering round for ${a.branch}.`,
          steered.head,
        );
        continue;
      }
      row(
        attempt.ack
          ? attempt.providerWait === "human"
            ? "human-host"
            : "running"
          : "dispatch-unknown",
        attempt.run ?? attempt.session ?? driver,
        runnerDetail() ??
          (attempt.ack
            ? "Observe the PR or inspect the bound worker."
            : "Look up the existing attempt before retrying."),
        undefined,
        attempt.providerWait === "human"
          ? undefined
          : (attempt.ack ?? attempt.requested),
      );
    } catch (e) {
      if (
        e === saveError ||
        e instanceof Contention ||
        e instanceof SetupNeeded ||
        e instanceof RateLimited
      )
        throw e;
      // A failed read says nothing about whether the PR should land.
      keep = true;
      const ambiguous = !!rec.attempt?.requested && !rec.attempt.ack;
      row(
        ambiguous ? "dispatch-unknown" : "configuration",
        driver,
        e instanceof Error ? e.message : String(e),
        undefined,
        ambiguous ? rec.attempt?.requested : undefined,
      );
    } finally {
      // BU7: a PR this pass no longer lands loses auto-merge. A merged or
      // closed one, or one a person turned off, needs no call.
      const at = rec.attempt,
        armed = at?.armed;
      // MQ6.1, MQ6.2: a queued PR leaves the queue in the same case, and
      // one waiting to enter loses auto-merge.
      if (!keep) dequeue();
      if (at && armed && !keep && write && lets(at)) {
        const off =
          (!!observed && (!observed.open || !observed.autoMerge)) ||
          disarm(armed.id);
        if (off) {
          delete at.armed;
          flush();
        }
      }
      // GP7.4: a task PR whose gate is missing or disagrees with this pass
      // for longer than one sweep gets one run of the gate workflow. A row
      // the cap settles after the loop gets the check then.
      const head = observed?.open ? observed.head : undefined,
        seen = at?.gate,
        landing = landsAt;
      const gateCheck = (shown?: Row) => {
        // DR1.2: an unselected row may differ from the gate's on purpose.
        if (
          !(
            canWrite &&
            chosen &&
            at &&
            head &&
            landing &&
            shown?.task === t.id &&
            shown.phase.head === head &&
            covered(hub, landing, rules)
          )
        )
          return;
        if (hub.gateStatus(landing.repository, head) === fromRow(shown)[0]) {
          if (seen) {
            delete at.gate;
            flush();
          }
        } else if (seen?.head !== head) {
          at.gate = { head, at: now };
          flush();
        } else if (!seen.sent && minutes(seen.at, now) >= policy.sweepMinutes) {
          seen.sent = now;
          flush();
          try {
            hub.dispatchGate(landing.repository);
            report.actions.push(
              `Asked GitHub Actions to run the gate for ${t.id}`,
            );
          } catch (e) {
            if (!(e instanceof GitHubHttpError)) throw e;
            report.actions.push(
              `GitHub refused to run the gate for ${t.id}: ${e.message}`,
            );
          }
        }
      };
      if (waited) waited.after = gateCheck;
      else gateCheck(report.rows.at(-1));
    }
  }
  // MQ21: each capped queue base lets in the first PRs in line that fit,
  // and holds the rest. A PR already counted, or in a stack already sent,
  // gets its row as it would have had. Each row goes in its task's place.
  for (const [key, list] of waiters) {
    const d = list[0].dest,
      cap = capFor(d)!,
      counted = countOf(d),
      mine = new Set(list.map((w) => w.task)),
      // MQ21.3: an entry over the cap is still in the queue.
      over = Object.entries(state.tasks).some(
        ([id, r]) =>
          !mine.has(id) &&
          !r.finished &&
          !!r.attempt?.overCap &&
          lineKey(r.attempt.assignment.destination) === key,
      ),
      sent = new Set(
        Object.values(state.tasks).flatMap((r) => {
          const m = r.attempt?.stackMerge;
          return m && m.state !== "failed" && m.state !== "expired"
            ? m.heads
            : [];
        }),
      ),
      head = (w: Waiter) => rowReads.get(w.task)?.pull?.head ?? "",
      free = list.filter((w) => !counted.has(w.number) && !sent.has(head(w))),
      groups = new Map<string, Waiter[]>();
    for (const w of free) {
      const k = w.stack === undefined ? `#${w.number}` : `stack ${w.stack}`;
      groups.set(k, [...(groups.get(k) ?? []), w]);
    }
    // MQ21.4: a stack's place is its first PR's, which delivery order
    // reads first, since each PR above waits on the one below.
    const units = [...groups.values()].map((ws) => ({
        ws,
        size: ws.length,
        over: ws.some((w) => w.over),
      })),
      room = cap.cap - counted.size,
      // §D7: the order costs reads, so a writing pass reads it only when a
      // PR can't enter. A read-only pass gives the gate its line.
      ranked =
        canWrite &&
        units.reduce((n, u) => n + u.size, 0) <= room &&
        !units.some((u) => u.over)
          ? undefined
          : units.map((u) => ({ ...u, rank: u.ws[0].rank() })),
      fates = ranked
        ? admit(ranked, counted.size, cap.cap, over)
        : units.map((u) => ({ unit: u, in: true as const, over: false })),
      // §D14: a held row counts the entries this pass let in too.
      taken =
        counted.size + fates.reduce((n, f) => n + (f.in ? f.unit.size : 0), 0),
      settle = (w: Waiter, make: () => void, place?: Place) => {
        make();
        const made = fill(w.slot);
        if (place) made.line = place;
        w.after?.(made);
      };
    for (const w of list) if (!free.includes(w)) settle(w, w.go);
    for (const f of fates) {
      const u = f.unit,
        line = f.in ? 0 : f.place,
        rank = "rank" in u ? (u.rank as Rank) : undefined;
      if (f.in && f.over) for (const w of u.ws) w.overCap();
      for (const w of u.ws) {
        const place = rank && {
          base: key,
          number: w.number,
          stack: u.ws[0].number,
          size: u.size,
          rank,
          // MQ21.3: the gate ranks a recorded entry over the cap as one.
          over: u.over,
        };
        if (f.in) settle(w, w.go, place);
        else
          settle(
            w,
            () => w.hold(heldText(w.url, d.base, taken, cap, line)),
            place,
          );
      }
    }
    heldUnits.set(key, {
      taken,
      held: fates.flatMap((f) => (f.in ? [] : [f.unit as Unit])),
    });
    (report.queueCaps ??= []).push({
      base: key,
      cap: cap.cap,
      source: cap.source,
      counted: [...counted],
      over,
      ...(cap.unmeasured ? { unmeasured: cap.unmeasured } : {}),
    });
  }
  // SK5.1, SK5.3: one request per stack per set of heads. It names the
  // highest PR whose row, and the row of every unlanded PR below it, is
  // `landing`; a PR above the bottom is ready only where the gate is required.
  for (const [task, bottom] of stackReady) {
    if (bottom.below) continue;
    const chain = [bottom];
    for (let id = task; ; ) {
      const up = [...stackReady].find(([, s]) => s.below === id);
      if (!up) break;
      chain.push(up[1]);
      id = up[0];
    }
    const top = chain.at(-1)!;
    if (
      chain.some((s) => s.sent) ||
      stackFailed.some((h) => top.heads.every((x, i) => h[i] === x)) ||
      !chain.every((s) => s.may())
    )
      continue;
    top.send(top.heads);
  }
  // SK4.1-SK4.4, SK4.8: once every PR is read, a stack that misses a head
  // it must hold rebases once per set of heads.
  if (canWrite)
    for (const s of [...stacksToRebase(stackMembers), ...moves]) {
      const tasks = s.members.map((m) => m.task).join(", ");
      for (const m of s.members) m.attempt.rebase = s.key;
      flush();
      let r: ReturnType<typeof githubStackRebase>;
      try {
        const run = rebaseBelowConflicts(
          s.rebase,
          s.members.map((m) => !!m.pull.behind),
          (plan) => (c.stackRebase ?? githubStackRebase)(s.repository, plan),
        );
        r = run.r;
        const left = s.rebase.branches.slice(run.s.branches.length);
        if (left.length)
          report.actions.push(
            `${left[0].branch} stopped on a head the stack rebase of ${tasks} made, so the branches below it rebased alone`,
          );
      } catch (e) {
        // A failed fetch or tool retries on the next pass.
        for (const m of s.members) delete m.attempt.rebase;
        flush();
        report.actions.push(
          `The stack rebase of ${tasks} failed: ${(e as Error).message}`,
        );
        continue;
      }
      if ("refused" in r)
        report.actions.push(
          `The stack rebase of ${tasks} pushed nothing: ${r.refused}`,
        );
      else if ("conflict" in r) {
        const { branch, paths } = r.conflict,
          m = s.members.find((x) => x.pull.branch === branch);
        // SK4.4: that task's pass sends its conflict round through BU2.
        if (m)
          m.attempt.rebaseConflict = {
            pair: `${m.pull.head}..${m.pull.baseHead}`,
            paths,
          };
        flush();
        report.actions.push(
          `The stack rebase of ${tasks} stopped on a conflict in ${branch}`,
        );
      } else {
        const heads = new Map(s.rebase.branches.map((b) => [b.branch, b.head]));
        for (const p of r.pushed) heads.set(p.branch, p.head);
        s.members.forEach((m, i) => {
          const pushed = r.pushed.find((p) => p.branch === m.pull.branch);
          if (!pushed) return;
          // SK4.8: the head GitHub took for the branch below, which the
          // atomic push set or left as read.
          m.attempt.assignment.start = i
            ? heads.get(s.members[i - 1].pull.branch)!
            : s.rebase.baseHead;
          if (m.attempt.published) m.attempt.published.head = pushed.head;
        });
        flush();
        if (r.pushed.length)
          report.actions.push(
            `Rebased the stack of ${tasks} and pushed ${r.pushed.map((p) => p.branch).join(", ")}`,
          );
      }
    }
  // BU8: in each line, the first queued PR in landing order is updated
  // once no PR ahead of it is about to land; the rest wait their turn. Each
  // row goes back in its task's place.
  const placed: (typeof report.rows)[number][] = [];
  for (const q of queued) {
    const ahead = lines.get(q.key);
    if (ahead)
      q.emit(
        "queued",
        `Waiting for ${ahead} to land or drop out before updating ${q.url}.`,
      );
    else {
      lines.set(q.key, q.url);
      q.emit("base-update", q.update());
    }
    placed.push(report.rows.pop()!);
  }
  queued.forEach((q, i) => report.rows.splice(q.index + i, 0, placed[i]));
  // MQ12.1, MQ12.2: one jump in flight per queue base. The pass tries its
  // PRs in order until GitHub takes one; the rest get their row without a
  // jump. Each row goes in its task's place.
  for (const list of jumps.values()) {
    let taken = list[0].inFlight();
    for (const j of list.sort((x, y) => firstJump(x.jump, y.jump))) {
      if (taken) j.skip();
      else taken = j.go();
      fill(j.slot);
    }
  }
  for (const follow of followers) follow();
  settleTrains();
  report.done = plan.tasks.length > 0 && done.size === plan.tasks.length;
  if (!publicationTask) integrated = verifyIntegration();
  // SI4: after the task rows, so a task PR about to land goes first (SI4.8).
  const issue = specIssues.get(plan.name),
    syncing = Boolean(canWrite && issue && active(issue));
  // SI5.4: rounds land while tasks still do.
  if (!implementation.every((t) => done.has(t.id)))
    report.integrations = integrate(
      hub,
      policy,
      state,
      done,
      syncing,
      flush,
      finals,
      now,
      false,
      finalLine,
    );
  const phases = new Map(report.rows.map((r) => [r.task, r.phase.kind]));
  const syncRows = syncIntegrations(
    {
      hub,
      policy,
      state,
      write: syncing,
      land: syncing && finals,
      save: flush,
      login: c.login,
      blocker: (d) =>
        [...rowReads].find(
          ([id, { pull, dest }]) =>
            pull?.open &&
            dest &&
            same(dest.repository, d.repository) &&
            dest.base === d.base &&
            (phases.get(id) === "landing" ||
              (pull.incorporated && !!pull.pending?.length)),
        )?.[1].pull?.url,
    },
    Object.keys(policy.integrations).filter((k) =>
      implementation.some((t) => {
        const d = target(policy, t.id, t.repo),
          from = policy.repositories[k];
        return same(d.repository, from.repository) && d.base === from.base;
      }),
    ),
  );
  report.done =
    report.done && integrated && (report.publication?.authorized ?? true);
  if (
    policy.progress === "pull" &&
    c.edits &&
    (report.done || state.progress)
  ) {
    const owner = specIssues.get(plan.name),
      tracker = specsDestination(policy, repo);
    report.progress = progressPR(
      hub,
      repo,
      policy.specsBranch,
      c.tip,
      state,
      // Finish an older in-flight PR, but create edits only for a landed epic.
      report.done ? c.edits(new Set(done.keys())) : [],
      !!(canWrite && owner && active(owner)),
      flush,
      tracker && {
        dest: tracker,
        auto: finals,
        // BU8: the progress PR comes last in its line.
        ahead: lines.get(`${repo}:${policy.specsBranch}`.toLowerCase()),
        cover: () => covered(hub, tracker, rules),
        queue: () => queueOf(tracker),
        workflow: workflowUpdates(policy, tracker),
        onUpdateCandidate:
          !state.paused && owner && active(owner)
            ? c.onUpdateCandidate
            : undefined,
      },
    );
    if (report.progress.state !== "recorded") report.done = false;
  }
  report.performance = performance(state, policy);
  // A gate snapshot judges checks and needs no diagnosis.
  // MQ19.1: a pass samples its slow queued commits under the cap in force,
  // or the build limit where the cap is off. Only a writing pass saves them.
  if (!hub.snapshotted)
    diagnoseRows(hub, report.rows, state, now, policy, (d) => {
      const rule = queueOf(d);
      return rule && (capFor(d)?.cap ?? build(rule));
    });
  // MQ19.4: later epics of this run see the samples this pass took.
  c.samples?.set(plan.name, state.capSamples);
  const finalWaits: Record<string, Phase> = {};
  function wait(
    task: string,
    kind: string,
    owner: string,
    next: string,
    head?: string,
    source?: string,
  ) {
    const p = phase(
      state.finalWaits?.[task],
      kind,
      owner,
      next,
      now,
      policy.sweepMinutes,
      head,
    );
    finalWaits[task] = unscheduled(p);
    report.waits.push({
      task,
      phase: p,
      notice: alarm(p, now, policy),
      ...(source ? { source } : {}),
    });
  }
  for (const s of syncRows) wait(s.task, s.kind, s.owner, s.next, s.head);
  for (const i of report.integrations)
    if (i.state !== "merged")
      wait(
        `integrate ${i.repository}:${i.to}`,
        i.wait,
        i.owner,
        i.next,
        i.head,
        i.source,
      );
  // MQ14.2: one notice for a login GitHub refused a jump, while a
  // destination in that repository still jumps.
  for (const [repository, j] of Object.entries(state.jumps ?? {}))
    if (
      j.refused &&
      same(j.login, c.login) &&
      Object.values(policy.repositories).some(
        (d) => same(d.repository, repository) && d.queueJump !== "off",
      )
    )
      wait(
        `queue jumps in ${repository}`,
        "configuration",
        driver,
        `GitHub refused ${j.login}'s jump to the front of the merge queue in ${repository}: the login lacks the "Jump to the front of the queue" permission. Give ${j.login} the Admin role or a role with that permission, or set queueJump to off for ${repository}.`,
      );
  if (report.progress && report.progress.state !== "recorded") {
    const { state: status, url } = report.progress,
      { wait: landing, next } =
        "wait" in report.progress ? report.progress : {};
    const kind =
      landing ??
      (status === "review"
        ? "human-review"
        : status === "unknown"
          ? "dispatch-unknown"
          : "ready");
    wait(
      "record checkboxes",
      kind,
      kind === "human-review" || kind === "human-merge"
        ? "spec PR reviewers"
        : kind === "checks"
          ? "CI"
          : driver,
      next ??
        (url
          ? `Inspect the progress PR ${url}.`
          : "Look up the progress branch and its PR."),
      state.progress?.head,
    );
  }
  // RC3, RC4, §D4: a removed task with no work is released, and one with
  // work waits on a person.
  // MT8.4: a removed member is the set's to drop while its lead holds a claim.
  const inSets = new Set(
    plan.tasks.flatMap((t) => {
      const r = state.tasks[t.id];
      return r?.attempt && !r.finished ? (r.members ?? []) : [];
    }),
  );
  for (const r of removedTasks(
    hub,
    refs,
    policy,
    plan,
    state,
    read,
    pullsInto,
  ).filter((r) => !inSets.has(r.task))) {
    // PJ11.8: a task row a pass can still archive keeps the task's state
    // until a later pass archives it.
    const rows = Object.keys(state.tasks[r.task]?.rows ?? {}),
      archiving =
        !!policy.projects &&
        syncBoards(policy.projects, state, !!isPrivate(repo)).some((u) =>
          rows.includes(u),
        );
    if (canWrite)
      report.actions.push(
        ...settleRemoved(c, refs, state, r, !r.work && !archiving, flush),
      );
    if (r.work) wait(r.task, "conflict", driver, removedNotice(r));
  }
  // BU5: an open spec PR is kept current as a task PR is. It has no worker,
  // so its conflict goes to the driver, which rebuilds it. No pass merges it.
  const specDest = specsDestination(policy, repo),
    seen = new Set<string>();
  // shortcut: a spec PR is only read through the destination for the
  // tracker's specsBranch; add one when specs live elsewhere.
  for (const s of specDest
    ? hub.specPulls(repo, policy.specsBranch, policy.specsPath)
    : []) {
    const names = s.paths.flatMap((p) =>
      p
        .slice(policy.specsPath.length + 1)
        .replace(/\.md$/, "")
        .split("/"),
    );
    // BU5.2: a changed spec belongs to its epic; a new one to every epic.
    if (!s.added && !names.some((n) => plan.specs.includes(n))) continue;
    seen.add(String(s.number));
    const pull = hub.observe(specDest!, s.branch, s.head, {
        number: s.number,
        repo,
        branch: s.branch,
        head: s.head,
      }),
      base = pull?.baseHead;
    if (!pull?.open || !pull.behind || !base) continue;
    const task = `spec PR #${s.number}`;
    if (pull.mergeable !== false && queueOf(specDest!)) continue;
    if (pull.mergeable === false) {
      const paths = hub.conflictPaths(repo, base, pull.head);
      report.specPulls.push({
        number: s.number,
        url: pull.url,
        branch: s.branch,
        head: pull.head,
        base,
        paths,
      });
      wait(
        task,
        "conflict",
        driver,
        `${policy.specsBranch} at ${base} doesn't merge cleanly into ${pull.url} at ${pull.head}. Both sides changed: ${paths.length ? paths.join(", ") : "no path GitHub listed"}. Rebuild ${s.branch} on ${policy.specsBranch} in a new PR and close this one.`,
        pull.head,
      );
      continue;
    }
    const slot = ((state.specPulls ??= {})[s.number] ??= {});
    wait(
      task,
      "base-update",
      driver,
      updateBase(c, slot, pull, specDest!, canWrite, flush, () =>
        report.actions.push(`Requested a base update for ${task}`),
      ),
      pull.head,
    );
  }
  // PJ2.5, PJ4.5: only a writing pass on an open, unpaused epic makes its
  // board.
  const epicIssue = specIssues.get(plan.name);
  if (
    canWrite &&
    policy.projects &&
    epicIssue?.state === "open" &&
    active(epicIssue)
  ) {
    const made = epicBoard(
      hub,
      policy.projects,
      state,
      !!isPrivate(repo),
      flush,
    );
    report.actions.push(...made.actions);
    if (made.wait)
      wait("projects board", "configuration", "board owner", made.wait);
  }
  // PJ2-PJ5: the spec issues this pass drives and their task PRs, with the
  // values every board shows. A paused spec's items wait with it.
  function syncProjects(write: boolean) {
    const p = policy.projects;
    if (!p) return;
    const live = (spec: string) =>
      authority(spec).every((n) => {
        const i = specIssues.get(n);
        return !!i && active(i);
      });
    const wanted: Wanted[] = [];
    for (const [n, i] of specIssues) {
      const members = ordered.filter((t) => authority(t.spec).includes(n)),
        slot = state.specIssues[n];
      if (!live(n)) continue;
      // PJ3.2: `In progress` from the first claim on, even once it's released.
      const started =
        slot.started ||
        members.some((t) => !!state.tasks[t.id]?.attempt || done.has(t.id));
      if (started) slot.started = true;
      wanted.push({
        url: i.html_url,
        values: {
          Status: specStatus(
            started,
            i.state === "closed" && i.state_reason === "completed",
          ),
          Progress: `${members.filter((t) => done.has(t.id)).length}/${members.length}`,
          Epic: plan.name,
        },
        items: slot.projects,
        keep: (items) => (slot.projects = items),
      });
    }
    const boards = syncBoards(p, state, !!isPrivate(repo)),
      own = epicBoardUrl(p, state),
      // PJ9.3, PJ9.4: only the epic's own board, when a pass may write it,
      // gets task rows.
      board = own && own !== p.board && boards.includes(own) ? own : undefined,
      place = new Map(ordered.map((t, i) => [t.id, i])),
      rows: WantedRow[] = [],
      keep = (id: string, url: string) => (row: TaskRow | undefined) => {
        const rec = (state.tasks[id] ??= {}),
          kept = { ...rec.rows };
        if (row) kept[url] = row;
        else delete kept[url];
        if (Object.keys(kept).length) rec.rows = kept;
        else delete rec.rows;
      };
    // PJ9, PJ10: each task's row, with its `Status` from its row kind.
    for (const r of board
      ? new Map(report.rows.map((r) => [r.task, r])).values()
      : []) {
      const rec = state.tasks[r.task];
      if (!live(r.spec)) continue;
      const t = r.definition,
        status = taskStatus(
          r.phase.kind,
          !!rec.stopped,
          done.has(r.task),
          !!rowReads.get(r.task)?.pull?.draft,
        ),
        waits = t.requires
          .filter((id) => !done.has(id))
          .sort((a, b) => (place.get(a) ?? 0) - (place.get(b) ?? 0)),
        // MT9.1, SK3: a member's row shows its set's PR, a stacked task
        // its own.
        pull = r.pullUrl;
      rows.push({
        task: r.task,
        title: rowTitle(t.title),
        body: rowBody(r.task, specIssues.get(r.spec)?.html_url, pull),
        values: {
          ...(status && { Status: status }),
          Epic: plan.name,
          Task: r.task,
          ...(t.group && { Group: t.group }),
          ...(waits.length && { "Waits on": waits.join(", ") }),
          ...(pull && { PR: pull }),
        },
        row: rec.rows?.[board!],
        keep: keep(r.task, board!),
      });
    }
    // PJ11.3, PJ11.8: a task the plan no longer has loses its row.
    for (const [id, rec] of Object.entries(state.tasks))
      if (board && rec.rows?.[board] && !place.has(id))
        rows.push({
          task: id,
          title: "",
          body: "",
          values: {},
          row: rec.rows[board],
          removed: true,
          keep: keep(id, board),
        });
    // PJ12: no task PR goes on a board, and each one stored or named is
    // archived once.
    const pulls: PullItem[] = [],
      named = new Set<string>();
    for (const r of report.rows) if (r.pullUrl) named.add(r.pullUrl);
    for (const rec of Object.values(state.tasks)) {
      const prior = rec.projects;
      if (rec.finished?.url) named.add(rec.finished.url);
      if (!prior) continue;
      for (const u of [prior.pull, ...(prior.replaced ?? [])]) named.add(u);
      for (const [url, item] of Object.entries(prior.boards))
        pulls.push({
          board: url,
          item: item.item,
          drop: () => {
            const left = { ...rec.projects!.boards };
            delete left[url];
            // shortcut: the earlier PRs go with the last stored item, so a
            // board swept later misses them; keep them until every board
            // is swept if that matters.
            if (Object.keys(left).length)
              rec.projects = { ...rec.projects!, boards: left };
            else delete rec.projects;
          },
        });
    }
    const records = { ...state.boards };
    report.warnings = keepItems(
      hub,
      boards,
      wanted,
      records,
      now,
      write,
      // A pass whose specs are all paused archives nothing either.
      [...specIssues.keys()].some(live)
        ? { board, epic: plan.name, wanted: rows, pulls, named }
        : undefined,
    );
    state.boards = records;
  }
  if (write) {
    // IS4, RC1.1: each spec issue lists its tasks, paused or not. A box is
    // ticked only for a verified landing, so a person's tick or untick is
    // reverted here. A paused pass reads no PR, so its lines keep theirs.
    // IS10.3: the revision links follow the approval this pass read.
    const pulls = new Map(report.rows.map((r) => [r.task, r.pullUrl]));
    for (const [n, i] of specIssues) {
      const body = refreshChecklist(
        withRevision(i.body ?? "", repo, c.approvals[n]!),
        plan,
        n,
        state,
        repo,
        (id) => done.has(id),
        canWrite
          ? (id) => trainUrls.get(id) ?? pulls.get(id) ?? done.get(id)?.url
          : undefined,
      );
      if (body === i.body || !active(i)) continue;
      i.body = hub.updateIssue(repo, i.number, { body }).body;
      report.actions.push(`Updated the checklist on #${i.number}`);
    }
  }
  if (canWrite) {
    // Closed spec PRs' update pairs can't recur.
    for (const n of Object.keys(state.specPulls ?? {}))
      if (!seen.has(n)) delete state.specPulls![n];
    state.finalWaits = finalWaits;
    for (const [n, i] of specIssues) {
      const members = ordered.filter((t) => authority(t.spec).includes(n)),
        slot = state.specIssues[n],
        // A reopen keys on the newest spec commit behind the issue's tasks:
        // the approval of this spec or of a spec it includes, or the untick
        // of an open task, which reopens it with no new approval.
        sha = members
          .flatMap((t) => {
            const a = c.approvals[t.spec],
              u = c.unticked?.[t.id];
            return [
              ...(a ? [{ commit: a.sha, at: a.at }] : []),
              ...(u && !state.tasks[t.id]?.finished ? [u] : []),
            ];
          })
          .reduce((a, u) => (Date.parse(u.at) > Date.parse(a.at) ? u : a), {
            commit: c.approvals[n]!.sha,
            at: c.approvals[n]!.at,
          }).commit;
      if (!active(i) || !members.length) continue;
      if (
        (n !== plan.name || report.done) &&
        members.every((t) => done.has(t.id)) &&
        i.state === "open"
      ) {
        hub.updateIssue(repo, i.number, {
          state: "closed",
          state_reason: "completed",
        });
        Object.assign(i, { state: "closed", state_reason: "completed" });
        report.actions.push(`Closed spec issue #${i.number}`);
      } else if (
        // IS4.5: a closed issue whose spec gained or reopened a task opens
        // once per approved spec commit. Closing needs every task done and
        // this needs one never landed, so the two can't alternate.
        i.state === "closed" &&
        i.state_reason !== "not_planned" &&
        slot.reopened !== sha &&
        members.some((t) => !state.tasks[t.id]?.finished)
      ) {
        hub.updateIssue(repo, i.number, { state: "open" });
        i.state = "open";
        slot.reopened = sha;
        report.actions.push(`Reopened spec issue #${i.number}`);
      }
    }
    // A lost close reply is reconciled independently of the verified completion.
    for (const t of Object.values(state.tasks))
      if (t.finished && t.issue && !t.issueClosed) {
        hub.updateIssue(repo, t.issue, {
          state: "closed",
          state_reason: "completed",
        });
        t.issueClosed = true;
      }
    syncProjects(true);
    state.completed = report.done;
    state.completedTip = report.done ? c.tip : undefined;
    updateNotices(hub, state, report, now, flush);
    if (
      c.scheduled &&
      (!state.heartbeat || minutes(state.heartbeat, now) >= heartbeatMinutes)
    )
      state.heartbeat = now;
    flush();
    // IS5.3, IS5.8: a claim ref goes once the saved state records its
    // generation as released or landed.
    for (const t of plan.tasks)
      for (const l of spentRefs(refs.of(t.spec, t.id), state.tasks[t.id]))
        refs.remove(l);
  } else syncProjects(false);
  report.trackingIssues = trackingIssues(state);
  return report;
}
