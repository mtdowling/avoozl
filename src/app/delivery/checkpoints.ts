// Checkpoint reports (pf-6.2, PF10, feedback routing §D11): a worker says
// when part of its work is worth a person's look. A report records one
// `task_checkpoints` row and leaves the attempt open; Avoozl pushes the commit
// itself later (early-review.ts).
import { git } from "../git/git.ts";
import { fail } from "../store/store.ts";
import type { Store } from "../store/store.ts";

export const CHECKPOINT_TABLE = "task_checkpoints";
const MAX_TEXT = 2000;
const SHA = /^[0-9a-f]{40}$/;
const CONTROL = /[\u0000-\u0008\u000b-\u001f\u007f]/;

// One checkpoint, as D11 stores it. `pending` waits for a tick to push it,
// `pushed` is on the claim branch, `refused` was held back with `findings`.
export type Checkpoint = {
  id: string;
  taskId: string;
  attempt: number;
  number: number;
  commit: string;
  ready: string;
  underway: string;
  criteria: number[];
  state: "pending" | "pushed" | "refused";
  reason: string | null;
  // A refused checkpoint's findings: where and which rule, never the text.
  findings?: { target: string; line?: number; rule: string }[];
  at: string;
  // The early review pull request the checkpoint reached.
  pr?: { number: number; url?: string | null };
  // Set once the worker was told of a refusal.
  told?: boolean;
  // The last GitHub error that left the row pending.
  error?: string;
};

// The table also holds each task's pull request row (early-review.ts); a
// checkpoint is a row with a commit.
export const allCheckpoints = (store: Store) =>
  store
    .list<Checkpoint>(CHECKPOINT_TABLE)
    .filter((row) => typeof row.commit === "string");

// A task's checkpoints, oldest first.
export const listCheckpoints = (store: Store, taskId: string) =>
  allCheckpoints(store)
    .filter((row) => row.taskId === taskId)
    .sort((a, b) => a.number - b.number);

// The task's approved acceptance bullets, in order.
export function acceptanceList(task: { acceptance?: unknown }) {
  return [task.acceptance]
    .flat()
    .filter(
      (item): item is string => typeof item === "string" && !!item.trim(),
    );
}

const text = (value: unknown, name: string, required: boolean) => {
  if (value === undefined || value === "") {
    if (required) fail(`A checkpoint needs ${name}: what is ready to inspect.`);
    return "";
  }
  if (
    typeof value !== "string" ||
    value.length > MAX_TEXT ||
    CONTROL.test(value)
  )
    fail(`${name} is at most ${MAX_TEXT} printable characters.`);
  if (required && !value.trim())
    fail(`A checkpoint needs ${name}: what is ready to inspect.`);
  return value.trim();
};

// The 1-based positions of the task's acceptance bullets a checkpoint
// covers, sorted and without repeats.
function criteriaOf(value: unknown, count: number) {
  if (value === undefined) return [];
  if (!Array.isArray(value)) fail("criteria is a list of positions.");
  const seen = new Set<number>();
  for (const item of value) {
    if (!Number.isInteger(item) || item < 1 || item > count)
      fail(
        `Criterion ${JSON.stringify(item)} is not a position of the task's acceptance (1 to ${count}).`,
      );
    seen.add(item);
  }
  return [...seen].sort((a, b) => a - b);
}

// Records a checkpoint report, or refuses it with the cause (D11). `worktree`
// is the task worktree's path and `start` the commit the task began from.
export async function recordCheckpoint(
  store: Store,
  {
    task,
    attempt,
    input,
    earlyReview,
    delivery,
    worktree,
    start,
    checkout,
  }: {
    task: { id: string; acceptance?: unknown };
    attempt: number;
    input: Record<string, unknown>;
    earlyReview: boolean;
    delivery: { state?: string } | null;
    worktree: string | null;
    start: string | null;
    checkout?: string;
  },
) {
  if (!earlyReview)
    fail(
      "This repository does not use early review, so a checkpoint is not taken. Report progress instead.",
      409,
    );
  if (delivery?.state !== "running")
    fail(
      "The task's delivery is not running, so a checkpoint is not taken.",
      409,
    );
  const commit = input.commit,
    ready = text(input.ready, "ready", true),
    underway = text(input.underway, "underway", false),
    criteria = criteriaOf(input.criteria, acceptanceList(task).length);
  if (typeof commit !== "string" || !SHA.test(commit))
    fail("Report a checkpoint with the full lowercase commit SHA.");
  const here = worktree ?? checkout;
  try {
    if (!here) throw Error("no worktree");
    await git(here, ["cat-file", "-e", `${commit}^{commit}`]);
    if (start) await git(here, ["merge-base", "--is-ancestor", start, commit]);
  } catch {
    fail(
      `Commit ${commit.slice(0, 12)} is not in this task's worktree history from its start commit.`,
      409,
    );
  }
  return store.transaction(() => {
    const rows = listCheckpoints(store, task.id),
      newest = rows.at(-1);
    if (newest?.commit === commit)
      fail(
        `Commit ${commit.slice(0, 12)} is already checkpoint ${newest.number}. Commit more work, then report a checkpoint.`,
        409,
      );
    const number = (newest?.number ?? 0) + 1;
    return store.put<Checkpoint>(CHECKPOINT_TABLE, {
      id: `${task.id}#${number}`,
      taskId: task.id,
      attempt,
      number,
      commit,
      ready,
      underway,
      criteria,
      state: "pending",
      reason: null,
      at: new Date().toISOString(),
    });
  });
}
