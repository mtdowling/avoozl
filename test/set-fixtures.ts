import assert from "node:assert/strict";
import { runPass, type Context } from "../src/pass.ts";
import { policy } from "../src/policy.ts";
import type { PullFact } from "../src/github.ts";
import {
  type Forge,
  atMinute,
  branch,
  pull,
  settings,
  setup,
  slug,
} from "./epic-fixtures.ts";

// MT7, MT8, §D3, §D5: `p-read` leads a set of the four leaves of one list,
// each with one acceptance line, and its worker opens PR #21.
export const leaf = (id: string, title = `Do ${id}`) => [
  `- [ ] \`${id}\` ${title}`,
  `  - ${id} works.`,
];
export const ids = ["p-read", "p-report", "p-name", "p-out"];
export const spec = (lines: string[]) => ({
  name: "mapping",
  exists: true,
  flat: true,
  files: {
    "mapping.md": ["---", "repo: sdk", "---", "# Mapping", "## Tasks"]
      .concat(lines)
      .join("\n"),
  },
});
export const parser = ids.flatMap((id) => leaf(id));
export const rules = (sdk: Record<string, unknown> = {}) =>
  policy({
    ...settings,
    tasks: {},
    repositories: { sdk: { ...settings.repositories.sdk, ...sdk } },
  });
export const heading = (id: string) =>
  `### \`${id}\` Do ${id}\n\n- [x] ${id} works.`;
/** A body that lists `tasks` as the worker writes it. */
export const body = (tasks: string[]) =>
  ["Part of #1", ...tasks.map(heading)].join("\n\n");
export const row = (r: ReturnType<typeof runPass>, task: string) =>
  r.rows.find((x) => x.task === task)!;

/** A remote worker that records each call, and the set's PR #21. */
export function claimed(lines = parser, p = rules(), forge?: Forge) {
  const { c, hub } = setup(spec(lines), forge);
  c.policy = p;
  delete c.session;
  const calls: string[] = [],
    rounds: Parameters<NonNullable<Context["worker"]>["call"]>[3][] = [],
    sent: Parameters<NonNullable<Context["worker"]>["call"]>[1][] = [];
  c.worker = {
    call(operation, a, r, round) {
      if (operation !== "lookup") calls.push(`${operation} ${a.task}`);
      if (operation === "repair") rounds.push(round), sent.push(a);
      return {
        state: "accepted",
        id: operation === "dispatch" ? `run-${a.task}` : r!,
      };
    },
  };
  runPass(c, true);
  const pr = pull("p-read", {
    number: 21,
    url: `https://github.com/${slug}/pull/21`,
    missing: ["test"],
    body: body(ids),
  });
  hub.pulls.set(branch("p-read"), pr);
  const tasks = () => c.ledger.read().state.tasks;
  return { c, hub, pr, calls, rounds, sent, tasks };
}
/** Passes until the PR's checks pass, it merges and the pass verifies it. */
export function land(c: Context, pr: PullFact, minute: number) {
  pr.missing = [];
  runPass({ ...c, now: atMinute(minute) }, true);
  assert.ok(pr.merged, "merged");
  return runPass({ ...c, now: atMinute(minute + 1) }, true);
}
