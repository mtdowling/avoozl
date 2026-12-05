import assert from "node:assert/strict";
import test from "node:test";
import { compile, revision } from "../src/plan.ts";
import { runPass, type Context } from "../src/pass.ts";
import { policy, target } from "../src/policy.ts";
import type { PullFact } from "../src/github.ts";
import type { Journal } from "../src/state.ts";
import { handoff } from "../src/handoff.ts";
import {
  branch,
  pull,
  settings,
  setup,
  slug,
  type Forge,
} from "./epic-fixtures.ts";

// ES1, ES2, §D8: `design` has PR #11 open, and `generate` and `fixtures`
// wait on it alone.
const sdk = { ...settings.repositories.sdk, method: "squash" },
  early = (over: Record<string, unknown> = {}, repo = {}) =>
    policy({
      ...settings,
      tasks: {},
      repositories: { sdk: { ...sdk, earlyStart: true, ...repo } },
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

const eligible = (r: ReturnType<typeof runPass>, task: string, p: PullFact) => {
  const x = row(r, task);
  assert.equal(x.phase.kind, "ready", task);
  assert.equal(
    x.phase.next,
    `Start early on ${p.url} at ${p.head}, ahead of design's landing.`,
  );
};

test("ES1.1, ES1.2: earlyStart is off by default, a task override sets it, and a merge destination refuses it", () => {
  const off = policy({ ...settings, tasks: {} });
  assert.equal(target(off, "generate").earlyStart, undefined);
  assert.equal(off.earlyClaims, 2);
  const one = policy({
    ...settings,
    repositories: { sdk },
    tasks: { generate: { earlyStart: true } },
  });
  assert.equal(target(one, "generate").earlyStart, true);
  assert.equal(target(one, "fixtures").earlyStart, undefined);
  assert.equal(target(early(), "generate").earlyStart, true);
  assert.equal(
    target(early({ tasks: { generate: { earlyStart: false } } }), "generate")
      .earlyStart,
    undefined,
  );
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
  const merge = policy({
    ...settings,
    tasks: { generate: { earlyStart: true } },
  });
  assert.throws(() => target(merge, "generate"), /Set method to squash/);
  assert.throws(() => early({ earlyClaims: -1 }), /at least 0/);
  assert.throws(() => early({}, { earlyStart: "yes" }), /boolean/);
});

test("ES1.1: with earlyStart off a dependent waits on its prerequisite", () => {
  const { c } = waiting();
  c.policy = policy({ ...settings, tasks: {}, repositories: { sdk } });
  for (const write of [false, true]) {
    const r = runPass(c, write),
      x = row(r, "generate");
    // Turning earlyStart off keeps design's claim.
    assert.equal(row(r, "design").phase.kind, "checks");
    assert.equal(x.phase.kind, "prerequisites");
    assert.equal(x.phase.next, "Verify design.");
  }
});

test("ES2.1, ES2.2, ES2.6: a prerequisite PR that waits only on CI makes its dependents eligible on both passes", () => {
  const { c, hub, design } = waiting();
  for (const write of [false, true]) {
    const r = runPass(c, write);
    assert.equal(row(r, "design").phase.kind, "checks");
    eligible(r, "generate", design);
    eligible(r, "fixtures", design);
    // The manual release waits on two tasks.
    assert.equal(row(r, "release").phase.kind, "prerequisites");
  }
  // Eligibility claims nothing yet.
  const tasks = c.ledger.read().state.tasks;
  assert.equal(tasks.generate?.attempt, undefined);
  assert.ok(!hub.claimComments().some((x) => x.body.includes("`generate`")));
});

test("ES2.2: a prerequisite that waits for a base update or its landing makes its dependents eligible", () => {
  const behind = waiting(
      {},
      { missing: [], incorporated: false, behind: true, baseHead: "next" },
    ),
    updates: number[] = [];
  behind.hub.updateBranch = (_repo, number) => void updates.push(number);
  for (const write of [false, true]) {
    const r = runPass(behind.c, write);
    assert.equal(row(r, "design").phase.kind, "base-update");
    eligible(r, "generate", behind.design);
  }
  assert.deepEqual(updates, [11]);
  const green = waiting({}, { missing: [] });
  green.hub.gate = true;
  const r = runPass(green.c, false);
  assert.equal(row(r, "design").phase.kind, "landing");
  eligible(r, "generate", green.design);
});

test("ES2.2: a pending lens leaves the dependent waiting, and a passed one doesn't", () => {
  const lensed = { lenses: ["adversarial"] },
    over = { lenses: { adversarial: "lenses/adversarial.md" } };
  const pending = waiting(
    over,
    {
      missing: ["test", "avoozl/lens/adversarial"],
    },
    lensed,
  );
  for (const write of [false, true])
    assert.equal(
      row(runPass(pending.c, write), "generate").phase.kind,
      "prerequisites",
    );
  const passed = waiting(over, {}, lensed);
  eligible(runPass(passed.c, false), "generate", passed.design);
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

test("ES2.3: landing: human on either task leaves the dependent waiting", () => {
  for (const tasks of [
    { design: { landing: "human" } },
    { generate: { landing: "human" } },
  ]) {
    const { c } = waiting({ tasks });
    for (const write of [false, true])
      assert.equal(
        row(runPass(c, write), "generate").phase.kind,
        "prerequisites",
        JSON.stringify(tasks),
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
    const on = { ...sdk, earlyStart: true };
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
  for (const write of [false, true]) {
    const r = runPass(c, write);
    const x = row(r, "cache-build");
    assert.equal(x.phase.kind, "ready");
    assert.match(x.phase.next, new RegExp(`^Start early on ${design.url}`));
    // fixtures waits on the child's task, which has no PR.
    assert.equal(row(r, "fixtures").phase.kind, "prerequisites");
  }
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
  for (const write of [false, true]) {
    const r = runPass(capped.c, write);
    eligible(r, "generate", capped.design);
    const x = row(r, "fixtures");
    assert.equal(x.phase.kind, "ready");
    assert.equal(x.phase.next, "Claim on the next bounded pass.");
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
