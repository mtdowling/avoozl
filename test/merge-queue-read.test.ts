import { test } from "node:test";
import assert from "node:assert/strict";
import { GitHub, GitHubHttpError } from "../src/github.ts";
import { runPass } from "../src/pass.ts";
import { policy } from "../src/policy.ts";
import { Evaluation } from "../src/gate.ts";
import {
  behindPull,
  behindSpecAndProgress,
  branch,
  oneConflictRound,
  settings,
  setup,
  slug,
} from "./epic-fixtures.ts";
import { gate, green } from "./gate-fixtures.ts";

// MQ1: main lands automatically by squash.
const squash = policy({
  ...settings,
  repositories: {
    sdk: {
      ...settings.repositories.sdk,
      method: "squash",
      earlyStart: false,
    },
  },
  tasks: {},
  progress: "pull",
});
const allGreen = { merge_method: "SQUASH", grouping_strategy: "ALLGREEN" };
// The progress PR behindSpecAndProgress opens.
const progressBranch = "avoozl-progress/mapping/0123456789abcdef";
// design's PR #11 is behind main and passes `test`; main may hold a queue.
function queued(rule: typeof allGreen | null = allGreen) {
  const { c, hub } = setup();
  c.policy = squash;
  hub.gate = true;
  if (rule) hub.queues.set("main", rule);
  const updates: number[] = [];
  hub.updateBranch = (_r, n) => void updates.push(n);
  hub.conflictPaths = () => ["docs/guide.md"];
  runPass(c, true);
  const pr = behindPull("design");
  hub.pulls.set(branch("design"), pr);
  return { c, hub, pr, updates };
}

test("MQ1.1: a base is a queue base from the merge_queue rule in the rules read, and an unreadable read keeps today's landing", () => {
  const reads: string[] = [];
  const hub = (rules: unknown[] | Error) => {
    const h = new GitHub();
    h.list = <T>(endpoint: string) => {
      reads.push(endpoint);
      if (rules instanceof Error) throw rules;
      return rules as T[];
    };
    return h;
  };
  const rule = { type: "merge_queue", parameters: allGreen };
  assert.deepEqual(
    hub([{ type: "pull_request" }, rule]).queueRule(slug, "core/dev"),
    allGreen,
  );
  assert.equal(
    hub([{ type: "pull_request" }]).queueRule(slug, "main"),
    undefined,
  );
  assert.equal(
    hub(new GitHubHttpError(404, "Not Found")).queueRule(slug, "main"),
    undefined,
  );
  assert.deepEqual(reads, [
    `repos/${slug}/rules/branches/core%2Fdev`,
    `repos/${slug}/rules/branches/main`,
    `repos/${slug}/rules/branches/main`,
  ]);
});

test("MQ1.2: a base with no merge_queue rule keeps BU1's update", () => {
  const { c, updates } = queued(null);
  assert.equal(runPass(c, true).rows[0].phase.kind, "base-update");
  assert.equal(runPass(c, true).rows[0].phase.kind, "base-update");
  assert.deepEqual(updates, [11]);
});

test("MQ2.1: a behind clean task, spec and progress PR into a queue base get no update and no queued row", () => {
  const { c, hub, updates } = queued();
  behindSpecAndProgress(c, hub);
  for (let i = 0; i < 2; i++) {
    const report = runPass(c, true);
    assert.deepEqual(updates, []);
    const kinds = [
      ...report.rows.map((r) => r.phase.kind),
      ...report.waits.map((w) => w.phase.kind),
      (report.progress as { wait?: string }).wait,
    ];
    assert.ok(!kinds.includes("queued"), kinds.join(" "));
    assert.ok(!kinds.includes("base-update"), kinds.join(" "));
  }
});

test("MQ2.1: a queue base waits for GitHub's mergeability answer with no update", () => {
  const { c, pr, updates } = queued();
  pr.mergeable = null;
  const row = runPass(c, true).rows[0];
  assert.equal(row.phase.kind, "base-update");
  assert.match(row.phase.next, /Waiting for GitHub to say whether main/);
  assert.deepEqual(updates, []);
});

test("MQ2.2: a PR that conflicts with a queue base gets one conflict round", () => {
  const { c, pr, updates } = queued();
  oneConflictRound(c, pr, updates);
});

test("MQ1.3: HEADGREEN or a different merge method gives a policy row naming the setting, and no write", () => {
  for (const [rule, setting] of [
    [
      { ...allGreen, grouping_strategy: "HEADGREEN" },
      /grouping_strategy HEADGREEN/,
    ],
    [
      { ...allGreen, merge_method: "MERGE" },
      /merge_method MERGE.*method is squash/,
    ],
  ] as const) {
    for (const ready of [false, true]) {
      const { c, hub, pr, updates } = queued(rule);
      let merges = 0;
      hub.merge = () => void merges++;
      behindSpecAndProgress(c, hub);
      // A ready head would otherwise get auto-merge or a merge.
      if (ready)
        for (const p of [pr, hub.pulls.get(progressBranch)!])
          Object.assign(p, { behind: false, incorporated: true });
      for (let i = 0; i < 2; i++) {
        const report = runPass(c, true),
          progress = report.progress as { wait?: string; next?: string };
        assert.equal(report.rows[0].phase.kind, "policy");
        assert.match(report.rows[0].phase.next, setting);
        assert.equal(progress.wait, "policy");
        assert.match(progress.next ?? "", setting);
      }
      assert.deepEqual(updates, []);
      assert.deepEqual(hub.autoMerges, []);
      assert.equal(merges, 0);
    }
  }
});

test("MQ1.3, BU7: task and progress PRs armed before a refused queue rule lose auto-merge", () => {
  const { c, hub, pr } = queued(null);
  behindSpecAndProgress(c, hub);
  const progress = hub.pulls.get(progressBranch)!;
  for (const p of [pr, progress])
    Object.assign(p, { behind: false, incorporated: true, missing: ["test"] });
  runPass(c, true);
  assert.deepEqual(hub.autoMerges, [
    "arm PR_design head-design",
    "arm PR_7 progress-head",
  ]);
  hub.queues.set("main", { ...allGreen, grouping_strategy: "HEADGREEN" });
  const report = runPass(c, true);
  assert.equal((report.progress as { wait?: string }).wait, "policy");
  assert.deepEqual(hub.autoMerges.slice(2).sort(), [
    "disarm PR_7",
    "disarm PR_design",
  ]);
  assert.equal(c.ledger.read().state.progress?.armed, undefined);
});

test("MQ2.1: a behind progress PR into a queue base waits for GitHub's mergeability answer with no auto-merge or merge", () => {
  const { c, hub } = queued();
  let merges = 0;
  hub.merge = () => void merges++;
  behindSpecAndProgress(c, hub);
  hub.pulls.get(progressBranch)!.mergeable = null;
  const progress = runPass(c, true).progress as {
    wait?: string;
    next?: string;
  };
  assert.equal(progress.wait, "base-update");
  assert.match(progress.next ?? "", /Waiting for GitHub to say whether main/);
  assert.ok(
    !hub.autoMerges.some((a) => a.includes("PR_7")),
    hub.autoMerges.join(),
  );
  assert.equal(merges, 0);
});

test("MQ2.3: the gate's planned branch updates name no PR into a queue base", () => {
  const plan = (queue: boolean) => {
    const { c, hub } = green(
      policy({ ...squash, workflowBranchUpdates: ["sdk"] }),
    );
    if (queue) hub.queues.set("main", allGreen);
    Object.assign(hub.pulls.get(branch("design"))!, {
      incorporated: false,
      behind: true,
      baseHead: "advanced",
      mergeable: true,
    });
    const evaluation = new Evaluation(gate(c));
    evaluation.runAll();
    return evaluation.branchUpdates().map((u) => u.number);
  };
  assert.deepEqual(plan(false), [11]);
  assert.deepEqual(plan(true), []);
});
