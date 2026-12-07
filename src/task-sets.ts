import type { Leaf, Plan } from "./plan.ts";
import {
  defaultTasksPerPull,
  promptPaths,
  target,
  type Destination,
  type Policy,
} from "./policy.ts";

/** MT2.1, MT2.2: the most tasks a set led by a task of `d` holds. */
export const tasksPerPull = (d: Destination) =>
  d.tasksPerPull ?? defaultTasksPerPull;

// MT1.2: a task's resolved destination, leaving out `tasksPerPull`, and
// its prompt hooks.
function rules(policy: Policy, t: Leaf) {
  const { tasksPerPull: _cap, ...rest } = target(policy, t.id, t.repo);
  return JSON.stringify([rest, promptPaths(policy, t.id, t.repo)]);
}

/**
 * MT1.1-MT1.3, §D1: the members a lead takes, in list order. Each is the
 * next sibling leaf of the set's last task while the set holds fewer than
 * the lead's `tasksPerPull`. `free` answers the task's own state tests:
 * its landing, its claims and attempts, a stop and a selection. The first
 * leaf that fails ends the set.
 */
export function pickMembers(
  plan: Plan,
  policy: Policy,
  lead: Leaf,
  publicationTask: string | undefined,
  landed: (id: string) => boolean,
  free: (t: Leaf) => boolean,
) {
  const cap = tasksPerPull(target(policy, lead.id, lead.repo)),
    byId = new Map(plan.tasks.map((t) => [t.id, t])),
    own = rules(policy, lead),
    members: Leaf[] = [];
  for (let last = lead; members.length + 1 < cap; ) {
    const next = byId.get(plan.next[last.id]);
    if (
      !next ||
      next.linked ||
      next.manual ||
      next.authors ||
      next.id === publicationTask ||
      landed(next.id) ||
      !next.requires.every((id) => id === last.id || landed(id)) ||
      rules(policy, next) !== own ||
      target(policy, next.id, next.repo).tasksPerPull === 1 ||
      !free(next)
    )
      break;
    members.push((last = next));
  }
  return members;
}

const HEADING = /^###\s+`([^`]+)`/;

/**
 * MT5.3, MT5.4, §D3: the tasks a set's PR body lists, in body order, from
 * its `` ### `ID` Title `` headings. A body with no such heading lists the
 * whole set.
 */
export function listedTasks(body: string | null | undefined, set: string[]) {
  const named = (body ?? "")
    .split(/\r?\n/)
    .flatMap((line) => HEADING.exec(line.trim())?.[1] ?? []);
  return named.length ? [...new Set(named)] : [...set];
}
