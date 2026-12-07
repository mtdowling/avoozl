import { type GitHub, GitHubHttpError } from "./github.ts";
import type { Destination, Policy } from "./policy.ts";
import type { Journal, SyncRecord } from "./state.ts";
import { leaseRefs } from "./claims.ts";

/** SI4.5: the `sync/<key>` row of an integration whose sync is under way. */
export interface SyncRow {
  task: string;
  kind: string;
  owner: string;
  next: string;
  head?: string;
}
export interface SyncContext {
  hub: GitHub;
  policy: Policy;
  state: Journal;
  /** Whether the pass may build, push and open a sync. */
  write: boolean;
  /** Whether the pass may merge a sync PR. */
  land: boolean;
  save: () => void;
  /** The login a clone with no Git identity commits as. */
  login: string;
  /** SI4.8: a task PR into `d` that lands before a sync PR merges. */
  blocker: (d: Destination) => string | undefined;
}
const short = (sha: string) => sha.slice(0, 9);
const names = (list: string[]) => list.map((n) => `\`${n}\``).join(", ");

/**
 * SI4: keeps each same-repository integration branch current with its final
 * base through one sync PR at a time, from a merge commit the pass pushes to
 * `avoozl-sync/<key>/<n>` (§D3).
 */
export function syncIntegrations(c: SyncContext, keys: Iterable<string>) {
  return [...keys].flatMap((key) => syncOne(c, key) ?? []);
}

type Row = Omit<SyncRow, "owner" | "task"> & { owner?: string };

function syncOne(c: SyncContext, key: string): SyncRow | undefined {
  const { hub, policy, state, write } = c,
    final = policy.integrations[key],
    dest = policy.repositories[key];
  // SI4.7: a shadow follows its own base. SI4.6: a frozen integration takes
  // no sync until its final PR lands.
  if (
    !final ||
    final.repository.toLowerCase() !== dest.repository.toLowerCase() ||
    state.freeze?.[key] !== undefined
  )
    return;
  const repo = dest.repository,
    into = hub.ref(repo, dest.base),
    base = hub.ref(repo, final.base),
    task = `sync/${key}`,
    named = (r: Row | undefined): SyncRow | undefined =>
      r && {
        ...r,
        task,
        owner: r.owner || policy.runner || "repository writer",
      };
  if (!into || !base) return;
  let rec: SyncRecord | undefined = state.syncs?.[key];
  const branchOf = (n: number) => `avoozl-sync/${key}/${n}`;
  if (rec && !rec.done && !rec.conflict) {
    // A push whose answer was lost left its branch.
    if (!rec.head) {
      const pushed = hub.ref(repo, branchOf(rec.n));
      if (pushed) {
        rec.head = pushed;
        if (write) c.save();
      }
    }
    if (rec.head) {
      const r = underway(c, key, rec, rec.head, into);
      if (r) return named(r);
      rec.done = true;
      if (write) c.save();
    }
  }
  // A sync starts only when the final base moved past the integration head.
  if (hub.compare(repo, base, into)) {
    if (rec?.conflict) {
      delete state.syncs![key].conflict;
      if (write) c.save();
    }
    return;
  }
  const conflict = (heads: { into: string; base: string }) =>
    named({
      kind: "conflict",
      next: `${final.base} at ${short(heads.base)} doesn't merge cleanly into ${dest.base} at ${short(heads.into)}. Merge ${final.base} into ${dest.base} with a merge commit by hand; the next sync starts when either head moves.`,
    });
  // SI4.5: no pass writes again until one of the conflicting heads moves.
  if (rec?.conflict?.into === into && rec.conflict.base === base)
    return conflict(rec.conflict);
  // §D3, SI4.5: the newest sync PR on the key belongs to the integration,
  // whichever epic or person opened it, so its state holds every epic that
  // shares the integration: open, it is the one sync PR; closed, it pauses
  // them; squashed, it stops them. State is per epic, so the key's branches
  // and PRs on GitHub say which numbers are used.
  const prefix = `avoozl-sync/${key}/`,
    refs = leaseRefs(hub, repo, prefix),
    branches = refs.map((r) => r.generation),
    seen = new Map<number, string | null>(),
    pulled = (n: number) => {
      if (!seen.has(n)) seen.set(n, hub.pullFrom(repo, branchOf(n), dest.base));
      return seen.get(n)!;
    };
  let top = Math.max(0, rec?.n ?? 0, ...branches);
  while (pulled(top + 1)) top++;
  // A pushed branch with no PR yet is the sync too: its PR opens from it.
  const newest = top
    ? (pulled(top) ?? refs.find((r) => r.generation === top)?.sha ?? null)
    : null;
  if (newest && !(rec?.n === top && rec.done)) {
    const shared: SyncRecord = { n: top, into, base, head: newest },
      r = underway(c, key, shared, newest, into);
    (state.syncs ??= {})[key] = r ? shared : { ...shared, done: true };
    if (write) c.save();
    if (r) return named(r);
  }
  if (!write) return;
  // An unpushed sync keeps its number.
  const n =
      rec && !rec.head && rec.n === top && !newest && !branches.includes(top)
        ? top
        : top + 1,
    branch = branchOf(n);
  rec = (state.syncs ??= {})[key] = { n, into, base };
  c.save();
  let head: string | null;
  try {
    head = hub.syncMerge(
      repo,
      { branch: dest.base, sha: into },
      { branch: final.base, sha: base },
      branch,
      `Sync ${final.base} into ${dest.base}`,
      c.login,
    );
  } catch (e) {
    return named({
      kind: "configuration",
      next: `GitHub refused the sync push to ${branch}: ${(e as Error).message}`,
    });
  }
  if (!head) {
    rec.conflict = { into, base };
    c.save();
    return conflict(rec.conflict);
  }
  rec.head = head;
  c.save();
  return named(underway(c, key, rec, head, into));
}

/**
 * The row of sync `rec`, whose merge `head` was pushed, after this pass's
 * step on its PR. Undefined once its PR merged with a result that holds
 * `head`, or `into` holds it.
 */
function underway(
  c: SyncContext,
  key: string,
  rec: SyncRecord,
  head: string,
  into: string,
): Row | undefined {
  const { hub, policy, write } = c,
    final = policy.integrations[key],
    dest = policy.repositories[key],
    repo = dest.repository,
    branch = `avoozl-sync/${key}/${rec.n}`,
    // SI4.3: the destination's checks only, with no lens or review round.
    d = { ...dest, lenses: [], reviews: 0, reviewers: [] };
  // The integration branch already holds the sync head, however it got
  // there: a merge of its PR, or a person merging the branch with no PR.
  if (hub.compare(repo, head, into)) return undefined;
  const pull = hub.observe(d, branch, head, undefined, repo, false);
  if (!pull) {
    if (!write)
      return {
        kind: "dispatch",
        next: `Open the sync PR from ${branch} on a writing pass.`,
        head,
      };
    try {
      hub.api(`repos/${repo}/pulls`, "POST", {
        title: `Sync ${final.base} into ${dest.base}`,
        head: branch,
        base: dest.base,
        body: `Merges ${final.base} at ${rec.base} into ${dest.base} at ${rec.into}. Merge it with a merge commit, never a squash or rebase, so ${dest.base} keeps ${final.base}'s commits as ancestors.`,
      });
    } catch (e) {
      // A refusal is retried on a later pass; a lost reply is looked up.
      if (!(e instanceof GitHubHttpError)) throw e;
      return {
        kind: "configuration",
        next: `GitHub refused the sync PR from ${branch}: ${e.message}`,
        head,
      };
    }
    return {
      kind: "checks",
      owner: "CI",
      next: `Opened the sync PR from ${branch}; waiting for checks on ${short(head)}.`,
      head,
    };
  }
  if (pull.merged && pull.commit) {
    // SI4.5: only a merge that keeps the sync head keeps the final base's
    // commits as ancestors (§D3). A person reconciles by merging it.
    if (hub.compare(repo, head, pull.commit)) {
      // SI5.3: a round may freeze past this sync's merge commit.
      const merges = ((c.state.syncMerges ??= {})[key] ??= []);
      if (!merges.includes(pull.commit)) merges.push(pull.commit);
      return undefined;
    }
    return {
      kind: "conflict",
      next: `${pull.url} landed as ${short(pull.commit)}, which doesn't hold the sync head ${short(head)}. Merge ${branch} into ${dest.base} with a merge commit; no sync starts until then.`,
      head,
    };
  }
  if (!pull.open)
    return {
      kind: "paused",
      next: `${pull.url} was closed without a merge. Reopen it to resume syncing ${final.base} into ${dest.base}.`,
      head,
    };
  if (pull.head !== head)
    return {
      kind: "conflict",
      next: `${pull.url} moved to ${short(pull.head)} from the sync head ${short(head)}.`,
      head,
    };
  if (pull.failed.length)
    return {
      kind: "checks",
      next: `Required checks failed on sync head ${short(head)} of ${pull.url}: ${names(pull.failed)}.`,
      head,
    };
  if (pull.missing.length)
    return {
      kind: "checks",
      owner: "CI",
      next: `Waiting for ${names(pull.missing)} on sync head ${short(head)} of ${pull.url}.`,
      head,
    };
  // SI4.4: a person merges, with a merge commit.
  if (dest.landing === "human" || !c.land)
    return {
      kind: "human-merge",
      owner: dest.reviewers.join(", ") || undefined,
      next: `Merge ${pull.url} with a merge commit.`,
      head,
    };
  // SI4.8: a task PR about to land, or rerunning checks on the integration
  // head, lands first.
  const first = c.blocker(dest);
  if (first)
    return {
      kind: "queued",
      next: `Waiting for ${first} to land before merging ${pull.url}.`,
      head,
    };
  if (!write)
    return {
      kind: "landing",
      next: `Merge ${pull.url} on a writing pass.`,
      head,
    };
  try {
    // SI4.2: a merge commit pinned to the pushed head, whatever the method.
    hub.merge({ ...dest, method: "merge" }, { ...pull, head });
  } catch (e) {
    if (!(e instanceof GitHubHttpError)) throw e;
    return {
      kind: "configuration",
      next: `GitHub refused to merge ${pull.url}: ${e.message}`,
      head,
    };
  }
  return {
    kind: "landing",
    next: `Merged ${pull.url} at ${short(head)} with a merge commit.`,
    head,
  };
}
