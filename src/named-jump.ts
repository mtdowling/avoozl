import { anyTaskBranch, branchTemplate } from "./adopt.ts";
import { queueMismatch } from "./branch-updates.ts";
import { GitHubHttpError, type GitHub } from "./github.ts";
import { BOT_LINE } from "./github-api.ts";
import { RateLimited } from "./poll-cache.ts";
import { compile, epicRoots } from "./plan.ts";
import {
  defaultQueueJumpUnblocks,
  type Destination,
  type Policy,
} from "./policy.ts";
import {
  jumpReason,
  jumpText,
  passed,
  waitingOn,
  type Jump,
} from "./queue-jump.ts";
import type { SpecFolder } from "./spec/folders.ts";
import { specPlace } from "./spec/folders.ts";
import type { Journal } from "./state.ts";

/** MQ11.7: a check that refused the jump, before any write. */
export class JumpRefused extends Error {}
/**
 * MQ11.6: the row kinds of a task that a spec PR may unblock. A held task
 * has no row kind of its own: IF1.3 stores `held` on it with a
 * `prerequisites` row.
 */
const BLOCKED = ["conflict", "configuration"];
export interface NamedJump {
  hub: GitHub;
  policy: Policy;
  repository: string;
  number: number;
  /** MQ11.5: the destination key, when more than one takes the PR. */
  destination?: string;
  /** MQ11.6: the task the PR unblocks, its specs and its epic's state. */
  unblocks?: {
    task: string;
    folders: SpecFolder[];
    state: (epic: string) => Journal;
  };
}
export interface NamedJumpResult {
  url: string;
  head: string;
  reason: Jump["reason"];
  dequeued: boolean;
  comment: string;
}
const refuse = (check: string, detail: string): never => {
  throw new JumpRefused(`Refused by ${check}: ${detail}`);
};
// GitHub's answer, or the rate limit or network error that stood for one.
const said = (e: unknown) =>
  (e instanceof Error ? e.message : String(e))
    .replace(/\p{Cc}+/gu, " ")
    .trim()
    .replace(/\.$/, "") || "refused";
// A call whose answer never came may have taken effect.
const lost = (e: unknown) => said(e).startsWith("GitHub could not be reached");
/**
 * MQ11.5-MQ11.7, MQ12.5, MQ12.6, §D18: jumps a PR that is no task's PR to
 * the front of its base's merge queue, for `base-red`, or for `unblocks`
 * with the task it names. Each check runs before any write and throws
 * JumpRefused naming itself.
 */
export function namedJump(o: NamedJump): NamedJumpResult {
  const { hub, policy, repository, number } = o;
  return hub.oneRulesRead(() => {
    // §D7: 1 PR read.
    const pr = hub.namedPull(repository, number);
    if (!pr) return refuse("MQ11.5", `${repository}#${number} doesn't exist.`);
    if (pr.state !== "OPEN") refuse("MQ11.5", `${pr.url} is not open.`);
    if (pr.draft) refuse("MQ11.5", `${pr.url} is a draft.`);
    const dest = destinationOf(policy, pr, o.destination);
    // MQ16.1: `off` refuses before any other read, the permission included.
    if ((dest.queueJump ?? "auto") === "off")
      refuse("MQ16.1", `queueJump is off for ${dest.repository}:${dest.base}.`);
    // MQ11.5: a pass jumps task PRs; the command takes only other PRs.
    if (anyTaskBranch(branchTemplate(dest), pr.branch))
      refuse(
        "MQ11.5",
        `${pr.url} is a task's PR on ${pr.branch}. A pass jumps task PRs.`,
      );
    if (!pr.baseHead) return refuse("MQ11.5", `${dest.base} has no head.`);
    // MQ1.1, MQ1.3: the base's queue rule, from the shared rules read.
    const rule = hub.queueRule(repository, dest.base);
    if (!rule)
      refuse("MQ11.5", `${dest.base} has no merge_queue rule to jump.`);
    const mismatch = queueMismatch(rule!, dest);
    if (mismatch) refuse("MQ1.3", mismatch);
    // MQ12.6: one jump per head, found from the comment that names it.
    const mark = `Head ${pr.head}.`;
    if (
      hub
        .list<{
          body?: string | null;
        }>(`repos/${repository}/issues/${number}/comments`)
        .some(
          (c) =>
            c.body?.startsWith(`${BOT_LINE}\n\nJumped the `) &&
            c.body.includes(mark),
        )
    )
      refuse("MQ12.6", `${pr.url} already jumped at ${pr.head}.`);
    // MQ12.1, MQ12.5: an entry that reads `jump` is a jump in flight.
    const entries = hub.queueEntries(repository, dest.base),
      flying = [...entries].find(([, e]) => e.jump);
    if (flying)
      refuse(
        "MQ12.5",
        `#${flying[0]} jumped the ${dest.base} queue and is still in it.`,
      );
    const mine = entries.get(number),
      moved = passed(entries, mine?.position);
    // MQ11.3: a jump past no entry changes nothing.
    if (!moved.ahead)
      refuse(
        "MQ11.3",
        `no entry in the ${dest.base} queue would be behind it.`,
      );
    // MQ12.3: the required checks and, where required, the gate.
    // No lens reviews a PR that is no task's PR; the destination's checks
    // are its required checks.
    const own = hub.checks({ ...dest, lenses: [] }, pr.head, pr.url, null);
    if (own.failed.length || own.missing.length)
      refuse(
        "MQ12.3",
        `${[...own.failed, ...own.missing].join(", ")} hasn't passed on ${pr.head}.`,
      );
    if (
      hub.gateRule(repository, dest.base) &&
      hub.gateStatus(repository, pr.head) !== "success"
    )
      refuse("MQ12.3", `avoozl/gate hasn't passed on ${pr.head}.`);
    const threshold = dest.queueJumpUnblocks ?? defaultQueueJumpUnblocks;
    let jump: Jump | undefined,
      task = "";
    if (o.unblocks) {
      task = o.unblocks.task;
      const waiting = unblocked(o.unblocks, policy, hub, repository, pr);
      jump = jumpReason({
        number,
        ...moved,
        ciSpeed: false,
        waiting,
        threshold,
      });
      if (!jump)
        refuse(
          "MQ11.6",
          `${waiting} ${waiting === 1 ? "task waits" : "tasks wait"} on ${task}, below ${threshold} or not above the ${moved.building} entries GitHub started ahead.`,
        );
    } else {
      // MQ11.1: `base-red`, a destination check failing on the base head
      // that the head passed, holding the base head or changing a workflow.
      const check = hub
        .checks(
          dest,
          pr.baseHead,
          `https://github.com/${repository}/commit/${pr.baseHead}`,
          null,
        )
        .failed.find((n) => dest.checks.includes(n));
      if (!check)
        refuse(
          "MQ11.1",
          `no required check fails on ${dest.base} at ${pr.baseHead}. Name a task with --unblocks.`,
        );
      const diff = hub.heldPaths(repository, pr.baseHead, pr.head);
      if (
        !diff.holds &&
        !diff.paths.some((f) => f.startsWith(".github/workflows/"))
      )
        refuse(
          "MQ11.1",
          `${pr.head} doesn't hold ${pr.baseHead} and changes no file under .github/workflows/.`,
        );
      jump = jumpReason({
        number,
        ...moved,
        red: { check: check!, baseHead: pr.baseHead },
        ciSpeed: false,
        waiting: 0,
        threshold,
      })!;
    }
    // MQ14.1: a null role can't start a queue run; a queued PR needs ADMIN,
    // since a refusal after the dequeue costs it its place.
    const role = hub.viewerPermission(repository);
    if (role === null)
      refuse("MQ14.1", `viewerPermission reads null in ${repository}.`);
    if (mine && role !== "ADMIN")
      refuse(
        "MQ14.1",
        `${pr.url} is in the queue, and viewerPermission reads ${role}, not ADMIN.`,
      );
    // MQ13.2: a queued PR leaves the queue first.
    const queue = `the ${dest.base} merge queue`;
    if (mine)
      try {
        hub.dequeue(pr.id);
      } catch (e) {
        throw Error(
          lost(e)
            ? `Taking ${pr.url} out of ${queue} for a jump got no answer: ${said(e)}. Check that it is still in ${queue}, and add it back if it isn't.`
            : `GitHub refused to take ${pr.url} out of ${queue} for a jump: ${said(e)}.`,
        );
      }
    try {
      hub.queueAdd(pr.id, pr.head, true);
    } catch (e) {
      if (!mine) {
        if (e instanceof RateLimited) throw e;
        throw Error(
          `GitHub refused to jump ${pr.url} to the front of ${queue}: ${said(e)}.`,
        );
      }
      // MQ13.3: the dequeued PR goes back once, at the back, whatever
      // stopped the jump, past the rate limit a refused jump recorded; when
      // that fails too, the message says it's out.
      let back = "GitHub added it back at the back";
      try {
        hub.despiteLimit(() => hub.queueAdd(pr.id, pr.head, false));
      } catch (e2) {
        back = `Adding it back failed: ${said(e2)}. ${pr.url} is out of ${queue} and needs adding back`;
      }
      throw Error(
        `GitHub refused to jump ${pr.url} to the front of ${queue} after taking it out: ${said(e)}. ${back}.`,
      );
    }
    // MQ15.1, MQ11.7: the comment names the head, so MQ12.6 finds it.
    const held = [...entries.keys()].filter((n) => n !== number).length,
      comment = `${jumpText(dest.base, task, jump!, held)}. ${mark}`;
    try {
      hub.api(`repos/${repository}/issues/${number}/comments`, "POST", {
        body: comment,
      });
    } catch (e) {
      // MQ12.6 finds a jump only by its comment, so say not to run again.
      throw Error(
        `Jumped ${pr.url} to the front of ${queue} at ${pr.head}, but the jump comment failed: ${said(e)}. Don't jump this head again.`,
      );
    }
    return {
      url: pr.url,
      head: pr.head,
      reason: jump!.reason,
      dequeued: !!mine,
      comment,
    };
  });
}
/** MQ11.5: the destination whose repository and base the PR targets. */
function destinationOf(
  policy: Policy,
  pr: { repository: string; base: string; url: string },
  key?: string,
): Destination {
  const takes = (d: Destination) =>
    d.repository.toLowerCase() === pr.repository.toLowerCase() &&
    d.base === pr.base;
  if (key !== undefined) {
    const d = policy.repositories[key];
    if (!d) return refuse("MQ11.5", `no destination is named ${key}.`);
    if (!takes(d))
      refuse(
        "MQ11.5",
        `destination ${key} is ${d.repository}:${d.base}, not ${pr.repository}:${pr.base}.`,
      );
    return d;
  }
  const found = Object.entries(policy.repositories).filter(([, d]) => takes(d));
  if (!found.length)
    refuse(
      "MQ11.5",
      `no destination takes ${pr.repository}:${pr.base} for ${pr.url}.`,
    );
  if (found.length > 1)
    refuse(
      "MQ11.5",
      `destinations ${found.map(([k]) => k).join(", ")} all take ${pr.repository}:${pr.base}. Name one with --destination.`,
    );
  return found[0][1];
}
/**
 * MQ11.6: the waiting tasks of a claimed, unlanded, blocked task whose spec
 * the PR changes, counted as MQ11.1 counts its own PR's.
 */
function unblocked(
  u: NonNullable<NamedJump["unblocks"]>,
  policy: Policy,
  hub: GitHub,
  repository: string,
  pr: { head: string; baseHead?: string; url: string },
) {
  const plans = epicRoots(u.folders)
    .map((name) => compile(name, u.folders))
    .filter((p) => p.tasks.some((t) => t.id === u.task));
  if (!plans.length)
    return refuse("MQ11.6", `no epic in the specs has a task ${u.task}.`);
  if (plans.length > 1)
    refuse(
      "MQ11.6",
      `epics ${plans.map((p) => p.name).join(", ")} each have a task ${u.task}.`,
    );
  const plan = plans[0],
    leaf = plan.tasks.find((t) => t.id === u.task)!;
  // §D7: 1 files read.
  const prefix = `${policy.specsPath}/`;
  if (
    !hub
      .heldPaths(repository, pr.baseHead!, pr.head)
      .paths.some(
        (f) =>
          f.startsWith(prefix) &&
          specPlace(f.slice(prefix.length))?.name === leaf.spec,
      )
  )
    refuse("MQ11.6", `${pr.url} doesn't change ${leaf.spec}'s spec.`);
  // §D7: 1 epic state read.
  const state = u.state(plan.name),
    rec = state.tasks[u.task];
  if (rec?.finished || leaf.checked)
    refuse("MQ11.6", `${u.task} has a verified landing.`);
  if (!rec?.attempt) refuse("MQ11.6", `${u.task} has no current claim.`);
  if (rec!.stopped)
    refuse("MQ11.6", `a person stopped ${u.task} at ${rec!.stopped.url}.`);
  const kind = rec!.phase?.kind ?? "none";
  if (
    !BLOCKED.includes(kind) &&
    !(kind === "prerequisites" && rec!.held && !rec!.held.ended)
  )
    refuse(
      "MQ11.6",
      `${u.task}'s row is ${kind}, and it isn't held, in conflict or waiting on configuration.`,
    );
  const checked = new Set(plan.tasks.filter((t) => t.checked).map((t) => t.id));
  // MT9.6: a set's lead counts the tasks waiting on any of its tasks.
  return waitingOn(
    plan.tasks,
    [u.task, ...(rec!.members ?? [])],
    (x) => !checked.has(x) && !state.tasks[x]?.finished,
  );
}
