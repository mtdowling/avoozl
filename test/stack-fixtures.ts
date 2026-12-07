import assert from "node:assert/strict";
import { runPass, type Context } from "../src/pass.ts";
import { policy } from "../src/policy.ts";
import type { PullFact, PullStack } from "../src/github.ts";
import { Ledger } from "../src/state.ts";
import type { Pull } from "../src/gate.ts";
import {
  branch,
  pull,
  settings,
  setup,
  slug,
  type Forge,
} from "./epic-fixtures.ts";
import { GateForge } from "./gate-fixtures.ts";

// SK1-SK3, §D8: the squash destination blocks force pushes, GitHub answers
// the stacks list, and gh stack is installed.
export const sdk = {
    ...settings.repositories.sdk,
    method: "squash",
    // MT2.2: each task stacks as its own PR.
    tasksPerPull: 1,
  },
  squash = (repo = {}) =>
    policy({
      ...settings,
      tasks: {},
      repositories: { sdk: { ...sdk, ...repo } },
    });
export const url = (n: number) => `https://github.com/${slug}/pull/${n}`;
export const prOf = (
  id: string,
  number: number,
  over: Partial<PullFact> = {},
) =>
  pull(id, {
    number,
    url: url(number),
    base: "main",
    stack: null,
    missing: ["test"],
    ...over,
  });
export const row = (r: ReturnType<typeof runPass>, task: string) =>
  r.rows.find((x) => x.task === task)!;
export const stackOf = (position: number, size: number): PullStack => ({
  number: 7,
  position,
  size,
  base: "main",
});

/**
 * SK3: claims the ready tasks, opens design's PR #11, still waiting on
 * `test`, and checks that generate's claim stacks on it.
 */
export function designBelow(c: Context, hub: Forge) {
  runPass(c, true);
  const design = prOf("design", 11);
  hub.pulls.set(branch("design"), design);
  runPass(c, true);
  assert.equal(
    c.ledger.read().state.tasks.generate!.attempt!.assignment.stack?.task,
    "design",
  );
  return design;
}
/** Turns stacking on for `hub`, and counts each gh stack check. */
export function stackable(c: Context, hub: Forge) {
  hub.rules = [{ type: "non_fast_forward" }];
  const tool = { installed: true, asked: 0 };
  c.stackTool = () => (tool.asked++, tool.installed);
  return tool;
}

/** A spec in the sdk repository with task lines `lines`. */
export const chains = (lines: string[]) => ({
  name: "mapping",
  exists: true,
  flat: true,
  files: {
    "mapping.md": ["---", "repo: sdk", "---", "# Mapping", "## Tasks"]
      .concat(lines)
      .join("\n"),
  },
});

/**
 * SK3: generate is claimed on design's PR #11, and its PR #12 targets
 * design's branch. Every PR read records the base it reads into.
 */
export function linked(
  fact: Partial<PullFact> = {},
  top: Partial<PullFact> = {},
) {
  const { c } = setup(),
    hub = new StackForge();
  Object.assign(c, { hub, ledger: new Ledger(hub, slug, c.plan.name) });
  c.policy = squash();
  stackable(c, hub);
  runPass(c, true);
  const design = prOf("design", 11);
  hub.pulls.set(branch("design"), design);
  runPass(c, true);
  // The top PR as GitHub shows it once the stacked PR opens.
  Object.assign(design, top);
  const pr = prOf("generate", 12, {
    base: branch("design"),
    missing: [],
    ...fact,
  });
  hub.pulls.set(branch("generate"), pr);
  hub.stackCalls.length = 0;
  return { c, hub, design, pr };
}

/** A gate forge whose PRs carry their base and stack. */
export class StackForge extends GateForge {
  reads: string[] = [];
  /** A remote host's PR counts only once the host names it. */
  boundOnly = false;
  override observe(...args: Parameters<GateForge["observe"]>) {
    this.reads.push(`${args[1]} into ${args[0].base}`);
    return this.boundOnly && !args[3] ? null : super.observe(...args);
  }
  private shape(p: Pull) {
    const fact = [...this.pulls.values()].find((x) => x.number === p.number);
    return fact
      ? {
          ...p,
          head: { ...p.head, repo: { full_name: slug } },
          base: { ref: fact.base ?? "main", repo: { full_name: slug } },
          stack: fact.stack && { base: { ref: fact.stack.base } },
        }
      : p;
  }
  override api<T>(endpoint: string, method = "GET", input?: unknown): T {
    const got = super.api<T>(endpoint, method, input);
    return /\/pulls\/\d+$/.test(endpoint) && method === "GET" && got
      ? (this.shape(got as unknown as Pull) as T)
      : got;
  }
  override list<T>(endpoint: string): T[] {
    const got = super.list<T>(endpoint);
    return endpoint.endsWith("/pulls?state=open")
      ? (got as unknown as Pull[]).map((p) => this.shape(p) as T)
      : got;
  }
}
