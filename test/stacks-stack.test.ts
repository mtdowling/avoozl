import assert from "node:assert/strict";
import test from "node:test";
import { compile, revision } from "../src/plan.ts";
import { runPass, type Context } from "../src/pass.ts";
import { policy } from "../src/policy.ts";
import { GitHub, type PullFact, type PullStack } from "../src/github.ts";
import { restAnswers } from "../src/pull-batch.ts";
import { reportLens } from "../src/review.ts";
import { Ledger } from "../src/state.ts";
import { Evaluation, type Pull } from "../src/gate.ts";
import {
  branch,
  pull,
  revise,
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
  // �D3: the read-only pass picks one task for the top too.
  assert.equal(row(r, "fixtures").phase.next, "Verify design.");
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
  assert.deepEqual(sent.prerequisites, []);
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
  ["a closed prerequisite PR", { open: false }, {}],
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
  ["a stacks 404", (hub: Forge) => (hub.stacksError = 404)],
  ["a stacks 403", (hub: Forge) => (hub.stacksError = 403)],
  [
    "a base without non_fast_forward",
    (hub: Forge) => (hub.rules = [{ type: "required_status_checks" }]),
  ],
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
    // SK1.2: one read a run, whatever GitHub answers.
    assert.ok(stacksReads(hub) <= 2, String(stacksReads(hub)));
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

test("SK2.3: a stop on the prerequisite's own PR keeps its dependent from stacking", () => {
  const { c, hub } = waiting();
  hub.command(11, "/avoozl stop design", "alice");
  const r = runPass(c, true);
  assert.equal(row(r, "design").phase.kind, "paused");
  assert.equal(row(r, "generate").phase.kind, "prerequisites");
  assert.equal(c.ledger.read().state.tasks.generate?.attempt, undefined);
});

for (const [why, lines] of [
  [
    "a manual dependent",
    ["- [ ] `sign` Sign the design (**MANUAL**)", "  - Signed."],
  ],
  [
    "an authoring dependent",
    ["- [ ] `generate` Write the [runtime](runtime.md) spec", "  - Read."],
  ],
] as const)
  test(`SK2.3: ${why} doesn't stack`, () => {
    const { c, hub } = setup(
      chains(["- [ ] `design` Design", "  - Done.", ...lines]),
    );
    c.policy = squash();
    stackable(c, hub);
    runPass(c, true);
    hub.pulls.set(branch("design"), prOf("design", 11));
    const id = lines[0].split("`")[1];
    for (const write of [false, true])
      assert.equal(row(runPass(c, write), id).phase.kind, "prerequisites");
    assert.equal(c.ledger.read().state.tasks[id]?.attempt, undefined);
  });

test("SK2.3: a dependent of an authoring task doesn't stack", () => {
  const { c, hub } = setup(
    chains([
      "- [ ] `design` Write the [runtime](runtime.md) spec",
      "  - Read.",
      "- [ ] `generate` Generate",
      "  - Done.",
    ]),
  );
  c.policy = squash();
  stackable(c, hub);
  runPass(c, true);
  hub.pulls.set(branch("design"), prOf("design", 11));
  assert.equal(row(runPass(c, true), "generate").phase.kind, "prerequisites");
});

test("SK2.3, IF1: a held prerequisite keeps its dependent waiting, and a claimed task gaining a prerequisite is held", () => {
  const { c, hub, design } = waiting({ missing: [] });
  // A revision adds cache ahead of design, whose claim and PR stay.
  const next = revise(c, (text) =>
    text.replace("## Tasks\n", "## Tasks\n- [ ] `cache` Cache\n  - Done.\n"),
  );
  runPass(next, true);
  hub.pulls.set(branch("cache"), prOf("cache", 12));
  const r = runPass(next, true);
  assert.equal(row(r, "design").phase.kind, "prerequisites");
  assert.match(
    row(r, "design").phase.next,
    /^Waits for verified landings of cache. /,
  );
  assert.equal(
    next.ledger.read().state.tasks.design!.attempt!.assignment.stack,
    undefined,
  );
  assert.equal(row(r, "generate").phase.kind, "prerequisites");
  assert.equal(next.ledger.read().state.tasks.generate?.attempt, undefined);
  assert.ok(design.open);
});

test("SK2, IF1.1: a claimed task that gains a prerequisite with a ready PR is held, not stacked", () => {
  const before = chains([
      "- [ ] `prep` Prepare (**PARALLEL**)",
      "  - [ ] `cache` Cache",
      "    - Done.",
      "  - [ ] `design` Design",
      "    - Done.",
    ]),
    after = chains([
      "- [ ] `cache` Cache",
      "  - Done.",
      "- [ ] `design` Design",
      "  - Done.",
    ]);
  const { c, hub } = setup(before);
  c.policy = squash();
  stackable(c, hub);
  runPass(c, true);
  hub.pulls.set(branch("cache"), prOf("cache", 11));
  hub.pulls.set(branch("design"), prOf("design", 12));
  runPass(c, true);
  const next = {
    ...c,
    plan: compile("mapping", [after]),
    approvals: {
      mapping: {
        ...c.approvals.mapping!,
        sha: "revised",
        revision: revision(after),
      },
    },
  };
  const x = row(runPass(next, true), "design");
  assert.equal(x.phase.kind, "prerequisites");
  assert.match(x.phase.next, /^Waits for verified landings of cache\./);
  assert.equal(
    next.ledger.read().state.tasks.design!.attempt!.assignment.stack,
    undefined,
  );
});

test("SK2.1: a prerequisite PR in another repository doesn't stack", () => {
  const parent = chains([
      "- [ ] `cache` Include the [cache design](cache.md)",
      "- [ ] `generate` Generate",
      "  - Done.",
    ]),
    child = {
      name: "cache",
      exists: true,
      flat: true,
      files: {
        "cache.md": [
          "---",
          "repo: other",
          "---",
          "# Cache",
          "## Tasks",
          "- [ ] `cache-build` Build the cache",
          "  - It caches.",
        ].join("\n"),
      },
    };
  const { c, hub } = setup();
  c.plan = compile("mapping", [parent, child]);
  assert.deepEqual(c.plan.diagnostics, []);
  c.approvals = {
    mapping: { ...c.approvals.mapping!, revision: revision(parent) },
    cache: {
      ...c.approvals.mapping!,
      revision: revision(child),
      path: "specs/cache.md",
    },
  };
  c.policy = policy({
    ...settings,
    tasks: {},
    repositories: {
      sdk,
      other: { ...sdk, repository: "test/other", shareTaskText: true },
    },
  });
  stackable(c, hub);
  runPass(c, true);
  assert.ok(c.ledger.read().state.tasks["cache-build"]?.attempt);
  hub.pulls.set(
    "avoozl/cache/cache-build",
    prOf("cache-build", 11, { branch: "avoozl/cache/cache-build" }),
  );
  for (const write of [false, true])
    assert.equal(
      row(runPass(c, write), "generate").phase.kind,
      "prerequisites",
    );
  assert.equal(c.ledger.read().state.tasks.generate?.attempt, undefined);
});

test("SK2.1: a top published from a fork doesn't stack", () => {
  const { c } = waiting();
  const snap = c.ledger.read(),
    state = structuredClone(snap.state);
  state.tasks.design!.attempt!.published = {
    number: 11,
    repo: "fork/sdk",
    branch: branch("design"),
    head: "head-design",
  };
  c.ledger.save(snap, state, c.tip, { design: "mapping" });
  for (const write of [false, true])
    assert.equal(
      row(runPass(c, write), "generate").phase.kind,
      "prerequisites",
    );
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
  // SK3.5: both isn't held for design, whose PR is below its own.
  hub.pulls.set(
    branch("both"),
    prOf("both", 13, { base: branch("cache"), missing: [] }),
  );
  assert.equal(row(runPass(c, true), "both").phase.kind, "stacked");
  assert.equal(c.ledger.read().state.tasks.both?.held, undefined);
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

test("SK3.3, SK3.5: a remote worker's report of its stacked PR binds the PR into the top's branch", () => {
  const { c } = setup(),
    hub = new StackForge();
  Object.assign(c, { hub, ledger: new Ledger(hub, slug, c.plan.name) });
  c.policy = squash();
  stackable(c, hub);
  delete c.session;
  // Each run names its PR on lookup once it opened one.
  const reported: Record<string, string> = {};
  c.worker = {
    call: (operation, a) => ({
      state: "accepted",
      id: `run-${a.task}`,
      ...(operation === "lookup" && reported[a.task]
        ? { pullUrl: reported[a.task] }
        : {}),
    }),
  };
  hub.boundOnly = true;
  runPass(c, true);
  hub.pulls.set(branch("design"), prOf("design", 11));
  hub.branches.set(branch("design"), "head-design");
  reported.design = url(11);
  runPass(c, true);
  assert.ok(c.ledger.read().state.tasks.generate?.attempt);
  const pr = prOf("generate", 12, { base: branch("design"), missing: [] });
  hub.pulls.set(branch("generate"), pr);
  hub.branches.set(branch("generate"), pr.head);
  reported.generate = pr.url;
  const x = row(runPass(c, true), "generate");
  assert.deepEqual(c.ledger.read().state.tasks.generate!.attempt!.published, {
    number: 12,
    repo: slug,
    branch: branch("generate"),
    head: pr.head,
  });
  assert.equal(x.phase.kind, "stacked");
  assert.equal(x.pullUrl, pr.url);
});

test("SK3.5, DR1.3: a resumed stacked task waiting for its restart reads its PR into the top's branch", () => {
  const { c, hub } = linked();
  runPass(c, true);
  hub.command(1, "/avoozl stop generate", "alice");
  runPass(c, true);
  hub.command(1, "/avoozl resume generate", "alice");
  c.only = ["fixtures"];
  runPass(c, true);
  assert.ok(c.ledger.read().state.tasks.generate!.attempt!.restart);
  hub.reads.length = 0;
  runPass(c, true);
  assert.deepEqual(
    hub.reads.filter((r) => r.startsWith(branch("generate"))),
    [`${branch("generate")} into ${branch("design")}`],
  );
});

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
    // SK3.4: only a writing pass links it.
    if (!write) assert.deepEqual(hub.stackCalls, []);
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

test("SK4.5: the branch updater gets no stacked PR", () => {
  const { c } = linked({
    missing: [],
    behind: true,
    incorporated: false,
    baseHead: "design-next",
  });
  c.policy = policy({ ...squash(), workflowBranchUpdates: ["sdk"] });
  const updates: unknown[] = [];
  c.onUpdateCandidate = (u) => void updates.push(u);
  runPass(c, true);
  assert.deepEqual(updates, []);
});

test("SK3.5: a lens verdict finds the stacked PR at its head", () => {
  const hub = new GitHub(),
    head = "a".repeat(40),
    p = policy({
      ...settings,
      lenses: { correctness: "review/correctness.md" },
      repositories: {
        sdk: { ...settings.repositories.sdk, lenses: ["correctness"] },
      },
    }),
    pr = {
      number: 12,
      draft: false,
      html_url: url(12),
      head: { ref: branch("generate"), sha: head, repo: { full_name: slug } },
      base: { ref: branch("design"), repo: { full_name: slug } },
    },
    reads: string[] = [];
  hub.list = <T>(endpoint: string) => {
    reads.push(endpoint);
    return (endpoint === `repos/${slug}/pulls?state=open` ? [pr] : []) as T[];
  };
  hub.api = <T>(endpoint: string, method = "GET") => {
    if (method === "GET")
      return {
        ...pr,
        stack: { number: 7, position: 2, size: 2, base: { ref: "main" } },
      } as T;
    return {} as T;
  };
  const result = reportLens(hub, p, "generate", "correctness", head, {
    start: true,
  });
  assert.equal(result.pullUrl, pr.html_url);
  assert.equal(result.state, "pending");
  // A PR in no stack on the base isn't the task's.
  hub.api = <T>(endpoint: string, method = "GET") =>
    (method === "GET" ? { ...pr, stack: null } : {}) as T;
  assert.throws(
    () => reportLens(hub, p, "generate", "correctness", head, { start: true }),
    /No open PR for task generate/,
  );
});

test("SK3.4: the open PR query carries each PR's stack in REST's shape", () => {
  const base = {
      id: "PR_1",
      title: "Generate",
      url: url(12),
      body: null,
      isDraft: false,
      createdAt: "2026-01-01T00:00:00Z",
      mergeable: "MERGEABLE" as const,
      autoMergeRequest: null,
      mergeQueueEntry: null,
      headRefName: branch("generate"),
      headRefOid: "h",
      headRepository: { nameWithOwner: slug },
      baseRefName: branch("design"),
      baseRepository: { nameWithOwner: slug },
      author: { __typename: "User", login: "driver" },
      reviewRequests: { pageInfo: { hasNextPage: false }, nodes: [] },
      reviews: { pageInfo: { hasNextPage: false }, nodes: [] },
      commits: { nodes: [] },
    },
    answers = new Map(
      restAnswers(
        slug,
        [
          {
            ...base,
            number: 12,
            stack: { number: 7, size: 2, baseRefName: "main" },
            stackEntry: { position: 2 },
          },
          { ...base, number: 13, stack: null, stackEntry: null },
        ],
        [],
      ),
    ),
    read = (n: number) =>
      (answers.get(`repos/${slug}/pulls/${n}`) as { stack: unknown }).stack;
  assert.deepEqual(read(12), {
    number: 7,
    position: 2,
    size: 2,
    base: { ref: "main" },
  });
  assert.equal(read(13), null);
});

test("SK3.4: a PR read gives the PR's base and stack", () => {
  const hub = new GitHub(),
    rest = {
      number: 12,
      title: "Generate",
      state: "open",
      draft: false,
      merged: false,
      merged_at: null,
      merge_commit_sha: null,
      head: { ref: branch("generate"), sha: "h", repo: { full_name: slug } },
      base: { ref: branch("design"), repo: { full_name: slug } },
      created_at: "2026-01-01T00:00:00Z",
      user: { login: "driver" },
      html_url: url(12),
      requested_reviewers: [],
      stack: {
        number: 7,
        position: 2,
        size: 2,
        base: { ref: "main", sha: "m" },
      },
    };
  hub.api = <T>(endpoint: string) =>
    (endpoint.endsWith("/pulls/12")
      ? rest
      : endpoint.endsWith("/git/ref/heads/" + branch("design"))
        ? { object: { sha: "d" } }
        : { parents: [], tree: { sha: "t" } }) as T;
  hub.list = <T>() => [] as T[];
  hub.compare = () => true;
  const d = { ...settings.repositories.sdk, base: branch("design") };
  const p = hub.observe(d, branch("generate"), "s", {
    number: 12,
    repo: slug,
    branch: branch("generate"),
    head: "h",
  })!;
  assert.equal(p.base, branch("design"));
  assert.deepEqual(p.stack, { number: 7, position: 2, size: 2, base: "main" });
  rest.stack = null as unknown as typeof rest.stack;
  assert.equal(
    hub.observe(d, branch("generate"), "s", {
      number: 12,
      repo: slug,
      branch: branch("generate"),
      head: "h",
    })!.stack,
    null,
  );
});

test("SK3.3: the stacked task's row says to open its PR into the top PR's branch", () => {
  const { c } = waiting();
  runPass(c, true);
  const x = row(runPass(c, true), "generate");
  assert.ok(
    x.phase.next.includes(`open its PR into ${branch("design")}.`),
    x.phase.next,
  );
});

test("SK2.1: a task with a branch already, or one a PR from its branch could adopt, doesn't stack", () => {
  for (const adopt of [false, true]) {
    const { c, hub } = waiting();
    hub.branches.set(branch("generate"), "old-work");
    if (adopt)
      hub.open = [
        {
          number: 20,
          url: url(20),
          repo: slug,
          branch: branch("generate"),
          head: "old-work",
          author: "bob",
        },
      ];
    for (const write of [false, true])
      assert.equal(
        row(runPass(c, write), "generate").phase.kind,
        "prerequisites",
      );
    assert.equal(c.ledger.read().state.tasks.generate?.attempt, undefined);
  }
});

test("SK3.5: a stacked task isn't held while its prerequisites' PRs are below it, and is held once the top closes unmerged", () => {
  const { c, design } = linked();
  assert.equal(row(runPass(c, true), "generate").phase.kind, "stacked");
  design.open = false;
  const x = row(runPass(c, true), "generate");
  assert.equal(x.phase.kind, "prerequisites");
  assert.match(x.phase.next, /^Waits for verified landings of design./);
});

test("SK3.4: a pass links no PR for an unselected task or with no read of the top", () => {
  const unselected = linked();
  unselected.c.only = ["fixtures"];
  runPass(unselected.c, true);
  assert.deepEqual(unselected.hub.stackCalls, []);
  // A stop on design leaves its row with no PR read.
  const unread = linked();
  unread.hub.command(1, "/avoozl stop design", "alice");
  const r = runPass(unread.c, true);
  assert.equal(row(r, "design").phase.kind, "paused");
  assert.equal(row(r, "generate").phase.kind, "stacked");
  assert.deepEqual(unread.hub.stackCalls, []);
});

test("SK5.6: a stacked PR waiting on checks gets no auto-merge where the gate covers the base", () => {
  const { c, hub, pr } = linked({ missing: ["test"] });
  pr.stack = stackOf(2, 2);
  hub.gate = true;
  const x = row(runPass(c, true), "generate");
  assert.equal(x.phase.kind, "checks");
  assert.equal(x.phase.next, `Waiting for test on ${pr.url}.`);
  assert.ok(!hub.autoMerges.some((m) => m.includes("PR_generate")));
});

test("SK3.5: once the top lands, the task's PR is read into the destination base", () => {
  const { c, hub } = linked();
  hub.pulls.set(
    branch("design"),
    prOf("design", 11, {
      merged: "2026-01-01T12:00:00.000Z",
      contained: true,
      commit: "merged-design",
      open: false,
      missing: [],
    }),
  );
  hub.reads.length = 0;
  const r = runPass(c, true);
  assert.equal(row(r, "design").phase.kind, "done");
  const reads = hub.reads.filter((x) => x.startsWith(branch("generate")));
  assert.ok(reads.length);
  assert.ok(
    reads.every((x) => x.endsWith(" into main")),
    reads.join(),
  );
});
