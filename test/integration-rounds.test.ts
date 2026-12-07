import { test } from "node:test";
import assert from "node:assert/strict";
import { integrate } from "../src/integration.ts";
import { policy } from "../src/policy.ts";
import type { Evidence, Journal } from "../src/state.ts";
import { Forge, now, pull, settings, setup, slug } from "./epic-fixtures.ts";
import { landOn, onPullCreate } from "./integration-fixtures.ts";
import { runPass } from "../src/pass.ts";

const pe = (integration: Record<string, unknown> = {}, over = {}) =>
  policy({
    specsPath: "specs",
    specsBranch: "trunk",
    runner: "driver",
    repositories: {
      pe: {
        repository: slug,
        base: "develop",
        checks: ["ci"],
        method: "squash",
        landing: "auto",
        ...over,
      },
    },
    integrations: {
      pe: { base: "release", method: "merge", every: 2, ...integration },
    },
  });

test("every parses as a positive integer, only with merge, never on a shadow", () => {
  assert.equal(pe().integrations.pe.every, 2);
  assert.equal(pe({ every: undefined }).integrations.pe.every, undefined);
  for (const every of [0, 2.5, "2"])
    assert.throws(() => pe({ every }), /policy integer of at least 1/);
  assert.throws(
    () => pe({ repository: "team/final" }),
    /Remove every from shadow integration pe/,
  );
  for (const method of ["squash", "rebase"])
    assert.throws(() => pe({ method }), /method to merge to use every/);
  // A method inherited from the destination counts too.
  assert.throws(
    () =>
      policy({
        specsBranch: "trunk",
        repositories: {
          pe: {
            repository: slug,
            base: "develop",
            checks: ["ci"],
            method: "squash",
          },
        },
        integrations: { pe: { base: "release", every: 2 } },
      }),
    /method to merge/,
  );
});

/**
 * An integration branch `develop` whose first-parent history from `s0`
 * holds the commits pushed with `land`, and the round PRs a pass opens.
 */
function history(p = pe()) {
  const hub = new Forge(),
    state: Journal = {
      version: 1,
      epic: "mapping",
      tracking: slug,
      specIssues: {},
      tasks: {},
    },
    done = new Map<string, Evidence>(),
    created: string[] = [],
    opened: Record<string, string>[] = [];
  let tip = "s0";
  // The claim start holds the final base, as after a sync.
  hub.commits.set("s0", {
    sha: "s0",
    tree: { sha: "t" },
    parents: [{ sha: "r0" }],
    message: "",
  });
  /** Each task PR head's commit messages, oldest first. */
  const messages = new Map<string, string[]>();
  hub.commitMessages = (_repo, _from, to) => messages.get(to) ?? [];
  hub.branches.set("develop", tip);
  hub.branches.set("release", "r0");
  // Ancestry by every parent.
  hub.compare = (_repo, a, b) => {
    const seen = new Set<string>(),
      todo = [b];
    while (todo.length) {
      const c = todo.pop()!;
      if (c === a) return true;
      if (seen.has(c) || !hub.commits.has(c)) continue;
      seen.add(c);
      todo.push(...hub.commits.get(c)!.parents.map((x) => x.sha));
    }
    return false;
  };
  const createRef = hub.createRef.bind(hub);
  hub.createRef = (repo, name, sha) => {
    created.push(`${name}@${sha}`);
    createRef(repo, name, sha);
  };
  onPullCreate(hub, (b) => {
    opened.push(b);
    hub.pulls.set(
      b.head,
      pull("round", {
        number: 50 + opened.length,
        url: `https://github.com/${slug}/pull/${50 + opened.length}`,
        branch: b.head,
        head: hub.branches.get(b.head)!,
      }),
    );
  });
  hub.merge = () => {};
  /** Pushes `sha` onto develop; a task's verified landing when `task` is set. */
  const land = (sha: string, task?: string) => {
    hub.commits.set(sha, {
      sha,
      tree: { sha: "t" },
      parents: [{ sha: tip }, ...(task ? [] : [{ sha: "r0" }])],
      message: "",
    });
    tip = sha;
    hub.branches.set("develop", tip);
    if (!task) return;
    const e = {
      task,
      head: `head-${task}`,
      repository: slug,
      commit: sha,
      url: `https://github.com/${slug}/pull/${sha}`,
      at: now,
    };
    state.tasks[task] = {
      finished: e,
      attempt: {
        assignment: {
          task,
          start: "s0",
          destination: p.repositories.pe,
        } as never,
        session: "one",
        host: "local",
      },
    };
    done.set(task, e);
  };
  const run = (all = false) =>
    integrate(hub, p, state, done, true, () => {}, true, now, all)[0];
  /** The round PR from branch `n` merges with a merge commit. */
  const merge = (n: number) =>
    Object.assign(hub.pulls.get(`avoozl-final/mapping/pe/${n}`)!, {
      open: false,
      merged: now,
      commit: `round-${n}`,
      contained: true,
    });
  /** Pushes one plain commit per message, then `task`'s rebase landing. */
  const rebase = (task: string, ...shas: string[]) => {
    const last = shas.pop()!;
    for (const sha of shas) {
      hub.commits.set(sha, {
        sha,
        tree: { sha: "t" },
        parents: [{ sha: tip }],
        message: sha,
      });
      tip = sha;
    }
    land(last, task);
    hub.commits.get(last)!.message = last;
    messages.set(`head-${task}`, [...shas, last]);
  };
  return { hub, state, created, opened, land, rebase, messages, run, merge };
}

test("two verified landings start round 1 at the integration head, and more landings start no round 2", () => {
  const t = history();
  t.land("t1", "a");
  assert.equal(t.run(), undefined);
  assert.deepEqual(t.created, []);
  t.land("t2", "b");
  let row = t.run();
  assert.deepEqual(t.created, ["avoozl-final/mapping/pe/1@t2"]);
  assert.deepEqual(
    [t.opened[0].title, t.opened[0].head, t.opened[0].base],
    ["Integrate mapping, round 1", "avoozl-final/mapping/pe/1", "release"],
  );
  assert.deepEqual([row.head, row.state, row.wait], ["t2", "ready", "landing"]);
  t.land("t3", "c");
  t.land("t4", "d");
  row = t.run();
  assert.equal(row.head, "t2");
  assert.equal(t.created.length, 1);
  assert.equal(t.opened.length, 1);
  assert.deepEqual(t.state.rounds?.pe, [
    { n: 1, head: "t2", tasks: ["a", "b"] },
  ]);
  // No freeze holds the other integrations' set.
  assert.equal(t.state.freeze, undefined);
});

test("a task landing during round 1 joins round 2, and a verified round 1 is recorded", () => {
  const t = history();
  t.land("t1", "a");
  t.land("t2", "b");
  t.run();
  t.land("t3", "c");
  assert.equal(t.run().head, "t2");
  t.merge(1);
  assert.equal(t.run(), undefined);
  const [one] = t.state.rounds!.pe;
  assert.deepEqual(
    [one.n, one.head, one.receipt?.commit, one.receipt?.head],
    [1, "t2", "round-1", "t2"],
  );
  assert.equal(t.state.integrated, undefined);
  // One task waits; a second starts round 2 from the new head.
  assert.equal(t.run(), undefined);
  t.land("t4", "d");
  const row = t.run();
  assert.deepEqual(t.created.at(-1), "avoozl-final/mapping/pe/2@t4");
  assert.equal(t.opened.at(-1)?.title, "Integrate mapping, round 2");
  assert.deepEqual(t.state.rounds!.pe[1].tasks, ["c", "d"]);
  assert.equal(row.head, "t4");
});

test("a commit with no verified landing of the epic stops the freeze before it, or gives conflict", () => {
  let t = history();
  t.land("t1", "a");
  t.land("t2", "b");
  t.land("x");
  t.hub.commits.get("x")!.parents = [{ sha: "t2" }];
  t.land("t3", "c");
  t.run();
  assert.deepEqual(t.created, ["avoozl-final/mapping/pe/1@t2"]);
  t = history();
  t.land("t1", "a");
  t.land("x");
  t.hub.commits.get("x")!.parents = [{ sha: "t1" }];
  t.land("t2", "b");
  const row = t.run();
  assert.deepEqual(t.created, []);
  assert.equal(row.wait, "conflict");
  assert.match(
    row.next,
    /Commit x on develop is no verified landing of mapping/,
  );
});

test("a sync merge commit counts toward a round's freeze", () => {
  const t = history();
  t.land("t1", "a");
  t.land("m1");
  t.land("t2", "b");
  t.state.syncMerges = { pe: ["m1"] };
  t.run();
  assert.deepEqual(t.created, ["avoozl-final/mapping/pe/1@t2"]);
  t.merge(1);
  t.run();
  assert.deepEqual(t.state.syncMerges.pe, []);
});

test("a rebase landing's commits count toward a round's freeze", () => {
  let t = history(pe({}, { method: "rebase" }));
  t.rebase("a", "a1", "a2");
  t.rebase("b", "b1", "b2", "b3");
  t.run();
  assert.deepEqual(t.created, ["avoozl-final/mapping/pe/1@b3"]);
  assert.deepEqual(t.state.rounds?.pe[0].tasks, ["a", "b"]);
  // The last round holds a lone multi-commit task too.
  t = history(pe({}, { method: "rebase" }));
  t.rebase("a", "a1", "a2", "a3");
  assert.equal(t.run(true).head, "a3");
  assert.deepEqual(t.created, ["avoozl-final/mapping/pe/1@a3"]);
});

test("a rebase landing counts whatever merge or empty commits its head dropped", () => {
  const merge = "Merge branch 'develop' into a";
  const heads: [string, string[]][] = [
    // A base update merged into the head, last or between commits.
    ["merge last", ["a1", "a2", merge]],
    ["merge between", ["a1", merge, "a2"]],
    // Two base updates, and an empty commit, all dropped by the rebase.
    ["two merges", [merge, "a1", merge, "a2"]],
    ["empty", ["a1", "empty", "a2"]],
  ];
  for (const [name, head] of heads) {
    for (const all of [false, true]) {
      const t = history(pe({}, { method: "rebase" }));
      t.rebase("a", "a1", "a2");
      t.messages.set("head-a", head);
      if (!all) t.rebase("b", "b1");
      const row = t.run(all);
      assert.deepEqual(
        [name, t.created],
        [name, [`avoozl-final/mapping/pe/1@${all ? "a2" : "b1"}`]],
      );
      assert.notEqual(row.wait, "conflict", name);
    }
  }
  // Two head commits with one message land as two commits that both count.
  const t = history(pe({}, { method: "rebase" }));
  t.rebase("a", "a1", "a2");
  t.hub.commits.get("a1")!.message = "fix";
  t.hub.commits.get("a2")!.message = "fix";
  t.messages.set("head-a", ["fix", merge, "fix"]);
  t.rebase("b", "b1");
  t.run();
  assert.deepEqual(t.created, ["avoozl-final/mapping/pe/1@b1"]);
  // A message used once can't account for a second landed commit.
  const u = history(pe({}, { method: "rebase" }));
  u.rebase("a", "a1", "a2");
  u.hub.commits.get("a1")!.message = "fix";
  u.hub.commits.get("a2")!.message = "fix";
  u.messages.set("head-a", ["other", "fix"]);
  u.rebase("b", "b1");
  assert.equal(u.run().wait, "conflict");
});

test("a merge landing's merge commit and a squash count as one commit each", () => {
  // A merge landing: its own merge commit, with the head as second parent.
  let t = history(pe({}, { method: "merge" }));
  t.land("t1", "a");
  t.hub.commits.get("t1")!.parents.push({ sha: "head-a" });
  t.land("t2", "b");
  t.run();
  assert.deepEqual(t.created, ["avoozl-final/mapping/pe/1@t2"]);
  // A squash whose message is the head's one commit's takes nothing more.
  t = history();
  t.land("x");
  t.hub.commits.get("x")!.parents = [{ sha: "s0" }];
  t.hub.commits.get("x")!.message = "x";
  t.land("a1", "a");
  t.hub.commits.get("a1")!.message = "a1";
  t.messages.set("head-a", ["a1"]);
  t.land("b1", "b");
  assert.match(t.run().next, /Commit x on develop/);
});

test("a commit a rebase landing doesn't account for still stops the freeze", () => {
  // A commit below the landing whose message the head lacks.
  let t = history(pe({}, { method: "rebase" }));
  t.rebase("a", "a1", "a2");
  t.messages.set("head-a", ["other", "a2"]);
  t.rebase("b", "b1");
  let row = t.run();
  assert.deepEqual([t.created, row.wait], [[], "conflict"]);
  assert.match(row.next, /Commit a1 on develop is no verified landing/);
  // A rebase never lands a merge commit, so one on develop never belongs.
  t = history(pe({}, { method: "rebase" }));
  t.rebase("a", "a1", "m", "a2");
  t.hub.commits.get("m")!.parents.push({ sha: "r0" });
  t.rebase("b", "b1");
  row = t.run();
  assert.deepEqual([t.created, row.wait], [[], "conflict"]);
  assert.match(row.next, /Commit a1 on develop/);
  // A squash accounts for its commit alone.
  t = history();
  t.land("x");
  t.hub.commits.get("x")!.parents = [{ sha: "s0" }];
  t.hub.commits.get("x")!.message = "x";
  t.land("a2", "a");
  t.hub.commits.get("a2")!.message = "a2";
  t.messages.set("head-a", ["x", "a1"]);
  t.land("b1", "b");
  row = t.run();
  assert.deepEqual([t.created, row.wait], [[], "conflict"]);
  assert.match(row.next, /Commit x on develop/);
});

test("a round freezes only once the sync brought the last round's landing in", () => {
  const t = history(pe({}, { method: "merge" }));
  t.land("t1", "a");
  t.land("t2", "b");
  t.run();
  t.merge(1);
  t.hub.commits.set("round-1", {
    sha: "round-1",
    tree: { sha: "t" },
    parents: [{ sha: "r0" }, { sha: "t2" }],
    message: "",
  });
  t.hub.branches.set("release", "round-1");
  t.run();
  assert.ok(t.state.rounds!.pe[0].receipt);
  t.land("t3", "c");
  t.land("t4", "d");
  let row = t.run();
  assert.deepEqual(t.created, ["avoozl-final/mapping/pe/1@t2"]);
  assert.deepEqual([row.state, row.wait], ["waiting", "base-update"]);
  assert.match(row.next, /Round 2 freezes once the sync of release at round-1/);
  // The sync merge lands, and round 2 freezes at it, holding round 1.
  t.land("m1");
  t.hub.commits.get("m1")!.parents = [{ sha: "t4" }, { sha: "round-1" }];
  t.state.syncMerges = { pe: ["m1"] };
  row = t.run();
  assert.equal(t.created.at(-1), "avoozl-final/mapping/pe/2@m1");
  assert.deepEqual(t.state.rounds!.pe[1].tasks, ["c", "d"]);
  assert.equal(row.head, "m1");
});

test("a round on a queue base freezes without waiting for the sync", () => {
  const t = history();
  t.hub.queues.set("release", { type: "merge_queue" } as never);
  t.hub.branches.set("release", "elsewhere");
  t.land("t1", "a");
  t.land("t2", "b");
  t.run();
  assert.deepEqual(t.created, ["avoozl-final/mapping/pe/1@t2"]);
});

test("the epic's final landing waits for the round holding every task", () => {
  const t = history();
  t.land("t1", "a");
  t.land("t2", "b");
  t.run();
  t.land("t3", "c");
  t.merge(1);
  // Every task landed: the next round holds the last one alone.
  let row = t.run(true);
  assert.equal(row.state, "waiting");
  assert.equal(t.state.integrated, undefined);
  row = t.run(true);
  assert.deepEqual([row.head, row.state], ["t3", "ready"]);
  assert.equal(t.opened.at(-1)?.title, "Integrate mapping, round 2");
  assert.equal(t.state.integrated, undefined);
  t.merge(2);
  row = t.run(true);
  assert.equal(row.state, "merged");
  assert.equal((t.state as Journal).integrated?.pe.commit, "round-2");
  t.hub.branches.set("release", "round-2");
  assert.equal(t.run(true).state, "merged");
});

test("a pass starts a round while the epic's other tasks still land", () => {
  const { c, hub } = setup();
  c.policy = {
    ...settings,
    tasks: {},
    repositories: { sdk: { ...settings.repositories.sdk, base: "develop" } },
    integrations: {
      sdk: {
        ...settings.repositories.sdk,
        base: "release",
        method: "merge",
        every: 2,
      },
    },
  };
  hub.branches.set("develop", "base");
  hub.branches.set("release", "base");
  const titles: string[] = [];
  onPullCreate(hub, (b) => titles.push(b.title));
  let tip = "base";
  for (let i = 0; i < 4 && !titles.length; i++)
    tip = landOn(hub, runPass(c, true).assignments, tip);
  if (!titles.length) runPass(c, true);
  assert.deepEqual(titles, ["Integrate mapping, round 1"]);
  assert.ok(hub.branches.has("avoozl-final/mapping/sdk/1"));
  const state = c.ledger.read().state;
  assert.ok(state.rounds?.sdk[0].tasks.length! >= 2);
  assert.ok(Object.values(state.tasks).some((t) => !t.finished));
});

test("a closed round PR gives conflict, and a refused branch push gives configuration", () => {
  let t = history();
  t.land("t1", "a");
  t.land("t2", "b");
  t.run();
  t.hub.pulls.get("avoozl-final/mapping/pe/1")!.open = false;
  let row = t.run();
  assert.equal(row.wait, "conflict");
  assert.match(row.next, /closed integration PR .*pull\/51/);
  t = history();
  t.land("t1", "a");
  t.land("t2", "b");
  t.hub.createRef = () => {
    throw Error("Reference update failed");
  };
  row = t.run();
  assert.deepEqual(
    [row.wait, row.next],
    ["configuration", "GitHub refused the final PR: Reference update failed"],
  );
  assert.equal(t.state.rounds, undefined);
});
