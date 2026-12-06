import assert from "node:assert/strict";
import test from "node:test";
import { runPass, type Context } from "../src/pass.ts";
import { policy } from "../src/policy.ts";
import { GitHub, GitHubHttpError, type PullFact } from "../src/github.ts";
import { Ledger } from "../src/state.ts";
import { Evaluation } from "../src/gate.ts";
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
import { GateForge, gate } from "./gate-fixtures.ts";

// ES5, §D8: `generate` and `fixtures` are claimed early on design's PR #11,
// and generate's PR #12 targets design's branch until design lands.
const early = (over: Record<string, unknown> = {}, repo = {}) =>
  policy({
    ...settings,
    tasks: {},
    repositories: {
      sdk: {
        ...settings.repositories.sdk,
        method: "squash",
        ...repo,
      },
    },
    ...over,
  });
/** `id`'s PR, waiting on `test` unless `over` says otherwise. */
const prOf = (id: string, number: number, over: Partial<PullFact> = {}) => {
  const url = `https://github.com/${slug}/pull/${number}`;
  return pull(id, { number, url, missing: ["test"], ...over });
};
const row = (r: ReturnType<typeof runPass>, id: string) =>
  r.rows.find((x) => x.task === id)!;
const earlyOf = (c: Context, task = "generate") =>
  c.ledger.read().state.tasks[task]?.attempt?.assignment.early;
const stackedOf = (c: Context, task = "generate") =>
  c.ledger.read().state.tasks[task]?.attempt?.stacked;

/**
 * As GitHub does, a PR is read only through the base it has now, by number
 * in `hub.bases`, and a bound read through another base throws. `calls`
 * lists the open-PR reads and the base changes. `forks` names the repository
 * a PR's head is in, by number, when it isn't `slug`.
 */
function byBase(hub: GateForge, forks = new Map<number, string>()) {
  const calls: string[] = [],
    observe = hub.observe.bind(hub),
    baseOf = (p: PullFact) => hub.bases.get(p.number) ?? "main";
  hub.observe = ((...args: Parameters<Forge["observe"]>) => {
    const [d, b, , binding, from = d.repository] = args,
      // A bound read is by number, as GitHub.observe reads it.
      p = binding
        ? [...hub.pulls.values()].find((x) => x.number === binding.number)
        : hub.pulls.get(b);
    if (binding && p && p.branch !== binding.branch)
      throw Error("PR destination changed during observation.");
    // An unbound read lists PRs by head repository, so a fork's is missed.
    if (p && !binding && (forks.get(p.number) ?? slug) !== from) return null;
    if (p && baseOf(p) !== d.base) {
      if (binding) throw Error("PR destination changed during observation.");
      return null;
    }
    return binding ? (p ?? null) : observe(...args);
  }) as Forge["observe"];
  // BU8.6: rebuilds are listed by the base of their PR too.
  const rebuilds = hub.rebuilds.bind(hub);
  hub.rebuilds = (d, b) =>
    rebuilds(d, b).filter((r) => baseOf(hub.pulls.get(r)!) === d.base);
  hub.openPull = (_repo, b, from = slug) => {
    calls.push(`read ${b}`);
    const p = hub.pulls.get(b);
    return p?.open && (forks.get(p.number) ?? slug) === from
      ? { number: p.number, url: p.url, head: p.head, base: baseOf(p) }
      : null;
  };
  hub.retarget = (_repo, number, base) => {
    calls.push(`move #${number} to ${base}`);
    hub.bases.set(number, base);
  };
  return calls;
}

/**
 * generate's stacked PR #12 on design's PR #11, under `c`'s policy. With
 * `opened` false, generate is claimed early and #12 isn't open yet.
 */
function stack(c: Context, hub: GateForge, opened = true) {
  runPass(c, true);
  const design = prOf("design", 11);
  hub.pulls.set(branch("design"), design);
  runPass(c, true);
  assert.equal(earlyOf(c)?.task, "design");
  const pr = prOf("generate", 12, { missing: [] });
  hub.bases.set(12, branch("design"));
  const forks = new Map<number, string>(),
    calls = byBase(hub, forks),
    updates: number[] = [];
  hub.updateBranch = (_repo, number) => void updates.push(number);
  if (opened) {
    hub.pulls.set(branch("generate"), pr);
    assert.equal(row(runPass(c, true), "generate").phase.kind, "early");
  }
  return { design, pr, calls, updates, forks };
}
function stacked(over = {}, repo = {}, opened = true) {
  const { c } = setup(),
    hub = new GateForge();
  Object.assign(c, { hub, ledger: new Ledger(hub, slug, c.plan.name) });
  c.policy = early(over, repo);
  return { c, hub, ...stack(c, hub, opened) };
}

/** design's PR #11 lands by squash, and #12 now misses `main`. */
function lands(design: PullFact, pr: PullFact) {
  Object.assign(design, {
    merged: now,
    open: false,
    contained: true,
    commit: "landed-design",
    missing: [],
  });
  Object.assign(pr, {
    incorporated: false,
    behind: true,
    baseHead: "landed-design",
  });
}
const moves = (calls: string[]) => calls.filter((x) => x.startsWith("move"));

test("ES5.1, ES5.2, ES8.3: after the prerequisite lands and GitHub moved the base, the pass merges main into the task branch through BU1", () => {
  const { c, hub, design, pr, calls, updates } = stacked();
  lands(design, pr);
  // GitHub deleted design's branch and moved #12 to main.
  hub.bases.set(12, "main");
  const read = runPass(c, false),
    x = row(read, "generate");
  assert.equal(row(read, "design").phase.kind, "done");
  assert.equal(x.phase.kind, "base-update");
  assert.equal(
    x.phase.next,
    `Merge main at landed-design into ${pr.url} on a writing pass.`,
  );
  assert.equal(x.pullUrl, pr.url);
  // A read-only pass keeps the stored early record.
  assert.equal(earlyOf(c)?.task, "design");
  for (const _ of [1, 2]) {
    const r = runPass(c, true),
      w = row(r, "generate");
    assert.equal(w.phase.kind, "base-update");
    assert.match(w.phase.next, /^Requested a merge of main at landed-design/);
    assert.ok(!r.actions.some((a) => a.startsWith("Moved")));
  }
  // ES8.3: one update request for the pair of heads, and no base change.
  assert.deepEqual(updates, [12]);
  assert.deepEqual(moves(calls), []);
  // ES5.4: the early record ends, so no later pass reads #12's base again.
  assert.equal(earlyOf(c), undefined);
  assert.equal(stackedOf(c), undefined);
  assert.equal(
    calls.filter((x) => x === `read ${branch("generate")}`).length,
    2,
  );
});

test("ES5.1, ES8.3: when the prerequisite's branch stays, one base change moves the PR to main, and a second pass makes none", () => {
  const { c, design, pr, calls, updates } = stacked();
  lands(design, pr);
  const read = row(runPass(c, false), "generate");
  assert.equal(read.phase.kind, "base-update");
  assert.equal(
    read.phase.next,
    `Move ${pr.url} from ${branch("design")} to main on a writing pass.`,
  );
  assert.equal(read.phase.head, pr.head);
  assert.deepEqual(moves(calls), []);
  const r = runPass(c, true);
  assert.ok(r.actions.includes("Moved generate's PR to main"));
  // The same pass reads #12 on main and asks GitHub to merge main in.
  assert.equal(row(r, "generate").phase.kind, "base-update");
  assert.deepEqual(updates, [12]);
  assert.equal(earlyOf(c), undefined);
  assert.equal(stackedOf(c), undefined);
  runPass(c, true);
  assert.deepEqual(moves(calls), ["move #12 to main"]);
  assert.deepEqual(updates, [12]);
});

test("ES5.1, ES8.3: a base change GitHub refuses is asked for once, and a person moving the base ends the early record", () => {
  const { c, hub, design, pr, calls } = stacked();
  lands(design, pr);
  hub.retarget = (_repo, number, base) => {
    calls.push(`move #${number} to ${base}`);
    throw new GitHubHttpError(422, "Base is locked");
  };
  const refused = row(runPass(c, true), "generate");
  assert.equal(refused.phase.kind, "conflict");
  assert.equal(
    refused.phase.next,
    `GitHub refused to move ${pr.url} to main: Base is locked. Change its base to main.`,
  );
  assert.equal(refused.notice, "conflict");
  assert.equal(stackedOf(c)?.moved, now);
  for (const write of [true, false]) {
    const x = row(runPass(c, write), "generate");
    assert.equal(x.phase.kind, "conflict");
    assert.equal(
      x.phase.next,
      `GitHub didn't move ${pr.url} from ${branch("design")} to main. Change its base to main.`,
    );
  }
  assert.deepEqual(moves(calls), ["move #12 to main"]);
  // A person changes the base.
  hub.bases.set(12, "main");
  assert.equal(row(runPass(c, true), "generate").phase.kind, "base-update");
  assert.equal(earlyOf(c), undefined);
  assert.equal(stackedOf(c), undefined);
});

test("ES5.1: a base change that fails other than by GitHub's answer stops the task's row", () => {
  const { c, hub, design, pr } = stacked();
  lands(design, pr);
  const stored: (string | undefined)[] = [];
  hub.retarget = () => {
    // ES8.3: the request is on record before GitHub hears it.
    stored.push(stackedOf(c)?.moved);
    throw Error("socket closed");
  };
  const x = row(runPass(c, true), "generate");
  assert.equal(x.phase.kind, "configuration");
  assert.equal(x.phase.next, "socket closed");
  assert.deepEqual(stored, [now]);
  // The next pass doesn't ask again.
  assert.equal(row(runPass(c, true), "generate").phase.kind, "conflict");
  assert.deepEqual(stored, [now]);
});

test("ES5.1: a base change waits for a pass whose spec revision still holds", () => {
  const { c, hub, design, pr, calls } = stacked();
  lands(design, pr);
  const open = hub.openPull.bind(hub);
  hub.openPull = (...args) => {
    // The specs branch moves while the pass runs.
    hub.branches.set("main", "moved");
    return open(...args);
  };
  const x = row(runPass(c, true), "generate");
  assert.equal(x.phase.kind, "configuration");
  assert.match(x.phase.next, /^The spec revision or pause status changed/);
  assert.deepEqual(moves(calls), []);
});

test("ES5.1, ES5.4: a stacked PR opened after the prerequisite lands still moves to main", () => {
  const { c, hub, design, pr, calls, updates } = stacked({}, {}, false);
  lands(design, pr);
  for (const write of [false, true]) {
    const r = runPass(c, write),
      x = row(r, "generate");
    assert.equal(x.phase.kind, "running");
    // design landed, so the row and the session's assignment name main.
    assert.equal(x.phase.next, "Push the claim branch and open its PR.");
    const sent = r.assignments.filter((a) => a.task === "generate");
    assert.equal(sent.length, write ? 1 : 0);
    assert.equal(sent[0]?.early, undefined);
  }
  assert.equal(earlyOf(c), undefined);
  // With no PR yet, the watch stays, so a later PR is still found.
  assert.deepEqual(stackedOf(c), {
    task: "design",
    branch: branch("design"),
    url: design.url,
  });
  // The worker opens #12 into design's kept branch.
  hub.pulls.set(branch("generate"), pr);
  const r = runPass(c, true);
  assert.ok(r.actions.includes("Moved generate's PR to main"));
  assert.equal(row(r, "generate").phase.kind, "base-update");
  assert.equal(stackedOf(c), undefined);
  runPass(c, true);
  assert.deepEqual(moves(calls), ["move #12 to main"]);
  assert.deepEqual(updates, [12]);
});

test("ES5.3: a PR opened into main after the prerequisite lands and merged between passes is the landing", () => {
  const { c, hub, design, pr } = stacked({}, {}, false);
  lands(design, pr);
  runPass(c, true);
  // The worker opens #12 into main, and a person merges it.
  hub.bases.set(12, "main");
  hub.pulls.set(branch("generate"), pr);
  Object.assign(pr, {
    incorporated: true,
    behind: false,
    merged: now,
    open: false,
    contained: true,
    commit: "landed-generate",
  });
  const x = row(runPass(c, true), "generate");
  assert.equal(x.phase.kind, "done", x.phase.next);
  assert.equal(c.ledger.read().state.tasks.generate?.finished?.head, pr.head);
});

test("ES6.2, ES5.3: a stacked PR merged or closed on the prerequisite's branch stays a conflict after the prerequisite lands", () => {
  for (const merged of [true, false])
    for (const seen of [true, false]) {
      const { c, design, pr, calls } = stacked();
      // A person merges #12 into design's kept branch, or closes it.
      Object.assign(
        pr,
        merged
          ? {
              merged: now,
              open: false,
              contained: true,
              commit: "landed-head-generate",
            }
          : { open: false },
      );
      const text = merged
        ? `${pr.url} merged into ${branch("design")}, not main. Reconcile it with design's ${design.url}.`
        : "Inspect the closed, unmerged PR.";
      if (seen)
        assert.equal(row(runPass(c, true), "generate").phase.next, text);
      lands(design, pr);
      for (const write of [true, false, true]) {
        const r = runPass(c, write),
          x = row(r, "generate"),
          at = `merged ${merged} seen ${seen} write ${write}`;
        assert.equal(x.phase.kind, "conflict", at);
        assert.equal(x.phase.next, text, at);
        assert.equal(x.notice, "conflict", at);
        assert.equal(x.pullUrl, pr.url, at);
        assert.equal(x.phase.head, pr.head, at);
        assert.ok(!r.assignments.some((a) => a.task === "generate"), at);
        assert.ok(!r.actions.includes(`Verified ${pr.url}`), at);
      }
      assert.deepEqual(moves(calls), []);
      assert.equal(c.ledger.read().state.tasks.generate?.finished, undefined);
    }
});

test("ES5.1: a stacked PR that opens between the pass's two reads isn't called closed", () => {
  const { c, hub, design, pr } = stacked({}, {}, false);
  lands(design, pr);
  hub.pulls.set(branch("generate"), pr);
  // The open-PR read misses #12, which opens before the kept-branch read.
  const open = hub.openPull.bind(hub);
  let misses = 1;
  hub.openPull = (...args) => (misses-- > 0 ? null : open(...args));
  const x = row(runPass(c, true), "generate");
  assert.notEqual(x.phase.kind, "conflict");
  assert.ok(stackedOf(c));
  // The next pass finds #12 and moves it.
  const r = runPass(c, true);
  assert.ok(r.actions.includes("Moved generate's PR to main"));
});

test("ES5.1, ES6.2, BU8.6: a remote host's stacked PR from a fork is read from the fork, and moves to main or stays a conflict", () => {
  for (const end of ["open", "merged", "closed"]) {
    const merged = end === "merged";
    const { c } = setup(),
      hub = new GateForge(),
      fork = "fork/sdk",
      named = { url: false };
    Object.assign(c, { hub, ledger: new Ledger(hub, slug, c.plan.name) });
    c.policy = early();
    delete c.session;
    c.worker = {
      call: (op, a) => ({
        state: "accepted",
        id: `run-${a.task}`,
        ...(op === "lookup" && a.task === "generate" && named.url
          ? { pullUrl: `https://github.com/${slug}/pull/12` }
          : {}),
      }),
    };
    const { design, pr, calls, forks } = stack(c, hub, false);
    // The host publishes #12 from its fork, so only the URL it names binds.
    forks.set(12, fork);
    hub.published = () => ({
      number: 12,
      repo: fork,
      branch: branch("generate"),
      head: pr.head,
    });
    hub.pulls.set(branch("generate"), pr);
    hub.commits.set(pr.head, {
      sha: pr.head,
      tree: { sha: "tree" },
      parents: [{ sha: design.head }],
      message: "work",
    });
    named.url = true;
    assert.equal(row(runPass(c, true), "generate").phase.kind, "early");
    assert.equal(
      c.ledger.read().state.tasks.generate?.attempt?.published?.repo,
      fork,
    );
    // A person merges #12 into design's kept branch.
    if (merged)
      Object.assign(pr, {
        merged: now,
        open: false,
        contained: true,
        commit: "landed-head-generate",
      });
    // A person closes the bound #12 and rebuilds it on `-2`. As before
    // the landing (BU8.6), a bound PR takes no rebuild.
    if (end === "closed") {
      pr.open = false;
      hub.pulls.set(`${branch("generate")}-2`, prOf("generate", 13));
      hub.bases.set(13, branch("design"));
    }
    lands(design, pr);
    const x = row(runPass(c, true), "generate");
    if (end === "closed") {
      assert.equal(x.phase.next, "Inspect the closed, unmerged PR.");
      assert.deepEqual(moves(calls), []);
    } else if (merged) {
      assert.equal(x.phase.kind, "conflict");
      assert.equal(
        x.phase.next,
        `${pr.url} merged into ${branch("design")}, not main. Reconcile it with design's ${design.url}.`,
      );
      assert.deepEqual(moves(calls), []);
    } else {
      assert.deepEqual(moves(calls), ["move #12 to main"]);
      assert.equal(stackedOf(c), undefined);
    }
    assert.equal(earlyOf(c), undefined);
  }
});

/** #12 is closed and rebuilt as #13 on `-2`, into design's branch. */
function rebuilt(over = {}, opts: Partial<PullFact> = {}) {
  const made = stacked(over),
    { hub, pr } = made;
  pr.open = false;
  const again = prOf("generate", 13, {
    missing: [],
    branch: `${branch("generate")}-2`,
    head: "head-rebuild",
    ...opts,
  });
  hub.pulls.set(again.branch, again);
  hub.bases.set(13, branch("design"));
  return { ...made, again };
}

test("BU8.6, ES5.1-ES5.3: an open rebuild of a stacked PR moves to main and lands after the prerequisite lands", () => {
  for (const kept of [true, false]) {
    const { c, hub, design, again, calls, updates } = rebuilt();
    const before = row(runPass(c, true), "generate");
    assert.equal(before.phase.kind, "early");
    assert.equal(before.pullUrl, again.url);
    lands(design, again);
    // GitHub deleted design's branch and moved #13, or the branch stays.
    if (!kept) hub.bases.set(13, "main");
    const read = row(runPass(c, false), "generate");
    assert.equal(
      read.phase.next,
      kept
        ? `Move ${again.url} from ${branch("design")} to main on a writing pass.`
        : `Merge main at landed-design into ${again.url} on a writing pass.`,
      `kept ${kept}`,
    );
    const r = runPass(c, true),
      x = row(r, "generate");
    assert.equal(x.phase.kind, "base-update", `kept ${kept}`);
    assert.equal(x.pullUrl, again.url);
    assert.deepEqual(moves(calls), kept ? ["move #13 to main"] : []);
    assert.deepEqual(updates, [13]);
    assert.equal(stackedOf(c), undefined);
    // BU8.6: the task reads #13 by its branch, which its claim branch's
    // closed PR no longer leads to.
    const at = c.ledger.read().state.tasks.generate?.attempt;
    assert.equal(at?.rebuild, again.branch);
    assert.equal(at?.published, undefined);
    // GitHub merges main in, and the new head passes.
    Object.assign(again, {
      head: "rebuild-holds-main",
      incorporated: true,
      behind: false,
    });
    runPass(c, true);
    assert.equal(again.merged, now);
    const done = row(runPass(c, true), "generate");
    assert.equal(done.phase.kind, "done");
    assert.equal(
      c.ledger.read().state.tasks.generate?.finished?.head,
      "rebuild-holds-main",
    );
    assert.deepEqual(moves(calls), kept ? ["move #13 to main"] : []);
  }
});

test("BU8.6, ES5.3: a rebuild merged into main after the prerequisite lands is the landing", () => {
  const { c, hub, design, again } = rebuilt();
  lands(design, again);
  hub.bases.set(13, "main");
  Object.assign(again, {
    incorporated: true,
    behind: false,
    merged: now,
    open: false,
    contained: true,
    commit: "landed-rebuild",
  });
  const x = row(runPass(c, true), "generate");
  assert.equal(x.phase.kind, "done", x.phase.next);
  assert.equal(
    c.ledger.read().state.tasks.generate?.finished?.head,
    again.head,
  );
});

test("BU8.6, ES6.2: a rebuild merged into the prerequisite's branch stays a conflict naming it after the prerequisite lands", () => {
  const { c, design, again, calls } = rebuilt();
  Object.assign(again, {
    merged: now,
    open: false,
    contained: true,
    commit: "landed-rebuild",
  });
  const text = `${again.url} merged into ${branch("design")}, not main. Reconcile it with design's ${design.url}.`;
  assert.equal(row(runPass(c, true), "generate").phase.next, text);
  lands(design, again);
  for (const write of [true, false, true]) {
    const r = runPass(c, write),
      x = row(r, "generate");
    assert.equal(x.phase.kind, "conflict", `write ${write}`);
    assert.equal(x.phase.next, text);
    assert.equal(x.notice, "conflict");
    assert.equal(x.pullUrl, again.url);
    assert.equal(x.phase.head, again.head);
    assert.ok(!r.assignments.some((a) => a.task === "generate"));
  }
  assert.deepEqual(moves(calls), []);
  assert.equal(c.ledger.read().state.tasks.generate?.finished, undefined);
});

test("BU8.6, ES5.2, ES5.3: a remote host's rebuild GitHub moved to main takes main and lands", () => {
  const { c } = setup(),
    hub = new GateForge();
  Object.assign(c, { hub, ledger: new Ledger(hub, slug, c.plan.name) });
  c.policy = early();
  delete c.session;
  c.worker = {
    call: (_op, a) => ({ state: "accepted", id: `run-${a.task}` }),
  };
  const { design, pr } = stack(c, hub);
  pr.open = false;
  const again = prOf("generate", 13, {
    missing: [],
    branch: `${branch("generate")}-2`,
    head: "head-rebuild",
  });
  hub.pulls.set(again.branch, again);
  hub.bases.set(13, "main");
  lands(design, again);
  const x = row(runPass(c, true), "generate");
  assert.equal(x.phase.kind, "base-update", x.phase.next);
  assert.equal(x.pullUrl, again.url);
  const at = () => c.ledger.read().state.tasks.generate?.attempt;
  assert.equal(at()?.rebuild, again.branch);
  // The rebuild isn't the host's publication, so its new head needs no
  // confirmation from the host.
  assert.equal(at()?.published, undefined);
  // GitHub merges main in, and the new head passes.
  Object.assign(again, {
    head: "rebuild-holds-main",
    incorporated: true,
    behind: false,
  });
  const landing = row(runPass(c, true), "generate");
  assert.notEqual(landing.phase.kind, "conflict", landing.phase.next);
  assert.equal(again.merged, now);
  assert.equal(row(runPass(c, true), "generate").phase.kind, "done");
  assert.equal(
    c.ledger.read().state.tasks.generate?.finished?.head,
    "rebuild-holds-main",
  );
});

test("BU8.6: of two rebuilds after the prerequisite lands, the merged one is the landing", () => {
  const { c, hub, design, again } = rebuilt();
  const third = prOf("generate", 14, {
    branch: `${branch("generate")}-3`,
    head: "head-third",
    missing: [],
    incorporated: true,
    merged: now,
    open: false,
    contained: true,
    commit: "landed-third",
  });
  hub.pulls.set(third.branch, third);
  hub.bases.set(14, "main");
  lands(design, again);
  const x = row(runPass(c, true), "generate");
  assert.equal(x.phase.kind, "done", x.phase.next);
  assert.equal(
    c.ledger.read().state.tasks.generate?.finished?.head,
    "head-third",
  );
});

test("BU8.6: an open or merged claim PR wins over a rebuild, before and after the prerequisite lands", () => {
  for (const merged of [false, true])
    for (const landed of [false, true]) {
      const { c, design, pr, again, calls } = rebuilt();
      // #12 is open or merged into design's branch, beside the rebuild #13.
      Object.assign(
        pr,
        merged
          ? {
              open: false,
              merged: now,
              contained: true,
              commit: "landed-head-generate",
            }
          : { open: true },
      );
      if (landed) lands(design, pr);
      const r = runPass(c, true),
        x = row(r, "generate"),
        at = `merged ${merged} landed ${landed}`;
      assert.equal(x.pullUrl, pr.url, at);
      if (merged)
        assert.equal(
          x.phase.next,
          `${pr.url} merged into ${branch("design")}, not main. Reconcile it with design's ${design.url}.`,
          at,
        );
      else assert.equal(x.phase.kind, landed ? "base-update" : "early", at);
      assert.deepEqual(
        moves(calls),
        landed && !merged ? ["move #12 to main"] : [],
        at,
      );
      assert.notEqual(
        c.ledger.read().state.tasks.generate?.attempt?.published?.number,
        again.number,
      );
    }
});

test("BU8.6: a PR GitHub moved to main and a person then closed is read on main", () => {
  const { c, hub, design, pr } = stacked();
  lands(design, pr);
  hub.bases.set(12, "main");
  pr.open = false;
  for (const write of [true, false]) {
    const x = row(runPass(c, write), "generate");
    assert.equal(x.phase.kind, "conflict");
    assert.equal(x.phase.next, "Inspect the closed, unmerged PR.");
    assert.equal(x.pullUrl, pr.url);
  }
});

test("BU8.6: two rebuilds of a closed stacked PR after the prerequisite lands are a conflict", () => {
  const { c, hub, design, pr, again, calls } = rebuilt();
  const third = prOf("generate", 14, {
    missing: [],
    branch: `${branch("generate")}-3`,
  });
  hub.pulls.set(third.branch, third);
  lands(design, again);
  // One rebuild stays on design's branch, and GitHub moved the other.
  hub.bases.set(14, "main");
  for (const write of [true, false]) {
    const x = row(runPass(c, write), "generate");
    assert.equal(x.phase.kind, "conflict");
    assert.equal(
      x.phase.next,
      `${again.url} and ${third.url} each rebuild ${pr.url}; close all but one.`,
    );
    assert.equal(x.pullUrl, pr.url);
  }
  assert.deepEqual(moves(calls), []);
});

test("ES5.1: after the prerequisite lands, a remote host's calls for a task with no PR yet carry no early record", () => {
  const { c } = setup(),
    hub = new GateForge(),
    sent: string[] = [];
  Object.assign(c, { hub, ledger: new Ledger(hub, slug, c.plan.name) });
  c.policy = early();
  delete c.session;
  c.worker = {
    call: (op, a) => {
      if (a.task === "generate") sent.push(`${op} ${a.early?.branch ?? "-"}`);
      return { state: "accepted", id: `run-${a.task}` };
    },
  };
  const { design, pr } = stack(c, hub, false);
  assert.ok(sent.includes(`dispatch ${branch("design")}`), sent.join());
  lands(design, pr);
  sent.length = 0;
  runPass(c, true);
  assert.ok(sent.length > 0);
  assert.deepEqual(
    sent.filter((x) => !x.endsWith(" -")),
    [],
  );
});

test("ES5.1: a revision that drops the prerequisite moves the PR to main before it lands", () => {
  const { c, design, calls } = stacked();
  // design joins the parallel group, so generate no longer waits on it.
  const later = revise(c, (text) =>
    text.replace(
      "- [ ] `design` Define union mapping\n  - Review the mapping.\n- [ ] `build` Build the mapping (**PARALLEL**)\n",
      "- [ ] `build` Build the mapping (**PARALLEL**)\n  - [ ] `design` Define union mapping\n    - Review the mapping.\n",
    ),
  );
  assert.deepEqual(later.plan.diagnostics, []);
  assert.deepEqual(
    later.plan.tasks.find((t) => t.id === "generate")?.requires,
    [],
  );
  const r = runPass(later, true);
  assert.equal(design.open, true);
  assert.ok(
    r.actions.includes("Moved generate's PR to main"),
    r.actions.join(),
  );
  assert.deepEqual(moves(calls), ["move #12 to main"]);
  assert.equal(earlyOf(c), undefined);
  assert.equal(stackedOf(c), undefined);
});

test("ES5.2, ES5.3, ES5.4: the task lands by squash after checks and lenses pass on the head that holds main, and stops counting as early", () => {
  const { c, hub, design, pr, updates } = stacked(
    { lenses: { adversarial: "lenses/adversarial.md" } },
    { lenses: ["adversarial"] },
  );
  const merged: string[] = [],
    merge = hub.merge.bind(hub);
  hub.merge = (d, p) => {
    merged.push(`${p.number} ${p.head} ${d.method}`);
    merge(d, p);
  };
  // #12 passed its checks and lens on its stacked head, and lands nowhere.
  assert.equal(row(runPass(c, true), "generate").phase.kind, "early");
  lands(design, pr);
  hub.bases.set(12, "main");
  assert.equal(row(runPass(c, true), "generate").phase.kind, "base-update");
  assert.deepEqual(updates, [12]);
  assert.deepEqual(merged, []);
  // GitHub merges main in. The new head waits for its checks and lens.
  Object.assign(pr, {
    head: "holds-main",
    incorporated: true,
    behind: false,
    missing: ["test", "avoozl/lens/adversarial"],
  });
  assert.notEqual(row(runPass(c, true), "generate").phase.kind, "landing");
  assert.deepEqual(merged, []);
  pr.missing = ["avoozl/lens/adversarial"];
  runPass(c, true);
  assert.deepEqual(merged, []);
  // The gate no longer holds #12 as early.
  assert.notEqual(new Evaluation(gate(c)).verdict(12)?.pass, "early");
  pr.missing = [];
  runPass(c, true);
  assert.deepEqual(merged, ["12 holds-main squash"]);
  const done = row(runPass(c, true), "generate");
  assert.equal(done.phase.kind, "done");
  assert.equal(
    c.ledger.read().state.tasks.generate?.finished?.head,
    "holds-main",
  );
});

/**
 * design and schema each have a PR, and generate and fixtures wait on them
 * one apiece, under `earlyClaims: 1`. With `right` first, schema and
 * fixtures come first in plan order. With `third`, beta waits on alpha
 * after them all.
 */
function pair(right = false, third = false) {
  const left = [
      "  - [ ] `left` Build the left",
      "    - [ ] `design` Design",
      "      - It reads.",
      "    - [ ] `generate` Generate",
      "      - It generates.",
    ],
    other = [
      "  - [ ] `right` Build the right",
      "    - [ ] `schema` Schema",
      "      - It parses.",
      "    - [ ] `fixtures` Fixtures",
      "      - They compile.",
    ],
    folder = {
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
          "- [ ] `pair` Build both (**PARALLEL**)",
          ...(right ? [...other, ...left] : [...left, ...other]),
          ...(third
            ? [
                "  - [ ] `third` Build the third",
                "    - [ ] `alpha` Alpha",
                "      - It runs.",
                "    - [ ] `beta` Beta",
                "      - It checks.",
              ]
            : []),
        ].join("\n"),
      },
    },
    { c } = setup(folder),
    hub = new GateForge();
  Object.assign(c, { hub, ledger: new Ledger(hub, slug, c.plan.name) });
  c.policy = early({ earlyClaims: 1 });
  return { c, hub };
}

test("ES1.3, ES2.5, ES5.4: a landed prerequisite's watch with no open PR off the base frees the slot for a task earlier in plan order", () => {
  for (const mode of ["moved", "kept", "none", "closed", "refused"]) {
    const { c, hub } = pair(true),
      { design, pr } = stack(c, hub, mode !== "none"),
      schema = prOf("schema", 13);
    hub.pulls.set(branch("schema"), schema);
    const order = runPass(c, true);
    assert.deepEqual(
      order.rows
        .map((x) => x.task)
        .filter((x) => x !== "design" && x !== "schema"),
      ["fixtures", "generate"],
    );
    assert.equal(
      row(order, "fixtures").phase.next,
      "Claim on the next bounded pass.",
    );
    if (mode === "closed") pr.open = false;
    if (mode === "refused")
      hub.retarget = () => {
        throw new GitHubHttpError(422, "Base is locked");
      };
    lands(design, pr);
    if (mode === "moved") hub.bases.set(12, "main");
    // fixtures comes first, while generate's claim is still early.
    const landing = runPass(c, true);
    assert.equal(
      row(landing, "fixtures").phase.next,
      "Claim on the next bounded pass.",
      mode,
    );
    // ES5.4: only a PR GitHub refused to move still targets design's branch.
    for (const write of [false, true]) {
      const x = row(runPass(c, write), "fixtures");
      if (mode === "refused")
        assert.equal(x.phase.next, "Claim on the next bounded pass.", mode);
      else
        assert.equal(
          x.phase.kind,
          write ? "running" : "ready",
          `${mode} ${write}`,
        );
    }
    assert.equal(!!stackedOf(c)?.open, mode === "refused", mode);
  }
});

test("ES1.3, ES2.5: a landed prerequisite's watch with no open PR off the base frees no slot it doesn't hold", () => {
  for (const mode of ["none", "closed"]) {
    const { c, hub } = pair(false, true),
      // generate claims early on design's #11 and, in "none", opens no PR.
      { design, pr } = stack(c, hub, mode !== "none");
    if (mode === "closed") pr.open = false;
    lands(design, pr);
    for (const _ of [1, 2]) runPass(c, true);
    assert.ok(stackedOf(c), mode);
    assert.equal(stackedOf(c)?.open, undefined, mode);
    // fixtures takes the one early slot on schema's PR.
    hub.pulls.set(branch("schema"), prOf("schema", 13));
    runPass(c, true);
    assert.equal(earlyOf(c, "fixtures")?.task, "schema", mode);
    // beta comes after generate's watch and still finds the slot taken.
    hub.pulls.set(branch("alpha"), prOf("alpha", 14));
    for (const _ of [1, 2]) {
      const x = row(runPass(c, true), "beta");
      assert.equal(x.phase.next, "Claim on the next bounded pass.", mode);
    }
    const held = Object.entries(c.ledger.read().state.tasks)
      .filter(([, t]) => t?.attempt?.assignment.early)
      .map(([id]) => id);
    assert.deepEqual(held, ["fixtures"], mode);
  }
});

test("ES1.3, ES5.4: a PR GitHub refused to move frees the slot once a person moves or closes it", () => {
  for (const then of ["moves", "closes"]) {
    // fixtures comes after generate when a person moves #12, and before it
    // when a person closes #12.
    const { c, hub } = pair(then === "closes"),
      { design, pr } = stack(c, hub),
      schema = prOf("schema", 13);
    hub.pulls.set(branch("schema"), schema);
    hub.retarget = () => {
      throw new GitHubHttpError(422, "Base is locked");
    };
    lands(design, pr);
    runPass(c, true);
    const refused = runPass(c, true);
    assert.equal(row(refused, "generate").phase.kind, "conflict");
    assert.equal(
      row(refused, "fixtures").phase.next,
      "Claim on the next bounded pass.",
    );
    assert.equal(stackedOf(c)?.open, true);
    if (then === "moves") {
      hub.bases.set(12, "main");
      // generate's watch ends before fixtures is reached.
      const r = runPass(c, true);
      assert.equal(row(r, "fixtures").phase.kind, "running", then);
      assert.equal(stackedOf(c), undefined);
    } else {
      pr.open = false;
      // fixtures still sees the flag from the last pass, which this pass
      // clears, so the pass after starts it.
      const r = runPass(c, true);
      assert.equal(
        row(r, "generate").phase.next,
        "Inspect the closed, unmerged PR.",
      );
      assert.equal(
        row(r, "fixtures").phase.next,
        "Claim on the next bounded pass.",
      );
      assert.equal(stackedOf(c)?.open, undefined);
      assert.equal(
        row(runPass(c, true), "fixtures").phase.kind,
        "running",
        then,
      );
    }
  }
});

test("ES5.4, ES2.5: an early claim whose prerequisite lands frees its slot in the same pass once no open PR targets that prerequisite's branch", () => {
  for (const mode of ["moved", "kept", "none"]) {
    const opened = mode !== "none";
    const { c, hub } = pair();
    // generate takes the one early slot, on design's PR, before schema's opens.
    const { design, pr } = stack(c, hub, opened),
      schema = prOf("schema", 13);
    hub.pulls.set(branch("schema"), schema);
    const full = row(runPass(c, true), "fixtures");
    assert.equal(full.phase.next, "Claim on the next bounded pass.");
    lands(design, pr);
    if (mode === "moved") hub.bases.set(12, "main");
    const read = runPass(c, false);
    assert.equal(
      row(read, "generate").phase.kind,
      opened ? "base-update" : "running",
    );
    // ES1.3: a read-only pass can't move #12 off design's kept branch, so
    // the claim still counts there.
    assert.equal(
      row(read, "fixtures").phase.next,
      mode === "kept"
        ? "Claim on the next bounded pass."
        : `Start early on ${schema.url} at ${schema.head}, ahead of schema's landing.`,
      mode,
    );
    assert.equal(row(runPass(c, true), "fixtures").phase.kind, "running");
    assert.equal(earlyOf(c), undefined);
    assert.equal(!stackedOf(c), opened);
    assert.equal(earlyOf(c, "fixtures")?.task, "schema");
  }
});

test("ES2.4: a task waits on a prerequisite whose own PR is stacked, and starts early once that PR targets main", () => {
  // design -> generate -> publish, as is-revise-pushed -> is-links -> is-reopen.
  const { c } = setup({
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
          "- [ ] `design` Design",
          "  - It reads.",
          "- [ ] `generate` Generate",
          "  - It generates.",
          "- [ ] `publish` Publish",
          "  - It publishes.",
        ].join("\n"),
      },
    }),
    hub = new GateForge();
  Object.assign(c, { hub, ledger: new Ledger(hub, slug, c.plan.name) });
  c.policy = early(
    { lenses: { adversarial: "lenses/adversarial.md" } },
    { lenses: ["adversarial"] },
  );
  hub.files.set("lenses/adversarial.md", "Break the change.\n");
  const { design, pr } = stack(c, hub);
  // design's PR #11 into main moved to a head where only its lens is
  // pending, so generate's #12 must take it: `base-update`, a row an early
  // start accepts.
  Object.assign(design, {
    head: "head-design-2",
    missing: ["avoozl/lens/adversarial"],
  });
  Object.assign(pr, {
    behind: true,
    incorporated: false,
    baseHead: "head-design-2",
    mergeable: true,
  });
  for (const write of [false, true]) {
    const r = runPass(c, write);
    assert.equal(row(r, "generate").phase.kind, "base-update");
    const x = row(r, "publish");
    assert.equal(x.phase.kind, "prerequisites");
    assert.equal(x.phase.next, "Verify generate.");
    assert.equal(c.ledger.read().state.tasks.publish?.attempt, undefined);
  }
  // design lands, and a writing pass moves #12 to main.
  lands(design, pr);
  pr.missing = ["test"];
  // A read-only pass can't move #12 off design's kept branch, so it waits.
  assert.equal(row(runPass(c, false), "publish").phase.kind, "prerequisites");
  const moved = runPass(c, true);
  assert.ok(moved.actions.includes("Moved generate's PR to main"));
  assert.equal(stackedOf(c), undefined);
  // The same pass starts publish early on #12, now into main.
  assert.equal(row(moved, "publish").phase.kind, "running");
  assert.deepEqual(earlyOf(c, "publish"), {
    task: "generate",
    branch: branch("generate"),
    head: pr.head,
    url: pr.url,
  });
});

test("GitHub.openPull reads the open PR from a branch with its base, and GitHub.retarget changes the base", () => {
  const pr = (number: number, ref: string, base: string, from = slug) => ({
    number,
    html_url: `u${number}`,
    head: { ref, sha: `h${number}`, repo: { full_name: from } },
    base: { ref: base, repo: { full_name: slug } },
  });
  const seen: string[] = [];
  let rows = [
    pr(1, "task", "avoozl/x/prior"),
    pr(2, "task-2", "main"),
    pr(3, "task", "main", "fork/sdk"),
  ];
  class Api extends GitHub {
    override list<T>(endpoint: string): T[] {
      seen.push(decodeURIComponent(endpoint));
      return structuredClone(rows) as T[];
    }
    override api<T>(endpoint: string, method = "GET", input?: unknown): T {
      seen.push(`${method} ${endpoint} ${JSON.stringify(input)}`);
      return null as T;
    }
  }
  const hub = new Api();
  assert.deepEqual(hub.openPull(slug, "task"), {
    number: 1,
    url: "u1",
    head: "h1",
    base: "avoozl/x/prior",
  });
  assert.deepEqual(seen, [`repos/${slug}/pulls?state=open&head=test:task`]);
  assert.equal(hub.openPull(slug, "task", "fork/sdk")?.number, 3);
  rows = [pr(1, "task", "main", "fork/sdk")];
  assert.equal(hub.openPull(slug, "task"), null);
  rows = [
    {
      ...pr(1, "task", "main"),
      base: { ref: "main", repo: { full_name: "o/r" } },
    },
  ];
  assert.equal(hub.openPull(slug, "task"), null);
  rows = [pr(1, "task", "main"), pr(4, "task", "next")];
  assert.throws(() => hub.openPull(slug, "task"), /Multiple PRs claim/);
  seen.length = 0;
  hub.retarget(slug, 12, "main");
  assert.deepEqual(seen, [`PATCH repos/${slug}/pulls/12 {"base":"main"}`]);
});
