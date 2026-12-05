import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { runPass, type Context } from "../src/pass.ts";
import { policy } from "../src/policy.ts";
import type { PullFact } from "../src/github.ts";
import {
  atMinute,
  branch,
  now,
  openProgress,
  pull,
  settings,
  setup,
  slug,
  type Forge,
} from "./epic-fixtures.ts";

// DR1: `generate` and `fixtures` are independent ready leaves.
const parallel = {
  name: "mapping",
  exists: true,
  flat: true,
  files: {
    "mapping.md": [
      "---",
      "repo: sdk",
      "---",
      "# Mapping",
      "## Tasks",
      "- [ ] `build` Build the mapping (**PARALLEL**)",
      "  - [ ] `generate` Generate unions",
      "    - The generator emits a union.",
      "  - [ ] `fixtures` Write fixtures",
      "    - Fixtures compile.",
    ].join("\n"),
  },
};
// One leaf, so its landing completes the epic.
const solo = {
  ...parallel,
  files: {
    "mapping.md": [
      "---",
      "repo: sdk",
      "---",
      "# Mapping",
      "## Tasks",
      "- [ ] `generate` Generate unions",
      "  - The generator emits a union.",
    ].join("\n"),
  },
};
const skip = (id: string) => `Select ${id} with --only to advance it.`;
const row = (r: ReturnType<typeof runPass>, task: string) =>
  r.rows.find((x) => x.task === task)!;
const tasks = (r: ReturnType<typeof runPass>) =>
  r.assignments.map((a) => a.task).sort();

/** Both leaves claimed, each with an open PR waiting on `test`. */
function claimed(over: (c: Context, hub: Forge) => void = () => {}) {
  const { c, hub } = setup(parallel);
  c.policy = { ...settings, tasks: {} };
  over(c, hub);
  runPass(c, true);
  const open = (id: string, number: number) => {
    const p = pull(id, {
      number,
      url: `https://github.com/${slug}/pull/${number}`,
      missing: ["test"],
    });
    hub.pulls.set(branch(id), p);
    return p;
  };
  const generate = open("generate", 12),
    fixtures = open("fixtures", 13);
  runPass(c, true);
  return { c, hub, generate, fixtures };
}

test("DR1.2: a selection claims and dispatches only its leaf, and a pass with no selection claims the rest", () => {
  const { c, hub } = setup(parallel);
  c.policy = { ...settings, tasks: {} };
  c.only = ["generate"];
  let r = runPass(c, true);
  assert.deepEqual(tasks(r), ["generate"]);
  assert.equal(row(r, "fixtures").phase.kind, "ready");
  assert.equal(row(r, "fixtures").phase.next, skip("fixtures"));
  assert.equal(hub.claimComments().length, 1);
  assert.equal(hub.ref(slug, branch("fixtures")), null);
  assert.equal(c.ledger.read().state.tasks.fixtures?.attempt, undefined);
  delete c.only;
  r = runPass(c, true);
  assert.deepEqual(tasks(r), ["fixtures", "generate"]);
  assert.equal(hub.claimComments().length, 2);
  // A claimed leaf's assignment goes out only on a pass that selects it.
  c.only = ["fixtures"];
  assert.deepEqual(tasks(runPass(c, true)), ["fixtures"]);
});

test("DR1.2: an unselected leaf's open PR isn't adopted", () => {
  const { c, hub } = setup(parallel);
  c.policy = { ...settings, tasks: {} };
  const p = pull("fixtures", { number: 34, author: "bob" });
  hub.open = [
    {
      number: 34,
      url: p.url,
      repo: slug,
      branch: p.branch,
      head: p.head,
      author: "bob",
    },
  ];
  hub.pulls.set(p.branch, p);
  c.only = ["generate"];
  const r = runPass(c, true);
  assert.equal(row(r, "fixtures").phase.next, skip("fixtures"));
  assert.equal(c.ledger.read().state.tasks.fixtures?.attempt, undefined);
  delete c.only;
  runPass(c, true);
  assert.equal(c.ledger.read().state.tasks.fixtures.attempt?.host, "adopted");
});

test("DR1.2: a resumed unselected task restarts only on a pass that selects it", () => {
  const { c, hub } = claimed();
  hub.command(1, "/avoozl stop generate", "alice");
  runPass(c, true);
  hub.command(1, "/avoozl resume generate", "alice");
  c.only = ["fixtures"];
  let r = runPass(c, true);
  assert.ok(!r.actions.includes("Restarted generate"));
  assert.ok(!r.assignments.some((a) => a.task === "generate"));
  assert.equal(row(r, "generate").phase.next, skip("generate"));
  c.only = ["generate"];
  r = runPass(c, true);
  assert.ok(r.actions.includes("Restarted generate"));
});

test("DR1.3: a stop on the PR of a resumed, unselected task is recorded and holds it", () => {
  const { c, hub } = claimed();
  hub.command(1, "/avoozl stop generate", "alice");
  runPass(c, true);
  hub.command(1, "/avoozl resume generate", "alice");
  c.only = ["fixtures"];
  runPass(c, true);
  const stop = hub.command(12, "/avoozl stop generate", "alice");
  const r = runPass(c, true);
  const state = c.ledger.read().state.tasks.generate;
  assert.equal(state.stopped?.comment, stop.id);
  assert.equal(row(r, "generate").phase.kind, "paused");
  // Selected later, the task stays stopped and no worker restarts.
  c.only = ["generate"];
  assert.ok(!runPass(c, true).actions.includes("Restarted generate"));
});

/** A remote worker whose calls land in `calls`, answering `state`. */
function remote(c: Context, state: "accepted" | "not-started") {
  const calls: string[] = [];
  let run = 0;
  delete c.session;
  c.worker = {
    call(operation, a, r) {
      calls.push(`${operation} ${a.task}`);
      return state === "accepted"
        ? {
            state,
            id: operation === "dispatch" ? `run-${++run}` : r!,
          }
        : { state };
    },
  };
  return calls;
}

test("DR1.2: an unselected remote task gets no lookup or retry of its dispatch", () => {
  const { c } = setup(parallel);
  c.policy = { ...settings, tasks: {} };
  const calls = remote(c, "not-started");
  runPass(c, true);
  calls.length = 0;
  c.only = ["fixtures"];
  runPass(c, true);
  assert.deepEqual(calls, ["lookup fixtures"]);
});

test("DR1.2: an unselected running remote task gets no steering round", () => {
  const { c, hub } = setup(parallel);
  c.policy = { ...settings, tasks: {} };
  const calls = remote(c, "accepted");
  runPass(c, true);
  hub.command(1, "/avoozl steer generate\nKeep one decoder.", "bob");
  calls.length = 0;
  c.only = ["fixtures"];
  runPass(c, true);
  assert.ok(!calls.includes("repair generate"));
  delete c.only;
  runPass(c, true);
  assert.ok(calls.includes("repair generate"));
});

test("DR1.2: only a selected leaf is a branch updater candidate", () => {
  const candidates = (only?: string[]) => {
    const { c, generate, fixtures } = claimed((c) => {
      c.policy = policy({
        ...settings,
        tasks: {},
        workflowBranchUpdates: ["sdk"],
        repositories: {
          sdk: { ...settings.repositories.sdk, method: "squash" },
        },
      });
    });
    for (const p of [generate, fixtures])
      Object.assign(p, {
        missing: [],
        incorporated: false,
        behind: true,
        baseHead: "moved",
        mergeable: true,
        pending: [],
      });
    const seen: number[] = [];
    c.only = only;
    c.onUpdateCandidate = (u) => void seen.push(u.number);
    runPass(c, true);
    return [...new Set(seen)];
  };
  assert.deepEqual(candidates(["fixtures"]), [13]);
  assert.deepEqual(candidates().sort(), [12, 13]);
});

test("DR1.2: a pass asks for no gate rerun on an unselected task's row", () => {
  const { c, hub } = claimed((c, hub) => {
    hub.gate = true;
  });
  hub.gates.set("head-generate", "failure");
  hub.gates.set("head-fixtures", "pending");
  c.only = ["fixtures"];
  runPass(c, true);
  runPass({ ...c, now: atMinute(c.policy.sweepMinutes) }, true);
  assert.deepEqual(hub.dispatches, []);
});

test("DR1.1: an unknown, group or linked selector fails before the pass writes anything", () => {
  const { c, hub } = setup();
  for (const only of [["nope"], ["build"], ["design", "nope"]]) {
    c.only = only;
    assert.throws(
      () => runPass(c, true),
      new RegExp(`--only names no leaf task of mapping: ${only.at(-1)}\\.`),
    );
  }
  assert.deepEqual(hub.tickets, []);
  assert.deepEqual(hub.comments, []);
  assert.deepEqual([...hub.branches.keys()], ["main"]);
  assert.equal(hub.writes, 0);
  // `cache` links a spec an earlier open task writes, so it is no leaf.
  const linked = setup({
    ...solo,
    files: {
      "mapping.md": solo.files["mapping.md"].replace(
        "## Tasks\n",
        [
          "## Tasks",
          "- [ ] `write-cache` Write the cache spec",
          "  - The cache spec exists.",
          "- [ ] `cache` Include the [cache design](cache.md)",
          "",
        ].join("\n"),
      ),
    },
  });
  assert.ok(linked.c.plan.tasks.some((t) => t.id === "cache" && t.linked));
  linked.c.only = ["cache"];
  assert.throws(
    () => runPass(linked.c, true),
    /--only names no leaf task of mapping: cache\./,
  );
  assert.equal(linked.hub.writes, 0);
});

test("DR1.2: a blocked selection names its prerequisite and claims nothing", () => {
  const { c, hub } = setup();
  c.only = ["generate"];
  const r = runPass(c, true);
  assert.equal(row(r, "generate").phase.kind, "prerequisites");
  assert.equal(row(r, "generate").phase.next, "Verify design.");
  assert.equal(row(r, "design").phase.next, skip("design"));
  assert.deepEqual(r.assignments, []);
  assert.deepEqual(hub.claimComments(), []);
});

test("DR1.2: only a selected leaf gets a repair round", () => {
  const { c, generate, fixtures } = claimed();
  for (const p of [generate, fixtures])
    Object.assign(p, { missing: [], failed: ["test"] });
  c.only = ["fixtures"];
  const r = runPass(c, true);
  assert.deepEqual(r.actions, ["Requested repair for fixtures"]);
  assert.deepEqual(tasks(r), ["fixtures"]);
  assert.equal(row(r, "generate").phase.kind, "repair");
  assert.match(row(r, "generate").phase.next, /Select generate with --only/);
  const state = c.ledger.read().state.tasks;
  assert.equal(state.generate.attempt?.repair, undefined);
  assert.ok(state.fixtures.attempt?.repair);
  // A pass with no selection repairs both.
  delete c.only;
  assert.ok(runPass(c, true).actions.includes("Requested repair for generate"));
});

test("DR1.2: only a selected leaf returns a lens review entry", () => {
  const lens = "avoozl/lens/correctness";
  const { c, generate, fixtures } = claimed((c, hub) => {
    c.policy = {
      ...c.policy,
      lenses: { correctness: "review/correctness.md" },
      repositories: {
        sdk: { ...settings.repositories.sdk, lenses: ["correctness"] },
      },
    };
    hub.files.set("review/correctness.md", "Check it.\n");
  });
  for (const p of [generate, fixtures]) p.missing = [lens];
  c.only = ["generate"];
  assert.deepEqual(
    runPass(c, true).reviews.map((x) => x.task),
    ["generate"],
  );
  delete c.only;
  assert.deepEqual(
    runPass(c, true)
      .reviews.map((x) => x.task)
      .sort(),
    ["fixtures", "generate"],
  );
});

test("DR1.2: only a selected leaf gets a base update", () => {
  const updated = (only?: string[]) => {
    const { c, hub, generate, fixtures } = claimed();
    for (const p of [generate, fixtures])
      Object.assign(p, {
        missing: [],
        incorporated: false,
        behind: true,
        baseHead: "moved",
        pending: [],
      });
    const updates: number[] = [];
    hub.updateBranch = (_repo, number) => void updates.push(number);
    c.only = only;
    return { r: runPass(c, true), updates };
  };
  const { r, updates } = updated(["fixtures"]);
  assert.deepEqual(updates, [13]);
  assert.equal(row(r, "generate").phase.kind, "base-update");
  assert.match(row(r, "generate").phase.next, /Select generate with --only/);
  // With no selection, generate comes first in the base's line.
  assert.deepEqual(updated().updates, [12]);
});

test("DR1.4: a selected leaf lands only as --land allows, and an unselected one never lands", () => {
  const merged = (only: string[] | undefined, land: string | undefined) => {
    const { c, generate, fixtures } = claimed();
    generate.missing = fixtures.missing = [];
    c.only = only;
    c.land = land;
    runPass(c, true);
    return [generate, fixtures].filter((p) => p.merged).map((p) => p.number);
  };
  assert.deepEqual(merged(["generate"], "*"), [12]);
  assert.deepEqual(merged(["generate"], "generate"), [12]);
  // A selection alone authorizes no landing, and `--land` no unselected one.
  assert.deepEqual(merged(["generate"], undefined), []);
  assert.deepEqual(merged(["generate"], "fixtures"), []);
  // A pass with no selection lands both.
  assert.deepEqual(merged(undefined, "*"), [12, 13]);
});

test("DR1.4: an unselected leaf ready to land says how to select it", () => {
  const { c, generate, fixtures } = claimed();
  generate.missing = fixtures.missing = [];
  c.only = ["generate"];
  const fixed = row(runPass(c, true), "fixtures");
  assert.equal(fixed.phase.kind, "human-merge");
  assert.equal(fixed.phase.next, skip("fixtures"));
});

test("DR1.3: a stop on an unselected local task turns its auto-merge off and tells its session", () => {
  const { c, hub } = claimed((c, hub) => {
    hub.gate = true;
  });
  assert.deepEqual(hub.autoMerges.sort(), [
    "arm PR_fixtures head-fixtures",
    "arm PR_generate head-generate",
  ]);
  const stop = hub.command(12, "/avoozl stop generate", "alice");
  c.only = ["fixtures"];
  const r = runPass(c, true);
  assert.ok(hub.autoMerges.includes("disarm PR_generate"));
  assert.ok(!hub.autoMerges.includes("disarm PR_fixtures"));
  assert.equal(row(r, "generate").phase.kind, "paused");
  assert.match(
    row(r, "generate").phase.next,
    /Stop working on this task, and keep its branch and PR\./,
  );
  const held = c.ledger.read().state.tasks.generate;
  assert.equal(held.stopped?.comment, stop.id);
  assert.ok(held.stopped?.sent);
});

test("DR1.3: a stop on an unselected remote task turns its auto-merge off and sends stop", () => {
  const calls: string[] = [];
  let run = 0;
  const { c, hub } = claimed((c, hub) => {
    hub.gate = true;
    delete c.session;
    c.worker = {
      call(operation, a, r) {
        calls.push(`${operation} ${a.task}`);
        return {
          state: "accepted",
          id: operation === "dispatch" ? `run-${++run}` : r!,
        };
      },
    };
  });
  hub.command(12, "/avoozl stop generate", "alice");
  c.only = ["fixtures"];
  runPass(c, true);
  assert.ok(hub.autoMerges.includes("disarm PR_generate"));
  assert.ok(!hub.autoMerges.includes("disarm PR_fixtures"));
  assert.ok(calls.includes("stop generate"));
});

test("DR1.2: an early-eligible selection starts early, and its sibling waits without taking an early slot", () => {
  for (const [selected, other] of [
    ["generate", "fixtures"],
    ["fixtures", "generate"],
  ]) {
    const { c, hub } = setup();
    c.policy = policy({
      ...settings,
      tasks: {},
      earlyClaims: 1,
      repositories: {
        sdk: {
          ...settings.repositories.sdk,
          method: "squash",
          earlyStart: true,
        },
      },
    });
    runPass(c, true);
    const design = pull("design", { missing: ["test"] });
    hub.pulls.set(branch("design"), design);
    c.only = [selected];
    const r = runPass(c, true);
    assert.equal(row(r, selected).phase.kind, "running", selected);
    assert.deepEqual(
      c.ledger.read().state.tasks[selected].attempt?.assignment.early,
      {
        task: "design",
        branch: branch("design"),
        head: design.head,
        url: design.url,
      },
    );
    assert.equal(row(r, other).phase.next, skip(other));
    assert.equal(c.ledger.read().state.tasks[other]?.attempt, undefined);
  }
});

/** `generate` was claimed, and the progress PR #7 passes its checks. */
function progressed(only?: string[]) {
  const { c, hub } = setup(solo);
  c.policy = policy({ ...settings, tasks: {}, progress: "pull" });
  runPass(c, true);
  const tracked = "avoozl-progress/mapping/0123456789abcdef",
    progress = pull("progress", {
      number: 7,
      id: "PR_7",
      url: `https://github.com/${slug}/pull/7`,
      head: "progress-head",
      pending: [],
    });
  hub.pulls.set(tracked, progress);
  openProgress(c, hub, tracked, progress);
  c.edits = () => [];
  c.only = only;
  runPass(c, true);
  return progress;
}

test("DR1.4: --land '*' with a selection merges no progress PR", () => {
  assert.ok(progressed().merged);
  assert.equal(progressed(["generate"]).merged, null);
});

/** `generate` landed on `develop`, whose final PR into main passes. */
function integrated(only?: string[]) {
  const { c, hub } = setup(solo);
  const sdk = { ...settings.repositories.sdk, base: "develop" };
  c.policy = policy({
    ...settings,
    tasks: {},
    repositories: { sdk },
    integrations: { sdk: { base: "main", checks: ["test"], landing: "auto" } },
  });
  hub.branches.set("develop", "base");
  c.only = only;
  runPass(c, true);
  hub.pulls.set(
    branch("generate"),
    pull("generate", {
      merged: now,
      contained: true,
      commit: "merged-generate",
      open: false,
    }),
  );
  const final: PullFact = pull("integrate", { head: "base", number: 30 });
  hub.pulls.set("develop", final);
  const r = runPass(c, true);
  return { final, r };
}

test("DR1.4: --land '*' with a selection merges no final integration PR", () => {
  const all = integrated();
  assert.ok(all.final.merged);
  const scoped = integrated(["generate"]);
  assert.equal(scoped.final.merged, null);
  assert.deepEqual(
    scoped.r.integrations.map((i) => i.wait),
    ["human-merge"],
  );
});

const cli = fileURLToPath(new URL("../src/cli.ts", import.meta.url));
const fails = (...args: string[]) => {
  const out = spawnSync(process.execPath, [cli, ...args, "--json"], {
    encoding: "utf8",
  });
  assert.equal(out.status, 1, args.join(" "));
  return (JSON.parse(out.stderr) as { error: string }).error;
};

test("DR1.1: --only needs one spec, a laptop session and advance", () => {
  const help = spawnSync(process.execPath, [cli, "advance", "--help"], {
    encoding: "utf8",
  });
  assert.match(
    help.stdout,
    /advance SPEC --session ID .*\[--only TASK \.\.\.\]/,
  );
  assert.equal(
    fails("advance", "--session", "s", "--only", "a"),
    "Use --only with advance SPEC.",
  );
  assert.equal(
    fails("status", "mapping", "--session", "s", "--only", "a"),
    "Use --only with advance SPEC.",
  );
  assert.equal(
    fails("advance", "mapping", "--runner", "/bin/true", "--only", "a"),
    "Choose a laptop session or an external runner.",
  );
  assert.equal(
    fails("advance", "mapping", "--only", "a"),
    "Task pickup filters require a local session.",
  );
});
