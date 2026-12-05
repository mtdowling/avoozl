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
        earlyStart: true,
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
      p = hub.pulls.get(b);
    // An unbound read lists PRs by head repository, so a fork's is missed.
    if (p && !binding && (forks.get(p.number) ?? slug) !== from) return null;
    if (p && baseOf(p) !== d.base) {
      if (binding) throw Error("PR destination changed during observation.");
      return null;
    }
    return observe(...args);
  }) as Forge["observe"];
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

test("ES5.1, ES6.2: a remote host's stacked PR from a fork is read from the fork, and moves to main or stays a conflict", () => {
  for (const merged of [false, true]) {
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
    lands(design, pr);
    const x = row(runPass(c, true), "generate");
    if (merged) {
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

test("ES5.4, ES2.5: an early claim whose prerequisite lands frees its slot in the same pass, with or without its PR open", () => {
  for (const opened of [true, false]) {
    // design and schema each have a PR, and generate and fixtures wait on
    // them one apiece.
    const folder = {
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
            "  - [ ] `left` Build the left",
            "    - [ ] `design` Design",
            "      - It reads.",
            "    - [ ] `generate` Generate",
            "      - It generates.",
            "  - [ ] `right` Build the right",
            "    - [ ] `schema` Schema",
            "      - It parses.",
            "    - [ ] `fixtures` Fixtures",
            "      - They compile.",
          ].join("\n"),
        },
      },
      { c } = setup(folder),
      hub = new GateForge();
    Object.assign(c, { hub, ledger: new Ledger(hub, slug, c.plan.name) });
    c.policy = early({ earlyClaims: 1 });
    // generate takes the one early slot, on design's PR, before schema's opens.
    const { design, pr } = stack(c, hub, opened),
      schema = prOf("schema", 13);
    hub.pulls.set(branch("schema"), schema);
    const full = row(runPass(c, true), "fixtures");
    assert.equal(full.phase.next, "Claim on the next bounded pass.");
    lands(design, pr);
    hub.bases.set(12, "main");
    const read = runPass(c, false);
    assert.equal(
      row(read, "generate").phase.kind,
      opened ? "base-update" : "running",
    );
    assert.equal(
      row(read, "fixtures").phase.next,
      `Start early on ${schema.url} at ${schema.head}, ahead of schema's landing.`,
    );
    assert.equal(row(runPass(c, true), "fixtures").phase.kind, "running");
    assert.equal(earlyOf(c), undefined);
    assert.equal(!stackedOf(c), opened);
    assert.equal(earlyOf(c, "fixtures")?.task, "schema");
  }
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
