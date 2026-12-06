import { test } from "node:test";
import assert from "node:assert/strict";
import {
  claimRefProof,
  EMPTY,
  parseArgs,
  type Result,
  type Run,
} from "../scripts/claim-ref-proof.ts";

const repo = "alice/scratch",
  ns = "refs/avoozl/proof/7";
type Faults = {
  /** A refused create still moves the ref. */
  moves?: boolean;
  /** A create that loses still answers 201. */
  racy?: boolean;
  /** A fresh clone fetches the claim ref by its name or its commit. */
  leaks?: "name" | "commit";
  /** `git ls-remote` fails. */
  lsFails?: boolean;
  /** `git clone` fails. */
  cloneFails?: boolean;
  /** A fresh clone has no refs. */
  emptyClone?: boolean;
  /** `git ls-remote` doesn't list `refs/avoozl/`. */
  hides?: boolean;
  /** A delete answers 204 and keeps the ref. */
  keeps?: boolean;
  /** The first delete fails and keeps the ref. */
  deleteFails?: boolean;
  /** `git for-each-ref` fails in the clone. */
  listFails?: boolean;
  /** Commit creation answers with no SHA. */
  noCommit?: boolean;
  /** Reading a ref fails with a network error. */
  breaks?: boolean;
  /** The first create makes its ref but answers 502. */
  lostReply?: boolean;
  /** `matching-refs` throws, as a failed spawn does. */
  throws?: boolean;
  /** `matching-refs` lists nothing. */
  unlisted?: boolean;
  /** Refs already in the tracker. */
  refs?: [string, string][];
};

/** A fake gh and git over one tracker's refs, recording each command. */
function fake(f: Faults = {}) {
  const refs = new Map<string, string>(f.refs),
    calls: string[][] = [];
  let next = 0,
    lost = 0,
    failed = 0;
  const ok = (out = ""): Result => ({ code: 0, out, err: "" });
  const fail = (err: string): Result => ({ code: 1, out: "{}", err });
  const gh = (args: string[]): Result => {
    const field = (k: string) =>
      args.find((a) => a.startsWith(`${k}=`))?.slice(k.length + 1) ?? "";
    if (args[1] === "-X") {
      const name = args[3].replace(`repos/${repo}/git/`, "");
      if (!refs.has(name))
        return fail("gh: Reference does not exist (HTTP 422)");
      if (f.deleteFails && !failed++)
        return fail("gh: Server Error (HTTP 500)");
      if (!f.keeps) refs.delete(name);
      return ok();
    }
    const at = args[1].replace(`repos/${repo}/git/`, "");
    if (at === "commits") {
      assert.equal(field("tree"), EMPTY);
      return ok(f.noCommit ? "" : `${String(++next).padStart(40, "c")}\n`);
    }
    if (at === "refs") {
      const name = field("ref"),
        sha = field("sha");
      if (refs.has(name) && !f.racy) {
        if (f.moves) refs.set(name, sha);
        return fail("gh: Reference already exists (HTTP 422)");
      }
      refs.set(name, sha);
      if (f.lostReply && !lost++) return fail("gh: Bad Gateway (HTTP 502)");
      return ok(`${name}\n`);
    }
    if (at.startsWith("ref/")) {
      if (f.breaks) return fail("connection reset");
      const sha = refs.get(at.replace(/^ref\//, "refs/"));
      return sha ? ok(`${sha}\n`) : fail("gh: Not Found (HTTP 404)");
    }
    if (at.startsWith("matching-refs/")) {
      if (f.throws) throw Error("spawn gh ETIMEDOUT");
      const prefix = at.replace(/^matching-refs\//, "refs/");
      return ok(
        f.unlisted
          ? ""
          : [...refs.keys()]
              .filter((n) => n.startsWith(prefix))
              .map((n) => `${n}\n`)
              .join(""),
      );
    }
    throw Error(`unexpected gh ${args.join(" ")}`);
  };
  const git = (argv: string[]): Result => {
    const args = argv[0] === "-C" ? argv.slice(2) : argv;
    if (args[0] === "ls-remote") {
      if (f.lsFails) return fail("fatal: no access");
      const prefix = args[2].replace(/\*$/, "");
      return ok(
        f.hides
          ? ""
          : [...refs]
              // Like git, match the pattern at the end of the name.
              .filter(([n]) => n.startsWith(prefix) || n.includes(`/${prefix}`))
              .map(([n, s]) => `${s}\t${n}\n`)
              .join(""),
      );
    }
    if (args[0] === "clone")
      return f.cloneFails ? fail("fatal: unable to access") : ok();
    if (args[0] === "for-each-ref")
      return f.listFails
        ? fail("fatal: not a git repository")
        : ok(
            f.emptyClone
              ? ""
              : [
                  `${"d".repeat(40)} refs/heads/main`,
                  ...Array.from(
                    { length: 12 },
                    (_, i) => `${"d".repeat(40)} refs/remotes/origin/b${i}`,
                  ),
                  ...[...refs].map(([n, s]) =>
                    f.leaks === "name"
                      ? `${"e".repeat(40)} refs/remotes/origin/${n.slice(5)}`
                      : f.leaks === "commit"
                        ? `${s} refs/remotes/origin/claim`
                        : "",
                  ),
                ].join("\n"),
          );
    throw Error(`unexpected git ${args.join(" ")}`);
  };
  const run: Run = async (command, args) => {
    calls.push([command, ...args]);
    return command === "gh" ? gh(args) : git(args);
  };
  return { run, refs, calls };
}

const proof = (f?: Faults) => {
  const g = fake(f);
  return claimRefProof({ repo, run: "7" }, g.run).then((r) => ({ ...r, ...g }));
};

test("parseArgs takes a repository and a run ID, or the time", () => {
  assert.deepEqual(parseArgs(["--repo", repo, "--run", "a-1"]), {
    repo,
    run: "a-1",
  });
  assert.deepEqual(parseArgs(["--repo", repo], 1_700_000_000_999), {
    repo,
    run: "1700000000",
  });
  assert.throws(() => parseArgs([]), /owner\/repository/);
  assert.throws(() => parseArgs(["--repo", "a/../b"]), /owner\/repository/);
  assert.throws(() => parseArgs(["--repo", repo, "--run", "a/b"]), /--run/);
  assert.throws(() => parseArgs(["--repo", repo, "--run", ".."]), /--run/);
  assert.throws(() => parseArgs(["--repo", repo, "--other", "x"]));
});

test("a run that matches §D8 reports each command and leaves no ref", async () => {
  const r = await proof();
  assert.equal(r.ok, true, r.report);
  assert.doesNotMatch(r.report, /NOT as expected|stopped/);
  for (const shown of [
    `$ gh api repos/${repo}/git/refs -f ref=${ns}/cr-task/1 -f sha=${"1".padStart(40, "c")} --jq .ref`,
    "gh: Reference already exists (HTTP 422)",
    `$ gh api repos/${repo}/git/matching-refs/avoozl/proof/7/cr-task/ --jq '.[].ref'`,
    `$ git ls-remote https://github.com/${repo}.git '${ns}/*'`,
    "$ git -C clone for-each-ref '--format=%(objectname) %(refname)'",
    `$ gh api -X DELETE repos/${repo}/git/${ns}/cr-task/1`,
    "gh: Not Found (HTTP 404)",
    "#### Nothing left: as expected",
    // Long output is shown in full, collapsed.
    "<details><summary>Output (13 lines)</summary>",
    `${"d".repeat(40)} refs/remotes/origin/b11`,
  ])
    assert.ok(r.report.includes(shown), shown);
  assert.equal(r.refs.size, 0);
  // Every ref it creates or deletes is under the run's namespace.
  for (const c of r.calls)
    for (const a of c)
      if (/^(ref=)?refs\/|git\/refs\//.test(a) && !a.endsWith("git/refs"))
        assert.ok(a.includes(`${ns}/`), a);
});

test("a run refuses a namespace that already holds a ref", async () => {
  const g = fake({ refs: [[`${ns}/x`, "e".repeat(40)]] });
  await assert.rejects(
    claimRefProof({ repo, run: "7" }, g.run),
    /already holds refs\/avoozl\/proof\/7\/x/,
  );
  assert.deepEqual(
    g.calls.map((c) => c[1]),
    ["ls-remote"],
  );
  assert.equal(g.refs.size, 1);
});

test("a run ignores and keeps a ref that only ends in its namespace", async () => {
  const branch = `refs/heads/${ns}/x`;
  const g = fake({ refs: [[branch, "e".repeat(40)]] });
  const r = await claimRefProof({ repo, run: "7" }, g.run);
  assert.equal(r.ok, true, r.report);
  assert.deepEqual([...g.refs.keys()], [branch]);
  assert.ok(!g.calls.some((c) => c.some((a) => a.includes("heads/"))));
});

test("a run that can't list the namespace creates nothing", async () => {
  const g = fake({ lsFails: true });
  await assert.rejects(
    claimRefProof({ repo, run: "7" }, g.run),
    /git ls-remote .* failed: fatal: no access/,
  );
  assert.equal(g.calls.length, 1);
});

test("a run that stops still deletes its refs and checks", async () => {
  const r = await proof({ throws: true });
  assert.equal(r.ok, false);
  assert.match(r.report, /Run stopped:\*\* spawn gh ETIMEDOUT/);
  assert.equal(r.refs.size, 0);
  assert.match(r.report, /Nothing left: as expected/);
  const lostReply = await proof({ lostReply: true, throws: true });
  assert.match(lostReply.report, /First create: NOT as expected/);
  assert.equal(lostReply.refs.size, 0);
  // A ref whose delete failed goes even when ls-remote doesn't list it.
  assert.equal((await proof({ deleteFails: true, hides: true })).refs.size, 0);
  const stopped = await proof({ noCommit: true });
  assert.equal(stopped.ok, false);
  assert.match(stopped.report, /Run stopped:\*\* Creating commit a failed/);
  assert.ok(!stopped.calls.some((c) => c.includes("ref=")));
});

test("each answer that differs from §D8 fails the run", async () => {
  for (const [f, step] of [
    [{ moves: true }, "Read"],
    [{ racy: true }, "Second create"],
    [{ racy: true }, "Two creates at once"],
    [{ leaks: "name" }, "Fresh clone"],
    [{ leaks: "commit" }, "Fresh clone"],
    [{ cloneFails: true }, "Fresh clone"],
    [{ emptyClone: true }, "Fresh clone"],
    [{ hides: true }, "git ls-remote"],
    [{ unlisted: true }, "List"],
    [{ breaks: true }, "Read the raced ref"],
    [{ listFails: true }, "Fresh clone"],
    [{ deleteFails: true }, "Delete"],
    [{ keeps: true }, "Read again"],
    [{ keeps: true }, "Nothing left"],
  ] as [Faults, string][]) {
    const r = await proof(f);
    assert.equal(r.ok, false, JSON.stringify(f));
    assert.ok(r.report.includes(`#### ${step}: NOT as expected`), step);
  }
  const kept = await proof({ keeps: true });
  assert.match(
    kept.report,
    /Delete what is left: `gh api -X DELETE repos\/alice\/scratch\/git\/refs\/avoozl\/proof\/7\/cr-task\/1`/,
  );
});
