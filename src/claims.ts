import type { GitHub } from "./github.ts";
import { hash } from "./plan.ts";
import { parseState, stateBlock, type Assignment } from "./state.ts";
import { claimShape, storable } from "./stored.ts";
export interface Comment {
  id: number;
  body: string;
  user: { login: string };
  created_at?: string;
}
type Reason = "reassigned" | "reopened" | "revised" | "held" | "removed";
// IS7.1, RC3.2: a release with one of these reasons counts from any writer.
const anyWriter: (Reason | undefined)[] = [
  "reassigned",
  "reopened",
  "revised",
  "held",
  "removed",
];
export interface ClaimRecord {
  task?: string;
  generation: number;
  session?: string;
  attempt?: string;
  start?: string;
  text?: string;
  /** IS6.2: the PR author a pass claimed an adopted PR for. */
  login?: string;
  branch?: string;
  /**
   * IS7.1: a release posted because the holder left the assignees, or
   * because a person unticked the landed task's box, or because a claim
   * with no pushed work gave way to its task's changed text, or because a
   * held task's hold ended (IF4.3), or because a revision removed the task
   * (RC3.1).
   */
  reason?: Reason;
}
export interface Claim extends ClaimRecord {
  id: number;
  /** The holder: the PR author of an adopted claim, else the poster. */
  login: string;
  /** The writer who posted the comment. */
  by: string;
  released: boolean;
  /** IS7.2: the holder lost the claim by leaving the spec issue's assignees. */
  reassigned?: boolean;
  /** When the comment was posted. */
  at?: string;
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
/** Where a task's claims live: the spec issue, and a task issue's older ones. */
export interface ClaimSite {
  specIssue: number;
  task: string;
  issue?: number;
}
// IS5.2 / D3: GitHub gives each new comment a larger ID across a repository,
// so the first claim posted for a task and generation holds it. A release
// counts only from the holder, or from any writer when the holder left the
// spec issue's assignees (IS7.1). A claim posted on a task issue before IS5
// names no task and still counts for that task. `thread` is the spec issue's
// comments when the caller already read them.
export function claims(
  h: GitHub,
  repo: string,
  site: ClaimSite,
  thread?: Comment[],
) {
  const trusted = new Map<string, boolean>(),
    posted: Claim[] = [],
    releases: Claim[] = [];
  const read = (issue: number, legacy: boolean) =>
    (issue === site.specIssue && thread
      ? thread
      : h.list<Comment>(`repos/${repo}/issues/${issue}/comments`)
    ).map((c) => ({ c, legacy }));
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
      ...(c.created_at ? { at: c.created_at } : {}),
    });
  }
  const holders = new Map<number, Claim>();
  for (const p of posted)
    if (!holders.has(p.generation)) holders.set(p.generation, p);
  for (const r of releases) {
    const held = holders.get(r.generation);
    if (
      held &&
      r.id > held.id &&
      (anyWriter.includes(r.reason) ||
        same(held.by, r.by) ||
        same(held.login, r.by))
    ) {
      held.released = true;
      if (r.reason === "reassigned") held.reassigned = true;
    }
  }
  const current = holders.get(Math.max(0, ...holders.keys()));
  return { current, next: top + 1, posted, holders };
}
const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();
function block(record: ClaimRecord, kind: string, repo: string) {
  return stateBlock(storable(record, claimShape, repo), kind);
}
/** Whether the claim comment `id` still holds the task (IS5.4). */
export function holds(h: GitHub, repo: string, site: ClaimSite, id: number) {
  const { current } = claims(h, repo, site);
  return current?.id === id && !current.released;
}
/**
 * IS5.1-IS5.2: posts a claim for the task's next generation on the spec
 * issue, rereads the issue and keeps the claim only when it is the first one
 * for that task and generation. A retry finds the comment it already posted
 * by its attempt ID. An adopted PR's claim names its author as `holder`
 * and no session (IS6.2).
 */
export function claimTask(
  h: GitHub,
  repo: string,
  a: Assignment,
  login: string,
  session: string | undefined,
  floor = 0,
  holder?: string,
): { claim: Claim } | { holder: Claim } {
  let seen = claims(h, repo, a),
    mine = seen.posted.find((p) => p.attempt === a.attempt);
  if (!mine) {
    if (seen.current && !seen.current.released) return { holder: seen.current };
    const record: ClaimRecord = {
      task: a.task,
      generation: Math.max(seen.next, floor + 1),
      ...(session ? { session } : {}),
      attempt: a.attempt,
      start: a.start,
      text: taskText(a),
      ...(holder ? { login: holder } : {}),
      branch: a.branch,
    };
    const body = [
      // IS11.1: the login is code, never an @-mention, so a claim pings no one.
      `Claimed \`${a.task}\` by \`${holder ?? login}\`, generation ${record.generation}.`,
      block(record, "claim", repo),
    ].join("\n");
    h.api(`repos/${repo}/issues/${a.specIssue}/comments`, "POST", { body });
    seen = claims(h, repo, a);
    mine = seen.posted.find((p) => p.attempt === a.attempt);
    if (!mine) throw Error(`GitHub did not keep the claim on #${a.specIssue}.`);
  }
  const first = seen.holders.get(mine.generation)!;
  if (first.id !== mine.id) {
    h.deleteComment(repo, mine.id);
    return { holder: first };
  }
  return { claim: mine };
}
/**
 * IS9.2-IS9.3: posts a claim moved from a lease ref or a task issue at its
 * own generation, and its release when it was released. Returns the claim
 * comment's ID.
 */
export function postClaim(
  h: GitHub,
  repo: string,
  specIssue: number,
  record: ClaimRecord,
  released: boolean,
) {
  const path = `repos/${repo}/issues/${specIssue}/comments`;
  const made = h.api<{ id: number }>(path, "POST", {
    body: [
      `Moved the claim on \`${record.task}\` here, generation ${record.generation}.`,
      block(record, "claim", repo),
    ].join("\n"),
  });
  if (released)
    h.api(path, "POST", {
      body: [
        `Released \`${record.task}\` generation ${record.generation}.`,
        block(
          {
            task: record.task,
            generation: record.generation,
            ...(record.reason && { reason: record.reason }),
          },
          "release",
          repo,
        ),
      ].join("\n"),
    });
  return made.id;
}
/** IS5.3, IS7.1: releases the task's current generation by comment. */
export function releaseClaim(
  h: GitHub,
  repo: string,
  site: ClaimSite,
  c: Pick<Claim, "generation" | "login">,
  reason?: Reason,
) {
  const why =
    reason === "reassigned"
      ? ` from \`${c.login}\`, who left the assignees`
      : reason === "reopened"
        ? " after its box was unticked"
        : reason === "revised"
          ? " for its changed task text"
          : reason === "held"
            ? " after the tasks it waited on landed"
            : reason === "removed"
              ? ", which a revision removed"
              : "";
  const body = [
    `Released \`${site.task}\` generation ${c.generation}${why}. The next claim takes generation ${c.generation + 1}.`,
    block(
      { task: site.task, generation: c.generation, ...(reason && { reason }) },
      "release",
      repo,
    ),
  ].join("\n");
  h.api(`repos/${repo}/issues/${site.specIssue}/comments`, "POST", { body });
}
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
/** The task text digest that an attempt's claim comment records. */
export function claimedText(
  h: GitHub,
  repo: string,
  at: { assignment: Assignment; claim?: number },
) {
  return at.claim
    ? claims(h, repo, at.assignment).posted.find((p) => p.id === at.claim)?.text
    : undefined;
}
