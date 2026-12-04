import { type HostResult } from "../src/host.ts";
import { test } from "node:test";
import assert from "node:assert/strict";
import { GitHub } from "../src/github.ts";
import { policy } from "../src/policy.ts";
import { runPass } from "../src/pass.ts";
import { performance, performanceNotices } from "../src/health.ts";
import {
  slug,
  now,
  atMinute,
  folder,
  settings,
  setup,
  pull,
  branch,
} from "./epic-fixtures.ts";

test("a build improvement waits for spec approval and independent review, then lands with its run evidence", () => {
  const task = "cache-c-objects";
  const { c, hub } = setup({
    ...folder,
    name: "compiler-build",
    files: {
      "compiler-build.md":
        `---\nrepo: sdk\n---\n# Compiler builds\n## Tasks\n- [ ] \`${task}\` Reuse unchanged C objects\n` +
        "  - Frontend-only builds avoid repeated C compilations and finish sooner.\n" +
        "  - A change to a C header or compiler flags rebuilds affected objects.\n",
    },
  });
  c.land = task;
  c.policy = {
    ...settings,
    tasks: { [task]: { checks: ["build", "test"], reviews: 1 } },
  };
  const proposed = runPass({ ...c, approvals: {} }, true);
  assert.equal(proposed.rows[0].phase.kind, "approval");
  assert.equal(proposed.assignments.length, 0);
  const active = runPass(c, true);
  const [assignment] = active.assignments;
  assert.ok(
    active.trackingIssues.some(
      (i) => i.spec === assignment.spec && i.number === assignment.specIssue,
    ),
  );
  assert.ok(!active.trackingIssues.some((i) => i.task));
  const invalid = {
    ...c,
    plan: {
      ...c.plan,
      diagnostics: [
        {
          spec: assignment.spec,
          file: "compiler-build.md",
          line: 1,
          code: "test.invalid",
          message: "Plan needs correction",
        },
      ],
    },
  };
  assert.deepEqual(
    runPass(invalid, false).trackingIssues,
    active.trackingIssues,
  );
  assert.equal(assignment.task, task);
  const pr = pull(task, { missing: ["test"], reviewed: false });
  const build = {
    name: "build",
    head: pr.head,
    at: now,
    runs: [
      {
        url: `https://github.com/${slug}/runs/18`,
        startedAt: atMinute(-6),
        completedAt: now,
      },
    ],
  };
  pr.checkEvidence = [build];
  hub.pulls.set(assignment.branch, pr);
  const open = runPass(c, false).rows[0];
  assert.equal(open.phase.kind, "checks");
  assert.deepEqual(open.checks, [build]);
  pr.missing = [];
  const statusOnly = { name: "test", head: pr.head, at: now, runs: [] };
  pr.checkEvidence.push(statusOnly);
  assert.equal(runPass(c, true).rows[0].phase.kind, "human-review");
  assert.equal(pr.merged, null);
  pr.reviewed = true;
  assert.equal(runPass(c, true).rows[0].phase.kind, "landing");
  runPass(c, true);
  const resumed = runPass({ ...c, session: "resumed" }, false);
  assert.equal(resumed.done, true);
  assert.equal(resumed.rows[0].artifact?.commit, "landed-" + pr.head);
  assert.deepEqual(resumed.rows[0].artifact?.checks, [build, statusOnly]);
});

test("the real GitHub reader binds each required role and check to the same head and verifies the pre-merge base", () => {
  const hub = new GitHub(),
    head = "candidate",
    dest = policy({
      ...settings,
      tasks: {},
      repositories: {
        sdk: {
          ...settings.repositories.sdk,
          reviews: 2,
          reviewRoles: { language: ["lang"], correctness: ["perf"] },
        },
      },
    }).repositories.sdk;
  const pr = {
    number: 17,
    head: { ref: "work", sha: head, repo: { full_name: slug } },
    base: { ref: "main", repo: { full_name: slug } },
    state: "closed",
    merged: true,
    merged_at: now,
    merge_commit_sha: "merge",
    created_at: now,
    html_url: "pr",
    draft: false,
    user: { login: "author" },
    requested_reviewers: [],
  };
  let checkSha = head,
    reviewSha = head,
    reviewState = "APPROVED",
    conclusion = "success",
    statusOnly = false,
    previous = "before";
  hub.api = <T>(path: string) => {
    assert.ok(path.endsWith("/pulls/17"));
    return pr as T;
  };
  hub.list = <T>(endpoint: string) => {
    const rows = endpoint.includes("/pulls?")
      ? [pr]
      : endpoint.includes("check-runs") && !statusOnly
        ? [
            {
              name: "test",
              head_sha: checkSha,
              id: 137,
              status: "completed",
              conclusion,
              started_at: atMinute(-6),
              completed_at: now,
            },
          ]
        : endpoint.endsWith("/statuses") && statusOnly
          ? [{ context: "test", state: "success", created_at: now }]
          : endpoint.endsWith("/reviews/2/comments")
            ? [{ id: 42 }]
            : endpoint.endsWith("/reviews")
              ? ["lang", "perf"].map((login, i) => ({
                  id: i + 1,
                  user: { login },
                  commit_id: login === "perf" ? reviewSha : head,
                  state: login === "perf" ? reviewState : "APPROVED",
                  submitted_at: now,
                }))
              : [];
    return rows as T[];
  };
  hub.ref = () => "current";
  hub.writer = () => true;
  hub.compare = (_repo, a) => a !== "unseen-base";
  // The merge's tree differs from the head's: it adds the base's changes.
  hub.commit = (_repo, sha) => ({
    sha,
    message: "",
    tree: { sha: `tree-${sha}` },
    parents: [{ sha: previous }],
  });
  const read = () => hub.observe(dest, "work", "start")!;
  assert.equal(read().reviewed, true);
  assert.equal(read().reviewEvidence?.length, 2);
  assert.equal(read().contained, true);
  const check = { name: "test", head, at: now };
  assert.deepEqual(read().checkEvidence, [
    {
      ...check,
      runs: [
        {
          url: `https://github.com/${slug}/runs/137`,
          startedAt: atMinute(-6),
          completedAt: now,
        },
      ],
    },
  ]);
  statusOnly = true;
  assert.deepEqual(read().checkEvidence, [{ ...check, runs: [] }]);
  statusOnly = false;
  checkSha = "old";
  assert.deepEqual(read().missing, ["test"]);
  assert.deepEqual(read().checkEvidence, []);
  reviewSha = "old";
  assert.equal(read().reviewed, false);
  checkSha = head;
  conclusion = "failure";
  reviewState = "CHANGES_REQUESTED";
  assert.deepEqual(read().checkEvidence, []);
  assert.deepEqual(read().sources, [
    {
      kind: "check",
      name: "test",
      head,
      url: `https://github.com/${slug}/runs/137`,
    },
    {
      kind: "review",
      name: "perf",
      head: "old",
      url: "pr#pullrequestreview-2",
      comments: ["pr#discussion_r42"],
    },
  ]);
  previous = "unseen-base";
  assert.equal(read().incorporated, false);
});

test("GitHub requires a merged PR on the intended branch; human sign-off survives a queue merge", () => {
  const hub = new GitHub();
  hub.list = <T>(path: string) =>
    (path.endsWith("/reviews")
      ? [
          {
            user: { login: "reviewer", type: "User" },
            commit_id: "proposal",
            submitted_at: now,
            state: "APPROVED",
          },
        ]
      : [{ number: 4 }]) as T[];
  const pr = {
    merged: false,
    merged_at: now,
    merge_commit_sha: "landed",
    base: { ref: "main", repo: { full_name: slug } },
    head: { sha: "proposal" },
    commits: 2,
    merged_by: { login: "queue[bot]", type: "Bot" },
  };
  hub.api = <T>() => pr as T;
  assert.equal(hub.mergedPull(slug, "landed", "main"), null);
  pr.merged = true;
  assert.equal(hub.mergedPull(slug, "landed", "other"), null);
  const landed = hub.mergedPull(slug, "landed", "main")!;
  hub.writer = () => false;
  assert.equal(hub.manualSigner(slug, landed, [], "driver"), false);
  hub.writer = () => true;
  assert.equal(hub.manualSigner(slug, landed, [], "driver"), true);
  assert.equal(
    hub.manualSigner(slug, landed, ["release-owner"], "driver"),
    false,
  );
});

test("an unindexed merge hint needs the exact landed SHA and destination", () => {
  const hub = new GitHub();
  const pr = {
    number: 7,
    merged: true,
    merged_at: now,
    merge_commit_sha: "landed",
    base: { ref: "main", repo: { full_name: slug } },
    head: { sha: "reviewed" },
  };
  hub.list = <T>(path: string) =>
    (path.includes("state=closed") ? [pr] : []) as T[];
  hub.api = <T>() => pr as T;
  assert.equal(hub.mergedPull(slug, "landed", "main", 7)?.number, 7);
  assert.equal(
    hub.mergedPull(slug, "landed", "main", undefined, true)?.number,
    7,
  );
  assert.equal(hub.mergedPull(slug, "forged", "main", 7), null);
  assert.equal(hub.mergedPull(slug, "landed", "other", 7), null);
});

test("a local landing instruction applies to its own ready PR after required checks", () => {
  const { c, hub } = setup();
  c.policy = { ...settings, tasks: {} };
  delete c.land;
  const [work] = runPass(c, true).assignments;
  const pr = pull(work.task);
  hub.pulls.set(work.branch, pr);
  const waiting = runPass(c, true).rows[0];
  assert.equal(waiting.phase.kind, "human-merge");
  assert.equal(waiting.pullUrl, pr.url);
  assert.equal(pr.merged, null);
  const land = { ...c, land: work.task };
  runPass({ ...land, login: "other" }, true);
  assert.equal(pr.merged, null);
  pr.reviewed = false;
  assert.equal(runPass(land, true).rows[0].phase.kind, "human-review");
  pr.reviewed = true;
  pr.missing = ["test"];
  assert.equal(runPass(land, true).rows[0].phase.kind, "checks");
  pr.missing = [];
  runPass(land, true);
  assert.ok(pr.merged);
  assert.equal(runPass(land, true).assignments.length, 2);
});

test("an external runner can request a human decision and report the destination PR", () => {
  const { c, hub } = setup();
  delete c.session;
  let status: HostResult = {
    state: "accepted",
    id: "run-1",
    wait: "human",
    detail: "Review the proposed mapping.",
  };
  const dispatches: string[] = [];
  c.worker = {
    call(operation, assignment, run) {
      if (operation === "dispatch") {
        dispatches.push(assignment.task);
        return {
          state: "accepted",
          id: assignment.task === "design" ? "run-1" : assignment.attempt,
        };
      }
      assert.equal(operation, "lookup");
      assert.equal(run, "run-1");
      return status;
    },
  };
  runPass(c, true);
  const blocked = runPass(c, true);
  assert.equal(blocked.rows[0].phase.kind, "human-host");
  assert.equal(blocked.rows[0].phase.next, status.detail);
  assert.equal(blocked.rows[1].phase.kind, "prerequisites");
  status = { state: "failed", detail: "Inspect the existing run." };
  assert.equal(runPass(c, true).rows[0].phase.kind, "configuration");
  const pullUrl = `https://github.com/${slug}/pull/11`;
  status = { state: "accepted", id: "run-1", pullUrl };
  const pr = pull("design", { url: pullUrl });
  hub.published = (_dest, url) => {
    assert.equal(url, pullUrl);
    return { number: 11, repo: slug, branch: "work/design", head: pr.head };
  };
  hub.observe = (_dest, b, _start?, binding?) =>
    b === branch("design") && binding ? pr : null;
  hub.commit = (_repo, sha) =>
    hub.commits.get(sha) ?? {
      sha,
      tree: { sha: "tree" },
      parents: [{ sha: "base" }],
      message: "",
    };
  hub.commits.set(pr.head, {
    sha: pr.head,
    tree: { sha: "tree" },
    parents: [{ sha: "base" }],
    message: "work",
  });
  assert.equal(runPass(c, true).rows[0].phase.kind, "human-merge");
  Object.assign(pr, { merged: now, contained: true, commit: "landed" });
  const next = runPass(c, true);
  assert.equal(next.rows[0].phase.kind, "done");
  assert.deepEqual(dispatches.sort(), ["design", "fixtures", "generate"]);
});

test("a resumed worker receives each new review once on the same PR", () => {
  const { c, hub } = setup();
  const received: unknown[] = [];
  delete c.session;
  c.worker = {
    call(operation, _assignment, run, feedback) {
      if (operation === "repair") {
        assert.equal(run, "original");
        received.push(feedback?.sources);
      }
      return { state: "accepted", id: "original" };
    },
  };
  runPass(c, true);
  const pr = pull("design", { changes: true, reviewed: false });
  const review = {
    kind: "review" as const,
    name: "reviewer",
    head: "older",
    url: pr.url + "#pullrequestreview-1",
  };
  pr.sources = [review];
  hub.pulls.set(branch("design"), pr);
  const inspect = () => runPass(c, true).rows[0];
  assert.deepEqual(inspect().feedback, [review]);
  assert.equal(inspect().phase.kind, "repair");
  assert.deepEqual(received, [[review]]);
  pr.head = "updated";
  pr.incorporated = false;
  assert.equal(inspect().phase.kind, "base-update");
  pr.incorporated = true;
  pr.missing = ["test"];
  assert.equal(inspect().phase.kind, "checks");
  pr.missing = [];
  assert.equal(inspect().phase.owner, "reviewer");
  assert.equal(inspect().phase.kind, "human-review");
  const again = {
    ...review,
    head: pr.head,
    url: pr.url + "#pullrequestreview-2",
  };
  pr.sources = [again];
  assert.equal(inspect().phase.kind, "repair");
  assert.deepEqual(received, [[review], [again]]);
  assert.equal(inspect().pullUrl, pr.url);
});

function comparableLandings() {
  const { c } = setup();
  runPass(c, true);
  const journal = c.ledger.read().state;
  const template = journal.tasks.design;
  journal.tasks = {};
  for (let i = 0; i < 20; i++) {
    const id = String(i),
      start = i * 50,
      wait = i < 10 ? 12 : 4;
    journal.tasks[id] = {
      ...template,
      ready: atMinute(start),
      firstDispatch: atMinute(start + wait),
      finished: {
        task: id,
        repository: slug,
        head: id,
        commit: id,
        url: `https://github.com/${slug}/pull/12`,
        at: atMinute(start + 40),
      },
      history:
        i === 19
          ? []
          : [
              {
                kind: "checks",
                since: atMinute(start + wait),
                end: atMinute(start + wait * 2),
              },
            ],
    };
  }
  return journal;
}

test("ten-landing windows report observed waits and exclude missing samples", () => {
  const journal = comparableLandings();
  const { recent, previous } = performance(journal, settings)[0].waitWindows;
  assert.deepEqual(recent.readyToDispatch, { samples: 10, medianMinutes: 4 });
  assert.deepEqual(previous.checks, { samples: 10, medianMinutes: 12 });
  assert.deepEqual(recent.checks, { samples: 9, medianMinutes: 4 });
  assert.deepEqual(recent.review, { samples: 0, medianMinutes: null });
});

test("pace uses comparable machine time by default and respects explicit targets", () => {
  const journal = comparableLandings();
  const pace = (baselineMinutes?: number) =>
    performance(journal, { ...settings, baselineMinutes })[0];
  assert.equal(pace().investigate, false);
  // Both windows averaged 40 elapsed minutes. In the earlier window each
  // task spent 28 of those waiting for people.
  for (let i = 0; i < 10; i++) journal.tasks[String(i)].humanMs = 28 * 60000;
  assert.deepEqual(pace().baseline, { source: "previous window", minutes: 12 });
  assert.equal(pace().investigate, true);
  assert.match(
    performanceNotices([pace()])[0],
    /40 minutes over 10 tasks, compared with 12 minutes/,
  );
  assert.equal(pace(20).investigate, false);
  assert.equal(pace(19).investigate, true);
  for (let i = 0; i < 20; i++)
    journal.tasks[String(i)].humanMs = (i < 10 ? 38 : 35) * 60000;
  assert.equal(pace().investigate, false); // From 2 to 5 minutes is below one sweep.
  delete journal.tasks["0"];
  assert.equal(pace().baseline, null);
  assert.equal(pace().investigate, false);
});
