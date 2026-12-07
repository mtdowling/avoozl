import assert from "node:assert/strict";
import { test } from "node:test";
import {
  applyBranchUpdate,
  nextBranchUpdates,
  updateCandidate,
  workflowUpdates,
} from "../src/branch-updates.ts";
import { GitHub, GitHubHttpError, type PullFact } from "../src/github.ts";
import type { Destination } from "../src/policy.ts";
import { now, pull, settings, slug } from "./epic-fixtures.ts";

// A candidate with a `base-update` row and an even rank, so the PR number decides.
const offer = (d: Destination, p: PullFact, progress: boolean) =>
  updateCandidate(d, p, progress, "base-update", () => ({
    red: false,
    ciSpeed: false,
    waiting: 0,
    since: now,
    number: p.number,
  }));

const dest = { ...settings.repositories.sdk, method: "squash" as const };
const behind = pull("task", {
  incorporated: false,
  behind: true,
  baseHead: "base",
  mergeable: true,
});
const first = offer(dest, behind, false)!;

test("base lines span epics, choose progress last, and leave other destinations alone", () => {
  const progress = { ...first, number: 8, progress: true };
  const release = { ...first, base: "release", number: 9 };
  const foreign = { ...first, repository: "other/repo", number: 10 };
  const line = [progress, first, release, foreign];
  const numbers = () => nextBranchUpdates(line, slug).map((p) => p.number);
  assert.deepEqual(numbers(), [first.number, 9]);
  line.push({ ...first, state: "hold" });
  assert.deepEqual(numbers(), [9]);
  assert.deepEqual(
    nextBranchUpdates([progress], slug).map((p) => p.number),
    [8],
  );
  const configured = { ...settings, workflowBranchUpdates: ["sdk"] };
  assert.equal(workflowUpdates(configured, dest), true);
  assert.equal(workflowUpdates(settings, dest), false);
  assert.equal(
    workflowUpdates(configured, { ...dest, method: "merge" }),
    false,
  );
  assert.equal(workflowUpdates(configured, dest, "worker/fork"), false);
});

test("GP9.1: of two behind task PRs the first in landing order is updated, and the progress PR and an unrelated base wait", () => {
  const second = offer(dest, { ...behind, number: 12 }, false)!;
  const progress = offer(dest, { ...behind, number: 8 }, true)!;
  const unrelated = { ...first, base: "main", repository: "other/repo" };
  assert.deepEqual(
    nextBranchUpdates([progress, unrelated, first, second], slug),
    [
      {
        repository: slug,
        base: "main",
        baseHead: "base",
        number: 11,
        head: behind.head,
      },
    ],
  );
  // The gate's own pending status never holds the line.
  assert.deepEqual(
    offer(dest, { ...behind, pending: ["avoozl/gate"] }, false),
    first,
  );
});

test("updates require completed CI on the old head and never wait for the gate or a missing lens", () => {
  for (const change of [
    { missing: ["test"] },
    { pending: ["test"] },
    { failed: ["test"] },
    { mergeable: false },
    { draft: true },
  ])
    assert.equal(offer(dest, { ...behind, ...change }, false), undefined);
  assert.deepEqual(
    offer(
      dest,
      { ...behind, missing: ["avoozl/lens/style"], failed: ["avoozl/gate"] },
      false,
    ),
    first,
  );
  assert.deepEqual(offer(dest, { ...behind, mergeable: null }, false), first);
});

test("an update rechecks the destination and pins the write to the observed head, including on retry", () => {
  const pr = {
    state: "open",
    draft: false,
    mergeable: true,
    // GitHub leaves base.sha at the old base on a behind PR.
    base: { sha: "stale", ref: "main" },
    head: { sha: behind.head, repo: { full_name: slug } },
  };
  let branch = "base";
  const calls: string[] = [];
  const hub = new GitHub();
  hub.ref = (repo, name) => {
    assert.deepEqual([repo, name], [slug, "main"]);
    return branch;
  };
  hub.api = <T>(path: string) => {
    assert.equal(path, `repos/${slug}/pulls/${first.number}`);
    return structuredClone(pr) as T;
  };
  hub.updateBranch = (_repo, _pr, head) => {
    calls.push(head);
    pr.head.sha = "updated";
  };
  assert.equal(applyBranchUpdate(hub, first), true);
  assert.equal(applyBranchUpdate(hub, first), false);
  pr.head.sha = behind.head;
  branch = "advanced";
  assert.equal(applyBranchUpdate(hub, first), false);
  assert.deepEqual(calls, [behind.head]);
  branch = "base";
  hub.updateBranch = () => {
    pr.head.sha = "raced";
    throw new GitHubHttpError(422, "head changed");
  };
  assert.equal(applyBranchUpdate(hub, first), false);
  pr.head.sha = behind.head;
  hub.updateBranch = () => {
    throw new GitHubHttpError(422, "rejected");
  };
  assert.throws(() => applyBranchUpdate(hub, first), /rejected/);
});

test("an update waits for GitHub to compute mergeability and skips only a conflict", () => {
  const answers: (boolean | null)[] = [];
  const reads: (boolean | null)[] = [];
  const waits: number[] = [];
  const updated: number[] = [];
  const hub = new GitHub();
  hub.ref = () => "base";
  hub.api = <T>() => {
    const mergeable = answers.length ? answers.shift()! : null;
    reads.push(mergeable);
    return {
      state: "open",
      draft: false,
      mergeable,
      base: { sha: "base", ref: "main" },
      head: { sha: behind.head, repo: { full_name: slug } },
    } as T;
  };
  hub.updateBranch = (_repo, pr) => {
    updated.push(pr);
  };
  const run = (...seen: (boolean | null)[]) => {
    answers.splice(0, answers.length, ...seen);
    reads.length = waits.length = 0;
    return applyBranchUpdate(hub, first, (ms) => {
      waits.push(ms);
      return "ok";
    });
  };
  assert.equal(run(null, null, true), true);
  assert.deepEqual(
    [reads, waits],
    [
      [null, null, true],
      [2000, 2000],
    ],
  );
  assert.equal(run(null, false), false);
  assert.deepEqual(reads, [null, false]);
  // Still unknown after three reads: GitHub's update refuses a conflict.
  assert.equal(run(null, null, null), true);
  assert.deepEqual(waits, [2000, 2000]);
  assert.equal(updated.length, 2);
});
