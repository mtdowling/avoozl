import assert from "node:assert/strict";
import test from "node:test";
import { runPass, type Context } from "../src/pass.ts";
import { compile, revision } from "../src/plan.ts";
import { policy } from "../src/policy.ts";
import { Evaluation } from "../src/gate.ts";
import { GitHub, type PullFact } from "../src/github.ts";
import type { StopReason } from "../src/host.ts";
import { run, type StackPlan } from "../src/stack-rebase.ts";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Ledger } from "../src/state.ts";
import { landedShape, storable, taskShape } from "../src/stored.ts";
import { branch, setup, slug } from "./epic-fixtures.ts";
import { gate } from "./gate-fixtures.ts";
import {
  StackForge,
  chains,
  linked,
  prOf,
  row,
  sdk,
  squash,
  stackOf,
  stackable,
} from "./stack-fixtures.ts";

// SK6, SK7, §D8: cache, design and generate are one chain, each built by
// a remote run. cache's PR #11 targets main, design's #12 stacks on it and
// generate's #13 on design's.
const lines = [
    "- [ ] `cache` Cache",
    "  - Done.",
    "- [ ] `design` Design",
    "  - Done.",
    "- [ ] `generate` Generate",
    "  - Done.",
  ],
  serial = chains(lines);

/** A remote worker that records each call, and whose lookup says `ended`. */
function runs(c: Context) {
  const calls: string[] = [],
    stops: Record<string, StopReason | undefined> = {},
    ended = new Set<string>();
  delete c.session;
  c.worker = {
    call: (operation, a, _run, _round, _review, stop) => {
      if (operation !== "lookup") calls.push(`${operation} ${a.task}`);
      if (operation === "stop") stops[a.task] = stop;
      return operation === "lookup" && ended.has(a.task)
        ? { state: "not-started" }
        : { state: "accepted", id: `run-${a.task}` };
    },
  };
  return { calls, stops, ended };
}

/** The three-PR stack. cache's PR waits on `test`, the others pass. */
function stack(repo = {}, lensed = false) {
  const { c } = setup(serial),
    hub = new StackForge();
  Object.assign(c, { hub, ledger: new Ledger(hub, slug, c.plan.name) });
  c.policy = lensed
    ? policy({
        ...squash(),
        lenses: { adversarial: "review/adversarial.md" },
        repositories: { sdk: { ...sdk, lenses: ["adversarial"], ...repo } },
      })
    : squash(repo);
  hub.files.set("review/adversarial.md", "Break it.\n");
  stackable(c, hub);
  const worker = runs(c);
  runPass(c, true);
  const cache = prOf("cache", 11);
  hub.pulls.set(branch("cache"), cache);
  runPass(c, true);
  const design = prOf("design", 12, { base: branch("cache"), missing: [] });
  hub.pulls.set(branch("design"), design);
  cache.stack = stackOf(1, 2);
  design.stack = stackOf(2, 2);
  runPass(c, true);
  const generate = prOf("generate", 13, {
    base: branch("design"),
    missing: [],
  });
  hub.pulls.set(branch("generate"), generate);
  for (const [p, n] of [
    [cache, 1],
    [design, 2],
    [generate, 3],
  ] as const)
    p.stack = stackOf(n, 3);
  runPass(c, true);
  worker.calls.length = 0;
  hub.stackCalls.length = 0;
  return { c, hub, cache, design, generate, ...worker };
}
const kinds = (r: ReturnType<typeof runPass>) =>
  ["cache", "design", "generate"].map((id) => row(r, id).phase.kind);
const unstack = `POST repos/${slug}/stacks/7/unstack`;

test("SK3: the fixture stacks each PR on the one below", () => {
  const { c } = stack(),
    tasks = c.ledger.read().state.tasks;
  assert.equal(tasks.design!.attempt!.assignment.stack?.task, "cache");
  assert.equal(tasks.generate!.attempt!.assignment.stack?.task, "design");
  assert.deepEqual(kinds(runPass(c, false)), ["checks", "stacked", "stacked"]);
});

for (const [why, fact] of [
  ["a review requesting changes", { changes: true }],
  ["a failed check", { failed: ["test"] }],
  ["a failed lens", { failed: ["avoozl/lens/adversarial"] }],
] as const)
  test(`SK6.1: ${why} on the PR below neither holds nor stops the task above, and the PR below that still lands`, () => {
    const { c, hub, cache, design, calls } = stack();
    Object.assign(design, fact);
    cache.missing = [];
    for (const write of [false, true]) {
      const r = runPass(c, write);
      assert.equal(row(r, "generate").phase.kind, "stacked", why);
      assert.equal(c.ledger.read().state.tasks.generate!.held, undefined);
    }
    assert.ok(!calls.includes("stop generate"), calls.join());
    assert.ok(calls.includes("repair design"), calls.join());
    // The gate still passes the PR above on its own merits.
    assert.equal(new Evaluation(gate(c)).verdict(13)!.state, "success");
    // SK5.1: the bottom PR lands while the PR above it is repaired.
    assert.deepEqual(
      hub.mergeAsync
        .filter((m) => m.method === "PUT")
        .map((m) => [m.endpoint, (m.input as { sha: string }).sha]),
      [[`repos/${slug}/pulls/11/merge-async`, cache.head]],
    );
    assert.deepEqual(hub.stackCalls, []);
  });

test("SK6.2: a stacked task isn't held while every prerequisite's PR is below its own", () => {
  const { c, calls } = stack();
  for (const write of [false, true])
    assert.deepEqual(kinds(runPass(c, write)), [
      "checks",
      "stacked",
      "stacked",
    ]);
  assert.deepEqual(calls, []);
});

test("SK6.3, SK6.4: a PR below that closes unmerged holds the tasks above with one stop each and one unstack", () => {
  const { c, hub, cache, calls, stops } = stack();
  cache.open = false;
  // IF1.4: a read-only pass sees both holds before any writing pass.
  const read = runPass(c, false);
  assert.deepEqual(kinds(read).slice(1), ["prerequisites", "prerequisites"]);
  assert.match(
    row(read, "generate").phase.next,
    /^Waits for verified landings of design\./,
  );
  assert.deepEqual(calls, []);
  for (let i = 0; i < 2; i++) {
    const r = runPass(c, true);
    assert.deepEqual(kinds(r).slice(1), ["prerequisites", "prerequisites"]);
  }
  assert.deepEqual(calls, ["stop design", "stop generate"]);
  assert.deepEqual(stops.generate, {
    reason: "prerequisite",
    waiting: ["design"],
  });
  assert.deepEqual(hub.stackCalls, [unstack]);
  // The branches and PRs stay.
  const tasks = c.ledger.read().state.tasks;
  for (const id of ["design", "generate"]) {
    assert.ok(tasks[id]!.attempt, id);
    assert.ok(hub.pulls.get(branch(id))!.open, id);
  }
  assert.deepEqual(tasks.generate!.held!.pull, {
    number: 13,
    base: branch("design"),
  });
});

test("SK6.3: a claim below that gives way holds the task above, which stacks again on its next claim", () => {
  const { c, hub, calls, ended } = stack();
  hub.dropClaim("design");
  runPass(c, true);
  assert.deepEqual(hub.stackCalls, [unstack]);
  // GitHub's unstack leaves each PR in no stack.
  for (const id of ["cache", "design", "generate"])
    hub.pulls.get(branch(id))!.stack = null;
  // design is claimed again on its branch and PR, still stacked on cache.
  let r = runPass(c, true);
  const tasks = c.ledger.read().state.tasks;
  assert.equal(tasks.design!.attempt!.assignment.stack?.task, "cache");
  assert.equal(row(r, "generate").phase.kind, "prerequisites");
  assert.equal(calls.filter((x) => x === "stop generate").length, 1);
  // SK7.5: the released claim left design's PR open.
  assert.ok(hub.pulls.get(branch("design"))!.open);
  assert.ok(
    hub.stackCalls.includes(
      `POST repos/${slug}/stacks {"pull_requests":[11,12]}`,
    ),
    hub.stackCalls.join(),
  );
  hub.pulls.get(branch("cache"))!.stack = stackOf(1, 2);
  hub.pulls.get(branch("design"))!.stack = stackOf(2, 2);
  // Once generate's run ended, its next claim stacks on design's PR again.
  ended.add("generate");
  r = runPass(c, true);
  const a = c.ledger.read().state.tasks.generate!.attempt!;
  assert.equal(a.assignment.stack?.task, "design");
  assert.equal(a.assignment.generation, 2);
  assert.equal(a.under, 2);
  assert.ok(calls.includes("dispatch generate"), calls.join());
  // The PR keeps its base, so no base change.
  assert.deepEqual(hub.pullEdits, []);
  assert.equal(c.ledger.read().state.tasks.generate!.held, undefined);
  assert.equal(row(runPass(c, true), "generate").phase.kind, "stacked");
});

/** `c` after the owner merges a revision with task lines `next`. */
function revised(c: Context, next: string[]): Context {
  const spec = chains(next),
    r = {
      ...c,
      plan: compile("mapping", [spec]),
      approvals: {
        mapping: {
          ...c.approvals.mapping!,
          sha: "revised",
          revision: revision(spec),
        },
      },
    };
  assert.deepEqual(r.plan.diagnostics, []);
  return r;
}

test("SK6.3, SK6.5: a removed task below holds the task above, whose next claim moves its PR onto the base", () => {
  const { c, hub, calls, ended } = stack();
  // design is gone, and generate needs nothing else.
  const next = revised(c, [
    "- [ ] `prep` Prep (**PARALLEL**)",
    "  - [ ] `cache` Cache",
    "    - Done.",
    "  - [ ] `generate` Generate",
    "    - Done.",
  ]);
  const x = row(runPass(next, true), "generate");
  assert.equal(x.phase.kind, "prerequisites");
  assert.match(x.phase.next, /^Waits for verified landings of design\./);
  assert.ok(calls.includes("stop generate"));
  ended.add("generate");
  runPass(next, true);
  assert.deepEqual(hub.pullEdits, [
    `PATCH repos/${slug}/pulls/13 {"base":"main"}`,
  ]);
  const a = next.ledger.read().state.tasks.generate!.attempt!;
  assert.equal(a.assignment.stack, undefined);
});

test("SK6.4: a stacked task held for a new prerequisite with no PR leaves the stack alone", () => {
  const { c, hub, calls } = stack();
  const next = revised(c, [
    "- [ ] `prep` Prep (**PARALLEL**)",
    "  - [ ] `chain` Chain",
    "    - [ ] `cache` Cache",
    "      - Done.",
    "    - [ ] `design` Design",
    "      - Done.",
    "  - [ ] `docs` Docs",
    "    - Done.",
    "- [ ] `generate` Generate",
    "  - Done.",
  ]);
  const x = row(runPass(next, true), "generate");
  assert.equal(x.phase.kind, "prerequisites");
  assert.match(x.phase.next, /^Waits for verified landings of design, docs\./);
  assert.ok(calls.includes("stop generate"));
  assert.deepEqual(
    hub.stackCalls.filter((s) => s.startsWith("POST")),
    [],
  );
});

test("SK6.3: a reopened task below holds the task above", () => {
  const { c, calls } = stack();
  const snap = c.ledger.read(),
    state = structuredClone(snap.state);
  // A writing pass reopened design and let its claim go.
  delete state.tasks.design!.attempt;
  c.ledger.save(snap, state, c.tip);
  const x = row(runPass(c, true), "generate");
  assert.equal(x.phase.kind, "prerequisites");
  assert.ok(calls.includes("stop generate"));
});

/** design's PR #12 closed unmerged and generate is held, its run ended. */
function fallen(lensed = false) {
  const s = stack({}, lensed);
  s.design.open = false;
  runPass(s.c, true);
  s.ended.add("generate");
  s.calls.length = 0;
  s.hub.stackCalls.length = 0;
  return s;
}

test("SK6.5: after the hold, one base change moves the PR onto the new top, and it waits for a stack rebase", () => {
  const { c, hub, cache, generate, calls } = fallen();
  assert.equal(row(runPass(c, true), "generate").phase.kind, "prerequisites");
  // design's work comes back as PR #14 on its rebuild branch, linked
  // above cache in a new stack.
  const rebuilt = `${branch("design")}-2`,
    design = prOf("design", 14, {
      branch: rebuilt,
      head: "head-design-2",
      base: branch("cache"),
      missing: [],
      stack: stackOf(2, 2),
    });
  hub.pulls.set(rebuilt, design);
  cache.stack = stackOf(1, 2);
  generate.stack = null;
  Object.assign(generate, {
    behind: true,
    incorporated: false,
    baseHead: design.head,
  });
  const r = runPass(c, true);
  const a = c.ledger.read().state.tasks.generate!.attempt!.assignment;
  assert.deepEqual(a.stack, {
    task: "design",
    branch: rebuilt,
    head: design.head,
    url: design.url,
  });
  assert.deepEqual(hub.pullEdits, [
    `PATCH repos/${slug}/pulls/13 {"base":"${rebuilt}"}`,
  ]);
  assert.ok(calls.includes("dispatch generate"), calls.join());
  assert.equal(row(r, "generate").phase.kind, "running");
  // SK3.4: the next pass links the PR above design's again. One rebase
  // moves its own commits, after the old start, onto design's new head,
  // with no merge update (SK6.5, IF4.5).
  generate.base = rebuilt;
  const rebases = rebaser(c),
    x = row(runPass(c, true), "generate");
  assert.deepEqual(
    hub.stackCalls.filter((s) => s.startsWith("POST")),
    [`POST repos/${slug}/stacks/7/add {"pull_requests":[13]}`],
  );
  assert.deepEqual(rebases, [
    {
      base: rebuilt,
      baseHead: design.head,
      bottom: true,
      from: "head-design",
      branches: [{ branch: branch("generate"), head: "head-generate" }],
    },
  ]);
  assert.equal(x.phase.kind, "base-update");
  assert.match(x.phase.next, /It waits for a stack rebase\.$/);
  assert.equal(a.start, "head-design");
  const after = c.ledger.read().state.tasks.generate!.attempt!;
  assert.equal(after.assignment.start, design.head);
  // Before GitHub shows the pushed head, the whole stack shows, and the
  // moved PR keeps it out of a whole-stack rebase.
  generate.stack = stackOf(3, 3);
  design.stack = stackOf(2, 3);
  cache.stack = stackOf(1, 3);
  Object.assign(design, { baseHead: cache.head });
  cache.baseHead = "base";
  runPass(c, true);
  assert.equal(rebases.length, 1);
  // GitHub shows the rebased head on design's new head.
  Object.assign(generate, {
    head: "head-generate-rebased",
    behind: false,
    incorporated: true,
    stack: stackOf(3, 3),
  });
  design.stack = stackOf(2, 3);
  cache.stack = stackOf(1, 3);
  assert.equal(row(runPass(c, true), "generate").phase.kind, "stacked");
  assert.equal(rebases.length, 1);
  assert.equal(hub.pullEdits.length, 1);
  assert.equal(c.ledger.read().state.tasks.generate!.attempt!.moved, undefined);
});

/** Records each stack rebase, which pushes every branch it names. */
function rebaser(c: Context) {
  const calls: StackPlan["rebase"][] = [];
  c.stackRebase = (_repo, s) => {
    calls.push(s);
    return {
      pushed: s.branches.map((b) => ({
        branch: b.branch,
        head: `${b.head}-rebased`,
      })),
    };
  };
  return calls;
}

/** cache lands, then design on another PR GitHub merged from its rebuild branch. */
function landBelow({ hub }: ReturnType<typeof fallen>) {
  const rebuilt = `${branch("design")}-2`,
    landed = (id: string, number: number, over: Partial<PullFact>) =>
      prOf(id, number, {
        base: "main",
        merged: "2026-01-01T12:00:00.000Z",
        contained: true,
        commit: `merged-${id}`,
        open: false,
        missing: [],
        ...over,
      });
  hub.pulls.set(rebuilt, landed("design", 14, { branch: rebuilt }));
  hub.pulls.set(branch("cache"), landed("cache", 11, {}));
}

test("SK6.5: after the hold, a landed prerequisite moves the PR onto the destination base once, and its rebased head gets its review request and lens carry", () => {
  const s = fallen(true),
    { c, hub } = s;
  landBelow(s);
  const r = runPass(c, true);
  assert.equal(row(r, "design").phase.kind, "done");
  assert.deepEqual(hub.pullEdits, [
    `PATCH repos/${slug}/pulls/13 {"base":"main"}`,
  ]);
  const a = c.ledger.read().state.tasks.generate!.attempt!;
  assert.equal(a.assignment.stack, undefined);
  // The PR, in no stack on main, rebases its own commits onto main as a
  // one-PR stack, once.
  const generate = hub.pulls.get(branch("generate"))!;
  Object.assign(generate, {
    base: "main",
    stack: null,
    behind: true,
    incorporated: false,
    baseHead: "merged-design",
  });
  const rebases = rebaser(c);
  // A round open on the head holds the rebase until it closes.
  const snap = c.ledger.read(),
    state = structuredClone(snap.state),
    at = state.tasks.generate!.attempt!;
  at.repair = {
    key: "k",
    finding: "Steering",
    head: "head-generate",
    at: c.now,
    attempt: at.assignment.attempt,
  };
  c.ledger.save(snap, state, c.tip);
  runPass(c, true);
  assert.deepEqual(rebases, []);
  const again = c.ledger.read(),
    reopened = structuredClone(again.state);
  reopened.tasks.generate!.attempt!.repair!.closed = c.now;
  c.ledger.save(again, reopened, c.tip);
  for (let i = 0; i < 2; i++) {
    const x = row(runPass(c, true), "generate");
    assert.equal(x.phase.kind, "base-update");
    assert.match(x.phase.next, /It waits for a stack rebase\.$/);
  }
  assert.deepEqual(rebases, [
    {
      base: "main",
      baseHead: "merged-design",
      bottom: true,
      from: "head-design",
      branches: [{ branch: branch("generate"), head: "head-generate" }],
    },
  ]);
  assert.equal(
    c.ledger.read().state.tasks.generate!.attempt!.assignment.start,
    "merged-design",
  );
  assert.equal(hub.pullEdits.length, 1);
  // SK7.4, SK7.7: the rebased head, in no stack, gets alice's review
  // request and carries the lens approval of the head it replaced.
  rewrite(s, "generate", 13, {
    start: "head-design",
    h1: "head-generate",
    base: "merged-design",
    h2: "head-generate-rebased",
  });
  carriedAndAsked(s, runPass(c, true), "generate", 13, "head-generate-rebased");
});

test("SK6.5, SK7.4, SK7.7: a PR moved onto the base whose rebase conflicts carries the lens and asks again after its conflict round's push", () => {
  const s = fallen(true),
    { c, hub, calls } = s;
  landBelow(s);
  runPass(c, true);
  // The one-PR stack rebase stops on generate's own commits.
  Object.assign(hub.pulls.get(branch("generate"))!, {
    base: "main",
    stack: null,
    behind: true,
    incorporated: false,
    baseHead: "merged-design",
  });
  c.stackRebase = () => ({
    conflict: { branch: branch("generate"), paths: ["f.txt"] },
  });
  runPass(c, true);
  calls.length = 0;
  runPass(c, true);
  assert.ok(calls.includes("repair generate"), calls.join());
  // SK4.4: the worker rebases its own commits onto main and pushes h3.
  rewrite(s, "generate", 13, {
    start: "head-design",
    h1: "head-generate",
    base: "merged-design",
    h2: "h3",
  });
  carriedAndAsked(s, runPass(c, true), "generate", 13, "h3");
});

test("SK7.1: stop and steer on the stacked task act on its own PR, and a stop on a task below doesn't stop it", () => {
  const { c, hub, calls, stops } = stack();
  hub.command(12, "/avoozl stop design", "alice");
  let r = runPass(c, true);
  assert.equal(row(r, "design").phase.kind, "paused");
  assert.equal(row(r, "generate").phase.kind, "stacked");
  assert.deepEqual(calls, ["stop design"]);
  hub.command(13, "/avoozl stop generate", "alice");
  r = runPass(c, true);
  assert.equal(row(r, "generate").phase.kind, "paused");
  assert.deepEqual(stops.generate, { reason: "command" });
  hub.command(13, "/avoozl resume generate", "alice");
  runPass(c, true);
  hub.command(13, "/avoozl steer generate\nOne decoder.", "alice");
  calls.length = 0;
  r = runPass(c, true);
  assert.ok(
    calls.some((x) => x.endsWith(" generate")),
    calls.join(),
  );
  assert.equal(row(r, "generate").phase.kind, "repair");
  assert.equal(row(r, "generate").pullUrl, prOf("generate", 13).url);
});

test("SK7.2: a conflict round on a stacked task doesn't count toward its reviewRounds", () => {
  const { c, generate, calls } = stack({ reviewRounds: 1 });
  const snap = c.ledger.read(),
    state = structuredClone(snap.state),
    at = state.tasks.generate!.attempt!;
  // SK4.4: the stack rebase's conflict round for generate.
  at.repairs = {
    k: {
      key: "k",
      finding: "Conflict",
      head: "old-generate",
      at: c.now,
      attempt: at.assignment.attempt,
      sources: [
        {
          kind: "conflict",
          name: branch("design"),
          head: "old-generate",
          url: generate.url,
          base: "head-design",
        },
      ],
    },
  };
  c.ledger.save(snap, state, c.tip);
  Object.assign(generate, {
    failed: ["avoozl/lens/adversarial"],
    sources: [
      {
        kind: "check",
        name: "avoozl/lens/adversarial",
        head: generate.head,
        url: `${generate.url}#r1`,
      },
    ],
  });
  const x = row(runPass(c, true), "generate");
  assert.equal(x.phase.kind, "repair");
  assert.ok(calls.includes("repair generate"));
  // The lens round counts: the next review requesting changes hits the cap.
  Object.assign(generate, {
    head: "head-generate-2",
    failed: [],
    changes: true,
    sources: [
      {
        kind: "review",
        name: "alice",
        head: "head-generate-2",
        url: `${generate.url}#pullrequestreview-1`,
      },
    ],
  });
  assert.equal(row(runPass(c, true), "generate").phase.kind, "review-cap");
});

// SK7.3, SK7.4: generate's PR #13 was rebased from h1 to h2 onto design's
// branch at b2, and adversarial approved h1.
const lens = "avoozl/lens/adversarial",
  reviewUrl = `https://github.com/${slug}/pull/13#r9`;
const diff = (sha: string, patch: string) => ({
  total_commits: 1,
  commits: [{ sha: `${sha}-own`, parents: [{ sha: "p" }] }],
  files: [{ filename: "a.ts", status: "modified", changes: 2, patch }],
});
/**
 * SK4.1-SK4.3: design's branch moved to `b2`, and one stack rebase pushed
 * generate's `h1`, built on `start`, as `h2`. GitHub then shows `h2` on
 * `b2` waiting for its lens.
 */
function rebaseOnce(
  s: ReturnType<typeof stack>,
  { start, h1, b2, h2 }: Record<"start" | "h1" | "b2" | "h2", string>,
) {
  const snap = s.c.ledger.read(),
    state = structuredClone(snap.state);
  state.tasks.generate!.attempt!.assignment.start = start;
  s.c.ledger.save(snap, state, s.c.tip);
  s.cache.baseHead = "base";
  Object.assign(s.design, { head: b2, baseHead: s.cache.head });
  Object.assign(s.generate, {
    head: h1,
    baseHead: b2,
    behind: true,
    incorporated: false,
  });
  s.c.stackRebase = (_repo, plan) => ({
    pushed: plan.branches.flatMap((b) =>
      b.branch === branch("generate") ? [{ branch: b.branch, head: h2 }] : [],
    ),
  });
  runPass(s.c, true);
  s.hub.pullCommits.set(13, [h2]);
  s.hub.forcePushes.set(13, { before: h1, after: h2 });
  Object.assign(s.generate, {
    head: h2,
    behind: false,
    incorporated: true,
    missing: [lens],
  });
}
const approved = (s: ReturnType<typeof stack>, head: string) =>
  s.hub.statuses.set(head, [
    {
      context: lens,
      state: "success",
      description: "Approved.",
      created_at: "2026-01-01T11:00:00.000Z",
      target_url: reviewUrl,
    } as never,
  ]);
function rebased(patch: string) {
  const s = stack({}, true);
  approved(s, "h1");
  s.hub.compares.set("b1...h1", diff("h1", "@@ -1 +1 @@\n-a\n+b"));
  s.hub.compares.set("b2...h2", diff("h2", patch));
  rebaseOnce(s, { start: "b1", h1: "h1", b2: "b2", h2: "h2" });
  return s;
}

test("SK7.4: a rebase that leaves the PR's own diff unchanged carries its lens success to the new head", () => {
  const { c, hub } = rebased("@@ -3 +3 @@\n-a\n+b");
  const r = runPass(c, true);
  assert.deepEqual(
    r.reviews.filter((x) => x.task === "generate"),
    [],
  );
  const carried = hub.statuses.get("h2")?.find((s) => s.context === lens);
  assert.equal(carried?.state, "success");
  assert.match(carried!.description, /^Carried from h1/);
  assert.ok(
    r.actions.includes("Carried adversarial approval for generate from h1"),
  );
  // A read-only pass posts nothing.
  const quiet = rebased("@@ -3 +3 @@\n-a\n+b");
  runPass(quiet.c, false);
  assert.equal(quiet.hub.statuses.get("h2"), undefined);
});

/**
 * SK7.4, SK7.7: someone force pushed `task`'s PR `number` from `h1`, built
 * on `start`, to `h2` on `base`, with the same own change. The lens and
 * alice approved `h1`.
 */
function rewrite(
  s: ReturnType<typeof stack>,
  task: string,
  number: number,
  { start, h1, base, h2 }: Record<"start" | "h1" | "base" | "h2", string>,
  // Whether the lens approved h1 itself, rather than a carry onto it.
  approve = true,
) {
  if (approve) approved(s, h1);
  s.hub.compares.set(`${start}...${h1}`, diff(h1, "@@ -1 +1 @@\n-a\n+b"));
  s.hub.compares.set(`${base}...${h2}`, diff(h2, "@@ -4 +4 @@\n-a\n+b"));
  s.hub.pullCommits.set(number, [h2]);
  s.hub.forcePushes.set(number, { before: h1, after: h2 });
  // As GitHub reads it: h2 holds its base but neither the old head nor
  // the start the old head was built on, so it isn't incorporated until
  // SK4.8 records its new start.
  s.hub.rewritten.add(`${start}..${h2}`);
  s.hub.rewritten.add(`${h1}..${h2}`);
  const recorded = s.c.ledger.read().state.tasks[task]!.attempt!.assignment;
  Object.assign(s.hub.pulls.get(branch(task))!, {
    head: h2,
    baseHead: base,
    behind: false,
    incorporated: s.hub.compare(slug, recorded.start, h2),
    missing: [lens],
    stale: [{ login: "alice", head: h1 }],
  });
}
/** Asserts `task`'s rewritten head `h2` carried its lens and asked alice again. */
function carriedAndAsked(
  s: ReturnType<typeof stack>,
  r: ReturnType<typeof runPass>,
  task: string,
  number: number,
  h2: string,
) {
  assert.deepEqual(
    r.reviews.filter((x) => x.task === task),
    [],
  );
  assert.equal(
    s.hub.statuses.get(h2)?.find((x) => x.context === lens)?.state,
    "success",
  );
  assert.deepEqual(
    s.hub.pullEdits.filter((x) =>
      x.includes(`/pulls/${number}/requested_reviewers`),
    ),
    [
      `POST repos/${slug}/pulls/${number}/requested_reviewers {"reviewers":["alice"]}`,
    ],
  );
}

test("SK7.4, SK7.7: Avoozl's stack rebase (SK4.3) carries the lens and asks the dismissed reviewer again", () => {
  const s = stack({}, true);
  rebaseOnce(s, { start: "b1", h1: "h1", b2: "b2", h2: "h2" });
  rewrite(s, "generate", 13, { start: "b1", h1: "h1", base: "b2", h2: "h2" });
  // A read-only pass records no head.
  const before = s.c.ledger.read().sha;
  runPass(s.c, false);
  assert.equal(s.c.ledger.read().sha, before);
  carriedAndAsked(s, runPass(s.c, true), "generate", 13, "h2");
});

for (const [why, left] of [
  ["left in a stack", stackOf(1, 2)],
  ["left in no stack", null],
] as const)
  test(`SK7.4, SK7.7: GitHub's rebase after the PR below lands (SK4.7), ${why}, carries the lens and asks the dismissed reviewer again`, () => {
    const s = stack({}, true);
    // cache lands, and GitHub rebases design onto main as d2.
    Object.assign(s.cache, {
      merged: "2026-01-01T12:00:00.000Z",
      contained: true,
      commit: "merged-cache",
      open: false,
      missing: [],
    });
    Object.assign(s.design, { base: "main", stack: left });
    s.generate.stack = stackOf(2, 2);
    rewrite(s, "design", 12, {
      start: "head-cache",
      h1: "head-design",
      base: "merged-cache",
      h2: "d2",
    });
    const r = runPass(s.c, true);
    assert.equal(row(r, "cache").phase.kind, "done");
    carriedAndAsked(s, r, "design", 12, "d2");
  });

test("SK4.8, SK7.4, SK7.7: GitHub's rebase of a three-PR stack after its bottom lands carries each rebased PR's lens, and again when the next one lands", () => {
  const s = stack({}, true),
    landed = (p: PullFact, commit: string) =>
      Object.assign(p, {
        merged: "2026-01-01T12:00:00.000Z",
        contained: true,
        commit,
        open: false,
        missing: [],
      });
  // cache lands. GitHub rebases design onto main as d2, and generate onto
  // d2 as g2. Neither PR read is bound, so each is found from the head
  // its branch was rebased onto.
  landed(s.cache, "merged-cache");
  s.hub.branches.set("main", "merged-cache");
  s.hub.branches.set(branch("design"), "d2");
  Object.assign(s.design, { base: "main", stack: stackOf(1, 2) });
  s.generate.stack = stackOf(2, 2);
  rewrite(s, "design", 12, {
    start: "head-cache",
    h1: "head-design",
    base: "merged-cache",
    h2: "d2",
  });
  rewrite(s, "generate", 13, {
    start: "head-design",
    h1: "head-generate",
    base: "d2",
    h2: "g2",
  });
  let r = runPass(s.c, true);
  const starts = () =>
    ["design", "generate"].map(
      (id) => s.c.ledger.read().state.tasks[id]!.attempt!.assignment.start,
    );
  assert.deepEqual(starts(), ["merged-cache", "d2"]);
  carriedAndAsked(s, r, "design", 12, "d2");
  carriedAndAsked(s, r, "generate", 13, "g2");
  // design lands, and GitHub rebases generate onto main as g3.
  landed(s.design, "merged-design");
  s.hub.branches.set("main", "merged-design");
  Object.assign(s.generate, { base: "main", stack: null });
  s.hub.pullEdits.length = 0;
  rewrite(
    s,
    "generate",
    13,
    {
      start: "d2",
      h1: "g2",
      base: "merged-design",
      h2: "g3",
    },
    false,
  );
  r = runPass(s.c, true);
  assert.equal(row(r, "design").phase.kind, "done");
  assert.deepEqual(starts()[1], "merged-design");
  carriedAndAsked(s, r, "generate", 13, "g3");
});

test("SK7.4, SK7.7: a stacked PR's conflict round push (SK4.4) carries the lens and asks the dismissed reviewer again", () => {
  const s = stack({}, true);
  const snap = s.c.ledger.read(),
    state = structuredClone(snap.state),
    at = state.tasks.generate!.attempt!;
  // SK4.4: the stack rebase stopped on generate, whose worker rebased it
  // onto design's new head d2 and pushed h3.
  at.repairs = {
    k: {
      key: "k",
      finding: "Conflict",
      head: "head-generate",
      at: s.c.now,
      attempt: at.assignment.attempt,
      sources: [
        {
          kind: "conflict",
          name: branch("design"),
          head: "head-generate",
          url: s.generate.url,
          base: "d2",
        },
      ],
    },
  };
  at.repair = at.repairs.k;
  s.c.ledger.save(snap, state, s.c.tip);
  s.design.head = "d2";
  rewrite(s, "generate", 13, {
    start: "head-design",
    h1: "head-generate",
    base: "d2",
    h2: "h3",
  });
  carriedAndAsked(s, runPass(s.c, true), "generate", 13, "h3");
});

/**
 * GitHub's three-dot compare of `base...head` in local repository `dir`:
 * the commits and per-file patches from their merge base to `head`.
 */
function gitCompare(dir: string, base: string, head: string) {
  const git = (...args: string[]) => {
      const r = run("git", args, dir, gitEnv);
      if (r.status) throw Error(`git ${args.join(" ")}: ${r.output}`);
      return r.output;
    },
    from = git("merge-base", base, head),
    commits = git("rev-list", "--reverse", "--parents", `${from}..${head}`)
      .split("\n")
      .filter(Boolean)
      .map((l) => {
        const [sha, ...parents] = l.split(" ");
        return { sha, parents: parents.map((p) => ({ sha: p })) };
      }),
    files = git("diff", "--name-only", from, head)
      .split("\n")
      .filter(Boolean)
      .map((filename) => {
        const patch = git("diff", "--no-color", from, head, "--", filename);
        return {
          filename,
          status: "modified",
          changes: 2,
          patch: patch.slice(patch.indexOf("\n@@") + 1),
        };
      });
  return { total_commits: commits.length, commits, files };
}
const gitEnv = {
  ...process.env,
  GIT_AUTHOR_NAME: "Test",
  GIT_AUTHOR_EMAIL: "test@example.com",
  GIT_COMMITTER_NAME: "Test",
  GIT_COMMITTER_EMAIL: "test@example.com",
};

test("SK7.4: a lens success carries after the branch below was rebased onto a moved main", (t) => {
  // main <- design (b) <- generate (h1); main moves, design is rebased to
  // b2 and generate onto it as h2, with the same own change.
  const dir = mkdtempSync(join(tmpdir(), "avoozl-carry-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const git = (...args: string[]) => {
      const r = run("git", args, dir, gitEnv);
      if (r.status) throw Error(`git ${args.join(" ")}: ${r.output}`);
      return r.output;
    },
    write = (file: string, text: string, message: string) => {
      writeFileSync(join(dir, file), text);
      git("add", file);
      git("commit", "--quiet", "-m", message);
      return git("rev-parse", "HEAD");
    };
  git("init", "--quiet", "-b", "main");
  write("f.txt", "one\ntwo\nthree\n", "base");
  git("checkout", "--quiet", "-b", "design");
  const b = write("f.txt", "ONE\ntwo\nthree\n", "design");
  git("checkout", "--quiet", "-b", "generate");
  const h1 = write("f.txt", "ONE\ntwo\nTHREE\n", "generate");
  git("checkout", "--quiet", "main");
  write("g.txt", "more\n", "main moves");
  git("checkout", "--quiet", "design");
  git("rebase", "--quiet", "main");
  const b2 = git("rev-parse", "HEAD");
  git("checkout", "--quiet", "generate");
  git("rebase", "--quiet", "--onto", b2, b);
  const h2 = git("rev-parse", "HEAD");
  const s = stack({}, true);
  approved(s, h1);
  // Every compare the pass could ask for, as GitHub answers it.
  for (const [x, y] of [
    [b, h1],
    [b2, h1],
    [b2, h2],
  ])
    s.hub.compares.set(`${x}...${y}`, gitCompare(dir, x, y));
  rebaseOnce(s, { start: b, h1, b2, h2 });
  const r = runPass(s.c, true);
  assert.deepEqual(
    r.reviews.filter((x) => x.task === "generate"),
    [],
  );
  const carried = s.hub.statuses.get(h2)?.find((x) => x.context === lens);
  assert.equal(carried?.state, "success");
});

test("SK7.3, SK7.4: a rebase that changes the PR's own diff gets a fresh lens review on the stacked PR", () => {
  const { c, hub, calls } = rebased("@@ -3 +3 @@\n-a\n+c");
  const r = runPass(c, true),
    [review] = r.reviews.filter((x) => x.task === "generate");
  assert.equal(review.head, "h2");
  assert.equal(review.pullUrl, prOf("generate", 13).url);
  assert.ok(calls.includes("review generate"));
  assert.equal(hub.statuses.get("h2"), undefined);
});

for (const [why, change] of [
  [
    "a force push that replaced another head",
    (s: ReturnType<typeof rebased>) =>
      s.hub.forcePushes.set(13, { before: "h0", after: "h2" }),
  ],
  [
    "a force push to another head",
    (s: ReturnType<typeof rebased>) =>
      s.hub.forcePushes.set(13, { before: "h1", after: "h9" }),
  ],
  [
    "a lens failure on the replaced head",
    (s: ReturnType<typeof rebased>) =>
      (s.hub.statuses.get("h1")![0].state = "failure"),
  ],
] as const)
  test(`SK7.4: ${why} carries nothing`, () => {
    const s = rebased("@@ -3 +3 @@\n-a\n+b");
    change(s);
    const r = runPass(s.c, true);
    assert.equal(r.reviews.filter((x) => x.task === "generate").length, 1);
    assert.equal(s.hub.statuses.get("h2"), undefined);
  });

test("SK7.4, SK7.7: a force-pushed PR in no stack carries no lens and asks for no review", () => {
  const s = rebased("@@ -3 +3 @@\n-a\n+b");
  // cache's PR #11 is in no stack and was force pushed from h1 to h2.
  Object.assign(s.cache, {
    stack: null,
    head: "h2",
    baseHead: "b2",
    missing: [lens],
    stale: [{ login: "alice", head: "h1" }],
  });
  s.hub.forcePushes.set(11, { before: "h1", after: "h2" });
  s.hub.pullCommits.set(11, ["h2"]);
  s.generate.missing = ["test"];
  const r = runPass(s.c, true);
  assert.equal(r.reviews.filter((x) => x.task === "cache").length, 1);
  assert.equal(s.hub.statuses.get("h2"), undefined);
  assert.deepEqual(s.hub.pullEdits, []);
});

/** generate's PR #13 at h2 lost alice's approval of h1 to a stack rebase. */
function dismissed(push = { before: "h1", after: "h2" }) {
  const s = stack({ reviews: 1 });
  Object.assign(s.generate, {
    head: "h2",
    reviewed: false,
    stale: [{ login: "alice", head: "h1" }],
  });
  s.hub.forcePushes.set(13, push);
  return s;
}
const request = `POST repos/${slug}/pulls/13/requested_reviewers {"reviewers":["alice"]}`;

test("SK7.6, SK7.7: with reviews: 1, a rebased head waits for an approval on it, the gate posts no success, and the dismissed reviewer gets one review request", () => {
  const { c, hub, generate } = dismissed();
  const read = row(runPass(c, false), "generate");
  assert.equal(read.phase.kind, "human-review");
  assert.deepEqual(hub.pullEdits, []);
  for (let i = 0; i < 2; i++) {
    const x = row(runPass(c, true), "generate");
    assert.equal(x.phase.kind, "human-review");
    assert.equal(x.phase.next, `Review ${generate.url} at h2.`);
  }
  assert.deepEqual(hub.pullEdits, [request]);
  assert.equal(hub.forcePushReads.length, 1);
  assert.equal(new Evaluation(gate(c)).verdict(13)!.state, "pending");
  // The approval on the new head lands it as stacked.
  Object.assign(generate, { reviewed: true, stale: [] });
  assert.equal(row(runPass(c, true), "generate").phase.kind, "stacked");
  assert.equal(new Evaluation(gate(c)).verdict(13)!.state, "success");
});

test("SK7.7: an approval left behind by a plain push, or one already requested, gets no review request", () => {
  for (const s of [
    dismissed({ before: "h0", after: "h2" }),
    dismissed({ before: "h1", after: "h9" }),
  ]) {
    runPass(s.c, true);
    assert.deepEqual(s.hub.pullEdits, []);
  }
  const waiting = dismissed();
  waiting.generate.reviewers = ["alice"];
  runPass(waiting.c, true);
  assert.deepEqual(waiting.hub.pullEdits, []);
});

test("SK7.7: a PR read lists each approval or dismissal on another head, and the force push read gives both heads", () => {
  const hub = new GitHub(),
    review = (login: string, state: string, commit_id: string, id: number) => ({
      id,
      user: { login },
      state,
      commit_id,
      submitted_at: "2026-01-01T00:00:00Z",
    }),
    rest = {
      number: 13,
      title: "Generate",
      state: "open",
      draft: false,
      merged_at: null,
      merge_commit_sha: null,
      head: { ref: branch("generate"), sha: "h2", repo: { full_name: slug } },
      base: { ref: branch("design"), repo: { full_name: slug } },
      created_at: "2026-01-01T00:00:00Z",
      user: { login: "driver" },
      html_url: prOf("generate", 13).url,
      requested_reviewers: [],
    };
  const graph: unknown[] = [];
  hub.api = <T>(endpoint: string, _method?: string, input?: unknown) => {
    if (endpoint === "graphql") {
      graph.push(input);
      return {
        data: {
          repository: {
            pullRequest: {
              timelineItems: {
                nodes: [
                  { beforeCommit: { oid: "h1" }, afterCommit: { oid: "h2" } },
                ],
              },
            },
          },
        },
      } as T;
    }
    return (
      endpoint.endsWith("/pulls/13")
        ? rest
        : endpoint.endsWith("/git/ref/heads/" + branch("design"))
          ? { object: { sha: "d" } }
          : { parents: [], tree: { sha: "t" } }
    ) as T;
  };
  hub.list = <T>(endpoint: string) =>
    (endpoint.endsWith("/reviews")
      ? [
          review("alice", "APPROVED", "h1", 1),
          review("bob", "DISMISSED", "h0", 2),
          review("carol", "APPROVED", "h2", 3),
          review("dave", "CHANGES_REQUESTED", "h1", 4),
        ]
      : []) as T[];
  hub.compare = () => true;
  hub.writer = () => true;
  const d = { ...squash().repositories.sdk!, base: branch("design") },
    p = hub.observe(d, branch("generate"), "s", {
      number: 13,
      repo: slug,
      branch: branch("generate"),
      head: "h2",
    })!;
  assert.deepEqual(p.stale, [
    { login: "alice", head: "h1" },
    { login: "bob", head: "h0" },
  ]);
  assert.deepEqual(hub.forcePushed(slug, 13), { before: "h1", after: "h2" });
  assert.match(
    JSON.stringify(graph[0]),
    /HEAD_REF_FORCE_PUSHED_EVENT.*"number":13/,
  );
});

test("SK6, SK7: a running task stores its stack hold fields, and a landed one drops the attempt's", () => {
  const attempt = {
      under: 2,
      rerequested: "h2",
      moved: "main",
      seen: { head: "h2", start: "b2" },
      prior: { head: "h1", start: "b1" },
    },
    held = {
      tasks: ["design"],
      at: "2026-01-01T12:00:00.000Z",
      pull: { number: 13, base: branch("design") },
      unstack: 7,
    },
    task = { attempt, held };
  const running = storable(task, taskShape, slug) as typeof task;
  assert.deepEqual(running.attempt, attempt);
  assert.deepEqual(running.held, held);
  const landed = storable(task, landedShape, slug).attempt as Record<
    string,
    unknown
  >;
  for (const k of Object.keys(attempt)) assert.equal(landed?.[k], undefined, k);
});

test("SK4.7, SK8.2: a stacked task whose PR no pass has read yet gets one PR read a pass", () => {
  const { c, hub } = linked();
  hub.pulls.delete(branch("generate"));
  hub.reads.length = 0;
  runPass(c, true);
  assert.deepEqual(
    hub.reads.filter((r) => r.startsWith(branch("generate"))),
    [`${branch("generate")} into ${branch("design")}`],
  );
});

test("SK4.8: a stacked PR with no commits past its start keeps its start", () => {
  const s = stack();
  // generate's head is still its start, design's head when it stacked.
  Object.assign(s.generate, {
    head: "head-design",
    baseHead: "older",
    behind: false,
    incorporated: false,
  });
  runPass(s.c, true);
  assert.equal(
    s.c.ledger.read().state.tasks.generate!.attempt!.assignment.start,
    "head-design",
  );
});
