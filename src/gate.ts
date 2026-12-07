import { branchTemplate, specBranch, taskBranch } from "./adopt.ts";
import { progressPrefix } from "./progress.ts";
import {
  branchLines,
  type BranchLine,
  type UpdateCandidate,
} from "./branch-updates.ts";
import { receipts, type ThreadComment } from "./commands.ts";
import type { GitHub, QueuedCommit } from "./github.ts";
import type { Report, Row } from "./pass.ts";
import type { Destination, Policy } from "./policy.ts";
import type { Journal } from "./state.ts";
import {
  admit,
  capOf,
  heldText,
  lowestMeasured,
  type Place,
  type Samples,
} from "./queue-cap.ts";

/** GP1.1: the one commit status context the gate posts. */
export const GATE = "avoozl/gate";

export type GateState = "pending" | "failure" | "success";
/** One read-only pass over an epic, with the state it read. */
export interface Epic {
  report: Report;
  state: Journal;
  updates?: UpdateCandidate[];
}
export interface Verdict {
  repo: string;
  pr: number;
  url: string;
  head: string;
  kind: "task" | "ambiguous" | "other";
  task?: string;
  state: GateState;
  reason: string;
  /**
   * GP5.1: the landing decision the pass last recorded for this head: a
   * phase kind, `done`, `unseen` when it hasn't recorded this head, or
   * `none` for a PR no task holds.
   */
  pass: string;
  /** MQ4.2: the queued commit the status goes on, for a queue entry. */
  commit?: string;
  /** MQ20.4: only the queue's cap holds the head. */
  held?: boolean;
}
export interface Gate {
  hub: GitHub;
  /** The tracker, whose policy and epics the gate reads. */
  repo: string;
  policy: Policy;
  /**
   * Read-only passes over the merged epics `wanted` keeps, given each
   * root and its specs, read once a run.
   */
  epics: (wanted: (name: string, specs: string[]) => boolean) => Epic[];
  /**
   * MQ19.4: every merged epic's build samples, read once a run, so an epic
   * with no open PR still gives its measured cap. Without it, the gate
   * reads the samples of the epics it loaded.
   */
  samples?: () => (Samples | undefined)[];
  /** Where a status links, such as the workflow run. */
  link?: string;
}
export interface Pull {
  number: number;
  state: string;
  draft: boolean;
  html_url: string;
  head: { ref: string; sha: string };
  base: { ref: string };
  user: { login: string };
  /** SK3.6: the stack GitHub holds the PR in, with the stack's base. */
  stack?: { base: { ref: string } } | null;
}
interface Status {
  context: string;
  state: string;
  description: string | null;
  created_at: string;
}

/** GP2.2: kinds where the pass would land the head, or a person would. */
// MQ3.6: a PR in the merge queue lands. SK3.6: a stacked PR that passes on
// its own merits and holds the head below lands with the PRs below it.
const ready = new Set(["landing", "human-merge", "merge-queue", "stacked"]);
/** Kinds that wait on something that moves by itself. */
const waits = new Set([
  "checks",
  "human-review",
  "base-update",
  "queued",
  "running",
  "review",
  "ready",
  "claim",
  "dispatch",
  "dispatch-unknown",
  "prerequisites",
  "manual",
  // RL4.4: a task past its review round cap waits on the driver's ruling.
  "review-cap",
  // MQ20.2: a PR held out of a full merge queue waits for room.
  "queue-full",
]);
const eligible = (pass: string) => pass === "done" || ready.has(pass);
const held = (pass: string) =>
  !!pass && !eligible(pass) && pass !== "unseen" && pass !== "none";

/** GP1.3: the status description, at most 140 characters, ending in the pass tag. */
export function description(v: Pick<Verdict, "reason" | "pass">) {
  const tag = ` [pass: ${v.pass}]`,
    room = 140 - tag.length;
  const reason =
    v.reason.length > room ? v.reason.slice(0, room - 1) + "…" : v.reason;
  return reason + tag;
}
/**
 * GP8.5: only what the posted status shows, for a public log of a run
 * whose tracker is private.
 */
export const statusFields = (v: Verdict) => ({
  repository: v.repo,
  pr: v.pr,
  head: v.head,
  ...(v.commit ? { commit: v.commit } : {}),
  state: v.state,
  description: description(v),
});
const tagOf = (s: Status) =>
  /\[pass: ([a-z-]+)\]$/.exec(s.description ?? "")?.[1] ?? "unseen";

export function destinationOf(p: Policy, repo: string, base: string) {
  return Object.values(p.repositories).find(
    (d) => d.repository.toLowerCase() === repo.toLowerCase() && d.base === base,
  );
}
/**
 * SI7.3: the integration a final PR from `head` into `base` lands under: from
 * its integration branch, or the branch a shadow's head is pushed to.
 */
export function finalOf(p: Policy, repo: string, base: string, head: string) {
  return Object.entries(p.integrations).find(
    ([k, d]) =>
      d.repository.toLowerCase() === repo.toLowerCase() &&
      d.base === base &&
      (head === p.repositories[k].base || head.startsWith("avoozl-final/")),
  )?.[1];
}
/** SK3.6: a PR's destination by its base, or a stacked PR's by its stack's base. */
export function pullDestination(p: Policy, repo: string, pull: Pull) {
  return (
    destinationOf(p, repo, pull.base.ref) ??
    (pull.stack ? destinationOf(p, repo, pull.stack.base.ref) : undefined)
  );
}

/** GP1, GP2, GP3: evaluates PRs in one destination repository. */
export class Evaluation {
  private open?: Pull[];
  private loaded?: Epic[] | Error;
  private posted = new Map<string, string>();
  private writers = new Map<string, boolean>();
  readonly g: Gate;
  readonly dest: string;
  /** Specs whose epics load even with no open PR, such as an event's. */
  readonly specs = new Set<string>();
  constructor(g: Gate, dest = g.repo) {
    this.g = g;
    this.dest = dest;
  }
  /** GP3.2: every open PR, read from the pull list, not commit association. */
  openPulls() {
    const { policy } = this.g,
      sources = [
        ...Object.values(policy.repositories),
        ...Object.values(policy.integrations),
        ...Object.values(policy.tasks),
      ].flatMap((d) => (d.checkSources ? [d.checkSources] : []));
    return (this.open ??= this.g.hub.openPulls<Pull>(this.dest, sources));
  }

  writer(repo: string, login: string) {
    const key = `${repo}\n${login}`.toLowerCase();
    if (!this.writers.has(key))
      this.writers.set(key, this.g.hub.writer(repo, login));
    return this.writers.get(key)!;
  }
  /**
   * An epic can hold an open PR only through a task branch of one of its
   * specs or its progress branch, so the gate loads just those epics.
   */
  private wanted(name: string, specs: string[]) {
    if (specs.some((s) => this.specs.has(s))) return true;
    return this.openPulls().some((p) => {
      const d = pullDestination(this.g.policy, this.dest, p);
      return d
        ? p.head.ref.startsWith(progressPrefix(name)) ||
            specs.some((s) => specBranch(branchTemplate(d), s, p.head.ref))
        : // SI7.3: any epic on the integration may hold a final PR.
          !!finalOf(this.g.policy, this.dest, p.base.ref, p.head.ref);
    });
  }
  epics() {
    if (!this.loaded)
      try {
        // The passes read each task PR's conversation, so read them together.
        this.g.hub.prefetch(
          this.openPulls().flatMap((p) =>
            pullDestination(this.g.policy, this.dest, p)
              ? [`repos/${this.dest}/issues/${p.number}/comments`]
              : [],
          ),
        );
        this.loaded = this.g.epics((name, specs) => this.wanted(name, specs));
      } catch (e) {
        this.loaded = e instanceof Error ? e : Error(String(e));
      }
    return this.loaded;
  }
  /** The verdict for PR `number`, or null for a PR the gate doesn't cover. */
  verdict(number: number): Verdict | null {
    const { hub, policy } = this.g,
      pull = hub.api<Pull>(`repos/${this.dest}/pulls/${number}`);
    if (pull.state !== "open") return null;
    const d =
      pullDestination(policy, this.dest, pull) ??
      finalOf(policy, this.dest, pull.base.ref, pull.head.ref);
    if (!d) return null;
    const v: Verdict = {
      repo: this.dest,
      pr: pull.number,
      url: pull.html_url,
      head: pull.head.sha,
      kind: "other",
      state: "pending",
      reason: "",
      pass: "none",
    };
    const say = (state: GateState, reason: string) =>
      Object.assign(v, { state, reason });
    const epics = this.epics();
    // GP2.5: without every epic the gate can't tell a task PR, so it holds.
    if (epics instanceof Error)
      return say("pending", `Avoozl state unreadable: ${epics.message}`);
    const found = bind(epics, pull, d);
    if (found) {
      v.kind = found.row ? "task" : "ambiguous";
      v.task = found.task;
      const rec = found.epic.state.tasks[found.task];
      // IF1.4, IF3.4: a hold shows on the revision's own push, before any
      // writing pass records it.
      const holding =
        found.row?.phase.kind === "prerequisites" &&
        found.row.phase.head === v.head;
      v.pass =
        rec?.finished?.head === v.head
          ? "done"
          : holding
            ? "prerequisites"
            : rec?.phase?.head === v.head
              ? rec.phase.kind
              : "unseen";
    }
    if (pull.draft) return say("pending", "Draft PR.");
    const shared = this.openPulls().filter(
      (p) => p.head.sha === v.head && p.number !== v.pr,
    );
    // GP3.1: a status belongs to a SHA, so a shared head stays pending.
    if (shared.length)
      return say(
        "pending",
        `Head shared with ${shared.map((p) => `#${p.number}`).join(", ")}.`,
      );
    // SI7.3: a final PR's integration row decides it, as a task row does.
    const final = epics
      .flatMap((e) => e.report.integrations)
      .find((i) => i.url === v.url);
    if (final) {
      v.pass = final.wait;
      if (final.head !== v.head)
        return say("failure", `The final PR head isn't ${final.head}.`);
      return (
        this.hold(v, epics, final.wait, final.next, final.line, pull) ??
        say(...fromPhase(final.wait, final.next))
      );
    }
    if (!found) {
      this.checksOnly(v, d);
      const progress = epics.some((e) => e.report.progress?.url === v.url);
      // UL2.1: a behind progress PR the workflow passes over names the
      // holder, as a task PR does.
      const queued = progress && this.passedOver(epics, v);
      if (queued) return say("pending", queued);
      if (
        v.state === "success" &&
        progress &&
        d.reviews > this.approvals(v, pull)
      )
        say("pending", `Waiting for ${d.reviews} approvals on this head.`);
      return v;
    }
    // GP9.5: a paused spec's pass reads none of its PRs, and its task PRs
    // fail.
    const paused = found.epic.report.rows.find(
      (r) => r.task === found.task && r.phase.kind === "paused",
    );
    if (!found.row && paused) return say(...fromRow(paused));
    // GP2.5: a task branch with no row for this PR holds, claimed or not.
    if (!found.row)
      return say(
        "pending",
        found.epic.state.tasks[found.task]?.attempt
          ? `${pull.head.ref} is ${found.task}'s branch, but its claim holds another PR.`
          : `${found.task} has no claim, so its branch can't land yet.`,
      );
    const steer = this.steering(found.epic, found.row, v);
    if (steer) return say(...steer);
    const row = found.row;
    // UL2.1-UL2.3: the pass's row stays `base-update`; only the status
    // names the PR the workflow updates or that holds the line.
    const queued =
      row.phase.kind === "base-update" && this.passedOver(epics, v);
    if (queued) return say("pending", queued);
    return (
      this.hold(v, epics, row.phase.kind, row.phase.next, row.line, pull) ??
      say(...fromRow(row))
    );
  }
  /** MQ20.2, MQ21.1: a head the queue's cap holds gets `pending`. */
  private hold(
    v: Verdict,
    epics: Epic[],
    kind: string,
    next: string,
    line: Place | undefined,
    pull: Pull,
  ) {
    const held = kind === "queue-full" || this.heldBy(epics, line, pull);
    if (held)
      return Object.assign(v, {
        state: "pending" as const,
        reason: `queue-full: ${held === true ? next : held}`,
        held: true,
      });
  }
  private placed = new Map<string, Map<number, number>>();
  private taken = new Map<string, number>();
  /**
   * MQ21.1, §D14: whether the line of every epic the gate read holds
   * `row`'s PR on a capped base, as its `queue-full` text. The gate ranks
   * them as one line, under the lowest cap any epic gave the base and over
   * the entries any of them counted, so a freed slot lets in one PR.
   */
  private heldBy(
    epics: Epic[],
    at: Place | undefined,
    pull: Pull,
  ): string | false {
    if (!at) return false;
    const loads = epics.flatMap((e) =>
      (e.report.queueCaps ?? []).filter((l) => l.base === at.base),
    );
    // MQ19.4, §D15: a pass in the gate knew of no other epic's cap, so a
    // load that fell back on the build limit takes the lowest cap any
    // merged epic's samples measured, as the runner's pass does. A row with
    // a place comes from a pass that gave its base's load.
    const other = this.measuredCap(epics, at.base, pull.base.ref),
      load = loads
        .map((l) =>
          l.unmeasured && other
            ? { ...l, cap: other.cap, source: other.source }
            : l,
        )
        .reduce((a, b) => (b.cap < a.cap ? b : a)),
      counted = new Set(loads.flatMap((l) => l.counted));
    if (!this.placed.has(at.base)) {
      const units = new Map<
        number,
        { rank: typeof at.rank; size: number; over: boolean; numbers: number[] }
      >();
      // SI7.3: a final PR takes one place in the same line.
      for (const e of epics)
        for (const r of [...e.report.rows, ...(e.report.integrations ?? [])]) {
          const p = r.line;
          if (!p || p.base !== at.base || counted.has(p.number)) continue;
          const u = units.get(p.stack) ?? {
            rank: p.rank,
            size: p.size,
            over: p.over,
            numbers: [],
          };
          if (!u.numbers.includes(p.number)) u.numbers.push(p.number);
          units.set(p.stack, u);
        }
      const fates = admit(
          [...units.values()],
          counted.size,
          load.cap,
          loads.some((l) => l.over),
        ),
        places = new Map<number, number>();
      // §D14: a held row counts the entries this run lets in too.
      this.taken.set(
        at.base,
        counted.size + fates.reduce((n, f) => n + (f.in ? f.unit.size : 0), 0),
      );
      for (const f of fates)
        for (const n of f.unit.numbers) places.set(n, f.in ? 0 : f.place);
      this.placed.set(at.base, places);
    }
    const place = this.placed.get(at.base)!.get(at.number);
    return place
      ? heldText(
          pull.html_url,
          pull.base.ref,
          this.taken.get(at.base)!,
          load,
          place,
        )
      : false;
  }
  private lowest?: Map<string, number>;
  /** MQ19.4: the lowest cap 3 or more samples on any epic state measured. */
  private measuredCap(epics: Epic[], key: string, base: string) {
    const { hub, policy } = this.g,
      now = new Date().toISOString();
    this.lowest ??= lowestMeasured(
      [...(this.g.samples?.() ?? []), ...epics.map((e) => e.state.capSamples)],
      policy,
      hub,
      now,
    );
    const cap = this.lowest.get(key),
      rule = cap === undefined ? undefined : hub.queueRule(this.dest, base);
    return rule && capOf("auto", rule, [], now, cap);
  }
  // GP2.6: a destination's checks alone decide a spec, progress or other PR.
  private checksOnly(v: Verdict, d: Destination) {
    // Lenses review task PRs only.
    const { failed, missing } = this.g.hub.checks(
      { ...d, lenses: undefined },
      v.head,
      `${v.url}/checks?sha=${v.head}`,
      null,
    );
    if (failed.length)
      return Object.assign(v, {
        state: "failure",
        reason: `Failed: ${failed.join(", ")}.`,
      });
    if (missing.length)
      return Object.assign(v, {
        state: "pending",
        reason: `Waiting for ${missing.join(", ")}.`,
      });
    return Object.assign(v, { state: "success", reason: "Checks passed." });
  }
  /** Writers other than the author whose latest review approves the head. */
  private approvals(v: Verdict, pull: Pull) {
    const latest = new Map<string, { state: string; commit_id: string }>();
    for (const r of this.g.hub
      .list<{
        id: number;
        user: { login: string };
        state: string;
        commit_id: string;
      }>(`repos/${v.repo}/pulls/${v.pr}/reviews`)
      .sort((a, b) => a.id - b.id))
      if (
        r.user.login.toLowerCase() !== pull.user.login.toLowerCase() &&
        ["APPROVED", "CHANGES_REQUESTED", "DISMISSED"].includes(r.state)
      )
        latest.set(r.user.login.toLowerCase(), r);
    return [...latest].filter(
      ([login, r]) =>
        r.state === "APPROVED" &&
        r.commit_id === v.head &&
        this.writer(v.repo, login),
    ).length;
  }
  /**
   * GP2.3-GP2.4: a task stop, a steer the pass hasn't accepted or
   * delivered, and an open steering round each hold the head.
   */
  private steering(
    epic: Epic,
    row: Row,
    v: Verdict,
  ): [GateState, string] | null {
    const { hub } = this.g,
      { state, report } = epic,
      rec = state.tasks[row.task] ?? {},
      issue = report.trackingIssues.find((i) => i.spec === row.spec)?.number;
    const threads = [
      ...(issue
        ? [
            {
              repo: this.g.repo,
              number: issue,
              url: `https://github.com/${this.g.repo}/issues/${issue}`,
              mark: state.specIssues[row.spec]?.handled,
            },
          ]
        : []),
      {
        repo: this.dest,
        number: v.pr,
        url: v.url,
        mark: rec.handled?.[v.pr],
      },
    ];
    // GP9.4: the App's receipts, which the workflow posts before it
    // evaluates, say which commands count.
    const seen = threads.flatMap((t) =>
      receipts(
        t,
        hub.list<ThreadComment>(`repos/${t.repo}/issues/${t.number}/comments`),
        hub.gateAppId(t.repo),
      ).flatMap((x) =>
        x.command.task === row.task
          ? [{ ...x.command, fresh: x.receipt > (t.mark ?? 0) }]
          : [],
      ),
    );
    // Comment IDs grow across a repository's issues and PRs.
    const last = seen
      .filter((x) => x.word !== "steer")
      .sort((a, b) => a.id - b.id)
      .at(-1);
    if (last?.word === "stop") return ["failure", `Task stopped: ${last.url}`];
    const unread = seen.find((x) => x.word === "steer" && x.fresh);
    if (unread)
      return ["pending", `Steer not yet read by the pass: ${unread.url}`];
    if (rec.steers?.length)
      return ["pending", `Steer not yet delivered: ${rec.steers[0].url}`];
    // CS6 (#1296): the round holds the head until the pass records it closed.
    const round = Object.values(rec.attempt?.repairs ?? {})
      .filter((r) => r.sources?.some((s) => s.kind === "comment"))
      .sort((x, y) => x.at.localeCompare(y.at))
      .at(-1);
    if (round && !round.closed && round.head === v.head)
      return ["pending", "Steering round open on this head."];
    return null;
  }
  /**
   * GP1.4-GP1.5: posts the verdict on its head, unless the newest gate
   * status already says it. A green verdict rereads the PR first and is
   * posted only when the head and draft state are unchanged.
   */
  post(v: Verdict, still = () => this.unmoved(v)) {
    const { hub } = this.g,
      text = description(v),
      sha = v.commit ?? v.head;
    if (this.posted.get(sha) === v.state + text) return false;
    const latest = hub
      .list<Status>(`repos/${v.repo}/commits/${sha}/statuses`)
      .find((s) => s.context === GATE);
    if (latest?.state === v.state && latest.description === text) return false;
    if (v.state === "success" && !still()) return false;
    hub.api(`repos/${v.repo}/statuses/${sha}`, "POST", {
      state: v.state,
      context: GATE,
      description: text,
      target_url: this.g.link ?? v.url,
    });
    this.posted.set(sha, v.state + text);
    return true;
  }
  private unmoved(v: Verdict) {
    const fresh = this.g.hub.fresh<Pull>(`repos/${v.repo}/pulls/${v.pr}`);
    return fresh.state === "open" && !fresh.draft && fresh.head.sha === v.head;
  }
  /**
   * GP3.3: evaluates every open PR, since any event can change any PR's
   * answer and each run rereads current state. MQ4.2: then each queued
   * commit of a queue base that requires the gate.
   */
  runAll() {
    const out = this.run(this.openPulls().map((p) => p.number));
    return [...out, ...this.queued(out)];
  }
  /**
   * MQ4.2-MQ4.4, MQ5.2: posts on each queued commit whether its PR still
   * lands on the head it entered with, from one queue read per queue base,
   * and rereads the queue once before any `success`.
   */
  private queued(pulls: Verdict[]) {
    const { hub, policy } = this.g,
      out: (Verdict & { posted: boolean })[] = [],
      bases = new Set(
        this.openPulls()
          .filter(
            (p) =>
              destinationOf(policy, this.dest, p.base.ref) ||
              finalOf(policy, this.dest, p.base.ref, p.head.ref),
          )
          .map((p) => p.base.ref),
      );
    for (const base of bases) {
      if (!hub.queueGated(this.dest, base)) continue;
      let again: QueuedCommit[] | undefined;
      // MQ4.3: the entry is still queued, on the same PR head.
      const still = (e: QueuedCommit) => () =>
        (again ??= hub.mergeQueue(this.dest, base)).some(
          (x) =>
            x.number === e.number && x.head === e.head && x.commit === e.commit,
        );
      for (const e of hub.mergeQueue(this.dest, base)) {
        // D3: an entry GitHub hasn't built yet gets nothing until a later run.
        if (!e.commit) continue;
        // Only an open PR the gate covers has a verdict to carry.
        const pr = pulls.find((v) => v.pr === e.number);
        if (!pr) continue;
        const v = { ...this.onQueued(pr, e), commit: e.commit };
        out.push({ ...v, posted: this.post(v, still(e)) });
      }
    }
    return out;
  }
  /** MQ4.2, MQ5.2: a queued commit's state from its PR's verdict. */
  private onQueued(pr: Verdict, e: QueuedCommit): Verdict {
    const at = `Queued #${e.number}`;
    // GP2.5: without every epic the gate can't tell whether the PR lands.
    if (this.epics() instanceof Error)
      return { ...pr, state: "pending", reason: `${at}: ${pr.reason}` };
    if (pr.head !== e.head)
      return {
        ...pr,
        state: "failure",
        reason: `${at} entered with ${e.head}, and its head is now ${pr.head}.`,
      };
    // MQ20.4: the cap never fails a queued commit.
    if (pr.state !== "success" && !pr.held)
      return { ...pr, state: "failure", reason: `${at}: ${pr.reason}` };
    if (pr.held)
      return {
        ...pr,
        state: "success",
        reason: `${at}: Every landing condition holds.`,
      };
    return { ...pr, reason: `${at}: ${pr.reason}` };
  }
  /** UL2.4: each base's line, picked once a run, before any verdict posts. */
  private lines?: BranchLine[];
  private linesOf(epics: Epic[]) {
    return (this.lines ??= branchLines(
      epics.flatMap((e) => e.updates ?? []),
      this.dest,
    ));
  }
  /** UL2.1: a behind candidate the workflow passes over names the holder. */
  private passedOver(epics: Epic[], v: Verdict) {
    const line = this.linesOf(epics).find((l) =>
      l.passed.some((c) => c.number === v.pr && c.head === v.head),
    );
    return line && `queued: Waiting for #${line.holder} to land or drop out.`;
  }
  branchUpdates() {
    if (!this.openPulls().length) return [];
    const epics = this.epics();
    if (epics instanceof Error) throw epics;
    return this.linesOf(epics).flatMap((l) => (l.update ? [l.update] : []));
  }
  /** Evaluates and posts each PR once, in order. */
  run(numbers: number[]) {
    const out: (Verdict & { posted: boolean })[] = [];
    for (const n of [...new Set(numbers)]) {
      const v = this.verdict(n);
      if (v) out.push({ ...v, posted: this.post(v) });
    }
    return out;
  }
}

/** GP2.1, GP2.5: the task row bound to the PR, or a task whose branch it uses. */
export function bind(epics: Epic[], pull: Pull, d: Destination) {
  for (const epic of epics) {
    const row = epic.report.rows.find((r) => r.pullUrl === pull.html_url);
    if (row) return { epic, row, task: row.task };
  }
  for (const epic of epics)
    for (const r of epic.report.rows)
      if (
        taskBranch(
          branchTemplate(d),
          r.spec,
          r.definition.key ?? r.task,
          pull.head.ref,
        )
      )
        return { epic, row: undefined, task: r.task };
  return undefined;
}

/** GP2.2: the pass's row for the head, as a gate state. */
export function fromRow(row: Row): [GateState, string] {
  const { kind, next } = row.phase;
  const steerOnly =
    kind === "repair" &&
    !!row.feedback?.length &&
    row.feedback.every((s) => s.kind === "comment");
  return fromPhase(kind, next, steerOnly);
}
function fromPhase(
  kind: string,
  next: string,
  steerOnly = false,
): [GateState, string] {
  if (ready.has(kind)) return ["success", "Every landing condition holds."];
  return [
    waits.has(kind) || steerOnly ? "pending" : "failure",
    `${kind}: ${next}`,
  ];
}

interface Disagreement {
  url?: string;
  head: string;
  task?: string;
  gate: string;
  pass: string;
  at: string;
}
/**
 * GP5.2-GP5.3: compares the gate's statuses with the pass's recorded
 * decisions for task heads since `since`, in both directions.
 */
export function pilotReport(
  hub: GitHub,
  dest: string,
  base: string,
  states: Journal[],
  since: string,
) {
  const from = Date.parse(since);
  if (!Number.isFinite(from)) throw Error("Give --since a date.");
  const after = (at?: string | null) => !!at && Date.parse(at) >= from;
  const decisions = new Map<string, { task: string; pass: string }>();
  for (const s of states)
    for (const [task, rec] of Object.entries(s.tasks)) {
      // A manual task's proof is the spec PR's merge commit, so its head
      // is its commit, and its done row names that head. The gate rates
      // PR heads only, and a landing's PR head always differs from its
      // merge commit.
      const { phase: p, finished: f } = rec,
        proof = f && f.head === f.commit ? f.head : undefined,
        pr = (head?: string): head is string => !!head && head !== proof;
      if (p && pr(p.head) && after(p.last))
        decisions.set(p.head, { task, pass: p.kind });
      if (f && pr(f.head) && after(f.at))
        decisions.set(f.head, { task, pass: "done" });
    }
  const heads = new Map<string, string | undefined>();
  for (const p of hub.paginate<{
    number: number;
    html_url: string;
    updated_at: string;
    base: { ref: string };
  }>(`repos/${dest}/pulls?state=all&sort=updated&direction=desc`)) {
    if (!after(p.updated_at)) break;
    if (p.base.ref !== base) continue;
    for (const c of hub.list<{ sha: string }>(
      `repos/${dest}/pulls/${p.number}/commits`,
    ))
      heads.set(c.sha, p.html_url);
  }
  for (const h of decisions.keys()) if (!heads.has(h)) heads.set(h, undefined);
  const approvedWhileHeld: Disagreement[] = [],
    eligibleNotGreen: Disagreement[] = [];
  let statuses = 0;
  for (const [head, url] of heads) {
    const gate = hub
      .list<Status>(`repos/${dest}/commits/${head}/statuses`)
      .filter((s) => s.context === GATE && after(s.created_at));
    statuses += gate.length;
    // The pass's decision now, for a status posted before the pass saw
    // the head.
    const now = decisions.get(head),
      later = now?.pass ?? "unseen",
      where = { url, head, task: now?.task };
    // Direction 1: green while the pass held the head.
    const green = gate.find(
      (s) =>
        s.state === "success" &&
        (held(tagOf(s)) || (tagOf(s) === "unseen" && held(later))),
    );
    if (green)
      approvedWhileHeld.push({
        ...where,
        gate: "success",
        pass: held(tagOf(green)) ? tagOf(green) : later,
        at: green.created_at,
      });
    // Direction 2: the pass would land the head, and it never went green.
    const tagged = gate.find((s) => eligible(tagOf(s))),
      pass = eligible(later) ? later : tagged && tagOf(tagged);
    if (pass && !gate.some((s) => s.state === "success"))
      eligibleNotGreen.push({
        ...where,
        gate: gate[0]?.state ?? "missing",
        pass,
        at: gate[0]?.created_at ?? "",
      });
  }
  return {
    since,
    heads: heads.size,
    statuses,
    approvedWhileHeld,
    eligibleNotGreen,
  };
}
