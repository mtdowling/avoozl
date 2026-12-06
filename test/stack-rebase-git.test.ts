import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import {
  rebaseBelowConflicts,
  rebaseStack,
  run,
  type Run,
} from "../src/stack-rebase.ts";
import { ghStack } from "../src/stacks.ts";

// SK4.2-SK4.4, §D8: stack rebases against a local bare repository. Nothing
// here pushes to GitHub.
const env = {
  ...process.env,
  GIT_AUTHOR_NAME: "Test",
  GIT_AUTHOR_EMAIL: "test@example.com",
  GIT_COMMITTER_NAME: "Test",
  GIT_COMMITTER_EMAIL: "test@example.com",
};

/** A bare `origin` with main <- one <- two, and a work clone that pushes. */
function repository(t: { after: (f: () => void) => void }) {
  const root = mkdtempSync(join(tmpdir(), "avoozl-stack-test-")),
    origin = join(root, "origin.git"),
    work = join(root, "work");
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const git = (...args: string[]) => {
    const r = run("git", args, work, env);
    if (r.status) throw Error(`git ${args.join(" ")}: ${r.output}`);
    return r.output;
  };
  run("git", ["init", "--quiet", "--bare", "-b", "main", origin], root, env);
  // SK4.3: GitHub takes push options, so the test's origin does too.
  run("git", ["config", "receive.advertisePushOptions", "true"], origin, env);
  run("git", ["clone", "--quiet", origin, work], root, env);
  const commit = (branch: string, file: string, text: string) => {
    if (
      !run("git", ["rev-parse", "--verify", "--quiet", branch], work, env)
        .status
    )
      git("checkout", "--quiet", branch);
    writeFileSync(join(work, file), text);
    git("add", file);
    git("commit", "--quiet", "-m", `${branch} ${file}`);
    git("push", "--quiet", "origin", `${branch}:${branch}`);
    return git("rev-parse", "HEAD");
  };
  git("symbolic-ref", "HEAD", "refs/heads/main");
  commit("main", "base.txt", "base\n");
  git("branch", "one");
  commit("one", "one.txt", "one\n");
  git("branch", "two");
  commit("two", "two.txt", "two\n");
  const head = (b: string) =>
    run("git", ["rev-parse", `refs/heads/${b}`], origin, env).output;
  const read = () => ({
    remote: origin,
    base: "main",
    baseHead: head("main"),
    branches: ["one", "two"].map((branch) => ({ branch, head: head(branch) })),
    env,
  });
  const contains = (ancestor: string, tip: string) =>
    !run("git", ["merge-base", "--is-ancestor", ancestor, tip], origin, env)
      .status;
  return { origin, commit, head, read, contains };
}

/**
 * Runs Git as is, and stands in for `gh stack` with the rebases it makes:
 * each branch onto the one below, and `--abort` restores every branch.
 */
function fakeStack(calls: string[]): Run {
  let stack: { branch: string; head: string }[] = [];
  return (command, args, cwd, e) => {
    calls.push(`${command} ${args.join(" ")}`);
    if (command !== "gh") return run(command, args, cwd, e);
    const git = (...a: string[]) => run("git", a, cwd, e);
    if (args[1] === "init") {
      stack = args.slice(4).map((branch) => ({
        branch,
        head: git("rev-parse", branch).output,
      }));
      return { status: 0, output: "" };
    }
    if (args[2] === "--abort") {
      git("rebase", "--abort");
      git("checkout", "--quiet", "--detach");
      for (const b of stack) git("branch", "--force", b.branch, b.head);
      return { status: 0, output: "" };
    }
    for (let i = 1; i < stack.length; i++)
      if (git("rebase", "--quiet", stack[i - 1].branch, stack[i].branch).status)
        return { status: 3, output: `Resolve conflicts on ${stack[i].branch}` };
    return { status: 0, output: "" };
  };
}

test("SK4.2, SK4.3: a new head below rebases the branch above, with sha fetches, no gh stack push and one leased atomic push", (t) => {
  const r = repository(t);
  const one = r.commit("one", "one.txt", "one fixed\n"),
    s = r.read(),
    two = s.branches[1].head,
    calls: string[] = [];
  const got = rebaseStack({ ...s, bottom: false }, fakeStack(calls));
  assert.ok("pushed" in got, JSON.stringify(got));
  assert.deepEqual(
    got.pushed.map((p) => p.branch),
    ["two"],
  );
  assert.equal(r.head("one"), one);
  assert.equal(r.head("two"), got.pushed[0].head);
  assert.notEqual(r.head("two"), two);
  assert.ok(r.contains(one, r.head("two")));
  const fetches = calls.filter((x) => / fetch /.test(x)),
    pushes = calls.filter((x) => / push /.test(x)),
    gh = calls.filter((x) => x.startsWith("gh "));
  // SK4.2: one fetch, of the read heads only.
  assert.equal(fetches.length, 1);
  assert.ok(
    fetches[0].endsWith(
      ` origin ${one}:refs/remotes/origin/one ${two}:refs/remotes/origin/two ${s.baseHead}:refs/remotes/origin/main`,
    ),
    fetches[0],
  );
  assert.deepEqual(gh, [
    "gh stack init --base main one two",
    "gh stack rebase --no-trunk",
  ]);
  // The bottom holds the base, so only gh stack rebases.
  assert.ok(!calls.some((x) => x.startsWith("git rebase")));
  // SK4.3: the one push leases the rebased branch at the head read.
  assert.equal(pushes.length, 1);
  assert.match(
    pushes[0],
    new RegExp(
      ` -c push\\.pushOption=pull\\.stacked push --quiet origin --atomic --force-with-lease=refs/heads/two:${two} refs/heads/two:refs/heads/two$`,
    ),
  );
});

test("SK4.2: a base past the bottom rebases the bottom with git rebase, then the branch above", (t) => {
  const r = repository(t);
  const main = r.commit("main", "next.txt", "next\n"),
    s = r.read(),
    calls: string[] = [];
  const got = rebaseStack({ ...s, bottom: true }, fakeStack(calls));
  assert.ok("pushed" in got, JSON.stringify(got));
  assert.deepEqual(
    got.pushed.map((p) => p.branch),
    ["one", "two"],
  );
  assert.ok(r.contains(main, r.head("one")));
  assert.ok(r.contains(r.head("one"), r.head("two")));
  assert.ok(
    calls.some((x) => x.endsWith(`git rebase --quiet ${main}`)),
    calls.join("\n"),
  );
  const pushes = calls.filter((x) => / push /.test(x));
  assert.equal(pushes.length, 1);
  assert.ok(
    pushes[0].includes(
      `--force-with-lease=refs/heads/one:${s.branches[0].head} --force-with-lease=refs/heads/two:${s.branches[1].head} refs/heads/one:refs/heads/one refs/heads/two:refs/heads/two`,
    ),
    pushes[0],
  );
});

test("SK4.3: a commit pushed to a stack branch after the read fails the push, and every branch keeps its head", (t) => {
  const r = repository(t);
  r.commit("main", "next.txt", "next\n");
  const s = r.read(),
    one = r.head("one");
  // A worker pushes to two after the pass read it.
  const late = r.commit("two", "late.txt", "late\n");
  const got = rebaseStack({ ...s, bottom: true }, fakeStack([]));
  assert.ok("refused" in got, JSON.stringify(got));
  assert.equal(r.head("one"), one);
  assert.equal(r.head("two"), late);
});

test("SK4.2: a rebase that fetched a head the pass didn't read pushes nothing", (t) => {
  const r = repository(t);
  r.commit("one", "one.txt", "one fixed\n");
  const s = r.read(),
    calls: string[] = [],
    stack = fakeStack(calls);
  r.commit("two", "late.txt", "late\n");
  // A tool that fetches before it rebases takes in the late push.
  const fetching: Run = (command, args, cwd, e) => {
    if (command === "gh" && args[1] === "rebase" && args[2] === "--no-trunk")
      run("git", ["fetch", "--quiet", "origin"], cwd, e);
    return stack(command, args, cwd, e);
  };
  const got = rebaseStack({ ...s, bottom: false }, fetching);
  assert.ok(
    "refused" in got && got.refused.startsWith("two "),
    JSON.stringify(got),
  );
  assert.ok(!calls.some((x) => / push /.test(x)));
});

test("SK4.4: a conflict above aborts the rebase, pushes nothing and names the branch and paths", (t) => {
  const r = repository(t);
  r.commit("one", "two.txt", "one's two\n");
  const s = r.read(),
    calls: string[] = [];
  const got = rebaseStack({ ...s, bottom: false }, fakeStack(calls));
  assert.deepEqual(got, { conflict: { branch: "two", paths: ["two.txt"] } });
  assert.ok(calls.includes("gh stack rebase --abort"));
  assert.ok(!calls.some((x) => / push /.test(x)));
  assert.equal(r.head("two"), s.branches[1].head);
});

test("SK4.4: a branch above that stops on the rebased bottom leaves the bottom to push alone", (t) => {
  const r = repository(t);
  // main changes a file only the branch above touches.
  const main = r.commit("main", "two.txt", "main's two\n"),
    s = r.read(),
    calls: string[] = [];
  const got = rebaseBelowConflicts(
    { ...s, bottom: true },
    [true, false],
    (plan) => rebaseStack({ ...plan, remote: s.remote, env }, fakeStack(calls)),
  );
  assert.ok("pushed" in got.r, JSON.stringify(got.r));
  assert.deepEqual(
    got.r.pushed.map((p) => p.branch),
    ["one"],
  );
  assert.ok(r.contains(main, r.head("one")));
  assert.equal(r.head("two"), s.branches[1].head);
  // The next run, with two behind the pushed one, stops on two first.
  const next = r.read();
  assert.deepEqual(
    rebaseBelowConflicts({ ...next, bottom: false }, [false, true], (plan) =>
      rebaseStack({ ...plan, remote: next.remote, env }, fakeStack([])),
    ).r,
    { conflict: { branch: "two", paths: ["two.txt"] } },
  );
});

test("SK4.4: a conflict in the bottom's rebase onto the base stops before gh stack", (t) => {
  const r = repository(t);
  r.commit("main", "one.txt", "main's one\n");
  const s = r.read(),
    calls: string[] = [];
  const got = rebaseStack({ ...s, bottom: true }, fakeStack(calls));
  assert.deepEqual(got, { conflict: { branch: "one", paths: ["one.txt"] } });
  assert.ok(calls.some((x) => x.endsWith("git rebase --abort")));
  assert.ok(!calls.some((x) => x.startsWith("gh ")));
  assert.ok(!calls.some((x) => / push /.test(x)));
  assert.equal(r.head("one"), s.branches[0].head);
});

test("SK4.1: a stack that already holds every head pushes nothing", (t) => {
  const r = repository(t),
    calls: string[] = [];
  assert.deepEqual(
    rebaseStack({ ...r.read(), bottom: false }, fakeStack(calls)),
    { pushed: [] },
  );
  assert.ok(!calls.some((x) => / push /.test(x)));
});

test("SK4.2, SK4.3: the installed gh stack rebases the stack and the pass pushes it", {
  skip: !ghStack() && "gh stack isn't installed",
}, (t) => {
  const r = repository(t);
  const one = r.commit("one", "one.txt", "one fixed\n");
  const got = rebaseStack({ ...r.read(), bottom: false });
  assert.ok("pushed" in got, JSON.stringify(got));
  assert.ok(r.contains(one, r.head("two")));
});

test("SK6.5: a PR moved onto the base after a hold rebases only its own commits onto it", (t) => {
  const r = repository(t),
    s = r.read(),
    [one, two] = s.branches,
    calls: string[] = [];
  const got = rebaseStack(
    { ...s, bottom: true, from: one.head, branches: [two] },
    fakeStack(calls),
  );
  assert.ok("pushed" in got, JSON.stringify(got));
  assert.deepEqual(
    got.pushed.map((p) => p.branch),
    ["two"],
  );
  assert.ok(
    calls.some((x) =>
      x.endsWith(`git rebase --quiet --onto ${s.baseHead} ${one.head}`),
    ),
  );
  // two keeps its own commit on main, without one's.
  assert.ok(r.contains(s.baseHead, r.head("two")));
  assert.ok(!r.contains(one.head, r.head("two")));
  assert.equal(r.head("one"), one.head);
});
