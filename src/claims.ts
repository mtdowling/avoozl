import { GitHubHttpError, type GitHub } from "./github.ts";
import { hash } from "./plan.ts";
import {
  parseState,
  stateBlock,
  type Assignment,
  type Attempt,
  type TaskState,
} from "./state.ts";
import { claimShape, storable } from "./stored.ts";
export interface Comment {
  id: number;
  body: string;
  user: { login: string };
  created_at?: string;
}
export type Reason =
  | "reassigned"
  | "reopened"
  | "revised"
  | "held"
  | "removed"
  | "vanished"
  | "dropped";
export interface ClaimRecord {
  task?: string;
  generation: number;
  session?: string;
  attempt?: string;
  start?: string;
  text?: string;
  /** The holder: the PR author of an adopted PR (IS6.2), else the claimer. */
  login?: string;
  branch?: string;
  /** When the claim was made. */
  at?: string;
  /**
   * IS5.3, IS7.1: why a release let the claim go: the holder left the
   * assignees, a person unticked the landed task's box, the task's text
   * changed, a held task's hold ended (IF4.3), a revision removed the task
   * (RC3.1), its claim ref vanished (IS5.9), or its set's PR body left it
   * out (MT7.2).
   */
  reason?: Reason;
  /** MT3.1: a member's lead task and the lead's claim generation. */
  lead?: string;
  leadGeneration?: number;
}
export interface Claim extends ClaimRecord {
  /** The holder: the PR author of an adopted claim, else the claimer. */
  login: string;
  released: boolean;
  /** IS7.2: the holder lost the claim by leaving the spec issue's assignees. */
  reassigned?: boolean;
  /** The claim commit a live claim ref points at. */
  sha?: string;
}
/**
 * IS3: a claim stores a digest of the task text, never the text. Runs of
 * whitespace count as one space, so a formatting-only edit keeps the digest.
 */
export const taskText = (t: { title: string; acceptance: string[] }) => {
  const flat = (s: string) => s.replace(/\s+/g, " ").trim();
  return hash(JSON.stringify([flat(t.title), t.acceptance.map(flat)]));
};
export const generationOf = (a: Assignment) =>
  a.generation ?? Number(a.lease!.slice(a.lease!.lastIndexOf("/") + 1));
/** Git's empty tree, which every claim commit uses (IS5.1). */
export const EMPTY_TREE = "4b825dc642cb6eb9a060e54bf8d69288fbee4904";
const PREFIX = "refs/avoozl/claims/";
/** IS5.1: the claim ref of one task's generation. */
export const claimRef = (spec: string, task: string, generation: number) =>
  `${PREFIX}${spec}/${task}/${generation}`;
/** One live claim ref. */
export interface LiveClaim {
  spec: string;
  task: string;
  generation: number;
  sha: string;
}
function parseRef(ref: string, sha: string): LiveClaim[] {
  const parts = ref.slice(PREFIX.length).split("/"),
    generation = Number(parts.at(-1));
  if (
    !ref.startsWith(PREFIX) ||
    parts.length < 3 ||
    !/^\d+$/.test(parts.at(-1)!) ||
    !Number.isSafeInteger(generation) ||
    generation < 1
  )
    return [];
  return [
    {
      spec: parts.slice(0, -2).join("/"),
      task: parts.at(-2)!,
      generation,
      sha,
    },
  ];
}
/**
 * The generation of an attempt's stored claim: a claim ref's, or a claim
 * comment's that IS9.5 has yet to move. 0 when it holds none.
 */
export const storedGeneration = (at?: Attempt) =>
  at?.claimSha || at?.claim ? generationOf(at.assignment) : 0;
/** The claim record an attempt stored when it claimed its task. */
export function attemptClaim(at: Attempt): Claim {
  const a = at.assignment;
  return {
    task: a.task,
    generation: generationOf(a),
    ...(at.session ? { session: at.session } : {}),
    attempt: a.attempt,
    start: a.start,
    ...(at.text ? { text: at.text } : {}),
    login: at.actor ?? "",
    branch: a.branch,
    released: false,
    ...(at.claimSha ? { sha: at.claimSha } : {}),
  };
}
/** IS5.3: what a release records on the task's state. */
export function released(
  c: ClaimRecord,
  reason: Reason | undefined,
  at: string,
) {
  const { task, generation, session, attempt, start, text, login, branch } = c;
  // MT7.2, §D5: a dropped member's next claim takes its own branch from the
  // base head, so its release keeps no branch and no start. MT7.4: it keeps
  // the lead, whose PR the member never stacks on.
  const dropped = reason === "dropped";
  return {
    task,
    generation,
    session,
    attempt,
    ...(dropped ? {} : { start }),
    text,
    login,
    ...(!dropped ? { branch } : c.lead ? { lead: c.lead } : {}),
    ...(reason ? { reason } : {}),
    at,
  } as ClaimRecord;
}
/**
 * IS5.10, §D3: a tracker's claim refs, read with one matching-refs call per
 * pass. Claims and deletions this pass makes keep the list current.
 */
export class ClaimRefs {
  private live?: LiveClaim[];
  private records = new Map<string, ClaimRecord | undefined>();
  private h: GitHub;
  private repo: string;
  constructor(h: GitHub, repo: string) {
    this.h = h;
    this.repo = repo;
  }
  all(): LiveClaim[] {
    // GitHub returns all matching refs in a single, unpaginated response.
    this.live ??= this.h
      .api<{ ref: string; object: { sha: string } }[]>(
        `repos/${this.repo}/git/matching-refs/${PREFIX.slice(5)}`,
      )
      .flatMap((r) => parseRef(r.ref, r.object.sha));
    return this.live;
  }
  /** A task's live claim refs, newest generation first. */
  of(spec: string, task: string) {
    return this.all()
      .filter((l) => l.spec === spec && l.task === task)
      .sort((a, b) => b.generation - a.generation);
  }
  /** The claim record a claim commit's message holds. */
  record(sha: string) {
    if (!this.records.has(sha))
      this.records.set(
        sha,
        parseState<ClaimRecord>(this.h.commit(this.repo, sha).message, "claim"),
      );
    return this.records.get(sha);
  }
  /** IS5.4: whether the pass read the claim ref at the claim commit. */
  holds(spec: string, task: string, generation: number, sha?: string) {
    return (
      !!sha &&
      this.of(spec, task).some(
        (l) => l.generation === generation && l.sha === sha,
      )
    );
  }
  /** IS5.4, §D3: the landing check, one fresh read of the claim ref. */
  check(spec: string, task: string, generation: number, sha?: string) {
    return !!sha && this.read(claimRef(spec, task, generation)) === sha;
  }
  private read(ref: string) {
    return (
      this.h.optional<{ object: { sha: string } }>(
        `repos/${this.repo}/git/ref/${ref.slice(5)}`,
      )?.object.sha ?? null
    );
  }
  /**
   * MT3.2: after a create that failed with no answer, one fresh read of the
   * ref decides. Returns the claim commit when it records `attempt`, and
   * keeps the list current; else nothing.
   */
  confirm(spec: string, task: string, generation: number, attempt: string) {
    const sha = this.read(claimRef(spec, task, generation));
    if (!sha || this.record(sha)?.attempt !== attempt) return undefined;
    this.live = [...this.all(), { spec, task, generation, sha }];
    return sha;
  }
  /** IS5.3, IS5.8: deletes one claim ref. */
  remove(l: LiveClaim) {
    try {
      this.h.api(
        `repos/${this.repo}/git/${claimRef(l.spec, l.task, l.generation)}`,
        "DELETE",
      );
    } catch (e) {
      // A ref someone else deleted first is gone all the same.
      if (!(e instanceof GitHubHttpError) || e.status !== 422) throw e;
    }
    this.live = this.all().filter((x) => x !== l);
  }
  /**
   * IS5.1-IS5.2, §D3: creates the claim ref for `record` at a new
   * parentless commit on the empty tree. The session whose create succeeds
   * holds the claim. A failed create reads the ref: a commit that records
   * this attempt holds the claim for it, any other commit means the task is
   * taken, and no ref lets the create retry.
   */
  claim(
    spec: string,
    record: ClaimRecord & { task: string },
  ): { claim: Claim } | { holder: Claim } {
    const ref = claimRef(spec, record.task, record.generation),
      message = [
        `Claim ${spec}/${record.task} generation ${record.generation}`,
        "",
        stateBlock(storable(record, claimShape, this.repo), "claim"),
      ].join("\n");
    const sha = this.h.newCommit(this.repo, EMPTY_TREE, [], message);
    for (let tries = 0; ; tries++) {
      let made = false;
      try {
        this.h.api(`repos/${this.repo}/git/refs`, "POST", { ref, sha });
        made = true;
      } catch (e) {
        // A 422 may be a taken ref, a validation error or rate limiting,
        // and a lost response may have made the ref, so the ref decides.
        if (e instanceof GitHubHttpError && e.status !== 422) throw e;
        if (tries >= 2) throw e;
      }
      const at = made ? sha : this.read(ref);
      if (!at) continue;
      const won = at === sha || this.record(at)?.attempt === record.attempt;
      this.records.set(sha, record);
      const live = {
        spec,
        task: record.task,
        generation: record.generation,
        sha: at,
      };
      this.live = [...this.all().filter((l) => !sameRef(l, live)), live];
      return won
        ? {
            claim: {
              ...record,
              login: record.login!,
              released: false,
              sha: at,
            },
          }
        : { holder: this.claimOf(at, record.generation) };
    }
  }
  private claimOf(sha: string, generation: number): Claim {
    const r = this.record(sha);
    return { ...r, generation, login: r?.login ?? "", released: false, sha };
  }
  /**
   * IS5.3, IS5.9: a task's claim. The newest live ref past its last release
   * holds it. With none, its last release does, or its stored claim, which
   * counts as `vanished` when its ref is gone. The next generation follows
   * every live ref and stored claim.
   */
  current(spec: string, task: string, rec?: TaskState) {
    const live = this.of(spec, task),
      at = rec?.attempt,
      gone = rec?.released,
      stored = storedGeneration(at),
      next =
        Math.max(
          0,
          ...live.map((l) => l.generation),
          stored,
          gone?.generation ?? 0,
        ) + 1,
      top = live.find((l) => !gone || l.generation > gone.generation);
    let current: Claim | undefined;
    if (top)
      current =
        at && stored === top.generation && at.claimSha === top.sha
          ? attemptClaim(at)
          : this.claimOf(top.sha, top.generation);
    else if (gone && gone.generation >= stored)
      current = {
        ...gone,
        login: gone.login ?? "",
        released: true,
        ...(gone.reason === "reassigned" ? { reassigned: true } : {}),
      };
    else if (at && stored)
      current = {
        ...attemptClaim(at),
        released: true,
        ...(rec?.finished ? {} : { reason: "vanished" as const }),
      };
    return { current, next };
  }
}
const sameRef = (a: LiveClaim, b: LiveClaim) =>
  a.spec === b.spec && a.task === b.task && a.generation === b.generation;
/**
 * IS5.8: the live claim refs a pass deletes: each one whose generation the
 * task's state records as released or landed.
 */
export function spent(refs: LiveClaim[], rec: TaskState | undefined) {
  const gone = rec?.released?.generation ?? 0,
    landed = rec?.finished ? storedGeneration(rec.attempt) : 0;
  return refs.filter((l) => l.generation <= Math.max(gone, landed));
}

/**
 * IS9.5: gives a stored claim comment its claim ref, once. Reads the
 * comment by its ID and creates the ref from its record under IS5.1 and
 * IS5.2. Returns the claim commit, or nothing when the comment is gone,
 * holds another task's or generation's claim, or the ref holds another
 * claim, so IS5.9 counts the claim as `vanished`. The comment stays.
 */
export function moveClaim(
  h: GitHub,
  repo: string,
  refs: ClaimRefs,
  spec: string,
  at: Attempt,
) {
  const c = h.optional<Comment>(`repos/${repo}/issues/comments/${at.claim}`),
    r = c ? parseState<ClaimRecord>(c.body, "claim") : undefined,
    task = at.assignment.task;
  if (!r || r.task !== task || r.generation !== generationOf(at.assignment))
    return undefined;
  const { generation, session, attempt, start, text, login, branch } = r;
  const won = refs.claim(spec, {
    task,
    generation,
    session,
    attempt,
    start,
    text,
    // A claim comment's author was its holder unless it named one (IS6.2),
    // and the comment's time was the claim's.
    login: r.login ?? c!.user.login,
    branch,
    at: c!.created_at,
  });
  return "claim" in won ? won.claim.sha : undefined;
}
/**
 * IS9.5: moves a task's live claim comment, one with no landing or later
 * release, to its claim ref. Returns whether it moved.
 */
export function moveLive(
  h: GitHub,
  repo: string,
  refs: ClaimRefs,
  spec: string,
  rec?: TaskState,
) {
  const at = rec?.attempt;
  if (
    !at?.claim ||
    rec!.finished ||
    (rec!.released && rec!.released.generation >= storedGeneration(at))
  )
    return false;
  const sha = moveClaim(h, repo, refs, spec, at);
  if (sha) {
    at.claimSha = sha;
    delete at.claim;
  }
  return !!sha;
}

// IS9.1-IS9.3: the claim comments of epics moved onto spec issues. Only
// the migration reads them.

interface CommentClaim extends ClaimRecord {
  id: number;
  login: string;
  by: string;
  released: boolean;
  reassigned?: boolean;
}
/** Where a task's claim comments live: the spec issue, and a task issue's older ones. */
interface ClaimSite {
  specIssue: number;
  task: string;
  issue?: number;
}
// GitHub gives each new comment a larger ID across a repository, so the
// first claim posted for a task and generation held it. A release counted
// only from the holder, or from any writer with a reason. A claim posted on
// a task issue before IS5 names no task and still counts for that task.
export function commentClaims(h: GitHub, repo: string, site: ClaimSite) {
  const trusted = new Map<string, boolean>(),
    posted: CommentClaim[] = [],
    releases: CommentClaim[] = [];
  const read = (issue: number, legacy: boolean) =>
    h
      .list<Comment>(`repos/${repo}/issues/${issue}/comments`)
      .map((c) => ({ c, legacy }));
  const old = site.issue && site.issue !== site.specIssue ? site.issue : 0;
  let top = 0;
  for (const { c, legacy } of [
    ...read(site.specIssue, false),
    ...(old ? read(old, true) : []),
  ].sort((a, b) => a.c.id - b.c.id)) {
    const kind = (["claim", "release"] as const).find((k) =>
      c.body.includes(`<!-- avoozl:${k} `),
    );
    const r = kind && parseState<ClaimRecord>(c.body, kind);
    if (!r || !Number.isSafeInteger(r.generation) || r.generation < 1) continue;
    if (legacy ? r.task !== undefined : r.task !== site.task) continue;
    const by = c.user.login;
    if (!trusted.has(by)) trusted.set(by, h.writer(repo, by));
    if (!trusted.get(by)) continue;
    top = Math.max(top, r.generation);
    (kind === "claim" ? posted : releases).push({
      ...r,
      id: c.id,
      login: (kind === "claim" && r.login) || by,
      by,
      released: false,
    });
  }
  const holders = new Map<number, CommentClaim>();
  for (const p of posted)
    if (!holders.has(p.generation)) holders.set(p.generation, p);
  for (const r of releases) {
    const held = holders.get(r.generation);
    if (
      held &&
      r.id > held.id &&
      (r.reason || same(held.by, r.by) || same(held.login, r.by))
    ) {
      held.released = true;
      if (r.reason === "reassigned") held.reassigned = true;
    }
  }
  const current = holders.get(Math.max(0, ...holders.keys()));
  return { current, next: top + 1, posted };
}
const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();
/** A task's `avoozl-lease/` refs from before IS5, newest first. */
export function leaseRefs(h: GitHub, repo: string, prefix: string) {
  // GitHub returns all matching refs in a single, unpaginated response.
  return h
    .api<{ ref: string; object: { sha: string } }[]>(
      `repos/${repo}/git/matching-refs/heads/${prefix}`,
    )
    .map((r) => ({
      generation: Number(r.ref.slice(`refs/heads/${prefix}`.length)),
      ref: r.ref.slice(11),
      sha: r.object?.sha ?? h.ref(repo, r.ref.slice(11))!,
    }))
    .filter((r) => Number.isSafeInteger(r.generation) && r.generation > 0)
    .sort((a, b) => b.generation - a.generation);
}
/** IS9.2: what the commit of a task's newest lease ref records. */
export function recordedLease(
  h: GitHub,
  repo: string,
  prefix: string,
  ref: ReturnType<typeof leaseRefs>[number],
) {
  const commit = h.commit(repo, ref.sha),
    released =
      commit.message.split("\n")[0] ===
      `Release ${prefix.slice("avoozl-lease/".length, -1)} generation ${ref.generation}`;
  const record =
      released && commit.parents.length === 1
        ? h.commit(repo, commit.parents[0].sha)
        : commit,
    lines = record.message.split("\n");
  return {
    ...ref,
    released,
    start: lines.find((l) => l.startsWith("Start: "))?.slice(7),
    title: lines.find((l) => l.startsWith("Task: "))?.slice(6),
    acceptance: lines
      .filter((l) => l.startsWith("Done: "))
      .map((l) => l.slice(6)),
  };
}
