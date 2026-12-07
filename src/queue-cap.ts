import type { GitHub, QueueRule } from "./github.ts";
import type { Policy } from "./policy.ts";

/** MQ18.1: a destination's `queueCap`. */
export type CapSetting = "auto" | "off" | number;
/** MQ19.1: one slow queued build, kept on the epic's state per base. */
export interface BuildSample {
  at: string;
  /** The queued commit, which gets one sample. */
  commit: string;
  /** The base's entries with a queued commit in the diagnosis's queue read. */
  building: number;
  /** The cap in force when the sample was taken. */
  cap: number;
  runnerWait: number;
  execution: number;
}
/** MQ19.1: the samples a base keeps. */
export const keptSamples = 10;
/** GitHub's default Build concurrency, for a rule that names none. */
const defaultBuild = 5;
const day = 24 * 60 * 60000;
export const build = (rule: Partial<QueueRule>) =>
  rule.max_entries_to_build ?? defaultBuild;
/** MQ19.3: no lower than `min_entries_to_merge` or 1, no higher than the build limit. */
const clamp = (n: number, rule: Partial<QueueRule>) =>
  Math.min(build(rule), Math.max(n, rule.min_entries_to_merge ?? 1, 1));
/** MQ19.2: the full-speed builds a sample's runners gave. */
export function capacity(s: BuildSample, rule: Partial<QueueRule>) {
  const total = s.execution + s.runnerWait;
  if (s.runnerWait < total / 10)
    return Math.min(build(rule), Math.max(s.building, s.cap) + 1);
  return total ? (s.building * s.execution) / total : s.building;
}
/**
 * MQ19.3: the cap the samples of the last 24 hours measure, or none with
 * fewer than 3 of them.
 */
export function measured(
  samples: BuildSample[],
  rule: Partial<QueueRule>,
  now: string,
) {
  const recent = samples
    .filter((s) => Date.parse(now) - Date.parse(s.at) <= day)
    .map((s) => capacity(s, rule))
    .sort((a, b) => a - b);
  if (recent.length < 3) return undefined;
  const i = (recent.length - 1) / 2,
    median = (recent[Math.floor(i)] + recent[Math.ceil(i)]) / 2;
  return { cap: clamp(Math.ceil(median), rule), builds: recent.length };
}
/** MQ18.4, MQ19.3, MQ19.4: a queue base's cap and where it came from. */
export interface Cap {
  cap: number;
  source: string;
  /** MQ19.4: the build limit stood in, as no epic state measured a cap. */
  unmeasured?: true;
}
export function capOf(
  setting: CapSetting,
  rule: Partial<QueueRule>,
  samples: BuildSample[],
  now: string,
  /** MQ19.4: the lowest cap another epic state measured for the base. */
  other?: number,
): Cap | undefined {
  if (setting === "off") return undefined;
  if (typeof setting === "number")
    return { cap: setting, source: `cap set to ${setting}` };
  const own = measured(samples, rule, now);
  if (own)
    return {
      cap: own.cap,
      source: `cap measured from ${own.builds} builds`,
    };
  if (other !== undefined)
    return {
      cap: other,
      source: "cap measured by another epic, too few builds here",
    };
  return {
    cap: build(rule),
    source: "cap is the build limit, too few builds measured",
    unmeasured: true,
  };
}
/** MQ19.1: an epic state's samples, by lowercase `<repository>:<base>`. */
export type Samples = Record<string, BuildSample[]>;
/**
 * MQ19.4: by base, the lowest cap any of `states` measured from 3 or more
 * samples, each under the queue rule of the destination it names. The
 * runner and the gate each read every merged epic's samples this way, so
 * both give a pass the same fallback.
 */
export function lowestMeasured(
  states: (Samples | undefined)[],
  policy: Pick<Policy, "repositories">,
  hub: Pick<GitHub, "queueRule">,
  now: string,
) {
  const out = new Map<string, number>(),
    rules = new Map<string, Partial<QueueRule> | undefined>();
  for (const samples of states)
    for (const [key, list] of Object.entries(samples ?? {})) {
      if (!rules.has(key)) {
        const d = Object.values(policy.repositories).find(
          (x) => `${x.repository}:${x.base}`.toLowerCase() === key,
        );
        rules.set(key, d && hub.queueRule(d.repository, d.base));
      }
      const rule = rules.get(key),
        cap = rule && measured(list, rule, now)?.cap;
      if (cap !== undefined) out.set(key, Math.min(cap, out.get(key) ?? cap));
    }
  return out;
}
/**
 * MQ21.2: a PR's place in line: `base-red`, then `ci-speed`, then more
 * waiting tasks, then the earliest time it would land, then its number.
 */
export interface Rank {
  red: boolean;
  ciSpeed: boolean;
  waiting: number;
  since: string;
  number: number;
}
export const byRank = (a: Rank, b: Rank) =>
  +b.red - +a.red ||
  +b.ciSpeed - +a.ciSpeed ||
  b.waiting - a.waiting ||
  Date.parse(a.since) - Date.parse(b.since) ||
  a.number - b.number;
/**
 * MQ21.1: a row's place in its base's line, which the gate ranks across
 * epics. `stack` names the unit's first PR.
 */
export interface Place {
  base: string;
  number: number;
  stack: number;
  size: number;
  rank: Rank;
  over: boolean;
}
/** MQ18.2, MQ18.4: a capped base's cap and the entries a pass counted. */
export interface QueueLoad {
  base: string;
  cap: number;
  source: string;
  counted: number[];
  /** MQ21.3: an entry let in over the cap is still in the queue. */
  over: boolean;
  /** MQ19.4: the pass knew of no measured cap, so the build limit stood in. */
  unmeasured?: true;
}
/** MQ21.1: one place in line, a PR or a whole stack (MQ21.4). */
export interface Unit {
  rank: Rank;
  /** The PRs it adds to the queue. */
  size: number;
  /** MQ21.3: it already entered over the cap. */
  over?: boolean;
}
/**
 * MQ21.1-MQ21.4: which units enter a queue holding `count` entries under
 * `cap`, ranked first. `over` says an entry let in over the cap is still
 * in the queue. Returns each unit's fate in rank order, with its place in
 * line among the held units.
 */
export function admit<U extends Unit>(
  units: U[],
  count: number,
  cap: number,
  over: boolean,
) {
  let room = cap - count,
    used = over,
    blocked = false,
    place = 0;
  const empty = count === 0;
  return [...units]
    .sort((a, b) => +!!b.over - +!!a.over || byRank(a.rank, b.rank))
    .map((u) => {
      const first = empty && room === cap;
      // MQ21.3: an entry over the cap keeps its slot.
      if (u.over) {
        used = true;
        return { unit: u, in: true as const, over: true };
      }
      // MQ21.4: a stack first in line that doesn't fit holds every PR
      // behind it, and enters whole once the queue is empty.
      if (!blocked && (u.size <= room || (u.size > 1 && first))) {
        room -= u.size;
        return { unit: u, in: true as const, over: false };
      }
      // MQ21.3: one `base-red` PR enters a full queue.
      if (!blocked && u.rank.red && u.size === 1 && !used) {
        used = true;
        return { unit: u, in: true as const, over: true };
      }
      if (u.size > 1) blocked = true;
      return { unit: u, in: false as const, place: ++place };
    });
}
/**
 * SI7.3: final PR `number`'s fate in a line that holds `held` once `taken`
 * of `cap` entries are in. It takes one place, ranked after `base-red`
 * with an `unblocks` count of 0, since its PR first had a row that would
 * land at `since`. MQ25.5: a train ranks by its members' reasons in `by`.
 */
export function finalFate(
  held: Unit[],
  taken: number,
  cap: number,
  number: number,
  since: string,
  by: Pick<Rank, "red" | "ciSpeed" | "waiting"> = {
    red: false,
    ciSpeed: false,
    waiting: 0,
  },
) {
  const unit: Unit = {
    rank: { ...by, since, number },
    size: 1,
  };
  // A PR the line held went in over the cap already if it could.
  const fate = admit([...held, unit], taken, cap, true).find(
    (f) => f.unit === unit,
  )!;
  return { unit, place: fate.in ? 0 : fate.place };
}
const nth = (n: number) => {
  const tail = n % 100 >= 11 && n % 100 <= 13 ? 0 : n % 10;
  return `${n}${["th", "st", "nd", "rd"][tail] ?? "th"}`;
};
/** MQ20.1, §D14: a held PR's row text, which changes only with its facts. */
export const heldText = (
  url: string,
  base: string,
  count: number,
  cap: Cap,
  place: number,
) =>
  `Waiting for room in the ${base} merge queue: ${count} of ${cap.cap} entries, ${cap.source}, ${nth(place)} in line. ${url} enters once room frees.`;
