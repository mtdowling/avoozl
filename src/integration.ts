import { type GitHub, GitHubHttpError, type PullFact } from "./github.ts";
import { fetched, ghAuth, git } from "./github-api.ts";
import type { Evidence, Journal } from "./state.ts";
import { lensCheck, type Destination, type Policy } from "./policy.ts";
export function eligible(p: PullFact) {
  return (
    p.incorporated &&
    !p.failed.length &&
    !p.missing.length &&
    p.reviewed &&
    !p.changes
  );
}
/** Why a merged PR does or doesn't verify, for the row that reports it. */
export interface LandingVerdict {
  proof?: PullFact;
  /** What failed, naming the check, review or commit. */
  reason?: string;
  /** Whether required checks on the landed commit are still running. */
  wait?: boolean;
}

const short = (sha: string) => sha.slice(0, 9);
const list = (names: string[]) => names.map((n) => `\`${n}\``).join(", ");

/**
 * The merged PR verified under the destination's current policy, with the
 * reason when it doesn't verify. A squash or rebase landing whose head
 * missed the latest base, or any landing whose head held its base but
 * hadn't passed every required check by merge time, also verifies when
 * the landed commit on the base passes every required check. Those checks join the evidence, since they ran on the
 * code that landed. A lens that passed on the head stands in for the
 * landed commit when that commit is a squash of the same change (BU10.6).
 * A failed check or a missing review is never made up this way.
 */
export function verifyLanding(
  hub: GitHub,
  d: Destination,
  start: string,
  p: PullFact,
  runner = "",
): LandingVerdict {
  if (!p.merged || !p.commit) return { reason: `${p.url} isn't merged.` };
  if (!p.contained)
    return {
      reason: `The landed commit ${short(p.commit)} isn't on ${d.base}.`,
    };
  if (eligible(p)) return { proof: p };
  const accepted = acceptedMerge(hub, d, start, p, runner);
  if (accepted) return { proof: accepted };
  if (p.changes) return { reason: `A reviewer requested changes on ${p.url}.` };
  if (!p.reviewed)
    return {
      reason: `${p.url} merged with ${p.reviewEvidence?.length ?? 0} of the ${d.reviews} required approvals of head ${short(p.head)}. A counted approval comes from a writer other than its author${p.author ? `, ${p.author}` : ""}.`,
    };
  if (p.failed.length)
    return {
      reason: `Required checks failed on head ${short(p.head)}: ${list(p.failed)}.`,
    };
  if (p.head === start || !hub.compare(d.repository, start, p.head))
    return {
      reason: `Head ${short(p.head)} doesn't descend from the claim start ${short(start)}.`,
    };
  // A merge commit keeps the head's own commits, so only a head that held
  // its base vouches for them.
  if (!p.incorporated && d.method === "merge")
    return {
      reason: `Head ${short(p.head)} missed the latest ${d.base}, and a merge destination verifies only a head that holds its base.`,
    };
  const pushed = hub.checks(
    d,
    p.commit,
    `https://github.com/${d.repository}/commit/${p.commit}`,
    null,
  );
  if (pushed.failed.length)
    return {
      reason: `Required checks failed on the landed commit ${short(p.commit)}: ${list(pushed.failed)}.`,
    };
  // BU10.6: a lens that passed on the head counts for a squash commit that
  // holds the same change; its evidence stays on the head it ran on.
  const lenses = (d.lenses ?? []).map(lensCheck),
    carried = pushed.missing.filter(
      (n) =>
        lenses.includes(n) &&
        p.checkEvidence?.some((e) => e.name === n && e.head === p.head),
    );
  if (
    carried.length &&
    p.baseHead &&
    hub.landedChange(d.repository, p.baseHead, p.head, p.commit)
  )
    pushed.missing = pushed.missing.filter((n) => !carried.includes(n));
  if (pushed.missing.length) {
    const late = p.incorporated
      ? `hadn't passed on head ${short(p.head)} when it merged`
      : `ran on head ${short(p.head)}, which missed the latest ${d.base}`;
    const running =
      pushed.runs.some(
        (r) => pushed.missing.includes(r.name) && r.status !== "completed",
      ) ||
      pushed.statuses.some(
        (s) => pushed.missing.includes(s.context) && s.state === "pending",
      );
    return {
      wait: running,
      reason: `${list(p.missing.length ? p.missing : pushed.missing)} ${late}. ${running ? "Waiting for" : "Run"} ${list(pushed.missing)} on the landed commit ${short(p.commit)}.`,
    };
  }
  return {
    proof: {
      ...p,
      incorporated: true,
      // The landed commit's checks stand in for the head's late ones.
      missing: [],
      checkEvidence: [...(p.checkEvidence ?? []), ...pushed.checkEvidence],
    },
  };
}

/**
 * On a human-landing destination Avoozl never merges, so a person's merge
 * of the claim's work is the acceptance. It lands even when checks or
 * reviews weren't met by merge time; the receipt names the merger and
 * what was unmet, and the checks and reviews it did get stay as evidence.
 */
function acceptedMerge(
  hub: GitHub,
  d: Destination,
  start: string,
  p: PullFact,
  runner: string,
): PullFact | undefined {
  const merger = p.merger;
  if (
    d.landing !== "human" ||
    merger?.type !== "User" ||
    merger.login.toLowerCase() === runner.toLowerCase() ||
    p.head === start ||
    !hub.compare(d.repository, start, p.head)
  )
    return undefined;
  const unmet = [
    ...p.failed,
    ...p.missing,
    ...(p.reviewed ? [] : ["reviews"]),
    ...(p.changes ? ["changes"] : []),
    ...(p.incorporated ? [] : ["base"]),
  ];
  return {
    ...p,
    incorporated: true,
    failed: [],
    missing: [],
    reviewed: true,
    changes: false,
    acceptedBy: merger.login,
    ...(unmet.length ? { unmet } : {}),
  };
}

/** The merged PR verified under the destination's current policy, or null. */
export function landing(
  hub: GitHub,
  d: Destination,
  start: string,
  p: PullFact,
  runner = "",
): PullFact | null {
  return verifyLanding(hub, d, start, p, runner).proof ?? null;
}
/**
 * Why a shadow's merged final PR doesn't verify, or null when it does.
 * Compare works only within a fork network, so both bases and the PR head
 * are fetched and answered with local Git.
 */
function shadowLanding(
  source: Destination,
  dest: Destination,
  p: PullFact,
  tasks: string[],
): string | null {
  const head = p.head,
    landed = p.commit!;
  return fetched(dest.repository, dest.base, (dir) => {
    const base = git(dir, ["rev-parse", "FETCH_HEAD"]).trim();
    for (const [repo, ref] of [
      [dest.repository, `refs/pull/${p.number}/head`],
      [source.repository, `refs/heads/${source.base}`],
    ])
      git(dir, [
        ...ghAuth,
        "fetch",
        "--quiet",
        "--no-tags",
        `https://github.com/${repo}.git`,
        ref,
      ]);
    const has = (ancestor: string, tip: string) => {
      try {
        git(dir, ["merge-base", "--is-ancestor", ancestor, tip]);
        return true;
      } catch {
        return false;
      }
    };
    const missing = tasks.find((c) => !has(c, head));
    if (missing)
      return `The final PR head ${head} is missing task commit ${missing}.`;
    const mismatch = `The final PR head ${head} doesn't match its landing ${landed}.`;
    if (!has(landed, base)) return mismatch;
    const parents = git(dir, ["show", "-s", "--format=%P", landed])
      .trim()
      .split(" ");
    if (parents.length > 1 || landed === head)
      return has(head, landed) ? null : mismatch;
    const tree = (c: string) => git(dir, ["rev-parse", `${c}^{tree}`]).trim();
    if (tree(landed) !== tree(head)) return mismatch;
    // The landed first-parent commits the head lacks are one squash, or one
    // rebased commit per head commit; the base before them was in the head.
    const added = git(dir, ["rev-list", "--first-parent", landed, `^${head}`])
      .trim()
      .split("\n");
    const before = git(dir, ["show", "-s", "--format=%P", added.at(-1)!])
      .trim()
      .split(" ")[0];
    if (!before) return mismatch;
    const commits = Number(
      git(dir, ["rev-list", "--count", "--no-merges", `${before}..${head}`]),
    );
    return added.length === 1 || added.length === commits ? null : mismatch;
  });
}
export function receipt(id: string, repository: string, p: PullFact): Evidence {
  if (!p.merged || !p.commit || !p.contained || !eligible(p))
    throw Error("The PR has no verified landing.");
  return {
    task: id,
    repository,
    head: p.head,
    commit: p.commit,
    url: p.url,
    at: p.merged,
    base: p.baseHead,
    checks: p.checkEvidence,
    reviews: p.reviewEvidence,
    ...(p.acceptedBy ? { acceptedBy: p.acceptedBy } : {}),
    ...(p.unmet ? { unmet: p.unmet } : {}),
  };
}
export interface Integration {
  repository: string;
  from: string;
  to: string;
  head: string;
  state: "ready" | "waiting" | "merged";
  wait: string;
  owner: string;
  next: string;
  /** The shadow repository and branch a shadow integration follows. */
  source?: string;
  artifact?: Evidence;
}
function refused(row: Integration, e: unknown) {
  row.wait = "configuration";
  row.next = `GitHub refused the final PR: ${(e as Error).message}`;
}
export function integrate(
  hub: GitHub,
  p: Policy,
  s: Journal,
  done: Map<string, Evidence>,
  write: boolean,
  save: () => void,
  autoLand = true,
) {
  const entries = Object.entries(p.integrations).filter(([alias]) =>
    Object.values(s.tasks).some(
      (t) =>
        t.attempt?.assignment.destination.repository ===
        p.repositories[alias].repository,
    ),
  );
  const rows: Integration[] = [];
  if (!entries.length) return rows;
  // A shadow integration follows its shadow's base instead of freezing it.
  const shadow = (alias: string) =>
    p.integrations[alias].repository.toLowerCase() !==
    p.repositories[alias].repository.toLowerCase();
  const heads = Object.fromEntries(
    entries.map(([alias]) => {
      const src = p.repositories[alias],
        head = hub.ref(src.repository, src.base);
      if (!head)
        throw Error(
          `Missing integration branch ${src.repository}:${src.base}.`,
        );
      return [alias, head];
    }),
  );
  if (!s.freeze) {
    s.freeze = Object.fromEntries(
      Object.entries(heads).filter(([alias]) => !shadow(alias)),
    );
    if (write) save();
  }
  const frozen = s.freeze;
  for (const [alias, dest] of entries) {
    const source = p.repositories[alias],
      followed = shadow(alias),
      head = followed ? heads[alias] : frozen[alias],
      id = `integration/${alias}`,
      row: Integration = {
        repository: dest.repository,
        from: source.base,
        to: dest.base,
        head,
        state: "waiting",
        wait: "ready",
        owner: p.runner || "repository writer",
        next: "Open the final integration PR.",
        ...(followed ? { source: `${source.repository}:${source.base}` } : {}),
      };
    rows.push(row);
    const prior = s.integrated?.[alias];
    if (prior) {
      const base = hub.ref(dest.repository, dest.base);
      if (base && hub.compare(dest.repository, prior.commit, base)) {
        row.state = "merged";
        row.artifact = prior;
        row.next = "Verified on the destination.";
      } else {
        row.wait = "conflict";
        row.next = "Reconcile the missing integrated commit.";
      }
      continue;
    }
    if (
      Object.keys(heads).some(
        (k) => !shadow(k) && heads[k] !== frozen[k] && !s.integrated?.[k],
      )
    ) {
      row.wait = "conflict";
      row.next =
        "The frozen repository set changed. Reconcile integration and repeat its reviews.";
      continue;
    }
    const members = Object.values(s.tasks).filter(
      (t) =>
        t.attempt?.assignment.destination.repository === source.repository &&
        t.attempt.assignment.destination.base === source.base,
    );
    const first = members[0]?.attempt?.assignment;
    if (
      !first ||
      !members.every(
        (t) =>
          t.finished &&
          done.has(t.finished.task) &&
          hub.compare(source.repository, t.finished.commit, head),
      )
    ) {
      row.wait = "conflict";
      row.next = "Verify every required commit on the integration head.";
      continue;
    }
    // A fork opens the PR from the shadow's base. Any other shadow pushes
    // that head to a branch of the final repository.
    let from = dest.repository,
      branch = source.base;
    if (followed && hub.forkOf(source.repository, dest.repository))
      from = source.repository;
    else if (followed) {
      branch = `avoozl-final/${s.epic}/${alias}`;
      if (write && hub.ref(dest.repository, branch) !== head)
        try {
          hub.push(
            source.repository,
            source.base,
            head,
            dest.repository,
            branch,
          );
        } catch (e) {
          refused(row, e);
          continue;
        }
    }
    const observe = () =>
      hub.observe(dest, branch, first.start, undefined, from, false);
    let pull = observe();
    if (!pull && write) {
      const old = s.integrationRequests?.[alias];
      if (!old) {
        (s.integrationRequests ??= {})[alias] = head;
        save();
        const body = [
          `Integrate the reviewed changes from ${source.repository}:${source.base}.`,
          ...(dest.shareTaskText
            ? ["", "Task PRs:", ...members.map((t) => `- ${t.finished!.url}`)]
            : []),
        ].join("\n");
        try {
          hub.api(`repos/${dest.repository}/pulls`, "POST", {
            title: `Integrate ${s.epic}`,
            head:
              from === dest.repository
                ? branch
                : `${from.split("/")[0]}:${branch}`,
            base: dest.base,
            body,
          });
        } catch (e) {
          // A refusal is retried on a later pass; a lost reply is looked up.
          if (!(e instanceof GitHubHttpError)) throw e;
          delete s.integrationRequests[alias];
          save();
          refused(row, e);
          continue;
        }
      }
      pull = observe();
    }
    if (!pull) {
      if (s.integrationRequests?.[alias]) row.wait = "dispatch-unknown";
      continue;
    }
    // A shadow's merged PR is judged by its own head, whatever the shadow did since.
    const landedShadow = followed && !!pull.merged && !!pull.commit;
    if (landedShadow) {
      const why = shadowLanding(
        source,
        dest,
        pull,
        members.map((t) => t.finished!.commit),
      );
      if (why) {
        row.wait = "conflict";
        row.next = why;
        continue;
      }
      pull = { ...pull, incorporated: true, contained: true };
    }
    const moved = pull.head !== head && !landedShadow;
    if (moved || !eligible(pull)) {
      if (moved || pull.failed.length || pull.changes) row.wait = "conflict";
      else if (!pull.incorporated) row.wait = "base-update";
      else if (pull.missing.length) {
        row.wait = "checks";
        row.owner = "CI";
      } else {
        row.wait = "human-review";
        row.owner = dest.reviewers.join(", ") || "PR reviewers";
      }
      row.next = `Review ${pull.url} and run all final checks on ${head}.`;
      continue;
    }
    if (pull.merged && pull.contained) {
      row.state = "merged";
      row.artifact = {
        ...receipt(id, dest.repository, pull),
        ...(row.source ? { source: row.source } : {}),
      };
      row.next = "Verified on the destination.";
      (s.integrated ??= {})[alias] = row.artifact;
      if (write) save();
      continue;
    }
    if (!pull.open || pull.draft) {
      row.wait = pull.draft ? "human-review" : "conflict";
      row.next = `Inspect the ${pull.draft ? "draft" : "closed"} integration PR ${pull.url}.`;
      continue;
    }
    row.state = "ready";
    row.next = `Merge ${pull.url} at ${head}.`;
    row.wait =
      dest.landing === "human" || !autoLand ? "human-merge" : "landing";
    if (write && autoLand && dest.landing === "auto") {
      if (hub.strictBase(dest.repository, dest.base)) hub.merge(dest, pull);
      else {
        row.wait = "configuration";
        row.next = "Enable strict, enforced checks on the final destination.";
      }
    }
  }
  return rows;
}
