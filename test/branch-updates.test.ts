import assert from "node:assert/strict";
import { test } from "node:test";
import {
  applyBranchUpdate,
  nextBranchUpdates,
  updateCandidate,
  workflowUpdates,
} from "../src/branch-updates.ts";
import { GitHub, GitHubHttpError } from "../src/github.ts";
import { pull, settings, slug } from "./epic-fixtures.ts";

const dest = { ...settings.repositories.sdk, method: "squash" as const };
const behind = pull("task", {
  incorporated: false,
  behind: true,
  baseHead: "base",
  mergeable: true,
});
const first = updateCandidate(dest, behind, false)!;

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

test("updates require completed CI on the old head and never wait for the gate or a missing lens", () => {
  for (const change of [
    { missing: ["test"] },
    { pending: ["test"] },
    { failed: ["test"] },
    { mergeable: null },
    { mergeable: false },
    { draft: true },
  ])
    assert.equal(
      updateCandidate(dest, { ...behind, ...change }, false),
      undefined,
    );
  assert.deepEqual(
    updateCandidate(
      dest,
      { ...behind, missing: ["avoozl/lens/style"], failed: ["avoozl/gate"] },
      false,
    ),
    first,
  );
});

test("an update rechecks the destination and pins the write to the observed head, including on retry", () => {
  const pr = {
    state: "open",
    draft: false,
    mergeable: true,
    base: { sha: "base", ref: "main" },
    head: { sha: behind.head, repo: { full_name: slug } },
  };
  const calls: string[] = [];
  const hub = new GitHub();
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
  pr.base.sha = "advanced";
  assert.equal(applyBranchUpdate(hub, first), false);
  assert.deepEqual(calls, [behind.head]);
  pr.base.sha = "base";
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
