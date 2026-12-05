import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { judge } from "../scripts/rebase-stack-proof.ts";

let clock = 1_700_000_000;
/** A repository whose base took the prerequisite by rebase, as ES9.1 lands it. */
function fixture() {
  const dir = mkdtempSync(join(tmpdir(), "avoozl-rebase-proof-test-"));
  const git = (...args: string[]) => {
    const date = `${clock++} +0000`;
    return execFileSync("git", ["-C", dir, ...args], {
      encoding: "utf8",
      env: {
        ...process.env,
        GIT_AUTHOR_NAME: "Test",
        GIT_AUTHOR_EMAIL: "test@example.com",
        GIT_COMMITTER_NAME: "Test",
        GIT_COMMITTER_EMAIL: "test@example.com",
        GIT_AUTHOR_DATE: date,
        GIT_COMMITTER_DATE: date,
      },
    }).trim();
  };
  const commit = (path: string, text: string, message: string) => {
    writeFileSync(join(dir, path), text);
    git("add", path);
    git("commit", "--quiet", "-m", message);
    return git("rev-parse", "HEAD");
  };
  git("init", "--quiet", "-b", "base");
  const start = commit("base.txt", "base\n", "Start");
  git("checkout", "--quiet", "-b", "pre");
  const p1 = commit("pre.txt", "one\n", "Add the prerequisite");
  const prerequisite = commit("pre.txt", "one\ntwo\n", "Extend it");
  git("checkout", "--quiet", "-b", "dep");
  const d1 = commit("dep.txt", "a\n", "Add the dependent");
  const d2 = commit("dep.txt", "a\nb\n", "Extend it");
  // The prerequisite lands as new commits with the same patches.
  git("checkout", "--quiet", "base");
  git("cherry-pick", p1, prerequisite);
  const landed = git("rev-parse", "HEAD");
  // ES5.2: the base merges into the dependent.
  git("checkout", "--quiet", "dep");
  git("merge", "--quiet", "--no-edit", "base");
  const dependent = git("rev-parse", "HEAD");
  git("checkout", "--quiet", "base");
  const heads = { start, prerequisite, landed, dependent };
  return { dir, git, heads, d1, d2, prerequisite };
}

test("a base that replays only the dependent's patches passes", (t) => {
  const f = fixture();
  t.after(() => rmSync(f.dir, { recursive: true, force: true }));
  f.git("cherry-pick", f.d1, f.d2);
  const v = judge(f.dir, { ...f.heads, after: f.git("rev-parse", "HEAD") });
  assert.equal(v.commits.length, 2);
  assert.deepEqual([v.empty, v.merges, v.repeated], [[], [], []]);
  assert.equal(v.onlyDependent, true);
  assert.equal(v.tree, true);
});

test("an empty commit or a replayed prerequisite patch fails", (t) => {
  const f = fixture();
  t.after(() => rmSync(f.dir, { recursive: true, force: true }));
  f.git("cherry-pick", f.d1);
  f.git("commit", "--quiet", "--allow-empty", "-m", "Empty replay");
  f.git("revert", "--no-edit", f.heads.landed);
  f.git("cherry-pick", f.prerequisite);
  f.git("cherry-pick", f.d2);
  const v = judge(f.dir, { ...f.heads, after: f.git("rev-parse", "HEAD") });
  const subjects = (cs: string[]) =>
    cs.map((c) => c.split(" ").slice(1).join(" "));
  assert.deepEqual(subjects(v.empty), ["Empty replay"]);
  assert.deepEqual(subjects(v.repeated), ["Extend it"]);
  assert.equal(v.tree, true);
  assert.equal(v.onlyDependent, false);
});

test("a base missing a dependent commit fails the tree check", (t) => {
  const f = fixture();
  t.after(() => rmSync(f.dir, { recursive: true, force: true }));
  f.git("cherry-pick", f.d1);
  const v = judge(f.dir, { ...f.heads, after: f.git("rev-parse", "HEAD") });
  assert.equal(v.onlyDependent, false);
  assert.equal(v.tree, false);
});

test("a merge commit on the base fails", (t) => {
  const f = fixture();
  t.after(() => rmSync(f.dir, { recursive: true, force: true }));
  f.git("merge", "--quiet", "--no-ff", "--no-edit", "dep");
  const v = judge(f.dir, { ...f.heads, after: f.git("rev-parse", "HEAD") });
  assert.equal(v.merges.length, 2);
  assert.equal(v.onlyDependent, false);
  assert.equal(v.tree, true);
});
