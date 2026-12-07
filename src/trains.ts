// MQ24, MQ25: trains fold sibling lane PRs into one merge queue entry.
import { hash } from "./plan.ts";
import type { TrainRecord } from "./state.ts";

/** MQ24.3: a PR whose row would land, with its lead's lane (MQ24.2). */
export interface LaneCandidate {
  number: number;
  /** The queue base, as `<repository>:<base>` in lower case. */
  line: string;
  spec: string;
  /** The nearest `(**PARALLEL**)` group of the PR's lead. */
  group: string;
  /** The child of that group the lead sits under. */
  child: string;
  /** The destination's `queueTrain`. */
  min: number;
}

/**
 * MQ24.2, MQ24.3: the trains in `list`. PRs of one queue base under one
 * parallel group are pairwise sibling lanes when each sits under its own
 * child, so a train takes the first PR of each child in PR number order,
 * and a group with fewer than `min` such PRs makes none.
 */
export function pickTrains<T extends LaneCandidate>(list: T[]): T[][] {
  const groups = new Map<string, T[]>();
  for (const c of [...list].sort((a, b) => a.number - b.number)) {
    const key = `${c.line}\n${c.spec}\n${c.group}`,
      g = groups.get(key) ?? [];
    if (!g.some((x) => x.child === c.child)) g.push(c);
    groups.set(key, g);
  }
  return [...groups.values()].filter((g) => g.length >= g[0].min);
}

/** MQ25.2: one digest per set of member heads, whatever their order. */
export const headsKey = (heads: string[]) => hash([...heads].sort().join(","));

/** MQ24.5: the train branch, counting the group's trains from 1. */
export const trainBranch = (spec: string, group: string, n: number) =>
  `avoozl-train/${spec}/${group}/${n}`;

/**
 * MQ24.5: the next train number for `spec`'s `group`.
 * shortcut: counts the trains on this epic's state only; read the
 * `avoozl-train/` refs if two epics ever train the same spec group.
 */
export function nextTrain(
  trains: Record<string, TrainRecord> | undefined,
  spec: string,
  group: string,
) {
  return (
    1 +
    Math.max(
      0,
      ...Object.values(trains ?? {})
        .filter((t) => t.spec === spec && t.group === group)
        .map((t) => t.n),
    )
  );
}

/**
 * MQ24.5: the train PR's title and body, which list each member PR and its
 * tasks.
 * shortcut: the plan holds no spec titles, so the title names the spec.
 */
export function trainText(
  spec: string,
  group: string,
  members: { url: string; tasks: string[] }[],
) {
  return {
    title: `Land ${group} lanes: ${spec}`,
    body: [
      `Lands the \`${group}\` lanes of spec \`${spec}\` as one merge queue entry. Each member passed its checks, lenses and reviews on its own head, and this head only merges those heads.`,
      "",
      ...members.map(
        (m) => `- ${m.url}: ${m.tasks.map((t) => `\`${t}\``).join(", ")}`,
      ),
    ].join("\n"),
  };
}

/** MQ25.2: the comment that closes a broken train PR. */
export const brokenText = (why: string) =>
  `Avoozl closed this train: ${why}. Each member lands on its own.`;

/** MQ25.4: the comment that closes a member PR the train landed. */
export const landedText = (url: string, commit: string) =>
  `Landed through the train ${url} as ${commit}.`;

/** MQ24.6: the train's key in the final PRs' queue requests and line places. */
export const trainAlias = (key: string) => `train:${key}`;

/** The open trains in `trains`: built, not broken and not landed. */
export const openTrains = (trains: Record<string, TrainRecord> | undefined) =>
  Object.entries(trains ?? {}).filter(([, t]) => !t.broken && !t.landed);
