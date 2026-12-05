import assert from "node:assert/strict";
import test from "node:test";
import { compile, revision } from "../src/plan.ts";
import { runPass, type Context } from "../src/pass.ts";
import { policy, target } from "../src/policy.ts";
import { GitHub, GitHubHttpError, type PullFact } from "../src/github.ts";
import { Ledger, parseState, stateBlock, type Journal } from "../src/state.ts";
import { handoff } from "../src/handoff.ts";
import { Evaluation } from "../src/gate.ts";
import { answer } from "../src/answer.ts";
import { claims, releaseClaim } from "../src/claims.ts";
import type { UpdateCandidate } from "../src/branch-updates.ts";
import {
  branch,
  now,
  pull,
  revise,
  settings,
  setup,
  slug,
  type Forge,
} from "./epic-fixtures.ts";
import { GateForge, gate, other } from "./gate-fixtures.ts";

// ES1, ES2, §D8: `design` has PR #11 open, and `generate` and `fixtures`
// wait on it alone.
const sdk = { ...settings.repositories.sdk, method: "squash" },
  early = (over: Record<string, unknown> = {}, repo = {}) =>
    policy({
      ...settings,
      tasks: {},
      repositories: { sdk: { ...sdk, ...repo } },
      ...over,
    });
const spec = (lines: string[]) => ({
  name: "mapping",
  exists: true,
  flat: true,
  files: {
    "mapping.md": ["---", "repo: sdk", "---", "# Mapping", "## Tasks"]
      .concat(lines)
      .join("\n"),
  },
});
const prOf = (id: string, number: number, over: Partial<PullFact> = {}) =>
  pull(id, {
    number,
    url: `https://github.com/${slug}/pull/${number}`,
    missing: ["test"],
    ...over,
  });
const row = (r: ReturnType<typeof runPass>, task: string) =>
  r.rows.find((x) => x.task === task)!;

/** Claims the ready tasks, then opens a PR for each of `open`. */
function opened(
  c: Context,
  hub: Forge,
  open: Record<string, Partial<PullFact>>,
) {
  runPass(c, true);
  const pulls = Object.entries(open).map(([id, over], i) => {
    const p = prOf(id, 11 + i, over);
    hub.pulls.set(branch(id), p);
    return p;
  });
  return pulls;
}

function waiting(
  over: Record<string, unknown> = {},
  fact: Partial<PullFact> = {},
  repo = {},
) {
  const { c, hub } = setup();
  c.policy = early(over, repo);
  const [design] = opened(c, hub, { design: fact });
  return { c, hub, design };
}

/** ES3.1, ES3.2: the writing pass claimed `task` at `p`'s head. */
function started(
  c: Context,
  r: ReturnType<typeof runPass>,
  task: string,
  p: PullFact,
  prior = "design",
) {
  assert.equal(row(r, task).phase.kind, "running", task);
  const a = c.ledger.read().state.tasks[task]!.attempt!.assignment;
  assert.equal(a.start, p.head, task);
  assert.deepEqual(a.early, {
    task: prior,
    branch: branch(prior),
    head: p.head,
    url: p.url,
  });
}

const eligible = (r: ReturnType<typeof runPass>, task: string, p: PullFact) => {
  const x = row(r, task);
  assert.equal(x.phase.kind, "ready", task);
  assert.equal(
    x.phase.next,
    `Start early on ${p.url} at ${p.head}, ahead of design's landing.`,
  );
};

test("ES1.1, ES1.2: earlyStart is on by default for squash, off for other methods, a task override sets it, and a merge destination refuses it", () => {
  // The fixture's destination merges, so early start doesn't apply there.
  const merge = policy({ ...settings, tasks: {} });
  assert.equal(target(merge, "generate").earlyStart, undefined);
  assert.equal(merge.earlyClaims, 2);
  assert.equal(
    target(early({}, { method: "rebase" }), "generate").earlyStart,
    undefined,
  );
  assert.equal(target(early(), "generate").earlyStart, true);
  const off = early({}, { earlyStart: false });
  assert.equal(target(off, "generate").earlyStart, false);
  const one = early(
    { tasks: { generate: { earlyStart: true } } },
    { earlyStart: false },
  );
  assert.equal(target(one, "generate").earlyStart, true);
  assert.equal(target(one, "fixtures").earlyStart, false);
  assert.equal(
    target(early({ tasks: { generate: { earlyStart: false } } }), "generate")
      .earlyStart,
    false,
  );
  // An integration that merges starts from the raw destination's default.
  const integrated = early({
    integrations: { sdk: { base: "next", method: "merge" } },
  });
  assert.equal(integrated.repositories.sdk.earlyStart, true);
  assert.equal(integrated.integrations.sdk.earlyStart, undefined);
  assert.throws(
    () =>
      policy({
        ...settings,
        repositories: {
          sdk: { ...settings.repositories.sdk, earlyStart: true },
        },
      }),
    /Set method to squash before turning on earlyStart\./,
  );
  const asked = policy({
    ...settings,
    tasks: { generate: { earlyStart: true } },
  });
  assert.throws(() => target(asked, "generate"), /Set method to squash/);
  assert.throws(() => early({ earlyClaims: -1 }), /at least 0/);
  assert.throws(() => early({}, { earlyStart: "yes" }), /boolean/);
});

for (const [how, repo] of [
  ["set off", { earlyStart: false }],
  ["off for a merge destination", { method: "merge" }],
] as const)
  test(`ES1.1: with earlyStart ${how} a dependent waits on its prerequisite`, () => {
    const { c } = waiting();
    c.policy = early({}, repo);
    for (const write of [false, true]) {
      const r = runPass(c, write),
        x = row(r, "generate");
      // Turning earlyStart off keeps design's claim; a new method doesn't.
      if (how === "set off")
        assert.equal(row(r, "design").phase.kind, "checks");
      assert.equal(x.phase.kind, "prerequisites");
      assert.equal(x.phase.next, "Verify design.");
    }
  });

test("ES2.1, ES2.2, ES2.6: a prerequisite PR that waits only on CI makes its dependents eligible on both passes", () => {
  const { c, hub, design } = waiting();
  const r = runPass(c, false);
  assert.equal(row(r, "design").phase.kind, "checks");
  eligible(r, "generate", design);
  eligible(r, "fixtures", design);
  // The manual release waits on two tasks.
  assert.equal(row(r, "release").phase.kind, "prerequisites");
  // A read-only pass claims nothing.
  const tasks = c.ledger.read().state.tasks;
  assert.equal(tasks.generate?.attempt, undefined);
  assert.ok(!hub.claimComments().some((x) => x.body.includes("`generate`")));
  // ES3.1: the writing pass claims both at design's head.
  const w = runPass(c, true);
  assert.equal(row(w, "design").phase.kind, "checks");
  started(c, w, "generate", design);
  started(c, w, "fixtures", design);
  assert.equal(row(w, "release").phase.kind, "prerequisites");
});

test("ES2.2: a prerequisite that waits for a base update or its landing makes its dependents eligible", () => {
  const behind = waiting(
      {},
      { missing: [], incorporated: false, behind: true, baseHead: "next" },
    ),
    updates: number[] = [];
  behind.hub.updateBranch = (_repo, number) => void updates.push(number);
  const r = runPass(behind.c, false);
  assert.equal(row(r, "design").phase.kind, "base-update");
  eligible(r, "generate", behind.design);
  const w = runPass(behind.c, true);
  assert.equal(row(w, "design").phase.kind, "base-update");
  started(behind.c, w, "generate", behind.design);
  assert.deepEqual(updates, [11]);
  const green = waiting({}, { missing: [] });
  green.hub.gate = true;
  const g = runPass(green.c, false);
  assert.equal(row(g, "design").phase.kind, "landing");
  eligible(g, "generate", green.design);
});

test("ES2.2, ES2.6, §D4: a pending, unrequested or passed lens with nothing failed gives the dependent an early claim on both passes", () => {
  const lensed = { lenses: ["adversarial"] },
    over = { lenses: { adversarial: "lenses/adversarial.md" } };
  for (const [missing, kind] of [
    // CI and the lens both pending, so the lens isn't requested yet.
    [["test", "avoozl/lens/adversarial"], "checks"],
    // CI passed, and the lens is requested and pending.
    [["avoozl/lens/adversarial"], "checks"],
    [[], "landing"],
  ] as const) {
    const { c, hub, design } = waiting(over, { missing: [...missing] }, lensed);
    hub.files.set("lenses/adversarial.md", "Break the change.\n");
    const r = runPass(c, false);
    assert.equal(row(r, "design").phase.kind, kind, missing.join());
    eligible(r, "generate", design);
    // A passed lens lets a writing pass merge design instead.
    if (missing.length) started(c, runPass(c, true), "generate", design);
  }
});

test("ES2.2: a draft, a change request, missing reviews, a failed check or a conflict leave the dependent waiting", () => {
  for (const fact of [
    { draft: true },
    { changes: true },
    { reviewed: false },
    { failed: ["test"], missing: [] },
    { mergeable: false, behind: true, baseHead: "next" },
  ] as Partial<PullFact>[]) {
    const { c } = waiting({}, fact);
    for (const write of [false, true])
      assert.equal(
        row(runPass(c, write), "generate").phase.kind,
        "prerequisites",
        JSON.stringify(fact),
      );
  }
});

test("ES2.1: a task with two unlanded prerequisites waits on them", () => {
  const { c, hub } = setup(
    spec([
      "- [ ] `pair` Build both halves (**PARALLEL**)",
      "  - [ ] `one` Build one",
      "    - One builds.",
      "  - [ ] `two` Build two",
      "    - Two builds.",
      "- [ ] `three` Join them",
      "  - They join.",
    ]),
  );
  c.policy = early();
  opened(c, hub, { one: {}, two: {} });
  for (const write of [false, true]) {
    const x = row(runPass(c, write), "three");
    assert.equal(x.phase.kind, "prerequisites");
    assert.equal(x.phase.next, "Verify one, two.");
  }
});

test("ES2.4: a prerequisite PR into another task's branch leaves the dependent waiting", () => {
  const { c, hub, design } = waiting();
  // GitHub lists a task's PRs by base, so a PR into another branch isn't
  // the prerequisite's PR into main.
  const observe = hub.observe.bind(hub);
  hub.observe = ((...args: Parameters<Forge["observe"]>) =>
    args[1] === branch("design") ? null : observe(...args)) as Forge["observe"];
  for (const write of [false, true])
    assert.equal(
      row(runPass(c, write), "generate").phase.kind,
      "prerequisites",
    );
  assert.ok(design.open);
});

test("ES2.2, ES2.3, §D4: with landing: human on both destinations, a prerequisite waiting on CI or on its human-merge gives the dependent an early claim", () => {
  for (const [fact, kind] of [
    [{}, "checks"],
    [{ missing: [] }, "human-merge"],
  ] as [Partial<PullFact>, string][]) {
    const { c, design } = waiting({}, fact, { landing: "human" });
    const r = runPass(c, false);
    assert.equal(row(r, "design").phase.kind, kind);
    eligible(r, "generate", design);
    const w = runPass(c, true);
    assert.equal(row(w, "design").phase.kind, kind);
    started(c, w, "generate", design);
  }
});

test("ES2.3, ES3.5, ES6.1: with landing: human, the PR stacked on a human-merge prerequisite has row early", () => {
  const { c, design, pr } = stacked(
    { missing: [] },
    {},
    { landing: "human" },
    { missing: [] },
  );
  assert.equal(
    c.ledger.read().state.tasks.generate!.attempt!.assignment.early?.head,
    design.head,
  );
  for (const write of [false, true]) {
    const r = runPass(c, write);
    assert.equal(row(r, "design").phase.kind, "human-merge");
    const x = row(r, "generate");
    assert.equal(x.phase.kind, "early");
    assert.equal(x.phase.next, `${pr.url} ${waitsOn(design)}`);
  }
});

test("ES2.2, ES2.3: with landing: human, a failed lens or a change request on the prerequisite leaves the dependent waiting", () => {
  for (const fact of [
    { missing: [], failed: ["avoozl/lens/adversarial"] },
    { missing: [], changes: true },
  ] as Partial<PullFact>[]) {
    const { c } = waiting(
      { lenses: { adversarial: "lenses/adversarial.md" } },
      fact,
      { landing: "human", lenses: ["adversarial"] },
    );
    for (const write of [false, true])
      assert.equal(
        row(runPass(c, write), "generate").phase.kind,
        "prerequisites",
        JSON.stringify(fact),
      );
  }
});

test("ES2.3: a manual task waits on its prerequisite", () => {
  const { c, hub } = setup(
    spec([
      "- [ ] `design` Define union mapping",
      "  - Review the mapping.",
      "- [ ] `sign` Sign the mapping (**MANUAL**)",
      "  - The owner signs it.",
    ]),
  );
  c.policy = early();
  opened(c, hub, { design: {} });
  for (const write of [false, true])
    assert.equal(row(runPass(c, write), "sign").phase.kind, "prerequisites");
});

test("ES2.3: an authoring task on either side waits on its prerequisite", () => {
  const design = [
      "- [ ] `design` Define union mapping",
      "  - Review the mapping.",
    ],
    write = [
      "- [ ] `write` Write the [runtime](runtime.md) spec",
      "  - A reviewer can read it.",
    ];
  for (const [lines, prior, dependent] of [
    [[...design, ...write], "design", "write"],
    [[...write, ...design], "write", "design"],
  ] as const) {
    const { c, hub } = setup(spec([...lines]));
    assert.ok(c.plan.tasks.some((t) => t.authors?.length));
    c.policy = early();
    opened(c, hub, { [prior]: {} });
    for (const write of [false, true])
      assert.equal(
        row(runPass(c, write), dependent).phase.kind,
        "prerequisites",
        dependent,
      );
  }
});

test("ES2.3: a paused spec, or a stopped, held or steered task on either side, leaves the dependent waiting", () => {
  const paused = waiting();
  paused.hub.tickets[0].labels.push({ name: "spec:paused" });
  for (const write of [false, true])
    assert.equal(
      row(runPass(paused.c, write), "generate").phase.kind,
      "prerequisites",
    );
  for (const mark of [
    {
      steers: [
        {
          name: "alice",
          url: "https://github.com/test/sdk/pull/11#issuecomment-1",
        },
      ],
    },
    { held: { tasks: ["x"], at: "2026-01-01T12:00:00.000Z" } },
    {
      stopped: {
        comment: 1,
        url: "https://github.com/test/sdk/pull/11#issuecomment-2",
        at: "2026-01-01T12:00:00.000Z",
      },
    },
  ])
    for (const task of ["design", "generate"]) {
      const { c } = waiting();
      const snap = c.ledger.read(),
        state = structuredClone(snap.state);
      Object.assign((state.tasks[task] ??= {}), mark);
      c.ledger.save(snap, state, "base");
      const r = runPass(c, false);
      assert.equal(
        row(r, "generate").phase.kind,
        "prerequisites",
        `${task} ${JSON.stringify(mark)}`,
      );
      // The other dependent still starts early.
      if (task === "generate")
        assert.equal(row(r, "fixtures").phase.kind, "ready");
    }
});

/** `design`, then the `cache` spec's `cache-build` on `repo`, then `after`. */
function withCache(repo: string, after: string[] = []) {
  const parent = spec([
      "- [ ] `design` Define union mapping",
      "  - Review the mapping.",
      "- [ ] `cache` Include the [cache design](cache.md)",
      ...after,
    ]),
    cache = {
      name: "cache",
      exists: true,
      flat: true,
      files: {
        "cache.md": `---\nrepo: ${repo}\n---\n# Cache\n## Tasks\n- [ ] \`cache-build\` Build the cache\n  - It caches.\n`,
      },
    };
  const { c, hub } = setup(parent);
  c.plan = compile("mapping", [parent, cache]);
  assert.deepEqual(c.plan.diagnostics, []);
  c.approvals.cache = { ...c.approvals.mapping!, revision: revision(cache) };
  return { c, hub };
}

for (const [where, other] of [
  ["another base", { base: "release" }],
  ["another repository", { repository: "other/repo", shareTaskText: true }],
] as const)
  test(`ES2.1, ES2.4: a dependent that lands on ${where} waits on its prerequisite`, () => {
    const { c, hub } = withCache("rel");
    const on = sdk;
    c.policy = policy({
      ...settings,
      tasks: {},
      repositories: { sdk: on, rel: { ...on, ...other } },
    });
    opened(c, hub, { design: {} });
    for (const write of [false, true])
      assert.equal(
        row(runPass(c, write), "cache-build").phase.kind,
        "prerequisites",
      );
  });

test("ES1.4: a child spec's first task can start early on the parent's task", () => {
  const { c, hub } = withCache("sdk", [
    "- [ ] `fixtures` Write fixtures",
    "  - Fixtures compile.",
  ]);
  c.policy = early();
  const [design] = opened(c, hub, { design: {} });
  const r = runPass(c, false);
  const x = row(r, "cache-build");
  assert.equal(x.phase.kind, "ready");
  assert.match(x.phase.next, new RegExp(`^Start early on ${design.url}`));
  // fixtures waits on the child's task, which has no PR.
  assert.equal(row(r, "fixtures").phase.kind, "prerequisites");
  const w = runPass(c, true);
  started(c, w, "cache-build", design);
  assert.equal(row(w, "fixtures").phase.kind, "prerequisites");
});

test("ES2.3: a paused child spec's first task waits on the parent's task", () => {
  const { c, hub } = withCache("sdk");
  c.policy = early();
  opened(c, hub, { design: {} });
  const issue = hub.tickets.find((x) =>
    x.body?.includes("<!-- avoozl-spec:cache -->"),
  )!;
  issue.labels.push({ name: "spec:paused" });
  for (const write of [false, true]) {
    const r = runPass(c, write);
    assert.equal(row(r, "design").phase.kind, "checks");
    assert.equal(row(r, "cache-build").phase.kind, "prerequisites");
  }
});

test("ES1.3, ES2.5: eligibility stops at earlyClaims", () => {
  const capped = waiting({ earlyClaims: 1 });
  const r = runPass(capped.c, false);
  eligible(r, "generate", capped.design);
  const later = "Claim on the next bounded pass.";
  assert.equal(row(r, "fixtures").phase.next, later);
  // ES2.5: the early claim the writing pass makes still counts on later
  // passes, of both kinds.
  for (const write of [true, true, false]) {
    const w = runPass(capped.c, write);
    started(capped.c, w, "generate", capped.design);
    assert.equal(row(w, "fixtures").phase.kind, "ready");
    assert.equal(row(w, "fixtures").phase.next, later);
  }
  const none = waiting({ earlyClaims: 0 });
  for (const task of ["generate", "fixtures"])
    assert.equal(
      row(runPass(none.c, false), task).phase.next,
      "Claim on the next bounded pass.",
    );
});

/** Edits the stored state of `waiting`'s fixture, as a later pass reads it. */
function edit(c: Context, change: (tasks: Journal["tasks"]) => void) {
  const snap = c.ledger.read(),
    state = structuredClone(snap.state);
  change(state.tasks);
  c.ledger.save(snap, state, "base");
}

test("ES2.2: a prerequisite row other than checks, base-update, queued or landing leaves the dependent waiting", () => {
  // A green PR whose body closes the spec issue gets a `repair` row.
  const { c } = waiting({}, { missing: [], body: "Closes #1" });
  for (const write of [false, true]) {
    const r = runPass(c, write);
    assert.equal(row(r, "design").phase.kind, "repair");
    assert.equal(row(r, "generate").phase.kind, "prerequisites");
  }
});

test("ES2.2: a change request already sent for an older head leaves the dependent waiting", () => {
  const url = `https://github.com/${slug}/pull/11#pullrequestreview-1`;
  const { c } = waiting(
    {},
    {
      changes: true,
      sources: [{ kind: "review", name: "alice", head: "old", url }],
    },
  );
  edit(c, (tasks) => {
    const at = tasks.design.attempt!;
    at.repairs = {
      sent: {
        key: "sent",
        head: "old",
        at: c.now,
        attempt: at.assignment.attempt,
        sent: true,
        sources: [{ kind: "review", name: "alice", head: "old", url }],
      },
    };
  });
  for (const write of [false, true]) {
    const r = runPass(c, write);
    // GitHub keeps the review open on the new head, which waits on CI.
    assert.equal(row(r, "design").phase.kind, "checks");
    assert.equal(row(r, "generate").phase.kind, "prerequisites");
  }
});

test("ES2.2: a closed prerequisite PR leaves the dependent waiting", () => {
  const { c } = waiting({}, { open: false });
  for (const write of [false, true]) {
    const r = runPass(c, write);
    assert.equal(row(r, "design").phase.kind, "conflict");
    assert.equal(row(r, "generate").phase.kind, "prerequisites");
  }
});

test("ES2.1: a merged prerequisite PR whose landing waits on CI leaves the dependent waiting", () => {
  const { c, hub } = waiting(
    {},
    {
      open: false,
      merged: "2026-01-01T00:00:00Z",
      commit: "landed-head-design",
      contained: true,
    },
  );
  // CI still runs on the merged commit, so the landing isn't verified.
  const checks = hub.checks.bind(hub);
  hub.checks = (d, head) =>
    head === "landed-head-design"
      ? {
          ...checks(d, head),
          missing: ["test"],
          runs: [{ name: "test", status: "in_progress" }] as never,
        }
      : checks(d, head);
  for (const write of [false, true]) {
    const r = runPass(c, write);
    assert.equal(row(r, "design").phase.kind, "checks");
    assert.equal(row(r, "generate").phase.kind, "prerequisites");
  }
});

test("ES2.3: a held prerequisite that takes its base update leaves the dependent waiting", () => {
  const { c, hub } = waiting(
    {},
    { missing: [], incorporated: false, behind: true, baseHead: "next" },
  );
  hub.updateBranch = () => {};
  edit(c, (tasks) => {
    tasks.design.held = { tasks: ["landed"], at: c.now };
  });
  const r = runPass(c, true);
  assert.equal(row(r, "design").phase.kind, "base-update");
  assert.equal(row(r, "generate").phase.kind, "prerequisites");
});

test("ES2.1: a dependent with a stored attempt or a landing doesn't start early", () => {
  for (const mark of ["attempt", "finished"] as const) {
    const { c, design } = waiting();
    edit(c, (tasks) => {
      tasks.generate =
        mark === "attempt"
          ? {
              attempt: {
                ...structuredClone(tasks.design.attempt!),
                claim: undefined,
              },
            }
          : {
              finished: {
                task: "generate",
                repository: slug,
                head: "landed",
                commit: "landed",
                url: design.url,
                at: c.now,
              },
            };
    });
    assert.equal(
      row(runPass(c, false), "generate").phase.kind === "ready",
      false,
      mark,
    );
  }
});

// Each case below builds the prerequisite's state the way the pass and
// GitHub write it, then checks the dependent on both passes.
const waits = (c: Context, task = "generate") => {
  for (const write of [false, true])
    assert.equal(
      row(runPass(c, write), task).phase.kind,
      "prerequisites",
      `${task} write=${write}`,
    );
};

test("ES2.1: a claimed prerequisite with no PR yet leaves the dependent waiting", () => {
  const { c } = setup();
  c.policy = early();
  runPass(c, true);
  waits(c);
});

test("ES2.2: a failed lens on the prerequisite's head leaves the dependent waiting", () => {
  const { c } = waiting(
    { lenses: { adversarial: "lenses/adversarial.md" } },
    { missing: ["test"], failed: ["avoozl/lens/adversarial"] },
    { lenses: ["adversarial"] },
  );
  waits(c);
});

test("ES2.3: a manual prerequisite leaves the dependent waiting", () => {
  const { c } = setup(
    spec([
      "- [ ] `sign` Sign the mapping (**MANUAL**)",
      "  - The owner signs it.",
      "- [ ] `design` Define union mapping",
      "  - Review the mapping.",
    ]),
  );
  c.policy = early();
  runPass(c, true);
  waits(c, "design");
});

test("ES2.3: a paused epic leaves the dependent waiting", () => {
  const { c } = waiting();
  handoff(c, "pause");
  waits(c);
});

test("ES2.3: a stop command on the prerequisite's PR leaves the dependent waiting", () => {
  const { c, hub } = waiting();
  hub.command(11, "/avoozl stop design", "alice");
  for (const write of [true, false]) {
    const r = runPass(c, write);
    assert.equal(row(r, "design").phase.kind, "paused");
    assert.equal(row(r, "generate").phase.kind, "prerequisites");
  }
});

test("ES2.3: a steer on the prerequisite, waiting or in an open round, leaves the dependent waiting", () => {
  const { c, hub } = waiting();
  hub.command(11, "/avoozl steer design\nKeep one decoder.", "alice");
  // CS1.1: only a writing pass reads commands, so the claim that es-start
  // makes on a writing pass always sees the steer. That pass sends the
  // round, which stays open on this head for both passes after it.
  for (const write of [true, false, true]) {
    const r = runPass(c, write);
    assert.equal(row(r, "design").phase.kind, "repair");
    assert.equal(row(r, "generate").phase.kind, "prerequisites");
  }
});

test("ES2.3: a prerequisite whose conflict round isn't resolved leaves the dependent waiting", () => {
  const { c, hub, design } = waiting(
    {},
    {
      incorporated: false,
      behind: true,
      mergeable: false,
      baseHead: "next",
      missing: [],
    },
  );
  hub.resolution = () => false;
  hub.conflictPaths = () => ["src/default.ts"];
  assert.equal(row(runPass(c, true), "design").phase.kind, "repair");
  // The worker pushes a head that merges cleanly but posts no resolution.
  Object.assign(design, {
    head: "resolved",
    incorporated: true,
    behind: false,
    mergeable: true,
    pending: [],
    missing: ["test"],
  });
  for (const write of [false, true]) {
    const r = runPass(c, write);
    assert.equal(row(r, "design").phase.kind, "checks");
    assert.equal(row(r, "generate").phase.kind, "prerequisites");
  }
  // Once it resolves the round, the dependent can start.
  hub.resolution = () => true;
  eligible(runPass(c, false), "generate", design);
});

test("ES2.3: a prerequisite held by a revision that adds an inclusion above it leaves the dependent waiting", () => {
  const before = spec([
      "- [ ] `design` Define union mapping",
      "  - Review the mapping.",
      "- [ ] `generate` Generate unions",
      "  - The generator emits a union.",
    ]),
    after = spec([
      "- [ ] `cache` Include the [cache design](cache.md)",
      "- [ ] `design` Define union mapping",
      "  - Review the mapping.",
      "- [ ] `generate` Generate unions",
      "  - The generator emits a union.",
    ]),
    cache = {
      name: "cache",
      exists: true,
      flat: true,
      files: {
        "cache.md":
          "---\nrepo: sdk\n---\n# Cache\n## Tasks\n- [ ] `cache-build` Build the cache\n  - It caches.\n",
      },
    };
  const { c, hub } = setup(before);
  c.policy = early();
  opened(c, hub, { design: {} });
  eligible(runPass(c, false), "generate", hub.pulls.get(branch("design"))!);
  const later: Context = {
    ...c,
    plan: compile("mapping", [after, cache]),
    approvals: {
      mapping: {
        ...c.approvals.mapping!,
        sha: "revised",
        revision: revision(after),
      },
      cache: { ...c.approvals.mapping!, revision: revision(cache) },
    },
  };
  assert.deepEqual(later.plan.diagnostics, []);
  for (const write of [true, false]) {
    const r = runPass(later, write);
    assert.equal(row(r, "design").phase.kind, "prerequisites");
    assert.equal(row(r, "generate").phase.kind, "prerequisites");
  }
});

test("ES3.1, ES3.2, ES3.3: a writing pass claims an eligible task at the prerequisite PR's head and assigns it early", () => {
  const { c, hub, design } = waiting();
  const r = runPass(c, true);
  started(c, r, "generate", design);
  // The task branch starts at design's head.
  assert.equal(hub.branches.get(branch("generate")), design.head);
  const site = { specIssue: 1, task: "generate" };
  assert.equal(claims(hub, slug, site).current?.start, design.head);
  // The laptop session's assignment carries `early` and no unlanded
  // prerequisite, and its row says where the PR goes.
  const a = r.assignments.find((x) => x.task === "generate")!;
  assert.equal(a.early?.branch, branch("design"));
  assert.deepEqual(a.prerequisites, []);
  assert.equal(
    row(r, "generate").phase.next,
    `Push the claim branch and open its PR into ${branch("design")}.`,
  );
});

test("ES3.2: an early assignment lists the landings of its other prerequisites", () => {
  const { c, hub } = setup(
    spec([
      "- [ ] `pair` Build both halves (**PARALLEL**)",
      "  - [ ] `one` Build one",
      "    - One builds.",
      "  - [ ] `two` Build two",
      "    - Two builds.",
      "- [ ] `three` Join them",
      "  - They join.",
    ]),
  );
  c.policy = early();
  const [, two] = opened(c, hub, {
    one: {
      merged: now,
      open: false,
      contained: true,
      commit: "landed-one",
      missing: [],
    },
    two: {},
  });
  const r = runPass(c, true);
  assert.equal(row(r, "one").phase.kind, "done");
  started(c, r, "three", two, "two");
  const a = c.ledger.read().state.tasks.three!.attempt!.assignment;
  assert.deepEqual(
    a.prerequisites.map((p) => [p.task, p.head]),
    [["one", "head-one"]],
  );
});

/**
 * ES3: `generate` and `fixtures` are claimed early on design's PR #11, and
 * generate's PR #12 targets design's branch. GitHub lists a PR by its head
 * branch and base, so it binds only through that base.
 */
function stacked(
  fact: Partial<PullFact> = {},
  over = {},
  repo = {},
  prior: Partial<PullFact> = {},
) {
  const { c } = setup(),
    hub = new GateForge();
  Object.assign(c, { hub, ledger: new Ledger(hub, slug, c.plan.name) });
  c.policy = early(over, repo);
  const [design] = opened(c, hub, { design: prior });
  runPass(c, true);
  const pr = prOf("generate", 12, fact);
  hub.pulls.set(branch("generate"), pr);
  hub.bases.set(12, branch("design"));
  const reads = baseAware(hub);
  return { c, hub, design, pr, reads };
}

/**
 * generate's PRs, rebuilds included, target `base()`, design's branch by
 * default. As GitHub.observe, a read into another base finds none, and a
 * bound read throws. Returns the reads, as `<branch> into <base>`.
 */
function baseAware(hub: Forge, base = () => branch("design")) {
  const reads: string[] = [],
    observe = hub.observe.bind(hub),
    rebuilds = hub.rebuilds.bind(hub),
    // ES5.1: PRs a landed prerequisite's watch moved to main.
    moved = new Set<number>(),
    baseOf = (b: string) =>
      moved.has(hub.pulls.get(b)?.number ?? 0) ? "main" : base(),
    off = (d: { base: string }, b: string) =>
      b.startsWith(branch("generate")) && d.base !== baseOf(b);
  hub.observe = ((...args: Parameters<Forge["observe"]>) => {
    const [d, b, , binding] = args;
    reads.push(`${b} into ${d.base}`);
    if (off(d, b) && binding)
      throw Error("PR destination changed during observation.");
    return off(d, b) ? null : observe(...args);
  }) as Forge["observe"];
  hub.rebuilds = (d, b) => (off(d, b) ? [] : rebuilds(d, b));
  hub.openPull = (_repo, b) => {
    const p = hub.pulls.get(b);
    if (!p?.open) return null;
    const on = b.startsWith(branch("generate")) ? baseOf(b) : "main";
    return { number: p.number, url: p.url, head: p.head, base: on };
  };
  hub.retarget = (_repo, number) => void moved.add(number);
  return reads;
}
const waitsOn = (design: PullFact) =>
  `targets ${branch("design")}. It lands after design's ${design.url} lands on main.`;

test("ES3.4, ES3.5, ES8.2: a PR into the prerequisite's branch binds to the task with row early, and the gate posts pending with [pass: early]", () => {
  const { c, hub, design, pr, reads } = stacked();
  for (const write of [false, true]) {
    reads.length = 0;
    const x = row(runPass(c, write), "generate");
    assert.equal(x.phase.kind, "early");
    assert.equal(x.phase.next, `${pr.url} ${waitsOn(design)}`);
    assert.equal(x.phase.head, pr.head);
    assert.equal(x.pullUrl, pr.url);
    // ES8.2: one read of the stacked PR, and design's PR only for its row.
    assert.deepEqual(
      reads.filter((r) => r.startsWith(branch("generate"))),
      [`${branch("generate")} into ${branch("design")}`],
    );
    assert.deepEqual(
      reads.filter((r) => r.startsWith(branch("design"))),
      [`${branch("design")} into main`],
    );
  }
  const [v] = new Evaluation(gate(c)).run([12]);
  assert.equal(v.state, "pending");
  assert.equal(v.pass, "early");
  assert.equal(v.task, "generate");
  assert.ok(v.posted);
  const posted = hub.posts.at(-1)!;
  assert.ok(posted.startsWith(`${pr.head} pending early: ${pr.url} `), posted);
  assert.ok(posted.endsWith(" [pass: early]"), posted);
  // A PR into design's branch that no task holds isn't the gate's.
  hub.others.push({ ...other(13, "x"), base: { ref: branch("design") } });
  assert.equal(new Evaluation(gate(c)).verdict(13), null);
});

test("ES6.3: the gate keeps a stacked PR pending when its row would fail it", () => {
  const { c } = stacked({ failed: ["test"], missing: [] });
  assert.equal(row(runPass(c, true), "generate").phase.kind, "repair");
  const v = new Evaluation(gate(c)).verdict(12)!;
  assert.equal(v.state, "pending");
  assert.match(v.reason, /^repair: /);
});

test("ES6.1, ES8.2: a stacked PR with every check passing gets no landing and no auto-merge, and a person's auto-merge goes off once", () => {
  const { c, hub, design, pr } = stacked({ missing: [] });
  hub.gate = true;
  const generate = () =>
    hub.autoMerges.filter((x) => x.includes(pr.id!) && x.startsWith("disarm"));
  for (const write of [true, false]) {
    const x = row(runPass(c, write), "generate");
    assert.equal(x.phase.kind, "early");
    assert.equal(x.phase.next, `${pr.url} ${waitsOn(design)}`);
  }
  assert.ok(!hub.autoMerges.some((x) => x.includes(pr.id!)));
  assert.equal(pr.merged, null);
  const at = () => c.ledger.read().state.tasks.generate?.attempt;
  assert.equal(at()?.armed, undefined);
  // The pass agrees with the gate's pending, so it asks for no gate run.
  hub.gates.set(pr.head, "pending");
  runPass(c, true);
  assert.equal(at()?.gate, undefined);
  // design's PR, which isn't stacked, keeps the auto-merge the pass armed.
  assert.equal(design.autoMerge, true);
  // A person turns auto-merge on. A read-only pass leaves it.
  pr.autoMerge = true;
  runPass(c, false);
  assert.deepEqual(generate(), []);
  const w = runPass(c, true);
  assert.deepEqual(generate(), [`disarm ${pr.id}`]);
  assert.ok(w.actions.includes("Turned off auto-merge for generate"));
  assert.equal(pr.autoMerge, false);
  runPass(c, true);
  assert.deepEqual(generate(), [`disarm ${pr.id}`]);
  // GitHub refuses, and the pass goes on.
  pr.autoMerge = true;
  hub.disarmMerge = () => {
    throw new GitHubHttpError(422, "not allowed");
  };
  const refused = runPass(c, true);
  assert.ok(
    refused.actions.includes(
      "GitHub refused to turn off auto-merge for generate: not allowed",
    ),
  );
  assert.equal(row(refused, "generate").phase.kind, "early");
});

test("ES6.1: a stacked PR is no candidate for the destination's branch updater", () => {
  const { c, design } = stacked({ baseHead: "head-design" });
  design.baseHead = "base";
  c.policy = { ...c.policy, workflowBranchUpdates: ["sdk"] };
  const candidates: UpdateCandidate[] = [];
  const r = runPass(
    { ...c, onUpdateCandidate: (u) => candidates.push(u) },
    false,
  );
  assert.equal(row(r, "generate").phase.kind, "early");
  assert.deepEqual(
    candidates.map((u) => u.number),
    [11],
  );
});

test("ES6.2: a stacked PR merged into the prerequisite's branch gives a conflict row naming both PRs and no landing", () => {
  const { c, design, pr } = stacked({ missing: [] });
  Object.assign(pr, {
    merged: now,
    open: false,
    contained: true,
    commit: "landed-head-generate",
  });
  for (const write of [true, false]) {
    const r = runPass(c, write),
      x = row(r, "generate");
    assert.equal(x.phase.kind, "conflict");
    assert.equal(
      x.phase.next,
      `${pr.url} merged into ${branch("design")}, not main. Reconcile it with design's ${design.url}.`,
    );
    assert.equal(x.notice, "conflict");
    assert.ok(!r.actions.some((a) => a.startsWith("Verified")));
    assert.equal(c.ledger.read().state.tasks.generate?.finished, undefined);
  }
});

test("ES3.4: a stacked PR's rebuild into the prerequisite's branch is the task's PR", () => {
  const { c, hub, design, pr } = stacked();
  pr.open = false;
  const rebuilt = prOf("generate", 13);
  hub.pulls.set(`${branch("generate")}-2`, rebuilt);
  const x = row(runPass(c, true), "generate");
  assert.equal(x.phase.kind, "early");
  assert.equal(x.phase.next, `${rebuilt.url} ${waitsOn(design)}`);
});

/**
 * ES3.4: a remote worker holds `generate`, claimed early on design's PR
 * #11, and names its stacked PR #12 by URL, as for a PR it publishes from
 * a fork. Reads check the base as GitHub.observe does. `calls` lists the
 * worker operations with their stop reasons. A lookup of a task in `ended`
 * finds its run ended its turn.
 */
function remoteStacked(over = {}, repo = {}, fact: Partial<PullFact> = {}) {
  const { c, hub, design } = waiting(over, fact, repo);
  delete c.session;
  const url = `https://github.com/${slug}/pull/12`,
    calls: string[] = [],
    ended = new Set<string>();
  c.worker = {
    call: (op, a, _run, _round, _review, stop) => {
      calls.push(
        `${op} ${a.task}${stop ? ` ${stop.reason}` : ""}${stop?.waiting ? ` ${stop.waiting.join(",")}` : ""}`,
      );
      return {
        state:
          op === "lookup" && ended.has(a.task) ? "not-started" : "accepted",
        id: `run-${a.task}`,
        ...(op === "lookup" && a.task === "generate" ? { pullUrl: url } : {}),
      };
    },
  };
  runPass(c, true);
  const pr = prOf("generate", 12);
  hub.pulls.set(branch("generate"), pr);
  hub.commits.set(pr.head, {
    sha: pr.head,
    tree: { sha: "tree" },
    parents: [{ sha: design.head }],
    message: "work",
  });
  const bases: string[] = [];
  hub.published = (d, u) => {
    assert.equal(u, url);
    bases.push(d.base);
    return {
      number: 12,
      repo: slug,
      branch: branch("generate"),
      head: pr.head,
    };
  };
  baseAware(hub);
  const aware = hub.observe.bind(hub);
  hub.observe = ((...args: Parameters<Forge["observe"]>) =>
    args[1] === branch("generate") && !args[3]
      ? null
      : aware(...args)) as Forge["observe"];
  return { c, hub, design, pr, bases, calls, ended };
}

test("ES3.4: a remote worker's stacked PR is bound with the prerequisite's branch as its base", () => {
  const { c, hub, bases } = remoteStacked();
  // The bound read on this pass and the next take design's branch as base.
  for (const _ of [1, 2]) {
    const r = runPass(c, true);
    assert.deepEqual(bases, [branch("design")]);
    assert.equal(row(r, "generate").phase.kind, "early");
    const read = new Ledger(hub, slug, c.plan.name).read();
    assert.equal(read.state.tasks.generate?.attempt?.published?.number, 12);
  }
});

/** A revision that puts `schema` between design and build. */
const withSchema = (c: Context) =>
  revise(c, (text) =>
    text.replace(
      "- [ ] `build`",
      "- [ ] `schema` Define the schema\n  - The schema parses.\n- [ ] `build`",
    ),
  );

test("CS7.2, ES3.4: a stop and a resume on a local stacked PR are read there", () => {
  const { c, hub, pr } = stacked();
  hub.command(12, "/avoozl stop generate", "alice");
  assert.equal(row(runPass(c, true), "generate").phase.kind, "paused");
  hub.command(12, "/avoozl resume generate", "alice");
  runPass(c, true);
  const x = row(runPass(c, true), "generate");
  assert.equal(x.phase.kind, "early");
  assert.equal(x.pullUrl, pr.url);
});

test("CS7.2, ES3.4: a stopped remote task's bound stacked PR is read by its base", () => {
  const { c, hub } = remoteStacked();
  runPass(c, true);
  hub.command(12, "/avoozl stop generate", "alice");
  for (const _ of [1, 2])
    assert.equal(row(runPass(c, true), "generate").phase.kind, "paused");
});

test("IF1, IF2, ES3.4: a hold for a prerequisite a revision adds reads the bound stacked PR by its base and stops the run", () => {
  const { c, calls } = remoteStacked();
  runPass(c, true);
  const x = row(runPass(withSchema(c), true), "generate");
  assert.equal(x.phase.kind, "prerequisites");
  assert.match(x.phase.next, /^Waits for verified landings of schema\./);
  assert.ok(calls.includes("stop generate prerequisite schema"), calls.join());
});

test("ES3.4: a changed task text releases the claim after reading its bound stacked PR by its base", () => {
  const { c, hub } = remoteStacked();
  runPass(c, true);
  // No work past the start: the branch and PR head are its start.
  hub.ahead.clear();
  const later = revise(c, (text) =>
    text.replace(
      "The generator emits a union.",
      "The generator emits a tagged union.",
    ),
  );
  const r = runPass(later, true);
  assert.notEqual(row(r, "generate").phase.kind, "configuration");
  assert.ok(
    r.actions.includes("Released generate for its changed task text"),
    r.actions.join(),
  );
});

test("ES3.4: a changed destination reads the bound stacked PR by its base", () => {
  const { c } = remoteStacked();
  runPass(c, true);
  c.policy = early({}, { checks: ["test", "lint"] });
  const x = row(runPass(c, true), "generate");
  assert.equal(x.phase.kind, "approval");
  assert.equal(
    x.phase.next,
    "Reconcile the changed assignment with its existing claim.",
  );
});

test("ES6.1: a writing pass turns off a person's auto-merge on a stopped or held stacked PR", () => {
  const off = (hub: Forge, pr: PullFact) =>
    hub.autoMerges.filter((x) => x === `disarm ${pr.id}`).length;
  const stopped = stacked();
  stopped.hub.command(12, "/avoozl stop generate", "alice");
  runPass(stopped.c, true);
  stopped.pr.autoMerge = true;
  assert.equal(row(runPass(stopped.c, true), "generate").phase.kind, "paused");
  assert.equal(off(stopped.hub, stopped.pr), 1);
  const held = stacked();
  runPass(held.c, true);
  held.pr.autoMerge = true;
  const x = row(runPass(withSchema(held.c), true), "generate");
  assert.equal(x.phase.kind, "prerequisites");
  assert.equal(off(held.hub, held.pr), 1);
});

test("ES3.1: a merge of the task branch into the base before its prerequisite's landing recovers nothing", () => {
  const { c, hub } = waiting();
  runPass(c, true);
  // The state lost its attempt, the branch is gone, and its PR into main
  // merged while design hasn't landed.
  edit(c, (tasks) => {
    delete tasks.generate;
  });
  hub.branches.delete(branch("generate"));
  hub.pulls.set(
    branch("generate"),
    prOf("generate", 20, {
      merged: now,
      open: false,
      contained: true,
      commit: "landed-20",
      missing: [],
    }),
  );
  for (const write of [true, false]) {
    const x = row(runPass(c, write), "generate");
    assert.notEqual(x.phase.kind, "configuration", x.phase.next);
    assert.notEqual(x.phase.kind, "done");
  }
});

test("ES3.4: a local holder's PR into the base from an early task's branch isn't adopted", () => {
  const { c, hub } = waiting();
  runPass(c, true);
  baseAware(hub);
  const aware = hub.observe.bind(hub);
  // PR #20 targets main, so a read into design's branch finds none.
  hub.observe = ((...args: Parameters<Forge["observe"]>) =>
    args[1] === branch("generate") && args[0].base === branch("design")
      ? args[3]
        ? (() => {
            throw Error("PR destination changed during observation.");
          })()
        : null
      : aware(...args)) as Forge["observe"];
  const into = prOf("generate", 20, { head: "head-20" });
  hub.pulls.set(branch("generate"), into);
  hub.open = [
    {
      number: 20,
      url: into.url,
      repo: "driver/sdk",
      branch: branch("generate"),
      head: into.head,
      author: "driver",
    },
  ];
  for (const _ of [1, 2]) {
    const x = row(runPass(c, true), "generate");
    assert.equal(x.phase.kind, "conflict");
    assert.match(x.phase.next, /is from the task's branch, but @driver holds/);
  }
  const at = c.ledger.read().state.tasks.generate?.attempt;
  assert.equal(at?.published, undefined);
});

test("RC2.2, ES3.4: a removed early task names its stacked PR as its work", () => {
  const { c, hub, pr } = stacked();
  runPass(c, true);
  hub.taskPulls = ((d: { base: string }) =>
    d.base === branch("design")
      ? [
          {
            number: 12,
            url: pr.url,
            repo: slug,
            branch: branch("generate"),
            head: pr.head,
            author: "driver",
          },
        ]
      : []) as Forge["taskPulls"];
  // The revision drops the build group, with generate and fixtures.
  const later = revise(c, (text) =>
    text.replace(/- \[ \] `build`[^]*?(?=- \[ \] `release`)/, ""),
  );
  assert.deepEqual(later.plan.diagnostics, []);
  const wait = runPass(later, false).waits.find((w) => w.task === "generate");
  assert.match(wait?.phase.next ?? "", new RegExp(`has work in ${pr.url}\\.`));
});

test("GP9.3, ES3.4: the gate answers a command on a stacked PR", () => {
  const { c, hub, pr } = stacked();
  runPass(c, true);
  const stop = hub.post(12, "/avoozl stop generate", "bob");
  hub.asApp = true;
  const { answers } = answer(new Evaluation(gate(c)), {});
  hub.asApp = false;
  assert.deepEqual(answers, [
    { url: `${pr.url}#issuecomment-${stop.id}`, word: "stop" },
  ]);
});

test("ES6.1: an early start doesn't adopt the task branch's PR into the base, which can't land before its prerequisite", () => {
  for (const gated of [true, false]) {
    const { c, hub } = waiting();
    hub.gate = gated;
    // A person pushed generate's branch and opened green PR #20 into main.
    const into = prOf("generate", 20, { head: "head-20", missing: [] });
    hub.pulls.set(branch("generate"), into);
    hub.branches.set(branch("generate"), into.head);
    hub.open = [
      {
        number: 20,
        url: into.url,
        repo: slug,
        branch: branch("generate"),
        head: into.head,
        author: "driver",
      },
    ];
    for (const _ of [1, 2, 3]) {
      const x = row(runPass(c, true), "generate");
      assert.ok(
        !["landing", "human-merge"].includes(x.phase.kind),
        x.phase.kind,
      );
    }
    assert.equal(into.merged, null, `gate ${gated}`);
    assert.ok(
      !hub.autoMerges.some((m) => m.includes(into.id!)),
      `gate ${gated}`,
    );
  }
});

test("ES3.1: an early claim isn't held for its own prerequisite, but is for one a revision adds", () => {
  const { c, design } = stacked();
  assert.equal(row(runPass(c, true), "generate").phase.kind, "early");
  const later = revise(c, (text) =>
    text.replace(
      "- [ ] `build`",
      "- [ ] `schema` Define the schema\n  - The schema parses.\n- [ ] `build`",
    ),
  );
  const x = row(runPass(later, true), "generate");
  assert.equal(x.phase.kind, "prerequisites");
  assert.match(x.phase.next, /^Waits for verified landings of schema\./);
  assert.ok(design.open);
});

/** A revision that puts `schema` beside design, so generate waits on both. */
const withPrep = (c: Context) =>
  revise(c, (text) =>
    text.replace(
      "- [ ] `design` Define union mapping\n  - Review the mapping.\n",
      "- [ ] `prep` Prepare (**PARALLEL**)\n  - [ ] `design` Define union mapping\n    - Review the mapping.\n  - [ ] `schema` Define the schema\n    - The schema parses.\n",
    ),
  );
/** schema's PR #30, merged into main. */
const schemaLands = (hub: Forge) =>
  hub.pulls.set(
    branch("schema"),
    prOf("schema", 30, {
      merged: now,
      open: false,
      contained: true,
      commit: "landed-schema",
      missing: [],
    }),
  );

test("IF4.5, ES3.4, ES6.1: when a hold for an added prerequisite ends, the stacked PR takes its prerequisite's branch, not the base's line", () => {
  for (const workflow of [true, false]) {
    const { c, hub, design, pr } = stacked(
      {},
      // One early claim, which the claim after the hold takes again.
      { earlyClaims: 1, ...(workflow && { workflowBranchUpdates: ["sdk"] }) },
    );
    runPass(c, true);
    const later = withPrep(c);
    assert.deepEqual(later.plan.diagnostics, []);
    const held = row(runPass(later, true), "generate");
    assert.equal(held.phase.kind, "prerequisites");
    // ES3.1: it isn't held for design, which it started on.
    assert.match(held.phase.next, /^Waits for verified landings of schema\./);
    assert.deepEqual(c.ledger.read().state.tasks.generate?.held?.tasks, [
      "schema",
    ]);
    // schema's PR lands, and design's branch moves past #12's head.
    schemaLands(hub);
    Object.assign(pr, {
      behind: true,
      incorporated: false,
      baseHead: "moved-design",
      mergeable: true,
      missing: [],
    });
    const updates: number[] = [],
      candidates: UpdateCandidate[] = [];
    hub.updateBranch = (_repo, number) => void updates.push(number);
    // ES4.1, ES8.2: design's row hasn't read moved-design, and then reads a
    // failed check there, so the hold stays with no update.
    const wait = (next: string) => {
      const x = row(runPass(later, true), "generate");
      assert.equal(x.phase.kind, "early");
      assert.equal(x.phase.next, `schema landed. ${pr.url} ${next}`);
      assert.deepEqual(updates, [], `workflow ${workflow}`);
    };
    wait(
      `takes ${branch("design")} at moved-design once design's required checks pass on that head.`,
    );
    // ES4.3
    Object.assign(design, { head: "moved-design", failed: ["test"] });
    wait(
      `waits for design's repair of test on ${design.url} before taking ${branch("design")}.`,
    );
    // design's checks pass on moved-design. GitHub's merge waits on the gate.
    hub.gate = true;
    Object.assign(design, { failed: [], missing: [] });
    for (const _ of [1, 2, 3]) {
      const r = runPass(
        { ...later, onUpdateCandidate: (u) => candidates.push(u) },
        true,
      );
      assert.equal(row(r, "schema").phase.kind, "done");
      const x = row(r, "generate");
      assert.equal(x.phase.kind, "base-update", `workflow ${workflow}`);
      assert.match(
        x.phase.next,
        new RegExp(`^Requested a merge of ${branch("design")} at moved-design`),
      );
    }
    assert.deepEqual(updates, [12], `workflow ${workflow}`);
    assert.ok(!candidates.some((u) => u.number === 12), `workflow ${workflow}`);
    assert.equal(design.open, true);
    // GitHub merges design's branch in and design's PR head moves. The
    // hold ends, and the next claim resumes the kept branch at its start.
    Object.assign(pr, {
      head: "updated-12",
      behind: false,
      incorporated: true,
    });
    design.head = "moved-design";
    const released = runPass(later, true);
    assert.ok(
      released.actions.includes("Released generate after schema landed"),
      released.actions.join(),
    );
    assert.ok(released.actions.includes("Claimed generate"));
    const a = new Ledger(hub, slug, c.plan.name).read().state.tasks.generate
      ?.attempt?.assignment;
    assert.equal(a?.early?.task, "design");
    assert.equal(a?.start, "head-design");
    assert.equal(a?.early?.head, a?.start);
    const x = row(runPass(later, true), "generate");
    assert.equal(x.phase.kind, "early");
    assert.equal(x.pullUrl, pr.url);
  }
});

test("ES7.1, ES7.3: a hold for an added prerequisite goes on while the prerequisite it started on can't take an early start", () => {
  const { c, hub, design, pr } = stacked({}, { earlyClaims: 1 });
  runPass(c, true);
  const later = withPrep(c);
  assert.equal(
    row(runPass(later, true), "generate").phase.kind,
    "prerequisites",
  );
  const claim = () =>
    new Ledger(hub, slug, c.plan.name).read().state.tasks.generate;
  const first = claim()?.attempt?.claim;
  schemaLands(hub);
  Object.assign(pr, { behind: false, incorporated: true, missing: [] });
  // design gets a review requesting changes, so the hold moves onto it.
  design.changes = true;
  const moved = runPass(later, true);
  assert.ok(!moved.actions.some((a) => a.startsWith("Released generate")));
  const x = row(moved, "generate");
  assert.equal(x.phase.kind, "prerequisites", x.phase.next);
  assert.match(x.phase.next, /fell back: a review requests changes\./);
  assert.deepEqual(claim()?.held?.tasks, ["design"]);
  assert.equal(claim()?.attempt?.claim, first);
  // The review is dismissed, but design's head lacks its reviews, so it
  // can't carry an early start yet and the hold goes on.
  Object.assign(design, { changes: false, reviewed: false });
  for (const _ of [1, 2]) {
    const r = runPass(later, true);
    assert.ok(!r.actions.some((a) => a.startsWith("Released generate")));
    assert.equal(
      row(r, "generate").phase.next,
      "Waits for design to land or be ready again.",
    );
    assert.equal(claim()?.attempt?.claim, first);
  }
  design.reviewed = true;
  const back = runPass(later, true);
  assert.ok(
    back.actions.includes("Released generate after design is ready again"),
    back.actions.join(),
  );
  assert.ok(back.actions.includes("Claimed generate"), back.actions.join());
  assert.equal(claim()?.attempt?.assignment.early?.task, "design");
});

test("IF2.2, ES3.1: a remote early run held for an added prerequisite is told it waits only on that one", () => {
  const { c, calls } = remoteStacked();
  runPass(c, true);
  const x = row(runPass(withPrep(c), true), "generate");
  assert.equal(x.phase.kind, "prerequisites");
  assert.deepEqual(
    calls.filter((x) => x.startsWith("stop generate")),
    ["stop generate prerequisite schema"],
  );
});

/** generate's claim by @bob's session, posted just before this pass's own. */
function race(c: Context, hub: Forge, start?: string) {
  hub.beforeComment = (body) => {
    if (!body.includes('"task":"generate"')) return;
    hub.beforeComment = undefined;
    const issue = c.ledger.read().state.specIssues.mapping.number!;
    const mine = parseState<Record<string, unknown>>(body, "claim")!;
    hub.post(
      issue,
      `Claimed \`generate\` by @bob, generation 1.\n${stateBlock(
        { ...mine, session: "two", attempt: "rival", ...(start && { start }) },
        "claim",
      )}`,
      "bob",
    );
  };
}
/** The live claims that start at `head`, by task. */
const startingAt = (hub: Forge, head: string) =>
  hub
    .claimComments()
    .map((x) => parseState<{ task: string; start: string }>(x.body, "claim")!)
    .filter((x) => x.start === head)
    .map((x) => x.task);

test("ES1.3, ES2.5: an early claim another session wins at the same head keeps its slot", () => {
  const { c, hub, design } = waiting({ earlyClaims: 1 });
  race(c, hub);
  for (const _ of [1, 2]) {
    const r = runPass(c, true);
    assert.equal(
      row(r, "fixtures").phase.next,
      "Claim on the next bounded pass.",
    );
    // Only @bob's generate claim starts at design's head.
    assert.deepEqual(startingAt(hub, design.head), ["generate"]);
  }
  assert.equal(c.ledger.read().state.tasks.fixtures?.attempt, undefined);
});

test("ES2.5: an early claim lost to a claim from another start frees its slot", () => {
  const { c, hub, design } = waiting({ earlyClaims: 1 });
  // @bob's session claimed generate from the base, not early.
  race(c, hub, "base");
  const r = runPass(c, true);
  assert.equal(row(r, "generate").phase.kind, "conflict");
  assert.equal(row(r, "fixtures").phase.kind, "running");
  assert.deepEqual(startingAt(hub, design.head), ["fixtures"]);
});

test("ES2.5: a lost race for a claim that isn't early frees no early slot", () => {
  // solo has no prerequisite, and second waits only on first's PR.
  const { c, hub } = setup(
    spec([
      "- [ ] `prep` Prepare (**PARALLEL**)",
      "  - [ ] `solo` Build solo",
      "    - Solo builds.",
      "  - [ ] `chain` Build the chain",
      "    - [ ] `first` Build first",
      "      - First builds.",
      "    - [ ] `second` Build second",
      "      - Second builds.",
    ]),
  );
  c.policy = early({ earlyClaims: 0, maxClaims: 1 });
  const one = runPass(c, true);
  assert.equal(row(one, "first").phase.kind, "running");
  assert.equal(row(one, "solo").phase.kind, "ready");
  hub.pulls.set(branch("first"), prOf("first", 11));
  // @bob's session claims solo from an older base just before this one.
  hub.beforeComment = (body) => {
    if (!body.includes('"task":"solo"')) return;
    hub.beforeComment = undefined;
    const issue = c.ledger.read().state.specIssues.mapping.number!;
    const mine = parseState<Record<string, unknown>>(body, "claim")!;
    hub.post(
      issue,
      `Claimed \`solo\` by @bob, generation 1.\n${stateBlock(
        { ...mine, session: "two", attempt: "rival", start: "older" },
        "claim",
      )}`,
      "bob",
    );
  };
  const r = runPass(c, true);
  assert.equal(row(r, "solo").phase.kind, "conflict");
  const x = row(r, "second");
  assert.equal(x.phase.kind, "ready");
  assert.equal(x.phase.next, "Claim on the next bounded pass.");
});

/** design's PR, or its rebuild, merges into main. */
const merges = (p: PullFact) =>
  Object.assign(p, {
    merged: now,
    open: false,
    contained: true,
    commit: "landed-design",
    missing: [],
  });
/**
 * ES7, §D8: `generate` runs remotely, claimed early on design's PR #11, with
 * its stacked PR #12 bound. Every case changes design the way GitHub and a
 * pass write it.
 */
function bound(over = {}, repo = {}, fact: Partial<PullFact> = {}) {
  const s = remoteStacked(over, repo, fact);
  assert.equal(row(runPass(s.c, true), "generate").phase.kind, "early");
  const st = () => s.c.ledger.read().state.tasks.generate!;
  return {
    ...s,
    st,
    claim: st().attempt!.claim,
    stops: () => s.calls.filter((x) => x.startsWith("stop generate")),
  };
}
type Bound = ReturnType<typeof bound>;
/** ES7.3: `p` lands design while generate is held and its run ended. Returns the next claim's assignment. */
function lands(s: Bound, p: PullFact) {
  merges(p);
  s.ended.add("generate");
  const r = runPass(s.c, true);
  assert.equal(row(r, "design").phase.kind, "done");
  assert.ok(r.actions.includes("Released generate after design landed"));
  assert.ok(r.actions.includes("Claimed generate"));
  const a = s.st().attempt!.assignment;
  assert.equal(a.branch, branch("generate"));
  return a;
}
/** ES7.1, ES7.2: generate is held on design for `why`, and keeps its claim, branch and PR. */
function heldOn(
  s: Bound,
  r: ReturnType<typeof runPass>,
  why: RegExp,
  { closed = false, stored = true } = {},
) {
  const x = row(r, "generate");
  assert.equal(x.phase.kind, "prerequisites", x.phase.next);
  const said = `design's ${s.design.url} fell back: `;
  assert.ok(x.phase.next.startsWith(said), x.phase.next);
  const [reason, rest] = x.phase.next.slice(said.length).split(". Waits ");
  assert.match(reason, why);
  assert.ok(rest?.startsWith("for design to land or be ready again."), rest);
  assert.equal(x.pullUrl, s.pr.url);
  assert.equal(x.phase.head, closed ? undefined : s.pr.head);
  // A paused epic or a read-only pass stores no hold.
  if (stored) assert.deepEqual(s.st().held?.tasks, ["design"]);
  assert.equal(s.st().attempt?.claim, s.claim);
  assert.equal(s.st().attempt?.published?.number, 12);
  assert.ok(s.hub.branches.has(branch("generate")));
  return x;
}
const lensed = [
  { lenses: { adversarial: "lenses/adversarial.md" } },
  { lenses: ["adversarial"] },
] as const;

const fallbacks: [string, RegExp, (s: Bound) => void, ...unknown[]][] = [
  [
    "a review requesting changes",
    /^a review requests changes$/,
    (s) => void (s.design.changes = true),
  ],
  [
    "a failed lens",
    /^avoozl\/lens\/adversarial failed$/,
    (s) => void (s.design.failed = ["avoozl/lens/adversarial"]),
    ...lensed,
  ],
  [
    "a steer",
    /^a steer waits for it$/,
    (s) => void s.hub.command(11, "/avoozl steer design\nOne decoder.", "bob"),
  ],
  [
    "a stop",
    /\/pull\/11#issuecomment-\d+ stopped it$/,
    (s) => void s.hub.command(11, "/avoozl stop design", "bob"),
  ],
  [
    "a paused spec",
    /^it is paused$/,
    (s) => void s.hub.tickets[0].labels.push({ name: "spec:paused" }),
  ],
];
for (const [name, why, fall, over, repo] of fallbacks)
  test(`ES7.1, ES7.2: ${name} on the prerequisite holds the early task with one stop`, () => {
    const s = bound(over as object, repo as object);
    fall(s);
    for (const write of [true, true, false]) {
      const x = heldOn(s, runPass(s.c, write), why);
      assert.equal(x.notice, null);
    }
    assert.deepEqual(s.stops(), ["stop generate prerequisite design"]);
  });

test("ES7.1: a paused epic shows the early task held on its prerequisite and writes nothing", () => {
  const s = bound();
  handoff(s.c, "pause");
  for (const write of [true, false])
    heldOn(s, runPass(s.c, write), /^it is paused$/, { stored: false });
  assert.deepEqual(s.stops(), []);
});

test("ES7.1: a steer handled on the prerequisite's PR but not yet sent holds the early task", () => {
  const s = bound();
  edit(s.c, (tasks) => {
    tasks.design.steers = [{ name: "bob", url: `${s.design.url}#c-1` }];
  });
  heldOn(s, runPass(s.c, false), /^a steer waits for it$/, { stored: false });
});

for (const end of ["a new head", "a closed round"] as const)
  test(`ES7.1, ES7.3: a steering round on the prerequisite holds the early task until ${end}`, () => {
    const { c, hub, design, pr } = stacked();
    hub.command(11, "/avoozl steer design\nOne decoder.", "bob");
    for (const _ of [1, 2]) {
      const r = runPass(c, true);
      assert.equal(row(r, "design").phase.kind, "repair");
      const x = row(r, "generate");
      assert.equal(x.phase.kind, "prerequisites");
      assert.match(x.phase.next, /fell back: a steer waits for it\./);
    }
    const tasks = c.ledger.read().state.tasks;
    assert.equal(tasks.design.steers, undefined);
    const round = Object.values(tasks.design.attempt!.repairs!)[0];
    assert.equal(round.sources?.[0].kind, "comment");
    // The worker pushes for the steer, or a remote lookup closed the round.
    if (end === "a new head") design.head = "steered-design";
    else
      edit(c, (t) => {
        const at = t.design.attempt!;
        at.repairs![round.key].closed = c.now;
        at.repair = at.repairs![round.key];
      });
    const r = runPass(c, true);
    assert.ok(
      r.actions.includes("Released generate after design is ready again"),
      r.actions.join(),
    );
    assert.ok(r.actions.includes("Claimed generate"));
    assert.equal(row(runPass(c, true), "generate").pullUrl, pr.url);
  });

test("ES2.2, ES7.1, §D4: an early claim made while the prerequisite's lens was pending is held with one stop when that lens fails", () => {
  const s = bound(...lensed, {
    missing: ["test", "avoozl/lens/adversarial"],
  });
  assert.equal(s.st().attempt!.assignment.early?.head, s.design.head);
  Object.assign(s.design, {
    missing: [],
    failed: ["avoozl/lens/adversarial"],
  });
  for (const write of [true, true, false])
    heldOn(s, runPass(s.c, write), /^avoozl\/lens\/adversarial failed$/);
  assert.deepEqual(s.stops(), ["stop generate prerequisite design"]);
});

test("ES4.3, ES7.1, §D4: a failed check or a new head on the prerequisite holds nothing", () => {
  const s = bound(...lensed);
  // The lens passed, and the required check failed.
  Object.assign(s.design, { failed: ["test"], missing: [] });
  for (const write of [true, false]) {
    const r = runPass(s.c, write);
    assert.equal(row(r, "design").phase.kind, "repair");
    assert.equal(row(r, "generate").phase.kind, "early");
  }
  s.design.head = "repaired-design";
  Object.assign(s.design, { failed: [], missing: ["test"] });
  assert.equal(row(runPass(s.c, true), "generate").phase.kind, "early");
  assert.deepEqual(s.stops(), []);
  assert.equal(s.st().held, undefined);
});

test("ES7.1: a hold on the prerequisite holds the early task", () => {
  const s = bound();
  // A revision puts `pre` ahead of design, which holds design's claim.
  const later = revise(s.c, (text) =>
    text.replace(
      "- [ ] `design`",
      "- [ ] `pre` Prepare the mapping\n  - It prepares.\n- [ ] `design`",
    ),
  );
  const r = runPass(later, true);
  assert.equal(row(r, "design").phase.kind, "prerequisites");
  heldOn({ ...s, c: later }, r, /^it is held$/);
  assert.deepEqual(s.stops(), ["stop generate prerequisite design"]);
});

test("ES7.1: a release of the prerequisite's claim holds the early task", () => {
  const s = bound();
  const site = { specIssue: 1, task: "design" };
  // A writer releases design's claim on the spec issue.
  releaseClaim(s.hub, slug, site, claims(s.hub, slug, site).current!);
  for (const write of [true, false])
    heldOn(s, runPass(s.c, write), /^its claim was released$/);
  assert.deepEqual(s.stops(), ["stop generate prerequisite design"]);
});

test("ES7.1: a prerequisite released and claimed again on the same pass holds the early task", () => {
  const s = bound();
  // design's text changes before any work past its start, so the pass
  // releases its claim and claims it again for the new text.
  const later = revise(s.c, (text) =>
    text.replace("Review the mapping.", "Review the tagged mapping."),
  );
  const r = runPass(later, true);
  assert.ok(r.actions.includes("Released design for its changed task text"));
  assert.ok(r.actions.includes("Claimed design"), r.actions.join());
  heldOn({ ...s, c: later }, r, /^its claim was released$/);
});

test("ES7.1: a released prerequisite with no new claim keeps the early task held", () => {
  const s = bound();
  // The assignee changes, so the released claim isn't taken again here.
  s.hub.tickets[0].assignees = [{ login: "bob" }];
  const later = revise(s.c, (text) =>
    text.replace("Review the mapping.", "Review the tagged mapping."),
  );
  for (const _ of [1, 2]) {
    const r = runPass(later, true);
    assert.equal(later.ledger.read().state.tasks.design?.attempt, undefined);
    heldOn({ ...s, c: later }, r, /^its claim was released$/);
  }
  assert.deepEqual(s.stops(), ["stop generate prerequisite design"]);
});

test("ES7.3: the hold ends on a fresh claim that keeps the branch and PR once the prerequisite is ready again", () => {
  const s = bound();
  s.design.changes = true;
  heldOn(s, runPass(s.c, true), /^a review requests changes$/);
  // The review is dismissed while the run still works.
  s.design.changes = false;
  const busy = row(runPass(s.c, true), "generate");
  assert.equal(
    busy.phase.next,
    "design is ready again. Waits for its worker to stop.",
  );
  assert.equal(s.st().attempt?.claim, s.claim);
  s.ended.add("generate");
  const r = runPass(s.c, true);
  assert.ok(
    r.actions.includes("Released generate after design is ready again"),
  );
  assert.ok(r.actions.includes("Claimed generate"));
  assert.ok(r.actions.includes("Restarted generate"), r.actions.join());
  // The PR stays on the same branch, so nothing edits it.
  assert.ok(
    !r.actions.some((x) => /^(Moved|Reopened) /.test(x)),
    r.actions.join(),
  );
  const a = s.st().attempt!.assignment;
  assert.notEqual(s.st().attempt?.claim, s.claim);
  assert.equal(a.generation, 2);
  assert.equal(a.branch, branch("generate"));
  assert.equal(a.start, s.design.head);
  assert.deepEqual(a.early, {
    task: "design",
    branch: branch("design"),
    head: s.design.head,
    url: s.design.url,
  });
  assert.equal(s.st().held, undefined);
  s.ended.clear();
  const x = row(runPass(s.c, true), "generate");
  assert.equal(x.phase.kind, "early");
  assert.equal(x.pullUrl, s.pr.url);
});

test("ES7.3: a hold the prerequisite's landing ends keeps the stacked PR on the next claim", () => {
  const s = bound();
  s.hub.command(11, "/avoozl steer design\nOne decoder.", "bob");
  heldOn(s, runPass(s.c, true), /^a steer waits for it$/);
  // design's PR merges with its branch kept, and generate's run ended.
  const a = lands(s, s.design);
  // ES5.1, ES5.4: the next claim keeps #12, which moves to main in the same
  // pass, so the claim is no longer early.
  assert.equal(a.early, undefined);
  assert.equal(s.st().attempt?.stacked, undefined);
  s.ended.clear();
  assert.equal(row(runPass(s.c, true), "generate").pullUrl, s.pr.url);
});

test("ES7.4, ES7.5: a prerequisite PR closed with its branch deleted holds the early task with a notice, and the next attempt opens a PR from the kept branch", () => {
  const s = bound();
  // design's PR is closed and its branch deleted, so GitHub closes #12.
  s.design.open = false;
  s.hub.branches.delete(branch("design"));
  s.pr.open = false;
  for (const write of [true, false]) {
    const x = heldOn(s, runPass(s.c, write), /^it closed unmerged$/, {
      closed: true,
    });
    assert.equal(x.notice, "prerequisite closed");
    assert.ok(
      x.phase.next.includes(
        `Reopen or rebuild ${s.design.url}, or release generate.`,
      ),
    );
    assert.equal(x.phase.head, undefined);
  }
  // A person rebuilds design on its `-2` branch, which GitHub reports as
  // conflicting, so it can't carry an early start, and it lands.
  const rebuilt = prOf("design", 21, {
    branch: `${branch("design")}-2`,
    mergeable: false,
  });
  s.hub.pulls.set(`${branch("design")}-2`, rebuilt);
  const open = heldOn(s, runPass(s.c, true), /\/pull\/21 rebuilds it$/, {
    closed: true,
  });
  assert.equal(open.notice, null);
  const a = lands(s, rebuilt);
  assert.equal(a.early, undefined);
  assert.ok(s.hub.branches.has(branch("generate")));
  // The new run opens a PR from the same branch, into main.
  assert.ok(s.calls.includes("dispatch generate"), s.calls.join());
  assert.equal(a.existingHead, s.hub.branches.get(branch("generate")));
});

test("ES7.1: a landed prerequisite the task started on doesn't hold it, even while its spec is paused", () => {
  const s = bound();
  merges(s.design);
  assert.equal(row(runPass(s.c, true), "design").phase.kind, "done");
  // A revision adds schema beside design, and the spec is paused.
  const later = withPrep(s.c);
  s.hub.tickets[0].labels.push({ name: "spec:paused" });
  const x = row(runPass(later, true), "generate");
  assert.equal(x.phase.kind, "prerequisites");
  assert.match(x.phase.next, /^Waits for verified landings of schema\. /);
  assert.ok(!x.phase.next.includes("fell back"), x.phase.next);
  assert.deepEqual(later.ledger.read().state.tasks.generate?.held?.tasks, [
    "schema",
  ]);
});

test("IF3.4, ES7.1: the gate keeps a stacked PR held for its prerequisite pending", () => {
  const { c, hub, pr } = stacked();
  hub.command(11, "/avoozl stop design", "bob");
  const x = row(runPass(c, true), "generate");
  assert.equal(x.phase.kind, "prerequisites");
  assert.match(x.phase.next, /Commit your work, push it to /);
  const [v] = new Evaluation(gate(c)).run([12]);
  assert.equal(v.state, "pending");
  assert.equal(v.pass, "prerequisites");
  assert.ok(hub.posts.at(-1)!.startsWith(`${pr.head} pending prerequisites`));
});

test("ES2.5, ES7.3: a claim after a hold that keeps its stacked PR still counts toward earlyClaims", () => {
  const { c, hub } = setup(
    spec([
      "- [ ] `prep` Prepare (**PARALLEL**)",
      "  - [ ] `chain` Build the chain",
      "    - [ ] `design` Define union mapping",
      "      - Review the mapping.",
      "    - [ ] `generate` Generate unions",
      "      - The generator emits a union.",
      "  - [ ] `pair` Build the pair",
      "    - [ ] `first` Build first",
      "      - First builds.",
      "    - [ ] `second` Build second",
      "      - Second builds.",
    ]),
  );
  c.policy = early({ earlyClaims: 1 });
  const [design] = opened(c, hub, { design: {} });
  // generate starts early on design's PR #11 and opens #12 into its branch.
  started(c, runPass(c, true), "generate", design);
  const pr = prOf("generate", 12);
  hub.pulls.set(branch("generate"), pr);
  baseAware(hub);
  // first's PR #13 waits only on CI, so second could start early on it.
  hub.pulls.set(branch("first"), prOf("first", 13));
  const capped = (r: ReturnType<typeof runPass>) =>
    assert.equal(
      row(r, "second").phase.next,
      "Claim on the next bounded pass.",
    );
  hub.command(11, "/avoozl steer design\nOne decoder.", "bob");
  const held = runPass(c, true);
  assert.equal(row(held, "generate").phase.kind, "prerequisites");
  capped(held);
  // design lands with its branch kept, and the next claim keeps #12.
  // ES5.4: GitHub refuses to move #12 to main, so it still targets design's
  // branch and the claim still counts.
  hub.retarget = () => {
    throw new GitHubHttpError(422, "Base is locked");
  };
  merges(design);
  const r = runPass(c, true);
  assert.ok(r.actions.includes("Released generate after design landed"));
  assert.ok(r.actions.includes("Claimed generate"));
  const tasks = c.ledger.read().state.tasks;
  assert.equal(tasks.generate?.attempt?.stacked?.task, "design");
  assert.equal(tasks.generate?.attempt?.stacked?.moved, now);
  capped(r);
  assert.equal(tasks.second?.attempt, undefined);
  // The next pass still counts it.
  capped(runPass(c, true));
});

/**
 * ES7.3, ES7.4: `generate`, claimed early by this laptop session on
 * design's PR #11, has stacked PR #12 into design's branch. A PATCH of #12
 * moves its base or reopens it, as GitHub does, and `edits` lists them.
 * `timeline` holds #12's closes, reopens, merges and base branch
 * deletions, which GitHub.baseClosed reads; `reads` counts those reads.
 */
function restack() {
  const { c, hub, design } = waiting();
  started(c, runPass(c, true), "generate", design);
  const pr = prOf("generate", 12);
  hub.pulls.set(branch("generate"), pr);
  const base = { now: branch("design") },
    edits: unknown[] = [],
    timeline: Timeline = [],
    reads = { timeline: 0 },
    api = hub.api.bind(hub);
  baseAware(hub, () => base.now);
  hub.api = (<T>(endpoint: string, method = "GET", input?: unknown): T => {
    if (endpoint === "graphql" && JSON.stringify(input).includes("BASE_REF")) {
      reads.timeline++;
      assert.equal(
        (input as { variables: { number: number } }).variables.number,
        12,
      );
      return timelineAnswer(timeline, input) as T;
    }
    if (method !== "PATCH" || !endpoint.endsWith("/pulls/12"))
      return api<T>(endpoint, method, input);
    const edit = input as { base?: string; state?: string };
    edits.push(edit);
    if (edit.base) base.now = edit.base;
    if (edit.state === "open") pr.open = true;
    return null as T;
  }) as Forge["api"];
  assert.equal(row(runPass(c, true), "generate").phase.kind, "early");
  const st = () => c.ledger.read().state.tasks.generate!;
  const kept = hub.branches.get(branch("design"))!;
  return {
    c,
    hub,
    design,
    pr,
    base,
    edits,
    st,
    timeline,
    reads,
    /** A person closes #12 at `minute`. */
    closes(minute: number) {
      pr.open = false;
      timeline.push({ __typename: "ClosedEvent", createdAt: at(minute) });
    },
    /**
     * design's PR #11 closes and its branch goes at `minute`, which closes
     * an open #12 too. With `first`, GitHub lists that close first.
     */
    goes(minute: number, first = false) {
      design.open = false;
      hub.branches.delete(branch("design"));
      const gone = {
          __typename: "BaseRefDeletedEvent",
          createdAt: at(minute),
          baseRefName: branch("design"),
        },
        closed = { __typename: "ClosedEvent", createdAt: at(minute) };
      if (!pr.open) return void timeline.push(gone);
      pr.open = false;
      timeline.push(...(first ? [closed, gone] : [gone, closed]));
    },
    /** A person restores design's branch and reopens #11. */
    back() {
      hub.branches.set(branch("design"), kept);
      design.open = true;
    },
  };
}

test("ES7.3, ES8.3: a rebuild of the prerequisite that can carry an early start ends the hold, and the stacked PR moves onto it once", () => {
  const { c, hub, design, pr, edits, st } = restack();
  const first = st().attempt!.claim;
  // design's PR #11 closes with its branch kept, and #21 rebuilds it.
  design.open = false;
  const rebuilt = prOf("design", 21, {
    branch: `${branch("design")}-2`,
    draft: true,
  });
  hub.pulls.set(`${branch("design")}-2`, rebuilt);
  // A draft rebuild can't carry an early start, so the hold goes on.
  for (const _ of [1, 2]) {
    const x = row(runPass(c, true), "generate");
    assert.equal(x.phase.kind, "prerequisites");
    assert.match(x.phase.next, /\/pull\/21 rebuilds it\./);
    assert.equal(st().attempt?.claim, first);
  }
  assert.deepEqual(edits, []);
  // #21 is ready and waits only on CI.
  rebuilt.draft = false;
  const r = runPass(c, true);
  assert.ok(
    r.actions.includes(`Moved ${pr.url} onto ${branch("design")}-2`),
    r.actions.join(),
  );
  assert.ok(
    r.actions.includes("Released generate after design is ready again"),
  );
  assert.ok(r.actions.includes("Claimed generate"));
  const a = st().attempt!.assignment;
  assert.equal(a.branch, branch("generate"));
  assert.deepEqual(a.early, {
    task: "design",
    branch: `${branch("design")}-2`,
    head: a.start,
    url: rebuilt.url,
  });
  for (const _ of [1, 2]) {
    const x = row(runPass(c, true), "generate");
    assert.equal(x.phase.kind, "early");
    assert.equal(x.pullUrl, pr.url);
  }
  assert.deepEqual(edits, [{ base: `${branch("design")}-2` }]);
});

test("ES7.4: a stacked PR GitHub closed is reopened on the kept branch once its prerequisite's branch and PR are back", () => {
  const s = restack();
  // design's PR #11 closes with its branch kept, which holds generate.
  s.design.open = false;
  assert.equal(
    row(runPass(s.c, true), "generate").notice,
    "prerequisite closed",
  );
  // Later design's branch goes, and GitHub closes #12.
  s.goes(2);
  runPass(s.c, true);
  assert.equal(s.reads.timeline, 0);
  s.back();
  const r = runPass(s.c, true);
  assert.ok(r.actions.includes(`Reopened ${s.pr.url}`), r.actions.join());
  assert.ok(r.actions.includes("Claimed generate"));
  assert.equal(s.st().attempt?.assignment.branch, branch("generate"));
  for (const _ of [1, 2]) {
    const y = row(runPass(s.c, true), "generate");
    assert.equal(y.phase.kind, "early", y.phase.next);
    assert.equal(y.pullUrl, s.pr.url);
  }
  assert.equal(s.pr.open, true);
  assert.deepEqual(s.edits, [{ state: "open" }]);
  // ES8.1: one timeline read, when the hold ended.
  assert.equal(s.reads.timeline, 1);
});

test("ES7.4: GitHub's close in the same second as the base branch's deletion counts as GitHub's in either order", () => {
  const s = restack();
  s.goes(2, true);
  runPass(s.c, true);
  s.back();
  const r = runPass(s.c, true);
  assert.ok(r.actions.includes(`Reopened ${s.pr.url}`), r.actions.join());
});

test("ES7.4: GitHub's refusal to reopen a stacked PR is reported", () => {
  const s = restack();
  s.goes(2);
  runPass(s.c, true);
  s.back();
  const api = s.hub.api.bind(s.hub);
  s.hub.api = (<T>(endpoint: string, method = "GET", input?: unknown): T => {
    if (method === "PATCH" && endpoint.endsWith("/pulls/12"))
      throw new GitHubHttpError(422, "base branch missing");
    return api<T>(endpoint, method, input);
  }) as Forge["api"];
  const r = runPass(s.c, true);
  assert.ok(
    r.actions.includes(
      `GitHub refused to edit ${s.pr.url}: base branch missing`,
    ),
    r.actions.join(),
  );
  assert.ok(r.actions.includes("Claimed generate"));
  // The closed PR then waits on a person.
  assert.equal(
    row(runPass(s.c, true), "generate").phase.next,
    "Inspect the closed, unmerged PR.",
  );
});

test("ES7.3, ES7.4: a ready rebuild first holds the early task, then ends the hold, and a stacked PR GitHub closed is left for a new PR from the kept branch", () => {
  const s = restack();
  // design's PR #11 closes, its branch goes, GitHub closes #12, and a
  // ready rebuild #21 opens on `-2`.
  s.goes(2);
  const rebuilt = prOf("design", 21, { branch: `${branch("design")}-2` });
  s.hub.pulls.set(`${branch("design")}-2`, rebuilt);
  const held = row(runPass(s.c, true), "generate");
  assert.equal(held.phase.kind, "prerequisites");
  assert.match(held.phase.next, /\/pull\/21 rebuilds it\./);
  assert.deepEqual(s.st().held?.tasks, ["design"]);
  const r = runPass(s.c, true);
  assert.ok(
    r.actions.includes("Released generate after design is ready again"),
  );
  assert.ok(r.actions.includes("Claimed generate"), r.actions.join());
  const a = s.st().attempt!.assignment;
  assert.equal(a.branch, branch("generate"));
  assert.equal(a.early?.branch, `${branch("design")}-2`);
  // #12 targets the deleted branch, so it is neither moved nor reopened, and
  // the worker opens a PR from the same branch into the rebuild's branch.
  const x = row(runPass(s.c, true), "generate");
  assert.equal(x.phase.kind, "running");
  assert.match(x.phase.next, new RegExp(`into ${branch("design")}-2\\.$`));
  assert.deepEqual(s.edits, []);
  // ES8.1: a rebuild on another branch needs no timeline read.
  assert.equal(s.reads.timeline, 0);
  assert.ok(s.hub.branches.has(branch("generate")));
});

test("IF3.5, ES7.4: a stacked PR merged during the hold isn't reopened", () => {
  const s = restack();
  s.design.changes = true;
  assert.equal(row(runPass(s.c, true), "generate").phase.kind, "prerequisites");
  // A person merges #12 into design's branch, then design's PR closes and
  // its branch goes.
  Object.assign(s.pr, { merged: now, open: false, contained: true });
  s.timeline.push({ __typename: "MergedEvent", createdAt: at(1) });
  s.design.changes = false;
  s.goes(2);
  // IF3.5: a merge during the hold is no landing, and a person reconciles it.
  assert.equal(row(runPass(s.c, true), "generate").phase.kind, "conflict");
  s.back();
  for (const _ of [1, 2]) runPass(s.c, true);
  assert.deepEqual(s.edits, []);
});

for (const end of ["a new head", "a closed round"] as const)
  test(`ES7.1: a steering round on the prerequisite that ended by ${end} before the early claim holds nothing`, () => {
    const { c, hub, design } = waiting();
    hub.command(11, "/avoozl steer design\nOne decoder.", "bob");
    assert.equal(row(runPass(c, true), "generate").phase.kind, "prerequisites");
    const round = Object.values(
      c.ledger.read().state.tasks.design.attempt!.repairs!,
    )[0];
    if (end === "a new head") design.head = "steered-design";
    else
      edit(c, (t) => {
        const at = t.design.attempt!;
        at.repairs![round.key].closed = c.now;
        at.repair = at.repairs![round.key];
      });
    started(c, runPass(c, true), "generate", design);
    for (const _ of [1, 2])
      assert.equal(row(runPass(c, true), "generate").phase.kind, "running");
    assert.equal(c.ledger.read().state.tasks.generate?.held, undefined);
  });

test("ES7.3: a running worker held on a prerequisite that isn't ready again is told it waits for that prerequisite", () => {
  const s = bound();
  s.design.changes = true;
  heldOn(s, runPass(s.c, true), /^a review requests changes$/);
  // The review is dismissed, but design's head lacks its reviews.
  Object.assign(s.design, { changes: false, reviewed: false });
  assert.equal(
    row(runPass(s.c, true), "generate").phase.next,
    "Waits for design to land or be ready again.",
  );
});

/**
 * IF3.1, ES7.3: design moves to a head #12 lacks, with `fact`, and that
 * head lacks its reviews, so design can't carry an early start. Two passes
 * of `c` send #12 no update and say generate waits for design.
 */
function waitsUnready(
  c: Context,
  { hub, design, pr }: { hub: Forge; design: PullFact; pr: PullFact },
  fact: Partial<PullFact> = {},
) {
  Object.assign(design, {
    changes: false,
    reviewed: false,
    head: "moved-design",
    missing: [],
    ...fact,
  });
  Object.assign(pr, {
    behind: true,
    incorporated: false,
    baseHead: "moved-design",
    mergeable: true,
    missing: [],
  });
  const updates: number[] = [];
  hub.updateBranch = (_repo, number) => void updates.push(number);
  for (const _ of [1, 2]) {
    const x = row(runPass(c, true), "generate");
    assert.equal(x.phase.kind, "prerequisites");
    assert.equal(x.phase.next, "Waits for design to land or be ready again.");
  }
  assert.deepEqual(updates, []);
}

test("IF3.1, ES7.3: a held stacked PR behind a prerequisite that isn't ready again gets no update", () => {
  const s = restack();
  s.design.changes = true;
  assert.equal(row(runPass(s.c, true), "generate").phase.kind, "prerequisites");
  // design's checks passed on its new head.
  waitsUnready(s.c, s);
});

/**
 * ES4: design's PR #11 moved to head-design-2, where only its adversarial
 * lens is pending, and generate's stacked PR #12 doesn't hold that head.
 * `updates` lists each update-branch call as `<PR> <expected head>`.
 */
const adversarial = "avoozl/lens/adversarial";
function following(fact: Partial<PullFact> = {}, repo = {}) {
  const s = stacked(
    {},
    { lenses: { adversarial: "lenses/adversarial.md" } },
    { lenses: ["adversarial"], ...repo },
  );
  s.hub.files.set("lenses/adversarial.md", "Break the change.\n");
  Object.assign(s.design, { head: "head-design-2", missing: [adversarial] });
  Object.assign(s.pr, {
    behind: true,
    incorporated: false,
    baseHead: "head-design-2",
    mergeable: true,
    missing: [],
    ...fact,
  });
  const updates: string[] = [];
  s.hub.updateBranch = (_repo, number, head) =>
    void updates.push(`${number} ${head}`);
  return { ...s, updates };
}
const takes = (pr: PullFact, at: string) =>
  `${pr.url} takes ${branch("design")} at ${at} once design's required checks pass on that head.`;

test("ES4.1, ES8.3: a prerequisite head whose checks other than lenses passed gives the stacked PR one update, and the same heads give none", () => {
  const { c, pr, updates } = following();
  const read = row(runPass(c, false), "generate");
  assert.equal(read.phase.kind, "base-update");
  assert.equal(
    read.phase.next,
    `Merge ${branch("design")} at head-design-2 into ${pr.url} on a writing pass.`,
  );
  assert.deepEqual(updates, []);
  for (const _ of [1, 2]) {
    const x = row(runPass(c, true), "generate");
    assert.equal(x.phase.kind, "base-update");
    assert.equal(
      x.phase.next,
      `Requested a merge of ${branch("design")} at head-design-2 into ${pr.url}; required checks rerun on the new head.`,
    );
  }
  assert.deepEqual(updates, ["12 head-generate"]);
  // GitHub merged design's branch in, so the new head waits as `early`.
  Object.assign(pr, { head: "updated-12", behind: false, incorporated: true });
  const x = row(runPass(c, true), "generate");
  assert.equal(x.phase.kind, "early");
  assert.deepEqual(updates, ["12 head-generate"]);
});

test("ES4.1: a check other than a lens still pending on the prerequisite's head gives no update", () => {
  const { c, design, pr, updates } = following();
  design.missing = ["test", adversarial];
  for (const write of [true, false]) {
    const x = row(runPass(c, write), "generate");
    assert.equal(x.phase.kind, "early");
    assert.equal(x.phase.next, takes(pr, "head-design-2"));
  }
  assert.deepEqual(updates, []);
});

test("ES4.1, ES8.2: a prerequisite branch head that design's row didn't read gives no update", () => {
  // design's branch moved past the PR head its row read.
  const { c, pr, updates } = following({ baseHead: "head-design-3" });
  const x = row(runPass(c, true), "generate");
  assert.equal(x.phase.kind, "early");
  assert.equal(x.phase.next, takes(pr, "head-design-3"));
  assert.deepEqual(updates, []);
});

test("ES4.3: a failed check on the prerequisite's head gives no update and no conflict round, and the row waits for its repair", () => {
  for (const fact of [
    {},
    { mergeable: false },
    { behind: false, incorporated: true },
  ]) {
    const { c, design, pr, updates } = following(fact);
    design.failed = ["test"];
    const r = runPass(c, true),
      x = row(r, "generate");
    assert.equal(x.phase.kind, "early", JSON.stringify(fact));
    assert.equal(
      x.phase.next,
      `${pr.url} waits for design's repair of test on ${design.url}${pr.incorporated ? "" : ` before taking ${branch("design")}`}.`,
    );
    assert.deepEqual(updates, []);
    assert.ok(!r.actions.some((a) => /conflict round/.test(a)), r.actions[0]);
    const at = c.ledger.read().state.tasks.generate?.attempt;
    assert.deepEqual(at?.repairs, undefined);
  }
});

test("ES4.3: a failed check on the prerequisite's head doesn't stop a remote early run", () => {
  const { c, hub, design, pr, calls } = remoteStacked();
  runPass(c, true);
  Object.assign(design, {
    head: "head-design-2",
    missing: [],
    failed: ["test"],
  });
  Object.assign(pr, {
    behind: true,
    incorporated: false,
    baseHead: "head-design-2",
    mergeable: true,
    missing: [],
  });
  const updates: number[] = [];
  hub.updateBranch = (_repo, number) => void updates.push(number);
  calls.length = 0;
  for (const _ of [1, 2]) {
    const x = row(runPass(c, true), "generate");
    assert.equal(x.phase.kind, "early");
    assert.match(x.phase.next, /waits for design's repair of test/);
  }
  assert.deepEqual(
    calls.filter((x) => /^(stop|repair|dispatch) generate/.test(x)),
    [],
  );
  assert.deepEqual(updates, []);
});

test("ES4.2: a conflict with the prerequisite's branch sends one conflict round, and a push that still conflicts shows conflict", () => {
  const { c, hub, pr, updates } = following({ mergeable: false });
  hub.conflictPaths = (_repo, base, head) => {
    assert.equal(base, "head-design-2");
    assert.equal(head, pr.head);
    return ["src/union.ts"];
  };
  const first = runPass(c, true);
  assert.equal(row(first, "generate").phase.kind, "repair");
  assert.ok(first.actions.includes("Requested a conflict round for generate"));
  const second = runPass(c, true);
  assert.equal(row(second, "generate").phase.kind, "repair");
  assert.ok(!second.actions.some((a) => /conflict round/.test(a)));
  const repairs = Object.values(
    c.ledger.read().state.tasks.generate!.attempt!.repairs!,
  );
  assert.equal(repairs.length, 1);
  assert.deepEqual(repairs[0].sources, [
    {
      kind: "conflict",
      name: branch("design"),
      head: "head-generate",
      base: "head-design-2",
      paths: ["src/union.ts"],
      url: pr.url,
    },
  ]);
  assert.deepEqual(updates, []);
  // BU4: the worker's push still doesn't merge design's branch cleanly.
  pr.head = "pushed-12";
  const x = row(runPass(c, true), "generate");
  assert.equal(x.phase.kind, "conflict");
  assert.ok(
    x.phase.next.startsWith(
      `${pr.url} at pushed-12 doesn't merge ${branch("design")} at head-design-2 cleanly. The conflict round's push still doesn't merge cleanly.`,
    ),
    x.phase.next,
  );
  assert.equal(x.notice, "conflict");
  assert.deepEqual(updates, []);
});

test("ES4.4: a stacked head that holds the prerequisite's branch gets its lens review while the prerequisite's checks run", () => {
  const { c, design, pr } = following({
    behind: false,
    incorporated: true,
    missing: [adversarial],
  });
  design.missing = ["test", adversarial];
  const r = runPass(c, true),
    x = row(r, "generate");
  assert.equal(x.phase.kind, "early");
  assert.equal(x.phase.next, `${pr.url} ${waitsOn(design)}`);
  const reviews = r.reviews.filter((v) => v.task === "generate");
  assert.deepEqual(
    reviews.map((v) => [v.lens, v.pullUrl, v.head]),
    [["adversarial", pr.url, pr.head]],
  );
  assert.ok(!pr.autoMerge);
});

test("ES4.3, ES7.1: a failed lens on the prerequisite's head gives no update, and holds the task", () => {
  const { c, design, updates } = following();
  Object.assign(design, { missing: [], failed: [adversarial] });
  for (const write of [true, false]) {
    const x = row(runPass(c, write), "generate");
    assert.equal(x.phase.kind, "prerequisites");
    assert.ok(
      x.phase.next.startsWith(
        `design's ${design.url} fell back: ${adversarial} failed.`,
      ),
      x.phase.next,
    );
  }
  assert.deepEqual(updates, []);
});

test("ES4.3, ES4.4: a stacked head that holds the prerequisite's branch gets its lens review while the prerequisite's check is failed", () => {
  const { c, design, pr } = following({
    behind: false,
    incorporated: true,
    missing: [adversarial],
  });
  design.failed = ["test"];
  const r = runPass(c, true),
    x = row(r, "generate");
  assert.equal(x.phase.kind, "early");
  assert.equal(
    x.phase.next,
    `${pr.url} waits for design's repair of test on ${design.url}.`,
  );
  assert.deepEqual(
    r.reviews
      .filter((v) => v.task === "generate")
      .map((v) => [v.lens, v.pullUrl, v.head]),
    [["adversarial", pr.url, pr.head]],
  );
});

test("ES4.3, ES4.4: a stacked head behind the prerequisite's branch gets its lens review while the prerequisite's check is failed or pending, with no update", () => {
  for (const [check, next] of [
    [
      { failed: ["test"] },
      (pr: PullFact, design: PullFact) =>
        `${pr.url} waits for design's repair of test on ${design.url} before taking ${branch("design")}.`,
    ],
    [
      { missing: ["test", adversarial] },
      (pr: PullFact) => takes(pr, "head-design-2"),
    ],
  ] as const) {
    const { c, design, pr, updates } = following({
      missing: [adversarial],
      mergeable: false,
    });
    Object.assign(design, check);
    const r = runPass(c, true),
      x = row(r, "generate");
    assert.equal(x.phase.kind, "early");
    assert.equal(x.phase.next, next(pr, design));
    assert.deepEqual(
      r.reviews
        .filter((v) => v.task === "generate")
        .map((v) => [v.lens, v.pullUrl, v.head]),
      [["adversarial", pr.url, "head-generate"]],
    );
    assert.deepEqual(updates, []);
    assert.ok(!r.actions.some((a) => /conflict round/.test(a)));
  }
});

test("ES4.1, ES4.3: the prerequisite's avoozl/gate, pending or failed, doesn't hold the update", () => {
  for (const check of [
    { missing: ["avoozl/gate", adversarial] },
    { missing: [adversarial], failed: ["avoozl/gate"] },
  ]) {
    const { c, design, updates } = following(
      {},
      { checks: ["test", "avoozl/gate"] },
    );
    Object.assign(design, check);
    const x = row(runPass(c, true), "generate");
    assert.equal(x.phase.kind, "base-update", JSON.stringify(check));
    assert.deepEqual(updates, ["12 head-generate"]);
  }
});

test("ES4.3, ES7.3: a task held on its prerequisite waits for it to be ready again even while that prerequisite's new head failed a check", () => {
  const s = restack();
  s.design.changes = true;
  assert.equal(row(runPass(s.c, true), "generate").phase.kind, "prerequisites");
  waitsUnready(s.c, s, { failed: ["test"] });
});

test("IF3.1, ES7.3: a hold that ended for its other prerequisites sends no update while the one it started on isn't ready", () => {
  const s = stacked({}, { earlyClaims: 1 });
  runPass(s.c, true);
  const later = withPrep(s.c);
  assert.equal(
    row(runPass(later, true), "generate").phase.kind,
    "prerequisites",
  );
  schemaLands(s.hub);
  waitsUnready(later, s);
});

/** ES7.4: #12's timeline items, as GitHub.baseClosed reads them. */
type Timeline = {
  __typename: string;
  createdAt: string;
  baseRefName?: string;
}[];
const at = (minute: number) =>
  `2026-01-01T12:${String(minute).padStart(2, "0")}:00Z`;
/**
 * GitHub's answer to `input`'s timeline query, as GitHub gives it: only the
 * item types it asks for, with only the fields its fragments name.
 */
function timelineAnswer(nodes: Timeline, input: unknown) {
  const { query } = input as { query: string },
    types = /itemTypes:\s*\[([^\]]*)\]/.exec(query)?.[1].split(/[\s,]+/) ?? [],
    item = (t: string) => t.replace(/(?<!^)[A-Z]/g, "_$&").toUpperCase(),
    fields = (t: string) =>
      new RegExp(`\\.\\.\\. on ${t} \\{([^}]*)\\}`)
        .exec(query)?.[1]
        .trim()
        .split(/\s+/) ?? [];
  return {
    data: {
      repository: {
        pullRequest: {
          timelineItems: {
            nodes: nodes
              .filter((n) => types.includes(item(n.__typename)))
              .map((n) =>
                Object.fromEntries(
                  Object.entries(n).filter(
                    ([k]) =>
                      k === "__typename" || fields(n.__typename).includes(k),
                  ),
                ),
              ),
          },
        },
      },
    },
  };
}
/** The hold ends on a new claim, which finds #12 closed for a person. */
function staysClosed(s: ReturnType<typeof restack>) {
  s.back();
  s.design.changes = false;
  const r = runPass(s.c, true);
  assert.ok(r.actions.includes("Claimed generate"), r.actions.join());
  for (const _ of [1, 2])
    assert.equal(
      row(runPass(s.c, true), "generate").phase.next,
      "Inspect the closed, unmerged PR.",
    );
  assert.equal(s.pr.open, false);
  assert.deepEqual(s.edits, []);
}

test("ES7.4: a stacked PR a person closed during a hold stays closed, as with no hold", () => {
  const s = restack();
  s.design.changes = true;
  assert.equal(row(runPass(s.c, true), "generate").phase.kind, "prerequisites");
  // A person closes #12, and design's branch stays.
  s.closes(1);
  staysClosed(s);
});

test("ES7.4: a person's close after the prerequisite's PR closed stays closed when the branch goes before any pass sees it", () => {
  const s = restack();
  // design's PR #11 closes with its branch kept, which holds generate.
  s.design.open = false;
  assert.equal(row(runPass(s.c, true), "generate").phase.kind, "prerequisites");
  // A person closes #12, and design's branch goes before the next pass.
  s.closes(2);
  s.goes(3);
  runPass(s.c, true);
  staysClosed(s);
});

test("ES7.4: a person's close before the prerequisite's PR closed stays closed", () => {
  const s = restack();
  // A person closes #12 while generate isn't held.
  s.closes(1);
  assert.equal(
    row(runPass(s.c, true), "generate").phase.next,
    "Inspect the closed, unmerged PR.",
  );
  // Then design's PR closes and its branch goes, which holds generate.
  s.goes(2);
  assert.equal(row(runPass(s.c, true), "generate").phase.kind, "prerequisites");
  staysClosed(s);
});

test("ES7.4: a person's close after a reopen of GitHub's close stays closed", () => {
  const s = restack();
  s.goes(2);
  runPass(s.c, true);
  // A person reopens #12 once design's branch is back, then closes it.
  s.hub.branches.set(branch("design"), s.design.head);
  s.pr.open = true;
  s.timeline.push({ __typename: "ReopenedEvent", createdAt: at(3) });
  s.closes(4);
  staysClosed(s);
});

test("ES7.4: GitHub.baseClosed reads one timeline and tells GitHub's close from a person's", () => {
  const dest = "test/sdk",
    gone = (minute: number, base = "design") => ({
      __typename: "BaseRefDeletedEvent",
      createdAt: at(minute),
      baseRefName: base,
    }),
    closed = (minute: number) => ({
      __typename: "ClosedEvent",
      createdAt: at(minute),
    }),
    reopened = (minute: number) => ({
      __typename: "ReopenedEvent",
      createdAt: at(minute),
    }),
    merged = (minute: number) => ({
      __typename: "MergedEvent",
      createdAt: at(minute),
    });
  const cases: [string, Timeline, boolean][] = [
    ["no deletion", [closed(1)], false],
    ["another base's deletion", [gone(1, "other"), closed(1)], false],
    ["closed by the deletion", [gone(2), closed(2)], true],
    ["close listed first in the same second", [closed(2), gone(2)], true],
    ["closed before the deletion", [closed(1), gone(2)], false],
    [
      "reopened before the deletion",
      [closed(1), reopened(2), gone(3), closed(3)],
      true,
    ],
    [
      "reopened after the deletion",
      [gone(2), closed(2), reopened(3), closed(4)],
      false,
    ],
    ["merged before the deletion", [merged(1), gone(2)], false],
    [
      "a second deletion closes it again",
      [gone(1), closed(1), reopened(2), gone(3), closed(3)],
      true,
    ],
    [
      "the last deletion counts",
      [gone(1), closed(1), reopened(2), closed(3), gone(4)],
      false,
    ],
  ];
  for (const [name, nodes, want] of cases) {
    const asked: unknown[] = [];
    class Api extends GitHub {
      override api<T>(endpoint: string, method = "GET", input?: unknown): T {
        asked.push([
          endpoint,
          method,
          (input as { variables: unknown }).variables,
        ]);
        return timelineAnswer(nodes, input) as T;
      }
    }
    assert.equal(new Api().baseClosed(dest, 12, "design"), want, name);
    assert.deepEqual(
      asked,
      [["graphql", "POST", { owner: "test", name: "sdk", number: 12 }]],
      name,
    );
  }
  class None extends GitHub {
    override api<T>(): T {
      return { data: { repository: null } } as T;
    }
  }
  assert.equal(new None().baseClosed(dest, 12, "design"), false);
});
