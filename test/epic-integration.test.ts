import { integrate } from "../src/integration.ts";
import type { Evidence } from "../src/state.ts";
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { GitHub, GitHubHttpError, type PullFact } from "../src/github.ts";
import { git } from "../src/source.ts";
import { policy } from "../src/policy.ts";
import { runPass } from "../src/pass.ts";
import type { Destination } from "../src/policy.ts";
import { slug, now, settings, setup, pull, branch } from "./epic-fixtures.ts";

test("final integration retains the first merge during a partial multi-repository landing", () => {
  const { c, hub } = setup();
  const [assignment] = runPass(c, true).assignments;
  const state = c.ledger.read().state;
  const repos = ["one", "two"];
  const p = policy({
    ...settings,
    repositories: Object.fromEntries(
      repos.map((k) => [
        k,
        { repository: `team/${k}`, base: "develop", checks: ["ci"] },
      ]),
    ),
    integrations: Object.fromEntries(
      repos.map((k) => [
        k,
        { base: "main", checks: ["final-ci"], landing: "human" },
      ]),
    ),
  });
  const done = new Map<string, Evidence>();
  state.tasks = {};
  for (const key of repos) {
    const dest = p.repositories[key];
    const proof = {
      task: key,
      head: "task-" + key,
      repository: dest.repository,
      commit: "merged-" + key,
      url: `https://github.com/${slug}/pull/12`,
      at: now,
    };
    done.set(key, proof);
    state.tasks[key] = {
      finished: proof,
      attempt: {
        assignment: { ...assignment, task: key, destination: dest },
        session: "one",
        host: "local",
      },
    };
  }
  hub.ref = (repo, base) => (base === "develop" ? "frozen-" + repo : "main");
  hub.observe = (d) => {
    const key = d.repository.split("/")[1];
    return pull(key, {
      head: "frozen-" + d.repository,
      merged: key === "one" || second ? now : null,
      commit: "final-" + key,
      contained: true,
    });
  };
  let second = false;
  const first = integrate(hub, p, state, done, true, () => {});
  assert.deepEqual(
    first.map((e) => e.state),
    ["merged", "ready"],
  );
  second = true;
  const all = integrate(hub, p, state, done, true, () => {});
  assert.deepEqual(
    all.map((e) => e.state),
    ["merged", "merged"],
  );
  assert.equal(state.integrated?.one.commit, "final-one");
});

test("an integration names its final repository, whose checks and reviews govern the final PR", () => {
  const shadow = (integration: Record<string, unknown>) =>
    policy({
      ...settings,
      repositories: {
        sdk: { repository: "team/sdk-next", base: "main", checks: ["test"] },
      },
      integrations: { sdk: { base: "main", checks: ["ci"], ...integration } },
    });
  assert.throws(() => shadow({}), /branches must differ/);
  assert.throws(
    () => shadow({ repository: "TEAM/sdk-next" }),
    /branches must differ/,
  );
  assert.equal(
    shadow({ base: "stable" }).integrations.sdk.repository,
    "team/sdk-next",
  );
  assert.throws(() => shadow({ repository: "bad" }), /owner\/repository/);
  const p = shadow({
    repository: "team/sdk",
    reviews: 1,
    reviewers: ["maintainer"],
    landing: "human",
    shareTaskText: true,
  });
  const final = p.integrations.sdk;
  assert.deepEqual(
    [final.repository, final.base, final.checks, final.reviews],
    ["team/sdk", "main", ["ci"], 1],
  );
  assert.equal(final.shareTaskText, true);
  assert.equal(p.repositories.sdk.repository, "team/sdk-next");

  const { c, hub } = setup();
  const [assignment] = runPass(c, true).assignments;
  const state = c.ledger.read().state;
  const proof = {
    task: "design",
    head: "task-design",
    repository: "team/sdk-next",
    commit: "merged-design",
    url: `https://github.com/${slug}/pull/12`,
    at: now,
  };
  state.tasks = {
    design: {
      finished: proof,
      attempt: {
        assignment: { ...assignment, destination: p.repositories.sdk },
        session: "one",
        host: "local",
      },
    },
  };
  const done = new Map([["design", proof]]);
  hub.ref = (repo) => (repo === "team/sdk-next" ? "shadow-head" : "final-base");
  hub.forkOf = () => true;
  hub.compare = () => true;
  const facts = pull("integrate", { head: "shadow-head", missing: ["ci"] });
  const seen: Destination[] = [];
  hub.observe = (d) => (seen.push(d), facts);
  const run = () => integrate(hub, p, state, done, true, () => {})[0];
  let row = run();
  assert.equal(seen[0], final);
  assert.deepEqual(
    [row.repository, row.wait, row.owner],
    ["team/sdk", "checks", "CI"],
  );
  facts.missing = [];
  facts.reviewed = false;
  row = run();
  assert.deepEqual([row.wait, row.owner], ["human-review", "maintainer"]);
  facts.reviewed = true;
  row = run();
  assert.deepEqual([row.state, row.wait], ["ready", "human-merge"]);
  const r = remotes("team/sdk-next");
  try {
    r.land(r.squash);
    proof.commit = r.task;
    Object.assign(facts, {
      merged: now,
      head: r.head,
      contained: true,
      commit: r.squash,
    });
    row = run();
  } finally {
    r.close();
  }
  assert.equal(row.state, "merged");
  assert.equal(row.artifact?.repository, "team/sdk");
  assert.equal(state.integrated?.sdk.commit, r.squash);
});

/**
 * Local bare repositories that stand in for github.com: a shadow whose base
 * holds a task commit, and the commits a final PR can land as.
 */
function remotes(shadow = "fork/sdk-next", final = "team/sdk") {
  const root = mkdtempSync(join(tmpdir(), "avoozl-remotes-")),
    work = join(root, "work"),
    saved = { ...process.env };
  git(root, ["init", "--quiet", work]);
  const tree = (text: string) => {
    writeFileSync(join(work, "a.txt"), text);
    git(work, ["add", "a.txt"]);
    return git(work, ["write-tree"]).trim();
  };
  const commit = (t: string, ...parents: string[]) =>
    git(work, [
      "-c",
      "user.name=Test",
      "-c",
      "user.email=test@example.invalid",
      "commit-tree",
      t,
      ...parents.flatMap((p) => ["-p", p]),
      "-m",
      "c",
    ]).trim();
  const [baseTree, taskTree, nextTree] = ["base", "task", "next"].map(tree);
  const base = commit(baseTree),
    task = commit(taskTree, base),
    next = commit(nextTree, task),
    moved = commit(baseTree, base),
    rebased = commit(taskTree, base);
  for (const repo of [shadow, final])
    git(root, ["init", "--quiet", "--bare", join(root, `${repo}.git`)]);
  Object.assign(process.env, {
    GIT_CONFIG_COUNT: "1",
    GIT_CONFIG_KEY_0: `url.file://${root}/.insteadOf`,
    GIT_CONFIG_VALUE_0: "https://github.com/",
  });
  const push = (repo: string, ...refs: string[]) =>
    git(work, ["push", "--quiet", join(root, `${repo}.git`), ...refs]);
  return {
    task,
    head: task,
    other: commit(nextTree, base),
    merge: commit(taskTree, base, task),
    squash: commit(taskTree, base),
    stale: commit(taskTree, moved),
    rebaseHead: next,
    rebased: commit(nextTree, rebased),
    /** Put head on the shadow's base and the PR, and landed on the final base. */
    land(landed: string, head = task) {
      push(shadow, `+${head}:refs/heads/main`);
      push(final, `+${landed}:refs/heads/main`, `+${head}:refs/pull/11/head`);
    },
    close() {
      for (const key of [
        "GIT_CONFIG_COUNT",
        "GIT_CONFIG_KEY_0",
        "GIT_CONFIG_VALUE_0",
      ])
        if (saved[key] === undefined) delete process.env[key];
        else process.env[key] = saved[key];
      rmSync(root, { recursive: true, force: true });
    },
  };
}

function shadowSetup(integration: Record<string, unknown> = {}) {
  const p = policy({
    ...settings,
    repositories: {
      sdk: { repository: "fork/sdk-next", base: "main", checks: ["test"] },
    },
    integrations: {
      sdk: {
        repository: "team/sdk",
        base: "main",
        checks: ["ci"],
        landing: "human",
        ...integration,
      },
    },
  });
  const { c, hub } = setup();
  const [assignment] = runPass(c, true).assignments;
  const state = c.ledger.read().state;
  const proof = {
    task: "design",
    head: "task-design",
    repository: "fork/sdk-next",
    commit: "merged-design",
    url: "https://github.com/fork/sdk-next/pull/3",
    at: now,
  };
  state.tasks = {
    design: {
      finished: proof,
      attempt: {
        assignment: { ...assignment, destination: p.repositories.sdk },
        session: "one",
        host: "local",
      },
    },
  };
  const refs: Record<string, string> = { "fork/sdk-next:main": "shadow-1" };
  hub.ref = (repo, base) => refs[`${repo}:${base}`] ?? null;
  hub.compare = () => true;
  const opened: { head: string; body: string }[] = [],
    pushes: string[][] = [],
    seen: string[] = [];
  let open: PullFact | null = null;
  hub.api = <T>(endpoint: string, method = "GET", body?: unknown) => {
    assert.deepEqual([endpoint, method], ["repos/team/sdk/pulls", "POST"]);
    opened.push(body as { head: string; body: string });
    open = pull("integrate", { head: refs["fork/sdk-next:main"] });
    return null as T;
  };
  hub.push = (...args) => {
    pushes.push(args);
    refs[`${args[3]}:${args[4]}`] = args[2];
  };
  hub.observe = (_d, branch, _start, _binding, from) => {
    seen.push(`${from}:${branch}`);
    if (open) open.head = refs["fork/sdk-next:main"];
    return open;
  };
  const run = () =>
    integrate(hub, p, state, new Map([["design", proof]]), true, () => {})[0];
  const current = () => open;
  return { hub, state, refs, opened, pushes, seen, run, current };
}

test("a shadow fork opens a cross-repository final PR that follows the shadow's base", () => {
  const t = shadowSetup();
  t.hub.forkOf = (repo, upstream) =>
    repo === "fork/sdk-next" && upstream === "team/sdk";
  let row = t.run();
  assert.deepEqual(t.pushes, []);
  assert.equal(t.opened[0].head, "fork:main");
  assert.match(t.opened[0].body, /fork\/sdk-next:main/);
  assert.doesNotMatch(t.opened[0].body, /pull\/3/);
  assert.deepEqual(t.seen.at(-1), "fork/sdk-next:main");
  assert.deepEqual(
    [row.state, row.head, row.source],
    ["ready", "shadow-1", "fork/sdk-next:main"],
  );
  assert.deepEqual(t.state.freeze, {});
  t.refs["fork/sdk-next:main"] = "shadow-2";
  row = t.run();
  assert.equal(t.opened.length, 1);
  assert.deepEqual([row.state, row.head], ["ready", "shadow-2"]);
});

test("a non-fork shadow pushes its base head to a final branch and moves the PR with it", () => {
  const t = shadowSetup({ shareTaskText: true });
  t.hub.forkOf = () => false;
  const branch = "avoozl-final/mapping/sdk";
  let row = t.run();
  assert.deepEqual(t.pushes, [
    ["fork/sdk-next", "main", "shadow-1", "team/sdk", branch],
  ]);
  assert.equal(t.opened[0].head, branch);
  assert.match(t.opened[0].body, /fork\/sdk-next:main/);
  assert.match(
    t.opened[0].body,
    /https:\/\/github\.com\/fork\/sdk-next\/pull\/3/,
  );
  assert.equal(t.seen.at(-1), `team/sdk:${branch}`);
  assert.deepEqual([row.state, row.head], ["ready", "shadow-1"]);
  t.run();
  assert.equal(t.pushes.length, 1);
  t.refs["fork/sdk-next:main"] = "shadow-2";
  row = t.run();
  assert.deepEqual(t.pushes[1], [
    "fork/sdk-next",
    "main",
    "shadow-2",
    "team/sdk",
    branch,
  ]);
  assert.deepEqual([row.state, row.head], ["ready", "shadow-2"]);
  assert.equal(t.opened.length, 1);
  const r = remotes();
  try {
    r.land(r.merge);
    t.state.tasks.design.finished!.commit = r.task;
    t.refs["fork/sdk-next:main"] = r.head;
    Object.assign(t.current()!, {
      merged: now,
      contained: true,
      commit: r.merge,
    });
    row = t.run();
  } finally {
    r.close();
  }
  assert.equal(row.state, "merged");
  assert.deepEqual(
    [row.artifact?.repository, row.artifact?.source],
    ["team/sdk", "fork/sdk-next:main"],
  );
});

test("a shadow's final PR verifies a merge, an up-to-date squash or rebase, and nothing else", () => {
  const r = remotes();
  try {
    const verdict = (landed: string, head = r.head, task = r.task) => {
      const t = shadowSetup();
      t.hub.forkOf = () => true;
      t.state.tasks.design.finished!.commit = task;
      t.refs["fork/sdk-next:main"] = head;
      r.land(landed, head);
      t.run();
      Object.assign(t.current()!, { merged: now, commit: landed });
      const row = t.run();
      return [row.state, row.wait, row.state === "merged" ? "" : row.next];
    };
    const merged = ["merged", "ready", ""];
    assert.deepEqual(verdict(r.merge), merged);
    assert.deepEqual(verdict(r.squash), merged);
    assert.deepEqual(verdict(r.rebased, r.rebaseHead), merged);
    assert.deepEqual(verdict(r.merge, r.head, r.other), [
      "waiting",
      "conflict",
      `The final PR head ${r.head} is missing task commit ${r.other}.`,
    ]);
    const mismatch = (landed: string) => [
      "waiting",
      "conflict",
      `The final PR head ${r.head} doesn't match its landing ${landed}.`,
    ];
    assert.deepEqual(verdict(r.other), mismatch(r.other));
    assert.deepEqual(verdict(r.stale), mismatch(r.stale));
  } finally {
    r.close();
  }
});

test("a refused push or final PR shows configuration with GitHub's message", () => {
  const t = shadowSetup();
  t.hub.forkOf = () => false;
  t.hub.push = () => {
    throw Error("remote: Permission to team/sdk.git denied to driver.");
  };
  let row = t.run();
  assert.deepEqual(
    [row.wait, row.next],
    [
      "configuration",
      "GitHub refused the final PR: remote: Permission to team/sdk.git denied to driver.",
    ],
  );
  assert.equal(t.opened.length, 0);
  const u = shadowSetup();
  u.hub.forkOf = () => true;
  u.hub.api = () => {
    throw new GitHubHttpError(422, "Validation Failed (HTTP 422)");
  };
  row = u.run();
  assert.deepEqual(
    [row.wait, row.next],
    [
      "configuration",
      "GitHub refused the final PR: Validation Failed (HTTP 422)",
    ],
  );
  assert.equal(u.state.integrationRequests?.sdk, undefined);
  assert.equal(u.run().wait, "configuration");
});

test("a shadow integration's wait row names the shadow as its source", () => {
  const { c, hub } = setup();
  c.policy = {
    ...settings,
    publicationTask: "release",
    integrations: {
      sdk: {
        ...settings.repositories.sdk,
        repository: "upstream/sdk",
        checks: ["ci"],
        landing: "human",
      },
    },
  };
  hub.forkOf = () => true;
  for (let i = 0; i < 4; i++)
    for (const a of runPass(c, true).assignments)
      hub.pulls.set(
        a.branch,
        pull(a.task, {
          merged: now,
          contained: true,
          commit: "merged-" + a.task,
        }),
      );
  hub.pulls.set("main", pull("integrate", { head: "base", missing: ["ci"] }));
  const wait = runPass(c, true).waits[0];
  assert.deepEqual(
    [wait.task, wait.phase.kind, wait.source],
    ["integrate upstream/sdk:main", "checks", "test/sdk:main"],
  );
});
