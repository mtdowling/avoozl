/** GP1.1: the one commit status context the gate posts. */
export const GATE = "avoozl/gate";

export type GateState = "pending" | "failure" | "success";
export interface Verdict {
  repo: string;
  pr: number;
  url: string;
  head: string;
  kind: "task" | "ambiguous" | "other";
  task?: string;
  state: GateState;
  reason: string;
  /**
   * GP5.1: the landing decision the pass last recorded for this head: a
   * phase kind, `done`, `unseen` when it hasn't recorded this head, or
   * `none` for a PR no task holds.
   */
  pass: string;
  /** MQ4.2: the queued commit the status goes on, for a queue entry. */
  commit?: string;
  /** MQ20.4: only the queue's cap holds the head. */
  held?: boolean;
}

/** GP1.3: the status description, at most 140 characters, ending in the pass tag. */
export function description(v: Pick<Verdict, "reason" | "pass">) {
  const tag = ` [pass: ${v.pass}]`,
    room = 140 - tag.length;
  const reason =
    v.reason.length > room ? v.reason.slice(0, room - 1) + "…" : v.reason;
  return reason + tag;
}
/**
 * GP8.5: only what the posted status shows, for a public log of a run
 * whose tracker is private.
 */
export const statusFields = (v: Verdict) => ({
  repository: v.repo,
  pr: v.pr,
  head: v.head,
  ...(v.commit ? { commit: v.commit } : {}),
  state: v.state,
  description: description(v),
});
