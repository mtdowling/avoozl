import assert from "node:assert/strict";
import test from "node:test";
import { compile } from "../src/plan.ts";
import { runPass, type Context } from "../src/pass.ts";
import { policy } from "../src/policy.ts";
import type { PullFact, PullStack } from "../src/github.ts";
import { Ledger } from "../src/state.ts";
import { Evaluation, type Pull } from "../src/gate.ts";
import {
  branch,
  pull,
  settings,
  setup,
  slug,
  type Forge,
} from "./epic-fixtures.ts";
import { GateForge, gate } from "./gate-fixtures.ts";

// SK1-SK3, §D8: `design` has PR #11 open, and `generate` and `fixtures`
// wait on it alone. The squash destination blocks force pushes, GitHub
// answers the stacks list, and gh stack is installed.
const sdk = { ...settings.repositories.sdk, method: "squash" },
  squash = (repo = {}) =>
    policy({
      ...settings,
      tasks: {},
      repositories: { sdk: { ...sdk, ...repo } },
    });
const url = (n: number) => `https://github.com/${slug}/pull/${n}`;
const prOf = (id: string, number: number, over: Partial<PullFact> = {}) =>
  pull(id, {
    number,
    url: url(number),
    base: "main",
    stack: null,
    missing: ["test"],
    ...over,
  });
const row = (r: ReturnType<typeof runPass>, task: string) =>
  r.rows.find((x) => x.task === task)!;
const stackOf = (position: number, size: number): PullStack => ({
  number: 7,
  position,
  size,
  base: "main",
});

/** Turns stacking on for `hub`, and counts each gh stack check. */
function stackable(c: Context, hub: Forge) {
  hub.rules = [{ type: "non_fast_forward" }];
  const tool = { installed: true, asked: 0 };
  c.stackTool = () => (tool.asked++, tool.installed);
  return tool;
}

/** design's PR #11 is open with `fact`, after a pass claimed design. */
function waiting(fact: Partial<PullFact> = {}, repo = {}) {
  const { c, hub } = setup();
  c.policy = squash(repo);
  const tool = stackable(c, hub);
  runPass(c, true);
  const design = prOf("design", 11, fact);
  hub.pulls.set(branch("design"), design);
  return { c, hub, design, tool };
}

const stacksReads = (hub: Forge) =>
  hub.stackCalls.filter((s) => s.startsWith("GET ")).length;

test("SK2.1, SK2.2, SK2.7, SK3.1, SK3.2: a ready prerequisite PR with CI pending gets a stacked claim at its head, and a read-only pass shows the stack", () => {
  const { c, hub, design } = waiting();
  const r = runPass(c, false),
    x = row(r, "generate");
  assert.equal(row(r, "design").phase.kind, "checks");
  assert.equal(x.phase.kind, "ready");
  assert.equal(
    x.phase.next,
    `Stack on ${design.url} at ${design.head}, ahead of design's landing.`,
  );
  assert.equal(c.ledger.read().state.tasks.generate?.attempt, undefined);
  assert.ok(!hub.liveClaims.some((n) => n.startsWith("generate/")));
  const w = runPass(c, true),
    a = c.ledger.read().state.tasks.generate!.attempt!.assignment;
  assert.equal(row(w, "generate").phase.kind, "running");
  assert.equal(a.start, design.head);
  assert.equal(hub.branches.get(branch("generate")), design.head);
  assert.deepEqual(a.stack, {
    task: "design",
    branch: branch("design"),
    head: design.head,
    url: design.url,
  });
  // SK3.2: design has no landing to list.
  assert.deepEqual(a.prerequisites, []);
  const sent = w.assignments.find((x) => x.task === "generate")!;
  assert.deepEqual(sent.stack, a.stack);
  // D3: fixtures could stack on the same top, so it waits.
  assert.equal(row(w, "fixtures").phase.kind, "prerequisites");
  assert.equal(row(w, "fixtures").phase.next, "Verify design.");
  assert.equal(row(runPass(c, false), "fixtures").phase.next, "Verify design.");
});

for (const [why, fact, repo] of [
  ["a draft", { draft: true }, {}],
  ["a review requesting changes", { changes: true }, {}],
  ["a merge method", {}, { method: "merge" }],
  ["landing: human", {}, { landing: "human" }],
  ["a top whose stack shows a PR above", { stack: stackOf(1, 2) }, {}],
  ["a chain of three", { stack: stackOf(3, 3) }, {}],
  ["a bottom that targets another base", { base: "next" }, {}],
] as const)
  test(`SK1.1, SK2: ${why} leaves the dependent waiting`, () => {
    const { c, hub } = waiting(fact, repo);
    for (const write of [false, true]) {
      const x = row(runPass(c, write), "generate");
      assert.equal(x.phase.kind, "prerequisites", why);
      assert.equal(x.phase.next, "Verify design.");
    }
    assert.equal(c.ledger.read().state.tasks.generate?.attempt, undefined);
    // SK1.2: a task that can't stack reads no stacks list.
    assert.equal(stacksReads(hub), 0);
  });

test("SK2.1: a top in a stack of two on the base stacks a third", () => {
  const { c, design } = waiting({ stack: stackOf(2, 2) });
  runPass(c, true);
  const a = c.ledger.read().state.tasks.generate!.attempt!.assignment;
  assert.equal(a.stack?.url, design.url);
});

for (const [why, off] of [
  ["a stacks 404", (hub: Forge) => (hub.stacksMissing = true)],
  ["a base without non_fast_forward", (hub: Forge) => (hub.rules = [])],
  [
    "a machine without gh stack",
    (_hub: Forge, tool: { installed: boolean }) => (tool.installed = false),
  ],
] as const)
  test(`SK1.1, SK1.3: ${why} leaves the dependent waiting`, () => {
    const { c, hub, tool } = waiting();
    off(hub, tool);
    for (const write of [false, true]) {
      const r = runPass(c, write);
      for (const id of ["generate", "fixtures"]) {
        assert.equal(row(r, id).phase.kind, "prerequisites", why);
        assert.equal(row(r, id).phase.next, "Verify design.");
      }
    }
    assert.equal(c.ledger.read().state.tasks.generate?.attempt, undefined);
  });

test("SK2.3: a stopped prerequisite or a stopped dependent doesn't stack", () => {
  for (const task of ["design", "generate"]) {
    const { c, hub } = waiting();
    hub.command(1, `/avoozl stop ${task}`, "alice");
    for (const write of [true, false])
      assert.equal(
        row(runPass(c, write), "generate").phase.kind,
        "prerequisites",
        task,
      );
    assert.equal(c.ledger.read().state.tasks.generate?.attempt, undefined);
  }
});

test("SK2.3: a manual task doesn't stack", () => {
  const { c, hub } = waiting();
  runPass(c, true);
  hub.pulls.set(branch("generate"), prOf("generate", 12, { base: "main" }));
  hub.pulls.set(branch("fixtures"), prOf("fixtures", 13, { base: "main" }));
  // release is manual and waits on generate and fixtures.
  assert.equal(row(runPass(c, true), "release").phase.kind, "prerequisites");
});

// SK2.1, D3: two chains, and one stacks list read for two destinations'
// tasks in one repository.
const chains = (lines: string[]) => ({
  name: "mapping",
  exists: true,
  flat: true,
  files: {
    "mapping.md": ["---", "repo: sdk", "---", "# Mapping", "## Tasks"]
      .concat(lines)
      .join("\n"),
  },
});

test("SK2.1: two unlanded prerequisites in two chains leave the task waiting", () => {
  const spec = chains([
    "- [ ] `prep` Prepare (**PARALLEL**)",
    "  - [ ] `design` Design",
    "    - Done.",
    "  - [ ] `cache` Cache",
    "    - Done.",
    "- [ ] `both` Both",
    "  - Done.",
  ]);
  const { c, hub } = setup(spec);
  c.policy = squash();
  stackable(c, hub);
  assert.deepEqual(
    compile("mapping", [spec]).tasks.find((t) => t.id === "both")!.requires,
    ["design", "cache"],
  );
  runPass(c, true);
  hub.pulls.set(branch("design"), prOf("design", 11));
  hub.pulls.set(branch("cache"), prOf("cache", 12));
  for (const write of [false, true])
    assert.equal(row(runPass(c, write), "both").phase.kind, "prerequisites");
  // One chain of both: cache stacked on design.
  hub.pulls.set(branch("design"), prOf("design", 11, { stack: stackOf(1, 2) }));
  hub.pulls.set(
    branch("cache"),
    prOf("cache", 12, { base: branch("design"), stack: stackOf(2, 2) }),
  );
  runPass(c, true);
  const a = c.ledger.read().state.tasks.both!.attempt!.assignment;
  assert.equal(a.stack?.task, "cache");
});

// generate stacks on design, and fixtures on cache.
const twoChains = chains([
  "- [ ] `prep` Prepare (**PARALLEL**)",
  "  - [ ] `one` One",
  "    - [ ] `design` Design",
  "      - Done.",
  "    - [ ] `generate` Generate",
  "      - Done.",
  "  - [ ] `two` Two",
  "    - [ ] `cache` Cache",
  "      - Done.",
  "    - [ ] `fixtures` Fixtures",
  "      - Done.",
]);

test("SK1.2: a run reads the stacks list once", () => {
  const { c, hub } = setup(twoChains);
  c.policy = squash();
  stackable(c, hub);
  runPass(c, true);
  hub.pulls.set(branch("design"), prOf("design", 11));
  hub.pulls.set(branch("cache"), prOf("cache", 12));
  hub.stackCalls.length = 0;
  runPass(c, true);
  const tasks = c.ledger.read().state.tasks;
  assert.equal(tasks.generate!.attempt!.assignment.stack?.task, "design");
  assert.equal(tasks.fixtures!.attempt!.assignment.stack?.task, "cache");
  assert.deepEqual(hub.stackCalls, [`GET repos/${slug}/stacks`]);
});

test("SK2.6: a stacked claim counts toward maxClaims", () => {
  const { c, hub } = setup(twoChains);
  c.policy = { ...squash(), maxClaims: 1 };
  stackable(c, hub);
  runPass(c, true);
  runPass(c, true);
  hub.pulls.set(branch("design"), prOf("design", 11));
  hub.pulls.set(branch("cache"), prOf("cache", 12));
  const r = runPass(c, true);
  assert.equal(row(r, "generate").phase.kind, "running");
  assert.equal(row(r, "fixtures").phase.kind, "ready");
  assert.equal(
    row(r, "fixtures").phase.next,
    "Claim on the next bounded pass.",
  );
});

/**
 * SK3: generate is claimed on design's PR #11, and its PR #12 targets
 * design's branch. Every PR read records the base it reads into.
 */
function linked(fact: Partial<PullFact> = {}, top: Partial<PullFact> = {}) {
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
class StackForge extends GateForge {
  reads: string[] = [];
  override observe(...args: Parameters<GateForge["observe"]>) {
    this.reads.push(`${args[1]} into ${args[0].base}`);
    return super.observe(...args);
  }
  private shape(p: Pull) {
    const fact = [...this.pulls.values()].find((x) => x.number === p.number);
    return fact
      ? {
          ...p,
          base: { ref: fact.base ?? "main" },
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

test("SK3.3-SK3.6: a new stacked PR gets one stacks call and row stacked, and the gate passes it", () => {
  const { c, hub, design, pr } = linked();
  for (const write of [false, true]) {
    hub.reads.length = 0;
    const x = row(runPass(c, write), "generate");
    assert.equal(x.phase.kind, "stacked");
    assert.equal(
      x.phase.next,
      `${pr.url} at ${pr.head} stacks on design's ${design.url}, which lacks a landing.`,
    );
    assert.equal(x.pullUrl, pr.url);
    // SK3.5, SK8.2: one read of the stacked PR, into design's branch.
    assert.deepEqual(
      hub.reads.filter((r) => r.startsWith(branch("generate"))),
      [`${branch("generate")} into ${branch("design")}`],
    );
  }
  assert.deepEqual(hub.stackCalls, [
    `POST repos/${slug}/stacks {"pull_requests":[11,12]}`,
  ]);
  // SK3.4: once per PR, even before the PR read shows its stack.
  runPass(c, true);
  assert.equal(hub.stackCalls.length, 1);
  // No auto-merge and no merge on a stacked PR.
  assert.deepEqual(hub.autoMerges, []);
  assert.ok(pr.open);
  // GitHub shows the link on both PRs.
  pr.stack = stackOf(2, 2);
  design.stack = stackOf(1, 2);
  const v = new Evaluation(gate(c)).verdict(12)!;
  assert.equal(v.state, "success");
  assert.equal(v.task, "generate");
  assert.equal(v.pass, "stacked");
});

test("SK3.4: a PR above a top already in a stack is added to that stack", () => {
  const { c, hub } = linked({}, { stack: stackOf(1, 1) });
  runPass(c, true);
  assert.deepEqual(hub.stackCalls, [
    `POST repos/${slug}/stacks/7/add {"pull_requests":[12]}`,
  ]);
});

test("SK3.4: a PR the stack already holds gets no stacks call", () => {
  const { c, hub } = linked({ stack: stackOf(2, 2) }, { stack: stackOf(1, 2) });
  assert.equal(row(runPass(c, true), "generate").phase.kind, "stacked");
  assert.deepEqual(hub.stackCalls, []);
});

test("SK3.6, SK5.5: a stacked head that doesn't hold the head below gets no success, even where the base requires up-to-date branches", () => {
  const { c, hub, pr } = linked({
    incorporated: false,
    behind: true,
    baseHead: "design-next",
  });
  hub.strict = true;
  const updates: number[] = [];
  hub.updateBranch = (_repo, number) => void updates.push(number);
  const x = row(runPass(c, true), "generate");
  assert.equal(x.phase.kind, "base-update");
  assert.equal(
    x.phase.next,
    `${pr.url} at ${pr.head} doesn't contain ${branch("design")} at design-next, the head of design's PR below it. It waits for a stack rebase.`,
  );
  // SK4.5: no update-branch on a stacked PR.
  assert.deepEqual(updates, []);
  pr.stack = stackOf(2, 2);
  const v = new Evaluation(gate(c)).verdict(12)!;
  assert.equal(v.state, "pending");
  assert.equal(v.pass, "base-update");
});

test("SK3.6: a stacked PR waiting on its own checks stays pending at the gate", () => {
  const { c, pr } = linked({ missing: ["test"] });
  pr.stack = stackOf(2, 2);
  assert.equal(row(runPass(c, true), "generate").phase.kind, "checks");
  assert.equal(new Evaluation(gate(c)).verdict(12)!.state, "pending");
});
