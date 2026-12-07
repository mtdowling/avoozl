import type { GitHub } from "./github.ts";
import type { LensReview } from "./state.ts";
import { lensCheck, type Policy, target } from "./policy.ts";

interface OpenPull {
  number: number;
  draft: boolean;
  html_url: string;
  head: { ref: string; sha: string; repo: { full_name: string } | null };
  base: { ref: string; repo: { full_name: string } };
  stack?: { base: { ref: string } } | null;
}
export type LensOutcome =
  | { start: true }
  | { verdict: "approve" | "changes" | "accept"; body: string };
export interface LensResult {
  task: string;
  lens: string;
  head: string;
  pullUrl: string;
  state: "pending" | "success" | "failure";
  reviewUrl?: string;
}
/** A claim branch is avoozl/<spec>/<key>, and a task ID is <key> or <spec>.<key>. */
function claims(ref: string, task: string) {
  const m = /^avoozl\/([^/]+)\/([^/]+)$/.exec(ref);
  return !!m && (m[2] === task || `${m[1]}.${m[2]}` === task);
}
/** Find the open task PR at `head` whose destination runs `lens`. */
function taskPull(
  hub: GitHub,
  p: Policy,
  task: string,
  lens: string,
  head: string,
) {
  const same = (a?: string, b?: string) =>
    !!a && !!b && a.toLowerCase() === b.toLowerCase();
  let configured = false;
  for (const key of Object.keys(p.repositories)) {
    const d = target(p, task, key);
    if (!d.lenses?.includes(lens)) continue;
    configured = true;
    const ours = (pr: OpenPull) =>
        pr.head.sha === head &&
        claims(pr.head.ref, task) &&
        same(pr.head.repo?.full_name, d.repository) &&
        same(pr.base.repo.full_name, d.repository),
      pull =
        hub
          .list<OpenPull>(
            `repos/${d.repository}/pulls?state=open&base=${encodeURIComponent(d.base)}`,
          )
          .find((pr) => ours(pr) && pr.base.ref === d.base) ??
        // SK3.5: a stacked PR targets the branch below it, in a stack on
        // the destination base.
        // The PR read names its stack.
        hub
          .list<OpenPull>(`repos/${d.repository}/pulls?state=open`)
          .filter(ours)
          .map((pr) =>
            hub.api<OpenPull>(`repos/${d.repository}/pulls/${pr.number}`),
          )
          .find((pr) => ours(pr) && pr.stack?.base.ref === d.base);
    if (pull) return { d, pull };
  }
  throw Error(
    configured
      ? `No open PR for task ${task} has head ${head}. Review the PR's current head.`
      : `Lens ${lens} does not apply to task ${task}.`,
  );
}
/** Record a lens review's start, or post its verdict as a comment review and a linked status. */
export function reportLens(
  hub: GitHub,
  p: Policy,
  task: string,
  lens: string,
  head: string,
  outcome: LensOutcome,
): LensResult {
  if (!Object.hasOwn(p.lenses, lens)) throw Error(`Unknown lens ${lens}.`);
  if (!/^[0-9a-f]{40}$/i.test(head))
    throw Error("Give --head the full 40-character commit SHA.");
  const { d, pull } = taskPull(hub, p, task, lens, head),
    status = (state: LensResult["state"], url: string, description: string) =>
      hub.api(`repos/${d.repository}/statuses/${head}`, "POST", {
        state,
        context: lensCheck(lens),
        target_url: url,
        description,
      });
  const base = { task, lens, head, pullUrl: pull.html_url };
  if ("start" in outcome) {
    status("pending", pull.html_url, `Reviewing with lens ${lens}.`);
    return { ...base, state: "pending" };
  }
  if (!outcome.body.trim()) throw Error("Write the review in the --body file.");
  // RL4.6: an accept overrides only a `changes` verdict already on the head.
  if (
    outcome.verdict === "accept" &&
    hub
      .list<{ context: string; state: string }>(
        `repos/${d.repository}/commits/${head}/statuses`,
      )
      .find((s) => s.context === lensCheck(lens))?.state !== "failure"
  )
    throw Error(
      `Lens ${lens} has no changes verdict on ${head} to accept. Accept only a failed lens at the review round cap.`,
    );
  const review = hub.api<{ html_url: string }>(
      `repos/${d.repository}/pulls/${pull.number}/reviews`,
      "POST",
      { commit_id: head, body: outcome.body, event: "COMMENT" },
    ),
    state = outcome.verdict === "changes" ? "failure" : "success";
  status(
    state,
    review.html_url,
    {
      approve: `Lens ${lens} approved.`,
      changes: `Lens ${lens} requested changes.`,
      accept: `Lens ${lens} findings accepted as is.`,
    }[outcome.verdict],
  );
  return { ...base, state, reviewUrl: review.html_url };
}
/** The text `advance` prints for one lens review entry (LH1.7). */
export function reviewText(v: LensReview) {
  // MT6.3: a set's lines carry their task IDs, so the reviewer rules on
  // each one by task ID and number.
  const tasks = [v, ...(v.members ?? [])],
    id = (task: string) => (v.members?.length ? `\`${task}\` ` : "");
  return [
    `Review ${v.pullUrl} at ${v.head} with lens ${v.lens} (${v.id}).`,
    ...tasks.flatMap((t) => [
      `  ${v.spec} ${t.task}: ${t.title}`,
      ...t.acceptance.map((line, i) => `  ${id(t.task)}${i + 1}. ${line}`),
    ]),
    ...v.previous.map(
      (p) =>
        `  Earlier ${p.state} at ${p.head}${p.carried ? ` (carried from ${p.carried})` : ""}: ${p.reviewUrl}`,
    ),
  ].join("\n");
}
