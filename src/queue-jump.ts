import type { QueueEntry } from "./github.ts";

/** MQ11.1: why a pass may jump a PR to the front of its base's queue. */
export type JumpReason = "base-red" | "ci-speed" | "unblocks";
/** MQ11, MQ15.1: a PR's jump with the counts its comment names. */
export interface Jump {
  reason: JumpReason;
  number: number;
  /** `base-red`: the failing required check and the base head it fails on. */
  check?: string;
  baseHead?: string;
  /** The unlanded tasks that wait on the PR's task. */
  waiting: number;
  /** MQ11.3: the entries the PR moves ahead of, and how many GitHub built. */
  ahead: number;
  building: number;
}
/** MQ11.3: the entries ahead of a queued PR at `position`, or every entry. */
export function passed(entries: Map<number, QueueEntry>, position?: number) {
  const ahead = [...entries.values()].filter(
    (e) => position === undefined || e.position < position,
  );
  return {
    ahead: ahead.length,
    building: ahead.filter((e) => e.built).length,
  };
}
/**
 * MQ11.1, MQ11.3: the strongest reason a PR with entries ahead of it has to
 * jump, or none. `red` is set only when the PR's head fixes the base's
 * failing check.
 */
export function jumpReason(o: {
  number: number;
  ahead: number;
  building: number;
  red?: { check: string; baseHead: string };
  ciSpeed: boolean;
  waiting: number;
  threshold: number;
}): Jump | undefined {
  const { number, ahead, building, waiting } = o,
    counts = { number, ahead, building, waiting };
  if (o.red) return { reason: "base-red", ...o.red, ...counts };
  if (o.ciSpeed) return { reason: "ci-speed", ...counts };
  // MQ11.3: each started entry ahead runs once more.
  if (waiting >= o.threshold && waiting > building)
    return { reason: "unblocks", ...counts };
}
const order: Record<JumpReason, number> = {
  "base-red": 0,
  "ci-speed": 1,
  unblocks: 2,
};
/** MQ12.2: `base-red`, then `ci-speed`, then the most waiting, then the lowest PR. */
export const firstJump = (a: Jump, b: Jump) =>
  order[a.reason] - order[b.reason] ||
  b.waiting - a.waiting ||
  a.number - b.number;
/**
 * The tasks that wait on `id`, directly or through other tasks, and are open.
 * MT9.6: for a set, `id` lists its tasks, and none of them counts.
 */
export function waitingOn(
  tasks: { id: string; requires: string[] }[],
  id: string | string[],
  open: (id: string) => boolean,
) {
  const own = [id].flat(),
    seen = new Set(own);
  for (let grew = true; grew; ) {
    grew = false;
    for (const t of tasks)
      if (!seen.has(t.id) && t.requires.some((r) => seen.has(r))) {
        seen.add(t.id);
        grew = true;
      }
  }
  for (const x of own) seen.delete(x);
  return [...seen].filter(open).length;
}
const count = (n: number, one: string, many: string) =>
  `${n} ${n === 1 ? one : many}`;
/** MQ15.1: the jump's reason and counts, for its PR comment and `actions`. */
export function jumpText(base: string, task: string, j: Jump, held: number) {
  const why =
    j.reason === "base-red"
      ? `base-red, ${j.check} fails on ${j.baseHead!.slice(0, 7)}, ${count(held, "PR", "PRs")} held`
      : j.reason === "unblocks"
        ? `unblocks, ${count(j.waiting, "task waits", "tasks wait")} on ${task}`
        : `ci-speed, ${task} is tagged (**CI-SPEED**)`;
  return `Jumped the ${base} queue: ${why}, ${count(j.ahead, "entry", "entries")} passed, ${j.building} rebuilt`;
}
/**
 * MQ14.2: whether GitHub refused a jump because the login lacks the
 * permission.
 * shortcut: the proof saw no such refusal, so this reads GitHub's wording
 * loosely; match its exact message once a refusal is seen.
 */
export const permissionRefusal = (message: string) =>
  /permission|forbidden|not authorized|must have|access/i.test(message);
