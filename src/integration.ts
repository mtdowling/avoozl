import {
  type GitHub,
  GitHubHttpError,
  type PullFact,
  type QueueRule,
} from "./github.ts";
import { queueMismatch } from "./branch-updates.ts";
import { fetched, ghAuth, git } from "./github-api.ts";
import type { Evidence, Journal } from "./state.ts";
import { lensCheck, type Destination, type Policy } from "./policy.ts";
import { GATE } from "./gate.ts";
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
  /** The required checks that failed or are missing on the landed commit. */
  landed?: { failed: string[]; missing: string[] };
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
  recorded?: string,
): LandingVerdict {
  if (!p.merged || !p.commit) return { reason: `${p.url} isn't merged.` };
  if (!p.contained)
    return {
      reason: `The landed commit ${short(p.commit)} isn't on ${d.base}.`,
    };
  if (hub.queueRule(d.repository, d.base))
    return queueLanding(hub, d, start, p, runner, recorded);
  if (eligible(p)) return { proof: p };
  const accepted = acceptedMerge(hub, d, start, p, runner);
  if (accepted) return { proof: accepted };
  const why = headRefusal(hub, d, start, p, p.failed);
  if (why) return { reason: why };
  // A merge commit keeps the head's own commits, so only a head that held
  // its base vouches for them.
  if (!p.incorporated && d.method === "merge")
    return {
      reason: `Head ${short(p.head)} missed the latest ${d.base}, and a merge destination verifies only a head that holds its base.`,
    };
  const late = p.incorporated
    ? `hadn't passed on head ${short(p.head)} when it merged`
    : `ran on head ${short(p.head)}, which missed the latest ${d.base}`;
  return landedChecks(hub, d, p, p.missing, late);
}

/** Why the head's reviews, failed checks or claim start refuse the landing. */
function headRefusal(
  hub: GitHub,
  d: Destination,
  start: string,
  p: PullFact,
  failed: string[],
) {
  if (p.changes) return `A reviewer requested changes on ${p.url}.`;
  if (!p.reviewed)
    return `${p.url} merged with ${p.reviewEvidence?.length ?? 0} of the ${d.reviews} required approvals of head ${short(p.head)}. A counted approval comes from a writer other than its author${p.author ? `, ${p.author}` : ""}.`;
  if (failed.length)
    return `Required checks failed on head ${short(p.head)}: ${list(failed)}.`;
  if (p.head === start || !hub.compare(d.repository, start, p.head))
    return `Head ${short(p.head)} doesn't descend from the claim start ${short(start)}.`;
  return undefined;
}

/**
 * The verdict from the required checks on the landed commit, which join the
 * head's evidence when they pass. `missed` names the head's late checks.
 */
function landedChecks(
  hub: GitHub,
  d: Destination,
  p: PullFact,
  missed: string[],
  late: string,
): LandingVerdict {
  const commit = p.commit!,
    pushed = hub.checks(
      d,
      commit,
      `https://github.com/${d.repository}/commit/${commit}`,
      null,
    );
  if (pushed.failed.length)
    return {
      reason: `Required checks failed on the landed commit ${short(commit)}: ${list(pushed.failed)}.`,
      landed: { failed: pushed.failed, missing: pushed.missing },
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
    hub.landedChange(d.repository, p.baseHead, p.head, commit)
  )
    pushed.missing = pushed.missing.filter((n) => !carried.includes(n));
  if (pushed.missing.length) {
    const running =
      pushed.runs.some(
        (r) => pushed.missing.includes(r.name) && r.status !== "completed",
      ) ||
      pushed.statuses.some(
        (s) => pushed.missing.includes(s.context) && s.state === "pending",
      );
    return {
      wait: running,
      reason: `${list(missed.length ? missed : pushed.missing)} ${late}. ${running ? "Waiting for" : "Run"} ${list(pushed.missing)} on the landed commit ${short(commit)}.`,
      landed: { failed: [], missing: pushed.missing },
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
 * MQ7: a PR merged into a queue base. The queue built the head on top of
 * the base, so the head need not hold it (MQ7.3), and the merge commit is
 * the queued commit (§D5). Required checks, and the gate where the base
 * requires it, count on that commit; lenses and reviews count on the head
 * (MQ5.1). Off a human destination the head must be the one the pass
 * recorded for its landing decision. On one, the person who added the PR
 * to the queue is its merger (MQ7.4).
 */
function queueLanding(
  hub: GitHub,
  d: Destination,
  start: string,
  pull: PullFact,
  runner: string,
  recorded: string | undefined,
): LandingVerdict {
  const human = d.landing === "human",
    p = {
      ...pull,
      queued: pull.commit!,
      ...(human
        ? { merger: hub.enqueuer(d.repository, pull.number) ?? pull.merger }
        : {}),
    };
  const verdict = queueChecks(hub, d, start, p, human ? p.head : recorded);
  if (verdict.proof) return verdict;
  // A person's acceptance names what was unmet: lenses on the head, and the
  // other checks on the merge commit once they were read there.
  const lenses = (d.lenses ?? []).map(lensCheck),
    landed =
      verdict.landed ??
      hub.checks(
        queueDestination(hub, d),
        p.queued,
        `https://github.com/${d.repository}/commit/${p.queued}`,
        null,
      ),
    on = (names: string[], commit: string[]) => [
      ...names.filter((n) => lenses.includes(n)),
      ...commit,
    ];
  const accepted = acceptedMerge(
    hub,
    d,
    start,
    {
      ...p,
      incorporated: true,
      failed: on(p.failed, landed.failed),
      missing: on(p.missing, landed.missing),
    },
    runner,
  );
  return accepted ? { proof: accepted } : verdict;
}

/** The checks a queue merge counts on its merge commit: CI and the gate. */
function queueDestination(hub: GitHub, d: Destination): Destination {
  const checks = hub.gateRule(d.repository, d.base)
    ? [...d.checks, GATE]
    : d.checks;
  return { ...d, checks, lenses: [] };
}

function queueChecks(
  hub: GitHub,
  d: Destination,
  start: string,
  p: PullFact,
  recorded: string | undefined,
): LandingVerdict {
  if (p.head !== recorded)
    return {
      reason: recorded
        ? `The queue merged head ${short(p.head)}, and the landing decision was for head ${short(recorded)}.`
        : `The queue merged head ${short(p.head)} with no landing decision recorded for it.`,
    };
  const lenses = (d.lenses ?? []).map(lensCheck),
    why = headRefusal(
      hub,
      d,
      start,
      p,
      p.failed.filter((n) => lenses.includes(n)),
    );
  if (why) return { reason: why };
  const late = p.missing.filter((n) => lenses.includes(n));
  if (late.length)
    return {
      reason: `${list(late)} hadn't passed on head ${short(p.head)} when it merged.`,
    };
  return landedChecks(
    hub,
    queueDestination(hub, d),
    {
      ...p,
      // The head's own CI results don't count; its lenses passed above.
      failed: [],
      checkEvidence: (p.checkEvidence ?? []).filter((e) =>
        lenses.includes(e.name),
      ),
    },
    [],
    `ran on head ${short(p.head)}, and a queue merge counts them on its merge commit`,
  );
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
    ...(p.queued ? { queued: p.queued } : {}),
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
  /** The final PR, once a pass found it. */
  url?: string;
}
function refused(row: Integration, e: unknown) {
  row.wait = "configuration";
  row.next = `GitHub refused the final PR: ${(e as Error).message}`;
}
/**
 * SI7: a ready final PR into a queue base enters the queue from the head the
 * pass records for its landing decision, with no branch update and no
 * direct merge. shortcut: always MQ3.2's request, never MQ3.1's auto-merge,
 * since the gate covers no final PR head; arm auto-merge once it does.
 */
function queueFinal(
  hub: GitHub,
  dest: Destination,
  rule: QueueRule,
  pull: PullFact,
  row: Integration,
  s: Journal,
  alias: string,
  now: string,
  { send, save }: { send: boolean; save: () => void },
) {
  const policy = (why: string) => {
    row.state = "waiting";
    row.wait = "policy";
    row.next = why;
  };
  // MQ1.3, SI7.2: the queue's rule sets the method.
  const why = queueMismatch(rule, dest);
  if (why) return policy(why);
  // SI7.2, §D6: whether a rebase queue lands a merge commit is unproven.
  if (
    rule.merge_method.toUpperCase() === "REBASE" &&
    hub.holdsMerge(dest.repository, dest.base, pull.head)
  )
    return policy(
      `The merge_queue rule on ${dest.base} has merge_method REBASE, and final PR head ${short(pull.head)} holds a merge commit. Use a MERGE queue, or land ${pull.url} by hand.`,
    );
  if (pull.queue) {
    row.wait = "merge-queue";
    row.next = `${pull.url} is at position ${pull.queue.position} of the ${dest.base} merge queue (${pull.queue.state}).`;
    return;
  }
  // MQ3.5: a person's Merge when ready adds it.
  if (dest.landing === "human" || !send) {
    row.wait = "human-merge";
    row.next = `Add ${pull.url} to the ${dest.base} merge queue with Merge when ready.`;
    return;
  }
  row.wait = "landing";
  const sent = s.finalQueue?.[alias];
  // MQ3.3, MQ3.4: one request per head, whose pending result is read once.
  if (sent?.head === pull.head) {
    if (sent.state === "pending" && sent.uuid) {
      const result = hub.enqueueResult(dest, pull.number, sent.uuid);
      sent.state = result?.status ?? "expired";
      if (result?.details.message) sent.detail = result.details.message;
      save();
    }
    if (sent.state === "failed") {
      row.wait = "human-merge";
      row.next = `GitHub didn't add ${pull.url} to the ${dest.base} merge queue${sent.detail ? `: ${sent.detail}` : ""}. Add it with Merge when ready.`;
      return;
    }
    row.next = `GitHub is adding ${pull.url} at ${short(pull.head)} to the ${dest.base} merge queue; verify the merged commit on the destination.`;
    return;
  }
  // SI7.1: the head the queue may merge is the landing decision.
  const request = ((s.finalQueue ??= {})[alias] = {
    head: pull.head,
    at: now,
    state: "pending",
  } as NonNullable<Journal["finalQueue"]>[string]);
  save();
  const answer = hub.enqueue(dest, pull);
  request.state = answer.status;
  if (answer.details.uuid) request.uuid = answer.details.uuid;
  if (answer.details.message) request.detail = answer.details.message;
  save();
  row.next = `Asked GitHub to add ${pull.url} at ${short(pull.head)} to the ${dest.base} merge queue.`;
}
export function integrate(
  hub: GitHub,
  p: Policy,
  s: Journal,
  done: Map<string, Evidence>,
  write: boolean,
  save: () => void,
  autoLand = true,
  now = new Date().toISOString(),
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
    // SI6.1, SI6.2: a merged final PR verifies as a task PR's landing does,
    // before any judgment of its open head, from the first task's claim
    // start. A shadow's merge keeps SI3's check above.
    if (!followed && pull.merged && pull.commit) {
      const verdict =
        pull.head === head
          ? verifyLanding(
              hub,
              dest,
              first.start,
              pull,
              p.runner,
              s.finalQueue?.[alias]?.head,
            )
          : {
              reason: `The final PR merged head ${short(pull.head)}, and the frozen head is ${short(head)}.`,
            };
      if (!verdict.proof) {
        row.wait = verdict.wait ? "checks" : "conflict";
        if (verdict.wait) row.owner = "CI";
        row.next = verdict.reason!;
        continue;
      }
      pull = verdict.proof;
    }
    row.url = pull.url;
    const moved = pull.head !== head && !landedShadow,
      // SI7.1: a queue builds the head on top of its base, so the head
      // needn't hold it.
      queue = hub.queueRule(dest.repository, dest.base);
    if (moved || !eligible(queue ? { ...pull, incorporated: true } : pull)) {
      if (moved || pull.failed.length || pull.changes) row.wait = "conflict";
      else if (!pull.incorporated && !queue) row.wait = "base-update";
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
    if (queue) {
      queueFinal(hub, dest, queue, pull, row, s, alias, now, {
        send: write && autoLand,
        save,
      });
      continue;
    }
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
