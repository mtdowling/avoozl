import assert from "node:assert/strict";
import test from "node:test";
import type { GitHub, PullFact } from "../src/github.ts";
import { policy, requiredChecks } from "../src/policy.ts";
import { progressPR } from "../src/progress.ts";
import { runPass } from "../src/pass.ts";
import {
  mergeDesign,
  now,
  openProgress,
  pull,
  settings,
  setup,
  slug,
} from "./epic-fixtures.ts";
import type { Journal } from "../src/state.ts";

const url = "https://github.com/o/r/pull/7",
  progressBranch = "avoozl-progress/ship/0123456789abcdef";

function tracker(over: Partial<PullFact> = {}, strict = true) {
  const calls: string[] = [],
    hub = {
      list: () => [
        {
          number: 7,
          head: { ref: progressBranch, repo: { full_name: "o/r" } },
          base: { ref: "main" },
          state: "open",
          merged_at: null,
          html_url: url,
        },
      ],
      commit: () => ({ parents: [{ sha: "tip" }] }),
      observe: (): PullFact => ({
        number: 7,
        title: "Progress",
        url,
        branch: progressBranch,
        head: "progress-head",
        created: "2026-01-01T00:00:00Z",
        merged: null,
        commit: null,
        incorporated: true,
        contained: false,
        open: true,
        draft: false,
        missing: [],
        failed: [],
        pending: [],
        sources: [],
        reviewed: true,
        reviewers: [],
        changes: false,
        queueAt: null,
        startAt: null,
        finishAt: null,
        reviewAt: null,
        ...over,
      }),
      strictBase: () => strict,
      updateBranch: (_: string, n: number, head: string) =>
        calls.push(`update ${n} ${head}`),
      merge: (_: unknown, p: PullFact) => calls.push(`merge ${p.number}`),
    } as unknown as GitHub;
  return { calls, hub };
}
const journal = () =>
  ({
    epic: "ship",
    progress: {
      branch: progressBranch,
      head: "progress-head",
      requested: true,
    },
  }) as Journal;
const dest = (landing = "auto") =>
  policy({
    specsPath: "specs",
    specsBranch: "main",
    runner: "driver",
    repositories: {
      self: {
        repository: "o/r",
        base: "main",
        checks: ["test"],
        reviews: 0,
        landing,
        method: "squash",
      },
    },
  }).repositories.self;
const run = (
  t: ReturnType<typeof tracker>,
  land?: Parameters<typeof progressPR>[8],
  write = true,
) => {
  const r = progressPR(
    t.hub,
    "o/r",
    "main",
    "tip",
    journal(),
    [],
    write,
    () => {},
    land,
  );
  return { ...r, wait: "wait" in r ? r.wait : undefined };
};

test("the workflow owns an opted-in behind progress PR, after task candidates", () => {
  const t = tracker({ behind: true, baseHead: "new", mergeable: true });
  const selected: number[] = [];
  const r = run(t, {
    dest: dest(),
    auto: false,
    workflow: true,
    onUpdateCandidate: (c) => {
      assert.equal(c.progress, true);
      selected.push(c.number);
    },
  });
  assert.equal(r.wait, "base-update");
  assert.deepEqual(selected, [7]);
  assert.deepEqual(t.calls, []);
});

test("an auto-landing tracker merges its passing progress PR under the destination's rules", () => {
  const t = tracker();
  assert.deepEqual(run(t, { dest: dest(), auto: true }), {
    state: "review",
    url,
    wait: "landing",
  });
  assert.deepEqual(t.calls, ["merge 7"]);
});

test("a merged progress PR waits for the spec snapshot that contains its merge", () => {
  const { hub } = tracker();
  const [row] = hub.list<object>("pulls");
  hub.list = <T>() =>
    [
      { ...row, state: "closed", merged_at: now, merge_commit_sha: "landed" },
    ] as T[];
  hub.compare = (_repo, ancestor, tip) => {
    assert.equal(ancestor, "landed");
    return tip === "fresh";
  };
  const j = journal();
  const check = (tip: string) =>
    progressPR(
      hub,
      "o/r",
      "main",
      tip,
      j,
      tip === "fresh"
        ? []
        : [{ path: "specs/ship.md", mode: "100644", content: "old" }],
      true,
      () => {},
    );
  assert.deepEqual(check("stale"), { state: "review", url });
  assert.equal(j.progress?.branch, progressBranch);
  assert.deepEqual(check("fresh"), { state: "recorded" });
  assert.equal(j.progress, undefined);
});

test("a progress PR waits for a person without auto landing, and without a tracker destination", () => {
  for (const land of [
    { dest: dest("human"), auto: true },
    { dest: dest(), auto: false },
  ]) {
    const t = tracker();
    assert.equal(run(t, land).wait, "human-merge");
    assert.deepEqual(t.calls, []);
  }
  const t = tracker();
  assert.deepEqual(run(t), { state: "review", url, wait: undefined });
  assert.deepEqual(t.calls, []);
});

test("a progress PR behind its base is updated once checks finish, and lands only after its checks pass", () => {
  let t = tracker({ behind: true });
  assert.equal(run(t, { dest: dest(), auto: true }).wait, "base-update");
  assert.deepEqual(t.calls, ["update 7 progress-head"]);
  t = tracker({ behind: true, pending: ["test"] });
  assert.equal(run(t, { dest: dest(), auto: true }).wait, "base-update");
  assert.deepEqual(t.calls, []);
  t = tracker({ missing: ["test"] });
  assert.equal(run(t, { dest: dest(), auto: true }).wait, "checks");
  t = tracker({ failed: ["test"] });
  assert.equal(run(t, { dest: dest(), auto: true }).wait, "conflict");
  t = tracker({ reviewed: false });
  assert.equal(run(t, { dest: dest(), auto: true }).wait, "human-review");
  assert.deepEqual(t.calls, []);
});

test("a conflicting progress PR is closed and rebuilt on the current tip, and only on a writing pass", () => {
  for (const write of [false, true]) {
    const t = tracker({ mergeable: false }),
      j = journal(),
      calls: [string, string?][] = [];
    Object.assign(t.hub, {
      commit: () => ({ tree: { sha: "tip-tree" }, parents: [{ sha: "old" }] }),
      api: (path: string, method?: string) => {
        calls.push([path, method]);
        return { sha: "fedcba9876543210ff", html_url: "https://pr/8" };
      },
      newCommit: () => "rebuilt",
      ref: () => null,
      createRef: () => {},
    });
    const edit = { path: "specs/ship.md", mode: "100644", content: "x" },
      r = progressPR(t.hub, "o/r", "main", "tip", j, [edit], write, () => {}, {
        dest: dest(),
        auto: true,
      });
    if (!write) {
      assert.deepEqual(r, { state: "review", url, wait: "conflict" });
      assert.deepEqual(calls, []);
      continue;
    }
    assert.deepEqual(r, { state: "review", url: "https://pr/8" });
    assert.deepEqual(calls, [
      ["repos/o/r/pulls/7", "PATCH"],
      ["repos/o/r/git/trees", "POST"],
      ["repos/o/r/pulls", "POST"],
    ]);
    assert.equal(j.progress?.head, "rebuilt");
  }
});

test("a closed progress PR gives way to the open one rebuilt on another progress branch", () => {
  const rebuilt = "avoozl-progress/ship/fedcba9876543210",
    row = (number: number, ref: string, state: string) => ({
      number,
      head: { ref, sha: `head-${number}`, repo: { full_name: "o/r" } },
      base: { ref: "main" },
      state,
      merged_at: null,
      html_url: `https://github.com/o/r/pull/${number}`,
    });
  for (const recorded of [true, false]) {
    const t = tracker({ behind: true, head: "head-9" }),
      queries: string[] = [];
    Object.assign(t.hub, {
      list: (q: string) => {
        queries.push(q);
        return q.includes("state=all")
          ? [row(7, progressBranch, "closed")]
          : [
              row(7, progressBranch, "closed"),
              row(8, "avoozl-progress/other/0123456789abcdef", "open"),
              row(9, rebuilt, "open"),
            ];
      },
    });
    const j = journal();
    if (!recorded) delete j.progress;
    const edit = { path: "specs/ship.md", mode: "100644", content: "x" },
      r = progressPR(t.hub, "o/r", "main", "tip", j, [edit], true, () => {}, {
        dest: dest(),
        auto: true,
      });
    assert.equal("wait" in r && r.wait, "base-update");
    assert.deepEqual(t.calls, ["update 9 head-9"]);
    assert.deepEqual(j.progress, {
      branch: rebuilt,
      head: "head-9",
      requested: true,
    });
    assert.equal(queries.length, recorded ? 2 : 1);
  }
});

test("a closed progress PR with no open replacement gives way to one new PR for the missing ticks", () => {
  const row = (number: number, ref: string, merged: boolean) => ({
    number,
    head: { ref, sha: `head-${number}`, repo: { full_name: "o/r" } },
    base: { ref: "main" },
    state: "closed",
    merged_at: merged ? now : null,
    merge_commit_sha: merged ? `merge-${number}` : null,
    html_url: `https://github.com/o/r/pull/${number}`,
  });
  const edit = { path: "specs/ship.md", mode: "100644", content: "x" };
  for (const edits of [[edit], []])
    for (const write of [false, true]) {
      const t = tracker(),
        j = journal(),
        posts: string[] = [];
      let opened: { ref: string; sha: string } | undefined;
      const fresh = () =>
        opened
          ? [
              {
                ...row(9, opened.ref, false),
                state: "open",
                head: { ...opened, repo: { full_name: "o/r" } },
              },
            ]
          : [];
      Object.assign(t.hub, {
        // #7 closed unmerged, and its hand-built replacement #8 merged
        // without every tick. No open progress PR is left to follow.
        list: (q: string) =>
          q.includes("state=all")
            ? [row(7, progressBranch, false), ...fresh()]
            : [row(8, "avoozl-progress/ship/hand-built", true), ...fresh()],
        commit: () => ({
          tree: { sha: "tip-tree" },
          parents: [{ sha: "tip" }],
        }),
        api: (path: string, method?: string) => {
          posts.push(`${method} ${path}`);
          return {
            sha: "fedcba9876543210ff",
            html_url: "https://github.com/o/r/pull/9",
          };
        },
        newCommit: () => "fresh",
        ref: () => null,
        createRef: (_: string, ref: string, sha: string) => {
          opened = { ref, sha };
        },
      });
      const pass = () =>
        progressPR(t.hub, "o/r", "main", "tip", j, edits, write, () => {}, {
          dest: dest(),
          auto: true,
        });
      const r = pass();
      if (!edits.length) {
        assert.deepEqual(r, { state: "recorded" });
        assert.deepEqual(posts, []);
        assert.equal(!!j.progress, !write);
        continue;
      }
      if (!write) {
        assert.deepEqual(r, { state: "pending", files: ["specs/ship.md"] });
        assert.deepEqual(posts, []);
        continue;
      }
      assert.deepEqual(r, {
        state: "review",
        url: "https://github.com/o/r/pull/9",
      });
      assert.deepEqual(posts, [
        "POST repos/o/r/git/trees",
        "POST repos/o/r/pulls",
      ]);
      assert.equal(j.progress?.head, "fresh");
      // The next pass follows the new PR and opens no other.
      assert.equal(pass().state, "review");
      assert.equal(posts.filter((p) => p.endsWith("/pulls")).length, 1);
    }
});

test("a progress PR needs strict checks and a writing pass to land", () => {
  let t = tracker({}, false);
  assert.equal(run(t, { dest: dest(), auto: true }).wait, "configuration");
  t = tracker();
  assert.equal(run(t, { dest: dest(), auto: true }, false).wait, "landing");
  assert.deepEqual(t.calls, []);
});

test("switching progress to pull mid-epic keeps a landed task done and its dependents' phases", () => {
  const { c, hub } = setup();
  c.policy = { ...settings, tasks: { design: { landing: "auto" } } };
  mergeDesign(c, hub);
  const worker = runPass(c, true),
    phases = (p: typeof worker) => p.rows.map((r) => [r.task, r.phase.kind]);
  assert.equal(worker.rows[0].phase.kind, "done");
  const pulled = runPass(
    { ...c, policy: { ...c.policy, progress: "pull" } },
    true,
  );
  assert.deepEqual(phases(pulled), phases(worker));
  assert.equal(pulled.rows[0].artifact?.commit, "merged-design");
});

test("a progress PR lands on its destination's checks alone, since lenses review only task PRs", () => {
  const { c, hub } = setup();
  c.policy = policy({
    ...settings,
    progress: "pull",
    lenses: { adversarial: "review/adversarial.md" },
    repositories: {
      sdk: { ...settings.repositories.sdk, lenses: ["adversarial"] },
    },
  });
  const tracked = "avoozl-progress/mapping/0123456789abcdef",
    progress = pull("progress", {
      number: 7,
      id: "PR_7",
      url: `https://github.com/${slug}/pull/7`,
      head: "progress-head",
    });
  // As GitHub.observe: every required check but the green `test` is missing.
  const required: string[][] = [];
  hub.observe = ((d: Parameters<GitHub["observe"]>[0], b: string) => {
    if (b !== tracked) return null;
    required.push(requiredChecks(d));
    return {
      ...progress,
      missing: requiredChecks(d).filter((name) => name !== "test"),
    };
  }) as GitHub["observe"];
  // The first pass opens the spec issue that keeps the journal.
  runPass(c, true);
  openProgress(c, hub, tracked, progress);
  c.edits = () => [];
  const r = runPass(c, true).progress as { wait?: string };
  assert.deepEqual(required, [["test"]]);
  assert.equal(r.wait, "landing");
  assert.deepEqual(requiredChecks(c.policy.repositories.sdk), [
    "test",
    "avoozl/lens/adversarial",
  ]);
});
