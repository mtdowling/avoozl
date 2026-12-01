// A pass that merged the base into a task's worktree and stopped before it
// recorded the new head leaves that merge behind. The next pass takes it as
// the round's head instead of refusing the worktree.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test, { type TestContext } from "node:test";
import { rebaseForIntegration } from "../delivery.ts";

const sh = (cwd: string, ...args: string[]) =>
  execFileSync("git", args, { cwd, encoding: "utf8" }).trim();

function scratch(t: TestContext) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "avoozl-adopt-")),
    root = path.join(dir, "root"),
    tree = path.join(dir, "tree");
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.mkdirSync(root);
  sh(root, "init", "-q", "-b", "main");
  sh(root, "config", "user.email", "test@example.com");
  sh(root, "config", "user.name", "Test");
  const write = (cwd: string, file: string, message: string) => {
    fs.writeFileSync(path.join(cwd, file), `${file}\n`);
    sh(cwd, "add", ".");
    sh(cwd, "commit", "-q", "-m", message);
    return sh(cwd, "rev-parse", "HEAD");
  };
  write(root, "base.txt", "Start");
  sh(root, "worktree", "add", "-q", "-b", "task/a", tree);
  const reviewed = write(tree, "a.txt", "a");
  write(root, "other.txt", "Main moves");
  return { root, tree, reviewed, write };
}

const repository = (root: string) => ({ id: "app", root, baseBranch: "main" });

test("an unrecorded clean merge of the base is taken as the new head", async (t) => {
  const { root, tree, reviewed } = scratch(t);
  sh(tree, "merge", "-q", "--no-ff", "--no-edit", "main");
  const left = sh(tree, "rev-parse", "HEAD");
  const moved = await rebaseForIntegration(
    repository(root),
    { path: tree, branch: "task/a" },
    reviewed,
  );
  assert.equal(moved?.head, left);
  assert.equal(moved?.sameChange, true);
  assert.equal(sh(tree, "rev-parse", "HEAD"), left, "no second merge");
});

test("a worktree moved by other work is still refused", async (t) => {
  // Nearby input: a merge with a change of its own is not adopted either.
  const { root, tree, reviewed, write } = scratch(t);
  write(tree, "b.txt", "Unreviewed work");
  await assert.rejects(
    rebaseForIntegration(
      repository(root),
      { path: tree, branch: "task/a" },
      reviewed,
    ),
    /not at the reviewed commit/,
  );
  sh(tree, "reset", "-q", "--hard", reviewed);
  sh(tree, "merge", "-q", "--no-ff", "--no-commit", "main");
  fs.writeFileSync(path.join(tree, "c.txt"), "c\n");
  sh(tree, "add", ".");
  sh(tree, "commit", "-q", "--no-edit");
  await assert.rejects(
    rebaseForIntegration(
      repository(root),
      { path: tree, branch: "task/a" },
      reviewed,
    ),
    /not at the reviewed commit/,
  );
});
