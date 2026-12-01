// Review output (workflow v1 section 19): each review round's verdict and
// findings, and each judged failing run of Avoozl's own checks, go out on the
// task's pull request, or on its spec issue when the task has no pull
// request, as one comment per task that Avoozl edits each round. The comment
// names the task and the reviewed commit, starts with a hidden marker of IDs
// only, shows the newest round in full and a short list of earlier rounds. It
// is advisory: Avoozl never submits a GitHub approval or change request, and
// a posted finding approves nothing. Each round's text passes the content
// rules first; a refused one opens their decision and is not posted.
import { stripVTControlCharacters } from "node:util";
import { asJob } from "../github/github-jobs.ts";
import { contentBinding, enforce } from "../content/content-rules.ts";
import { taskLinks } from "../tasks/scm-links.ts";
import { taskRepository } from "../../work-model.ts";
import type { Store } from "../store/store.ts";
import type { Task } from "../../types.ts";

// One review finding.
interface Finding {
  kind: string;
  id: string;
  paths: string[];
  text: string;
}
// A review round's binding, as far as its comment reads it.
interface ReviewBinding {
  taskId: string;
  attempt: number;
  role: string;
  report?: {
    kind?: string;
    at?: string;
    commit?: string;
    text?: string;
    review?: { verdict: string; findings: Finding[] };
  } | null;
}
// One check of a run.
interface RunCheck {
  exitCode: number | null;
  command?: string;
  name?: string;
  notRun?: string;
  tail?: string;
}
// A check run's flow record.
interface CheckRun {
  kind?: string;
  state?: string;
  endedAt?: string;
  taskId: string;
  attempt: number;
  head?: string;
  commit?: string;
  checks?: RunCheck[];
}
// A delivery's verification of one round, as far as this reads it.
interface Verification {
  role?: string;
  attempt?: number;
  outcome?: string;
  baseChecked?: boolean;
}
// Where a task's output goes.
type Target = { repository: string; number: number };
// One round due: its receipt key, one summary line, and its full text.
interface Round {
  key: string;
  taskId: string;
  round: number;
  kind: string;
  at: string;
  summary: string;
  detail: string[];
}
// The task's one comment: where it is, and its rounds' summary lines,
// newest first.
type CommentState = Target & { commentId: number | string; lines: string[] };
// The GitHub calls review output makes.
export interface ReviewOutputGitHub {
  createIssueComment?(
    repository: string,
    number: number,
    body: string,
  ): Promise<unknown>;
  updateIssueComment?(
    repository: string,
    commentId: number | string,
    body: string,
  ): Promise<unknown>;
  listIssueComments?(repository: string, number: number): Promise<unknown[]>;
}

// Only rounds after the first pass are posted, so turning this on does not
// post every review a workspace already holds.
const SINCE = "review-output.since";
const posted = (key: string) => `review-output:${key}`;
const commentKey = (taskId: string) => `review-output:comment:${taskId}`;
const short = (sha: unknown) => String(sha ?? "").slice(0, 12);
// Earlier rounds the comment lists, newest first.
export const HISTORY = 10;
const EARLIER = "Earlier rounds, newest first:";
const ADVISORY =
  "Advisory review output: it approves nothing and blocks nothing.";

const reviewMarker = (taskId: string, round: number, kind: string) =>
  `<!-- avoozl:review task=${taskId} round=${round} kind=${kind} -->`;
// The task a comment's marker names, or null.
export const markedTask = (body: unknown) =>
  /^<!-- avoozl:review task=(\S+)[ >]/.exec(String(body ?? ""))?.[1] ?? null;

// One review round: its verdict, then the reviewer's text and each finding.
function reviewRound(binding: ReviewBinding): Round {
  const report = binding.report ?? {},
    { verdict, findings } = report.review ?? { verdict: "", findings: [] };
  return {
    key: `${binding.taskId}:${binding.attempt}:${binding.role}`,
    taskId: binding.taskId,
    round: binding.attempt,
    kind: binding.role,
    at: String(report.at),
    summary: `Review of \`${binding.taskId}\` at ${short(report.commit)} (${binding.role}, round ${binding.attempt}): **${verdict}**.`,
    detail: [
      ...(report.text ? ["", report.text] : []),
      ...(findings.length
        ? [
            "",
            ...findings.map(
              // A defect sends the task back; an observation is a follow-up.
              (f) =>
                `- **${f.kind === "defect" ? "blocking" : "follow-up"}** ${f.id} (${f.paths.map((p) => `\`${p}\``).join(", ")}): ${f.text}`,
            ),
          ]
        : []),
    ],
  };
}

// One run of Avoozl's own checks that failed: each failing check's command
// and the tail of its output, without terminal color codes.
function checksRound(run: CheckRun): Round {
  const failing = (run.checks ?? []).filter((c) => c.exitCode !== 0);
  return {
    key: `${run.taskId}:${run.attempt}:checks`,
    taskId: run.taskId,
    round: run.attempt,
    kind: "checks",
    at: String(run.endedAt),
    summary: `Checks of \`${run.taskId}\` at ${short(run.head ?? run.commit)} (round ${run.attempt}): **${failing.length} failed**.`,
    detail: failing.flatMap((c) => [
      "",
      `\`${c.command ?? c.name ?? "check"}\` ${c.exitCode === null ? `did not run: ${c.notRun ?? "unknown"}` : `exited ${c.exitCode}`}`,
      ...(c.tail
        ? ["", "```text", stripVTControlCharacters(c.tail), "```"]
        : []),
    ]),
  };
}

// The comment: the newest round in full, then the earlier rounds' summary
// lines, at most HISTORY of them.
function commentBody(latest: Round, lines: string[]) {
  const earlier = lines.slice(1, HISTORY + 1);
  return [
    reviewMarker(latest.taskId, latest.round, latest.kind),
    latest.summary,
    ...latest.detail,
    ...(earlier.length
      ? ["", EARLIER, ...earlier.map((line) => `- ${line}`)]
      : []),
    "",
    ADVISORY,
  ].join("\n");
}

// The summary lines a comment already holds, newest first: its second line,
// then its list of earlier rounds.
export function commentLines(body: string) {
  const lines = body.split("\n"),
    from = lines.indexOf(EARLIER);
  return [
    lines[1] ?? "",
    ...(from < 0 ? [] : lines.slice(from + 1))
      .filter((line) => line.startsWith("- "))
      .map((line) => line.slice(2)),
  ].filter(Boolean);
}

// Where a task's output goes: its pull request, else its spec issue, as
// {repository, number}; null when it has neither yet.
function targetOf(store: Store, task: Task): Target | null {
  const pull = taskLinks(store, task.id)?.pr;
  if (pull?.number) return { repository: pull.repository, number: pull.number };
  const issue = task.planId
    ? store.get<{ id: string } & Partial<Target>>(
        "receipts",
        `github-parent:plan:${task.planId}`,
      )
    : null;
  return issue?.number
    ? { repository: String(issue.repository), number: issue.number }
    : null;
}

// A failing check run is posted only once Avoozl judged it the task's own
// failure: its verification is `rejected` and was checked against the base.
// A run held as not judged (a stopped line, or a check that also fails on
// the base) or one whose checks did not run is never posted.
function judged(store: Store, run: CheckRun) {
  const delivery = store.get<{ verifications?: Verification[] }>(
      "task_deliveries",
      run.taskId,
    ),
    verification = (delivery?.verifications ?? []).findLast(
      (v) => !v.role && v.attempt === run.attempt,
    );
  return verification?.outcome === "rejected" && verification.baseChecked
    ? true
    : verification
      ? false
      : null;
}

// What is due: review rounds and judged failing check runs since `since`,
// not yet posted, oldest first.
function due(store: Store, since: string) {
  const items: Round[] = [];
  for (const binding of store.list<ReviewBinding & { id: string }>(
    "session_bindings",
  )) {
    const report = binding.report;
    if (
      report?.kind !== "done" ||
      !report.review ||
      !(typeof report.at === "string" && report.at >= since)
    )
      continue;
    items.push(reviewRound(binding));
  }
  for (const run of store.list<CheckRun & { id: string }>("flow_records")) {
    if (
      run.kind !== "check-run" ||
      run.state !== "finished" ||
      !(typeof run.endedAt === "string" && run.endedAt >= since) ||
      !(run.checks ?? []).some((c) => c.exitCode !== 0) ||
      // Before the first pass nothing is posted, so only count it there.
      (since && !judged(store, run))
    )
      continue;
    items.push(checksRound(run));
  }
  return items
    .filter((item) => !store.get("receipts", posted(item.key)))
    .sort((a, b) => a.at.localeCompare(b.at));
}

// The task's comment at `target`: from its receipt, else the newest comment
// there whose marker names the task (after a rebuild), else none.
async function findComment(
  store: Store,
  writer: ReviewOutputGitHub,
  taskId: string,
  target: Target,
): Promise<CommentState | null> {
  const saved = store.get<CommentState & { id: string }>(
    "receipts",
    commentKey(taskId),
  );
  if (
    saved?.commentId &&
    saved.repository === target.repository &&
    saved.number === target.number
  )
    return saved;
  if (!writer.listIssueComments) return null;
  const mine = (
    (await writer.listIssueComments(target.repository, target.number)) as {
      id: number;
      body?: string;
    }[]
  ).filter((c) => markedTask(c.body) === taskId);
  const newest = mine.at(-1);
  return newest
    ? {
        ...target,
        commentId: newest.id,
        lines: commentLines(String(newest.body)),
      }
    : null;
}

// Post what is due: one write per task per pass, a new comment the first
// time and an edit of it after. Returns [{repository, error}]; a failed write
// is tried again on the next pass. `now` is for tests.
export async function postReviewOutput(
  store: Store,
  github: ReviewOutputGitHub | null | undefined,
  { now }: { now?: number } = {},
) {
  if (!github?.createIssueComment) return [];
  let since = store.getMeta<string>(SINCE);
  if (!since) {
    // Written once, the first time there is any output to post, so a pass
    // with none writes nothing.
    if (!due(store, "").length) return [];
    since = new Date(now ?? Date.now()).toISOString();
    store.setMeta(SINCE, since);
    return [];
  }
  const tasks = new Map(store.read().tasks.map((task) => [task.id, task])),
    errors: { repository: string; error: string }[] = [],
    writer = asJob("review-output", github),
    checked = Boolean(contentBinding(store)?.workspaceRoot),
    at = new Date(now ?? Date.now()).toISOString(),
    byTask = new Map<string, Round[]>();
  for (const item of due(store, since))
    byTask.set(item.taskId, [...(byTask.get(item.taskId) ?? []), item]);
  for (const [taskId, items] of byTask) {
    const task = tasks.get(taskId),
      target = task && targetOf(store, task);
    if (!task || !target) continue;
    const record = (item: Round, state: string) =>
      store.put("receipts", {
        id: posted(item.key),
        kind: "review-output",
        taskId,
        repository: target.repository,
        number: target.number,
        state,
        at,
      });
    const allowed = items.filter((item) => {
      const ok =
        !checked ||
        enforce(
          store,
          {
            boundary: "github",
            repository: taskRepository(task) || null,
            target: `review-output:${item.key}`,
            text: [item.summary, ...item.detail].join("\n"),
          },
          { taskId },
        ).ok;
      if (!ok) record(item, "held");
      return ok;
    });
    if (!allowed.length) continue;
    try {
      const found = await findComment(store, writer, taskId, target),
        latest = allowed.at(-1) as Round,
        lines = [
          ...allowed.map((item) => item.summary).reverse(),
          ...(found?.lines ?? []),
        ].slice(0, HISTORY + 1),
        body = commentBody(latest, lines);
      let commentId = found?.commentId;
      if (commentId && writer.updateIssueComment)
        await writer.updateIssueComment(target.repository, commentId, body);
      else
        commentId = (
          (await writer.createIssueComment?.(
            target.repository,
            target.number,
            body,
          )) as { id?: number } | null
        )?.id;
      store.put("receipts", {
        id: commentKey(taskId),
        kind: "review-output-comment",
        taskId,
        ...target,
        commentId: commentId ?? null,
        lines,
        at,
      });
      for (const item of allowed) record(item, "posted");
    } catch (error) {
      errors.push({
        repository: target.repository,
        error: (error as Error).message,
      });
    }
  }
  return errors;
}
