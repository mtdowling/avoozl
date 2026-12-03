import { test } from "node:test";
import assert from "node:assert/strict";
import { GitHub, GitHubHttpError, type PullFact } from "../src/github.ts";
import { git } from "../src/source.ts";
import { policy } from "../src/policy.ts";
import { runPass, type Context } from "../src/pass.ts";
import {
  slug,
  now,
  settings,
  Forge,
  setup,
  pull,
  branch,
  atMinute,
} from "./epic-fixtures.ts";

// BU1: Avoozl merges the base into a clean task branch through GitHub.
function updating() {
  const { c, hub } = setup();
  c.policy = { ...settings, tasks: {} };
  const calls: { method: string; endpoint: string; input: unknown }[] = [],
    updates: { number: number; head: string }[] = [],
    api = hub.api.bind(hub);
  hub.api = <T>(endpoint: string, method = "GET", input?: unknown): T => {
    calls.push({ method, endpoint, input });
    return api<T>(endpoint, method, input);
  };
  hub.updateBranch = (repo, number, head) => {
    assert.equal(repo, slug);
    updates.push({ number, head });
  };
  hub.conflictPaths = () => ["docs/guide.md"];
  const [assignment] = runPass(c, true).assignments;
  const pr = pull("design", {
    incorporated: false,
    behind: true,
    baseHead: "moved-base",
    mergeable: true,
    pending: [],
  });
  hub.pulls.set(assignment.branch, pr);
  return { c, hub, pr, calls, updates, assignment };
}

test("a task PR behind its base gets one update with its head as the expected head and lands only after checks pass on the new head", () => {
  const { c, pr, calls, updates } = updating();
  const first = runPass(c, true);
  assert.deepEqual(updates, [{ number: 11, head: "head-design" }]);
  assert.equal(first.rows[0].phase.kind, "base-update");
  assert.equal(first.rows[0].phase.owner, "driver");
  assert.ok(first.actions.includes("Requested a base update for design"));
  assert.equal(pr.merged, null);
  // A pass on the same PR head and base head makes no second call.
  assert.equal(runPass(c, true).rows[0].phase.kind, "base-update");
  assert.equal(updates.length, 1);
  // A read-only pass never calls GitHub's update.
  pr.baseHead = "newer-base";
  assert.match(runPass(c, false).rows[0].phase.next, /on a writing pass/);
  assert.equal(updates.length, 1);
  // GitHub merged the base: the new head waits for its own checks.
  Object.assign(pr, {
    head: "merged-head",
    incorporated: true,
    behind: false,
    missing: ["test"],
  });
  assert.equal(runPass(c, true).rows[0].phase.kind, "checks");
  assert.equal(pr.merged, null);
  pr.missing = [];
  assert.equal(runPass(c, true).rows[0].phase.kind, "landing");
  assert.equal(pr.commit, "landed-merged-head");
  assert.equal(runPass(c, true).rows[0].phase.kind, "done");
  assert.equal(updates.length, 1);
  // No pass rebases or force pushes a task branch.
  assert.ok(
    calls.every(
      (call) =>
        !/update-branch|\/git\/refs\//.test(call.endpoint) ||
        (call.input as { force?: boolean } | undefined)?.force !== true,
    ),
  );
  const stored = JSON.stringify(c.ledger.read().state);
  assert.match(stored, /"head-design\.\.moved-base":/);
});

test("a pending required check holds the base update unless GitHub reports a conflict", () => {
  const { c, pr, updates } = updating();
  Object.assign(pr, { pending: ["test"], missing: ["test"] });
  const held = runPass(c, true).rows[0];
  assert.equal(held.phase.kind, "base-update");
  assert.match(held.phase.next, /Waiting for test/);
  assert.equal(updates.length, 0);
  pr.pending = [];
  runPass(c, true);
  assert.deepEqual(updates, [{ number: 11, head: "head-design" }]);
  // A conflicting head can't land, so its round goes out at once instead.
  Object.assign(pr, {
    head: "pushed",
    pending: ["test"],
    mergeable: false,
  });
  assert.equal(runPass(c, true).rows[0].phase.kind, "repair");
  assert.equal(updates.length, 1);
});

test("a refused update is not retried for the same heads", () => {
  const { c, hub, pr } = updating();
  let tries = 0;
  hub.updateBranch = () => {
    tries++;
    throw new GitHubHttpError(422, "expected head sha didn't match");
  };
  assert.match(
    runPass(c, true).rows[0].phase.next,
    /GitHub refused to update .* expected head sha/,
  );
  runPass(c, true);
  assert.equal(tries, 1);
  pr.head = "moved";
  runPass(c, true);
  assert.equal(tries, 2);
  // Only the current head's pairs stay in the stored state.
  assert.deepEqual(
    Object.keys(c.ledger.read().state.tasks.design.attempt?.updates ?? {}),
    ["moved..moved-base"],
  );
});

test("a pass that doesn't hold the attempt makes no update and names its holder", () => {
  const { c, updates } = updating();
  const other = runPass({ ...c, session: "other" }, true).rows[0];
  assert.equal(other.phase.kind, "base-update");
  assert.equal(other.phase.owner, "driver (one)");
  assert.equal(updates.length, 0);
});

test("GitHub's update merges the base with the read head as the expected head", () => {
  const hub = new GitHub(),
    sent: unknown[] = [];
  hub.api = <T>(endpoint: string, method = "GET", input?: unknown): T => {
    sent.push({ endpoint, method, input });
    return { message: "Updating pull request branch." } as T;
  };
  hub.updateBranch(slug, 34, "abc");
  assert.deepEqual(sent, [
    {
      endpoint: `repos/${slug}/pulls/34/update-branch`,
      method: "PUT",
      input: { expected_head_sha: "abc" },
    },
  ]);
});

test("the real GitHub reader reports a head behind its base, its mergeability and pending checks", () => {
  const hub = new GitHub(),
    dest = policy({ ...settings, tasks: {} }).repositories.sdk;
  const pr = {
    number: 34,
    head: { ref: "work", sha: "head", repo: { full_name: slug } },
    base: { ref: "main", repo: { full_name: slug } },
    state: "open",
    merged: false,
    merged_at: null,
    merge_commit_sha: null,
    created_at: now,
    html_url: "pr",
    draft: false,
    user: { login: "author" },
    requested_reviewers: [],
    mergeable: false,
  };
  let running = true;
  hub.api = <T>() => pr as T;
  hub.list = <T>(endpoint: string) =>
    (endpoint.includes("/pulls?")
      ? [pr]
      : endpoint.includes("check-runs")
        ? [
            {
              name: "test",
              head_sha: "head",
              id: 1,
              status: running ? "in_progress" : "completed",
              conclusion: running ? null : "success",
              started_at: now,
              completed_at: running ? null : now,
            },
          ]
        : []) as T[];
  hub.ref = () => "moved-base";
  hub.writer = () => true;
  hub.compare = (_repo, a) => a !== "moved-base";
  const read = () => hub.observe(dest, "work", "start")!;
  assert.equal(read().behind, true);
  assert.equal(read().incorporated, false);
  assert.equal(read().mergeable, false);
  assert.deepEqual(read().pending, ["test"]);
  running = false;
  hub.compare = () => true;
  assert.equal(read().behind, false);
  assert.equal(read().incorporated, true);
  assert.deepEqual(read().pending, []);
});

// BU2: a conflicting base goes to the task's worker as one repair round.
function conflicting() {
  const { c, hub, pr, updates } = updating();
  const reads: { base: string; head: string }[] = [];
  hub.conflictPaths = (repo, base, head) => {
    assert.equal(repo, slug);
    reads.push({ base, head });
    return ["docs/guide.md", "src/default.ts"];
  };
  Object.assign(pr, { mergeable: false, pending: ["test"], missing: ["test"] });
  return { c, pr, updates, reads };
}

const conflictSource = (head = "head-design", base = "moved-base") => ({
  kind: "conflict",
  name: "main",
  head,
  base,
  paths: ["docs/guide.md", "src/default.ts"],
  url: `https://github.com/${slug}/pull/11`,
});

// A remote claim whose PR doesn't merge its moved base cleanly.
function remoteConflict(worker: NonNullable<Context["worker"]>) {
  const { c, hub } = setup();
  c.policy = { ...settings, tasks: {} };
  delete c.session;
  c.worker = worker;
  hub.conflictPaths = () => ["docs/guide.md", "src/default.ts"];
  runPass(c, true);
  const pr = pull("design", {
    incorporated: false,
    behind: true,
    baseHead: "moved-base",
    mergeable: false,
    pending: [],
  });
  return { c, hub, pr };
}

test("a conflicting PR sends one repair with a conflict source naming the PR head, the base head and each path", () => {
  const { c, pr, updates, reads } = conflicting();
  const first = runPass(c, true);
  const [row] = first.rows;
  assert.equal(row.phase.kind, "repair");
  assert.equal(row.phase.owner, "driver (one)");
  assert.deepEqual(row.feedback, [conflictSource()]);
  assert.ok(first.actions.includes("Requested a conflict round for design"));
  assert.equal(first.assignments.length, 1);
  assert.deepEqual(reads, [{ base: "moved-base", head: "head-design" }]);
  // GitHub can't merge a conflict, so no update-branch call is made.
  assert.equal(updates.length, 0);
  // The stored round holds only paths and SHAs, not the brief.
  const repairs = () =>
    Object.values(c.ledger.read().state.tasks.design.attempt!.repairs ?? {});
  assert.deepEqual(repairs()[0].sources, [conflictSource()]);
  assert.equal(repairs()[0].finding, undefined);
  assert.equal(repairs()[0].head, "head-design");
  // A second pass on the same heads sends no second round.
  const again = runPass(c, true);
  assert.equal(again.rows[0].phase.kind, "repair");
  assert.ok(!again.actions.some((a) => a.includes("conflict round")));
  assert.equal(reads.length, 1);
  assert.equal(repairs().length, 1);
  // A read-only pass sends nothing for a new pair.
  pr.baseHead = "newer-base";
  assert.match(runPass(c, false).rows[0].phase.next, /on a writing pass/);
  assert.equal(reads.length, 1);
  // A new base head is a new pair, which gets its own round.
  assert.equal(runPass(c, true).rows[0].phase.kind, "repair");
  assert.deepEqual(reads.at(-1), { base: "newer-base", head: "head-design" });
  assert.equal(repairs().length, 2);
});

test("the conflict brief says which resolutions are clear-cut, to report blocked otherwise, and to comment how each path was resolved", () => {
  const { c } = conflicting();
  const next = runPass(c, true).rows[0].phase.next;
  for (const part of [
    /main at moved-base doesn't merge cleanly into avoozl\/mapping\/design at head-design/,
    /docs\/guide\.md, src\/default\.ts/,
    /Merge main into the existing branch/,
    /keep both changes/,
    /reapply one side's change to code the other side moved or renamed/,
    /a change the other side already made in another way/,
    /push without force/,
    /one PR comment that names each resolved path .* any base line you dropped and why/,
    /choice between outcomes .* push nothing and report blocked, naming those paths/,
  ])
    assert.match(next, part);
  // The brief is rebuilt the same after the stored state drops it.
  assert.equal(runPass(c, true).rows[0].phase.next, next);
});

test("a remote worker gets the conflict round once on its run", () => {
  const calls: { operation: string; run?: string; sources?: unknown }[] = [];
  const { c, hub, pr } = remoteConflict({
    call(operation, _a, run, feedback) {
      calls.push({ operation, run, sources: feedback?.sources });
      return { state: "accepted", id: "original" };
    },
  });
  hub.pulls.set(branch("design"), pr);
  const row = runPass(c, true).rows[0];
  assert.equal(row.phase.kind, "repair");
  assert.equal(row.phase.owner, "original");
  runPass(c, true);
  assert.deepEqual(
    calls.filter((x) => x.operation === "repair"),
    [{ operation: "repair", run: "original", sources: [conflictSource()] }],
  );
});

test("a task whose run is gone gets the conflict round as a new assignment on the same branch", () => {
  const dispatched: {
    attempt: string;
    branch: string;
    run?: string;
    existingHead?: string;
    sources?: unknown;
  }[] = [];
  let gone = false;
  const { c, hub, pr } = remoteConflict({
    call(operation, a, run, feedback) {
      if (operation === "repair" && gone) return { state: "not-started" };
      if (operation === "dispatch")
        dispatched.push({
          attempt: a.attempt,
          branch: a.branch,
          run,
          existingHead: a.existingHead,
          sources: feedback?.sources,
        });
      return {
        state: "accepted",
        id: dispatched.length > 1 ? "replacement" : "original",
      };
    },
  });
  const first = c.ledger.read().state.tasks.design.attempt!;
  assert.equal(first.run, "original");
  gone = true;
  hub.pulls.set(branch("design"), pr);
  const row = runPass(c, true).rows[0];
  assert.equal(row.phase.kind, "repair");
  assert.equal(row.phase.owner, "replacement");
  assert.equal(dispatched.length, 2);
  const round = dispatched[1];
  assert.equal(round.branch, branch("design"));
  assert.notEqual(round.attempt, first.assignment.attempt);
  assert.equal(round.run, undefined);
  assert.equal(round.existingHead, "head-design");
  assert.deepEqual(round.sources, [conflictSource()]);
  const after = c.ledger.read().state.tasks.design.attempt!;
  assert.equal(after.run, "replacement");
  // The claim and its assignment stay; only the run is new.
  assert.equal(after.assignment.attempt, first.assignment.attempt);
  assert.equal(after.claim, first.claim);
  // A second pass on the same heads sends nothing more.
  runPass(c, true);
  assert.equal(dispatched.length, 2);
});

test("an unacknowledged conflict round shows repair-failed and isn't resent", () => {
  let repairs = 0;
  const { c, hub, pr } = remoteConflict({
    call(operation) {
      if (operation !== "repair") return { state: "accepted", id: "original" };
      repairs++;
      return { state: "failed", detail: "Run closed." };
    },
  });
  hub.pulls.set(branch("design"), pr);
  const row = runPass(c, true).rows[0];
  assert.equal(row.phase.kind, "repair-failed");
  assert.match(row.phase.next, /Run closed/);
  assert.equal(runPass(c, true).rows[0].phase.kind, "repair-failed");
  assert.equal(repairs, 1);
});

test("GitHub's conflict paths are the paths both sides changed since their merge base", () => {
  const hub = new GitHub(),
    asked: string[] = [];
  hub.api = <T>(endpoint: string): T => {
    asked.push(endpoint);
    const files = endpoint.endsWith("/compare/base...head")
      ? [
          { filename: "src/b.ts" },
          { filename: "docs/new.md", previous_filename: "docs/old.md" },
          { filename: "only-head.ts" },
        ]
      : [
          { filename: "docs/old.md" },
          { filename: "src/b.ts" },
          { filename: "only-base.ts" },
        ];
    return { files } as T;
  };
  assert.deepEqual(hub.conflictPaths(slug, "base", "head"), [
    "docs/old.md",
    "src/b.ts",
  ]);
  assert.deepEqual(asked.sort(), [
    `repos/${slug}/compare/base...head`,
    `repos/${slug}/compare/head...base`,
  ]);
});

// BU3: a head after a conflict round lands only with its base and comment.
function resolving() {
  const { c, pr } = conflicting();
  const hub = c.hub as Forge,
    asked: unknown[][] = [];
  let commented = true;
  hub.resolution = (...args) => {
    asked.push(args);
    return commented;
  };
  assert.equal(runPass(c, true).rows[0].phase.kind, "repair");
  // The worker merges the base, pushes and checks pass on the new head.
  Object.assign(pr, {
    head: "resolved",
    incorporated: true,
    behind: false,
    mergeable: true,
    pending: [],
    missing: [],
  });
  return { c, hub, pr, asked, comment: (v: boolean) => (commented = v) };
}

test("a resolved head with passing checks and a resolution comment lands", () => {
  const { c, pr, asked } = resolving();
  assert.equal(runPass(c, true).rows[0].phase.kind, "landing");
  assert.equal(pr.commit, "landed-resolved");
  assert.deepEqual(asked[0], [slug, 11, "head-design", "resolved", "driver"]);
});

test("a resolved head missing the round's base head or its resolution comment doesn't land and shows conflict", () => {
  const { c, hub, pr, comment } = resolving();
  hub.compare = (_repo, ancestor) => ancestor !== "moved-base";
  let row = runPass(c, true).rows[0];
  assert.equal(row.phase.kind, "conflict");
  assert.match(
    row.phase.next,
    /pull\/11 at resolved doesn't contain main at moved-base/,
  );
  assert.match(
    row.phase.next,
    /head-design: docs\/guide\.md, src\/default\.ts/,
  );
  assert.equal(pr.merged, null);
  hub.compare = () => true;
  comment(false);
  row = runPass(c, true).rows[0];
  assert.equal(row.phase.kind, "conflict");
  assert.match(
    row.phase.next,
    /no resolution comment from @driver after the push/,
  );
  assert.equal(pr.merged, null);
  comment(true);
  assert.equal(runPass(c, true).rows[0].phase.kind, "landing");
  assert.equal(pr.commit, "landed-resolved");
});

// BU8.6: the round's PR closes unmerged and a rebuild from main replaces it.
// The rebuild never holds a commit on the round's head, and no resolution
// comment counts for it.
function rebuilding() {
  const { c, hub, pr, comment } = resolving();
  comment(false);
  hub.compare = (_repo, ancestor) => ancestor !== "head-design";
  pr.open = false;
  const rebuilt = pull("design", {
    number: 12,
    url: `https://github.com/${slug}/pull/12`,
    head: "rebuilt-12",
  });
  hub.pulls.set(`${branch("design")}-2`, rebuilt);
  return { c, pr, rebuilt, comment };
}

test("BU8.6: a rebuild with no round of its own lands without a resolution comment", () => {
  const { c, rebuilt } = rebuilding();
  const row = runPass(c, true).rows[0];
  assert.equal(row.phase.kind, "landing");
  assert.equal(row.pullUrl, rebuilt.url);
  assert.equal(rebuilt.commit, "landed-rebuilt-12");
});

test("BU8.6: a conflict on a rebuild gets its own round, not the closed PR's escalation", () => {
  const { c, pr, rebuilt, comment } = rebuilding();
  Object.assign(rebuilt, {
    incorporated: false,
    behind: true,
    mergeable: false,
    baseHead: "moved-base",
  });
  let row = runPass(c, true).rows[0];
  assert.equal(row.phase.kind, "repair");
  assert.equal(row.pullUrl, rebuilt.url);
  Object.assign(rebuilt, {
    incorporated: true,
    behind: false,
    mergeable: true,
    head: "rebuilt-13",
  });
  comment(true);
  row = runPass(c, true).rows[0];
  assert.equal(row.phase.kind, "landing");
  assert.equal(rebuilt.commit, "landed-rebuilt-13");
  assert.equal(pr.merged, null);
});

test("the stored conflict round holds only paths, SHAs and counts", () => {
  const { c, comment } = resolving();
  comment(false);
  const next = runPass(c, true).rows[0].phase.next;
  const stored = c.ledger.read().state.tasks.design.attempt!;
  const rounds = Object.values(stored.repairs ?? {});
  assert.equal(rounds.length, 1);
  assert.deepEqual(Object.keys(rounds[0]).sort(), [
    "at",
    "attempt",
    "head",
    "key",
    "sources",
  ]);
  assert.deepEqual(rounds[0].sources, [conflictSource()]);
  const text = JSON.stringify(c.ledger.read().state);
  assert.ok(!text.includes(next));
  assert.ok(!text.includes("resolution comment"));
});

test("the real GitHub reader finds the worker's resolution comment after the push", () => {
  const hub = new GitHub(),
    asked: string[] = [];
  let comments: { user: { login: string } | null; created_at: string }[] = [];
  hub.api = <T>(endpoint: string): T => {
    asked.push(endpoint.replace(/\?.*/, ""));
    if (endpoint.includes("/compare/"))
      return {
        commits: [
          // A base commit merged in, older than the push.
          {
            parents: [{ sha: "base-parent" }],
            commit: { committer: { date: "2026-01-01T00:00:00Z" } },
          },
          {
            parents: [{ sha: "round" }, { sha: "base" }],
            commit: { committer: { date: "2026-01-02T00:00:00Z" } },
          },
        ],
      } as T;
    return comments as T;
  };
  const read = () => hub.resolution(slug, 11, "round", "head", "Worker");
  comments = [
    { user: { login: "worker" }, created_at: "2026-01-01T12:00:00Z" },
    { user: { login: "other" }, created_at: "2026-01-03T00:00:00Z" },
    { user: null, created_at: "2026-01-03T00:00:00Z" },
  ];
  assert.equal(read(), false);
  comments.push({
    user: { login: "worker" },
    created_at: "2026-01-02T00:05:00Z",
  });
  assert.equal(read(), true);
  assert.deepEqual(
    [...new Set(asked)],
    [`repos/${slug}/compare/round...head`, `repos/${slug}/issues/11/comments`],
  );
  // A head with nothing built on the round's head has no push.
  hub.api = <T>(): T => ({ commits: [] }) as T;
  assert.equal(read(), false);
});

// BU4: a conflict that isn't clear-cut goes to the owner as a conflict row.
const escalation = (head: string, base = "moved-base") =>
  new RegExp(
    `pull/11 at ${head} doesn't merge main at ${base} cleanly\\..*docs/guide\\.md, src/default\\.ts`,
  );

test("a worker that reports blocked shows conflict with a notice naming the paths, and no round runs until a head moves", () => {
  let waiting = false,
    repairs = 0;
  const { c, hub, pr } = remoteConflict({
    call(operation) {
      if (operation === "repair") repairs++;
      return operation === "lookup" && waiting
        ? {
            state: "accepted",
            id: "original",
            wait: "human",
            detail: "src/default.ts needs a choice of default",
          }
        : { state: "accepted", id: "original" };
    },
  });
  hub.pulls.set(branch("design"), pr);
  assert.equal(runPass(c, true).rows[0].phase.kind, "repair");
  waiting = true;
  c.now = atMinute(5);
  const row = runPass(c, true).rows[0];
  assert.equal(row.phase.kind, "conflict");
  assert.equal(row.phase.owner, "driver");
  assert.match(row.phase.next, escalation("head-design"));
  assert.match(row.phase.next, /reported blocked: src\/default\.ts needs/);
  assert.equal(row.notice, "conflict");
  assert.match(hub.notices.at(-1)!.body, escalation("head-design"));
  // The same heads send no further round, even once the worker answers.
  waiting = false;
  c.now = atMinute(10);
  assert.equal(runPass(c, true).rows[0].phase.kind, "conflict");
  assert.equal(repairs, 1);
  // A new base head is a new pair, which gets its own round.
  pr.baseHead = "newer-base";
  assert.equal(runPass(c, true).rows[0].phase.kind, "repair");
  assert.equal(repairs, 2);
});

test("a round's push that still conflicts shows conflict, and a later head gets a new round", () => {
  const { c, pr, reads } = conflicting();
  const hub = c.hub as Forge;
  const rounds = () =>
    Object.values(c.ledger.read().state.tasks.design.attempt!.repairs ?? {})
      .length;
  assert.equal(runPass(c, true).rows[0].phase.kind, "repair");
  // The worker pushed, but the base still doesn't merge cleanly.
  pr.head = "pushed";
  c.now = atMinute(5);
  const row = runPass(c, true).rows[0];
  assert.equal(row.phase.kind, "conflict");
  assert.match(row.phase.next, escalation("pushed"));
  assert.match(row.phase.next, /round's push still doesn't merge cleanly/);
  assert.equal(row.notice, "conflict");
  assert.match(hub.notices.at(-1)!.body, escalation("pushed"));
  assert.deepEqual(reads.at(-1), { base: "moved-base", head: "pushed" });
  c.now = atMinute(10);
  assert.equal(runPass(c, true).rows[0].phase.kind, "conflict");
  assert.equal(rounds(), 1);
  // The stored escalation holds only the pair of SHAs and a time.
  assert.deepEqual(c.ledger.read().state.tasks.design.attempt!.conflicts, {
    "pushed..moved-base": atMinute(5),
  });
  // A head pushed after the escalation gets its own round.
  pr.head = "owner-push";
  c.now = atMinute(15);
  assert.equal(runPass(c, true).rows[0].phase.kind, "repair");
  assert.equal(rounds(), 2);
});

test("a resolved head that fails its check shows conflict with a notice naming the PR, paths and both heads", () => {
  const { c, hub, comment } = resolving();
  comment(false);
  const row = runPass(c, true).rows[0];
  assert.equal(row.phase.kind, "conflict");
  assert.equal(row.notice, "conflict");
  for (const part of [
    /pull\/11 at resolved/,
    /main at moved-base on head-design/,
    /docs\/guide\.md, src\/default\.ts/,
  ]) {
    assert.match(row.phase.next, part);
    assert.match(hub.notices.at(-1)!.body, part);
  }
});

// BU5: an open spec PR is kept current, and its conflict goes to the driver.
function specPull(over: Partial<PullFact> = {}) {
  const { c, hub } = setup();
  c.policy = { ...settings, tasks: {} };
  const updates: { number: number; head: string }[] = [],
    merged: number[] = [];
  hub.updateBranch = (repo, number, head) => {
    assert.equal(repo, slug);
    updates.push({ number, head });
  };
  const merge = hub.merge.bind(hub);
  hub.merge = (d, p) => {
    merged.push(p.number);
    merge(d, p);
  };
  hub.conflictPaths = () => ["specs/mapping.md"];
  hub.specs = [
    {
      number: 36,
      branch: "spec/mapping-limits",
      head: "spec-head",
      paths: ["specs/mapping.md"],
      added: false,
    },
  ];
  const pr = pull("spec", {
    number: 36,
    url: `https://github.com/${slug}/pull/36`,
    head: "spec-head",
    incorporated: false,
    behind: true,
    baseHead: "moved-base",
    mergeable: true,
    pending: [],
    ...over,
  });
  hub.pulls.set("spec/mapping-limits", pr);
  const wait = (r: ReturnType<typeof runPass>) =>
    r.waits.find((w) => w.task === "spec PR #36");
  return { c, hub, pr, updates, merged, wait };
}

test("a spec PR behind its base gets one update-branch call and a second pass makes none", () => {
  const { c, pr, updates, wait } = specPull({ pending: ["test"] });
  assert.match(wait(runPass(c, true))!.phase.next, /Waiting for test/);
  assert.equal(updates.length, 0);
  pr.pending = [];
  assert.match(
    wait(runPass(c, false))!.phase.next,
    /Merge main at moved-base into .*pull\/36 on a writing pass/,
  );
  const first = runPass(c, true);
  assert.deepEqual(updates, [{ number: 36, head: "spec-head" }]);
  assert.equal(wait(first)!.phase.kind, "base-update");
  assert.ok(first.actions.includes("Requested a base update for spec PR #36"));
  runPass(c, true);
  assert.equal(updates.length, 1);
  assert.deepEqual(c.ledger.read().state.specPulls, {
    36: { updates: { "spec-head..moved-base": now } },
  });
  // A head that holds the base needs nothing, and a closed PR's pairs go.
  Object.assign(pr, { head: "merged", behind: false });
  assert.equal(wait(runPass(c, true)), undefined);
  c.hub.specPulls = () => [];
  runPass(c, true);
  assert.deepEqual(c.ledger.read().state.specPulls, {});
});

test("a conflicting spec PR shows a conflict row and notice for the driver and gets no write", () => {
  const { c, hub, updates, merged, wait } = specPull({ mergeable: false });
  const report = runPass(c, true),
    row = wait(report)!;
  assert.equal(row.phase.kind, "conflict");
  assert.equal(row.phase.owner, "driver");
  assert.equal(row.notice, "conflict");
  assert.match(
    row.phase.next,
    /main at moved-base doesn't merge cleanly into .*pull\/36 at spec-head\. Both sides changed: specs\/mapping\.md\./,
  );
  assert.deepEqual(report.specPulls, [
    {
      number: 36,
      url: `https://github.com/${slug}/pull/36`,
      branch: "spec/mapping-limits",
      head: "spec-head",
      base: "moved-base",
      paths: ["specs/mapping.md"],
    },
  ]);
  assert.match(
    hub.notices[0].body,
    /spec PR #36: conflict\..*specs\/mapping\.md/,
  );
  // BU5.4: the notice names the PR, its head and the base head.
  assert.match(hub.notices[0].body, /pull\/36 at spec-head/);
  assert.match(hub.notices[0].body, /main at moved-base/);
  assert.equal(updates.length, 0);
  assert.equal(merged.length, 0);
});

test("a pass never merges a spec PR, even with --land '*'", () => {
  const { c, pr, merged, wait } = specPull({
    behind: false,
    incorporated: true,
  });
  assert.equal(c.land, "*");
  for (let i = 0; i < 3; i++) assert.equal(wait(runPass(c, true)), undefined);
  assert.equal(merged.length, 0);
  assert.equal(pr.merged, null);
});

test("BU5.5: a pass never merges, approves or closes a spec PR in any state", () => {
  const { c, hub, pr, merged } = specPull();
  const writes: string[] = [],
    api = hub.api.bind(hub);
  hub.api = <T>(endpoint: string, method = "GET", input?: unknown): T => {
    if (method !== "GET" && /\/(pulls|issues)\/36(\/|$)/.test(endpoint))
      writes.push(`${method} ${endpoint}`);
    return api<T>(endpoint, method, input);
  };
  for (const state of [
    { behind: true, mergeable: true },
    { behind: true, mergeable: false },
    { behind: false, incorporated: true, mergeable: true },
  ]) {
    Object.assign(pr, state);
    for (let i = 0; i < 2; i++) runPass(c, true);
  }
  assert.deepEqual(writes, []);
  assert.equal(merged.length, 0);
  assert.deepEqual(hub.autoMerges, []);
  assert.ok(!hub.issueWrites.some((w) => w.endsWith("#36")));
  assert.equal(pr.open, true);
  assert.equal(pr.merged, null);
});

test("BU5.2: a spec PR that changes a spec in a category folder belongs to its epic", () => {
  const { c, hub, updates, wait } = specPull();
  hub.specs[0].paths = ["specs/todo/delivery/mapping.md"];
  assert.equal(wait(runPass(c, true))!.phase.kind, "base-update");
  assert.deepEqual(updates, [{ number: 36, head: "spec-head" }]);
});

test("a pass reads only the spec PRs that change its epic's specs or add new ones", () => {
  const { c, hub, pr, updates } = specPull();
  hub.specs = [
    { ...hub.specs[0], paths: ["specs/other.md"] },
    {
      number: 37,
      branch: "spec/new",
      head: "spec-head",
      paths: ["specs/new.md"],
      added: true,
    },
  ];
  hub.pulls.set("spec/new", { ...pr, number: 37 });
  const report = runPass(c, true);
  assert.deepEqual(
    report.waits.map((w) => w.task),
    ["spec PR #37"],
  );
  assert.deepEqual(updates, [{ number: 37, head: "spec-head" }]);
});

test("GitHub's spec PR reader keeps open spec branches that change only specs", () => {
  const hub = new GitHub(),
    head = (ref: string, repo = slug) => ({
      ref,
      sha: ref + "-sha",
      repo: { full_name: repo },
    });
  const pulls = [
    { number: 1, head: head("spec/a") },
    { number: 2, head: head("task/b") },
    { number: 3, head: head("spec/c", "fork/sdk") },
    { number: 4, head: head("spec/d") },
    { number: 5, head: head("spec/e") },
  ];
  const files: Record<number, unknown[]> = {
    1: [{ filename: "specs/a.md", status: "modified" }],
    4: [
      { filename: "specs/d.md", status: "added" },
      { filename: "src/d.ts", status: "added" },
    ],
    5: [
      {
        filename: "specs/e.md",
        status: "renamed",
        previous_filename: "docs/e.md",
      },
    ],
  };
  const asked: string[] = [];
  hub.list = <T>(endpoint: string) => {
    asked.push(endpoint);
    const n = /pulls\/(\d+)\/files$/.exec(endpoint);
    return (n ? files[+n[1]] : pulls) as T[];
  };
  assert.deepEqual(hub.specPulls(slug, "main", "specs"), [
    {
      number: 1,
      branch: "spec/a",
      head: "spec/a-sha",
      paths: ["specs/a.md"],
      added: false,
    },
  ]);
  assert.equal(asked[0], `repos/${slug}/pulls?state=open&base=main`);
});
