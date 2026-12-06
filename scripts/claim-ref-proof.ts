// §D8 of the issue-state spec: runs the claim ref calls live on one
// repository under `refs/avoozl/proof/<run>/` and checks each answer
// against §D8's table. It also sends two creates for one ref at once, and
// checks that `git ls-remote` lists a live ref while a fresh clone doesn't
// fetch it. It deletes every ref it made, also after a failure, and then
// checks with `git ls-remote` that none is left. It prints a Markdown
// report of each command and its output, and exits 1 when any answer
// differs from §D8.
//
//   node scripts/claim-ref-proof.ts --repo OWNER/REPO [--run ID]
//
// The run ID defaults to the current Unix time. The script refuses a run
// whose namespace already holds a ref, so it never deletes a ref it didn't
// make.
import { execFile } from "node:child_process";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs as parse } from "node:util";
import { repository } from "../src/policy.ts";

/** What one command printed and its exit code. */
export type Result = { code: number; out: string; err: string };
/** Runs one command with an argv list; tests pass a fake. */
export type Run = (
  command: string,
  args: string[],
  cwd?: string,
) => Promise<Result>;
export type Options = { repo: string; run: string };

/** Git's empty tree, which every claim commit uses. */
export const EMPTY = "4b825dc642cb6eb9a060e54bf8d69288fbee4904";
const EXISTS = "Reference already exists (HTTP 422)";
const MISSING = "Not Found (HTTP 404)";

export function parseArgs(argv: string[], now = Date.now()): Options {
  const { values } = parse({
    args: argv,
    options: { repo: { type: "string" }, run: { type: "string" } },
  });
  const run = values.run ?? String(Math.floor(now / 1000));
  if (!/^[A-Za-z0-9_-]+$/.test(run))
    throw Error("Expected --run of letters, digits, - or _.");
  return { repo: repository(values.repo), run };
}

const quote = (a: string) => (/[^\w./:=@%+-]/.test(a) ? `'${a}'` : a);
const lines = (text: string) => text.split("\n").filter(Boolean);
/** Output longer than this goes in a collapsed block. */
const LONG = 8;

/** Runs the proof; `ok` is whether every answer matched §D8. */
export async function claimRefProof(
  o: Options,
  run: Run,
  log: (text: string) => void = () => {},
): Promise<{ ok: boolean; report: string }> {
  const ns = `refs/avoozl/proof/${o.run}`,
    ref = `${ns}/cr-task/1`,
    race = `${ns}/cr-task/2`,
    git = `repos/${o.repo}/git`,
    url = `https://github.com/${o.repo}.git`,
    report: string[] = [],
    live = new Set<string>();
  let ok = true;
  const note = (
    title: string,
    expected: string,
    shown: string[][],
    results: Result[],
    pass: boolean,
  ) => {
    ok &&= pass;
    const said = results.map((r) => lines(`${r.out}\n${r.err}`)),
      long = said.some((s) => s.length > LONG),
      count = said.reduce((n, s) => n + s.length, 0);
    const text = [
      `#### ${title}: ${pass ? "as expected" : "NOT as expected"}`,
      "",
      `Expected: ${expected}`,
      "",
      ...(long
        ? [`<details><summary>Output (${count} lines)</summary>`, ""]
        : []),
      "```console",
      ...results.flatMap((r, i) => [
        `$ ${shown[i].map(quote).join(" ")}`,
        ...said[i],
        `(exit ${r.code})`,
      ]),
      "```",
      ...(long ? ["", "</details>"] : []),
      "",
    ];
    report.push(...text);
    log(text.join("\n"));
  };
  /** Runs one command and records it with whether `check` passed. */
  const step = async (
    title: string,
    expected: string,
    argv: string[],
    check: (r: Result) => boolean,
    cwd?: string,
  ) => {
    const r = await run(argv[0], argv.slice(1), cwd);
    note(title, expected, [argv], [r], check(r));
    return r;
  };
  const create = (name: string, sha: string) => [
    "gh",
    "api",
    `${git}/refs`,
    "-f",
    `ref=${name}`,
    "-f",
    `sha=${sha}`,
    "--jq",
    ".ref",
  ];
  const remove = (name: string) => [
    "gh",
    "api",
    "-X",
    "DELETE",
    `${git}/${name}`,
  ];
  const read = (name: string) => [
    "gh",
    "api",
    `${git}/${name.replace(/^refs\//, "ref/")}`,
    "--jq",
    ".object.sha",
  ];
  const listed = (argv: string[]) =>
    run(argv[0], argv.slice(1)).then((r) => ({
      r,
      refs: lines(r.out)
        .map((l) => l.split("\t")[1])
        .filter((n) => n?.startsWith(`${ns}/`)),
    }));
  const lsRemote = ["git", "ls-remote", url, `${ns}/*`];

  // Refuse a namespace that holds refs, so cleanup deletes only ours.
  const before = await listed(lsRemote);
  if (before.r.code !== 0)
    throw Error(`git ls-remote ${url} failed: ${before.r.err.trim()}`);
  if (before.refs.length)
    throw Error(
      `${ns}/ already holds ${before.refs.join(", ")}. Pick another --run.`,
    );
  const dir = mkdtempSync(join(tmpdir(), "claim-ref-proof-"));
  const sha = (r: Result) => r.out.trim();
  const made = (name: string, r: Result) => {
    if (r.code === 0) live.add(name);
  };
  try {
    const commit = async (message: string) => {
      const r = await step(
        `Commit ${message}`,
        "a new commit SHA",
        [
          "gh",
          "api",
          `${git}/commits`,
          "-f",
          `message=${message}`,
          "-f",
          `tree=${EMPTY}`,
          "--jq",
          ".sha",
        ],
        (r) => r.code === 0 && /^[0-9a-f]{40}$/.test(sha(r)),
      );
      if (r.code !== 0 || !/^[0-9a-f]{40}$/.test(sha(r)))
        throw Error(`Creating commit ${message} failed.`);
      return sha(r);
    };
    const a = await commit("a"),
      b = await commit("b");
    made(
      ref,
      await step(
        "First create",
        `\`${ref}\``,
        create(ref, a),
        (r) => r.code === 0 && sha(r) === ref,
      ),
    );
    made(
      ref,
      await step(
        "Second create",
        `\`${EXISTS}\`, exit 1`,
        create(ref, b),
        (r) => r.code === 1 && r.err.includes(EXISTS),
      ),
    );
    await step(
      "Read",
      `the SHA of commit a, \`${a}\``,
      read(ref),
      (r) => r.code === 0 && sha(r) === a,
    );
    await step(
      "List",
      `\`${ref}\``,
      [
        "gh",
        "api",
        `${git}/matching-refs/${ref.replace(/^refs\/|[^/]+$/g, "")}`,
        "--jq",
        ".[].ref",
      ],
      (r) => r.code === 0 && lines(r.out).join() === ref,
    );
    await step(
      "git ls-remote",
      `\`${a}\` and \`${ref}\``,
      lsRemote,
      (r) => r.code === 0 && lines(r.out).includes(`${a}\t${ref}`),
    );
    const clone = [
        "git",
        "clone",
        "--quiet",
        "--no-checkout",
        "--filter=blob:none",
        url,
        "clone",
      ],
      list = [
        "git",
        "-C",
        "clone",
        "for-each-ref",
        "--format=%(objectname) %(refname)",
      ];
    const cloned = await run(clone[0], clone.slice(1), dir);
    const fetched = cloned.code
      ? undefined
      : await run(list[0], list.slice(1), dir);
    note(
      "Fresh clone",
      "the clone has refs, none named for this run and none at commit a",
      fetched ? [clone, list] : [clone],
      fetched ? [cloned, fetched] : [cloned],
      fetched?.code === 0 &&
        lines(fetched.out).length > 0 &&
        !lines(fetched.out).some(
          (l) => l.includes(`avoozl/proof/${o.run}/`) || l.startsWith(`${a} `),
        ),
    );
    // Both creates start before either answers.
    const sent = [create(race, a), create(race, b)];
    const both = await Promise.all(sent.map((v) => run(v[0], v.slice(1))));
    both.forEach((r) => made(race, r));
    const won = both.filter((r) => r.code === 0 && sha(r) === race),
      lost = both.filter((r) => r.code === 1 && r.err.includes(EXISTS));
    note(
      "Two creates at once",
      `one prints \`${race}\`, the other \`${EXISTS}\``,
      sent,
      both,
      won.length === 1 && lost.length === 1,
    );
    const winner = both[0] === won[0] ? a : b;
    await step(
      "Read the raced ref",
      "the SHA of the create that won",
      read(race),
      (r) => r.code === 0 && won.length === 1 && sha(r) === winner,
    );
    for (const [title, name] of [
      ["Delete", ref],
      ["Delete the raced ref", race],
    ]) {
      const r = await step(
        title,
        "no output, exit 0",
        remove(name),
        (r) => r.code === 0 && !`${r.out}${r.err}`.trim(),
      );
      if (r.code === 0) live.delete(name);
    }
    await step(
      "Read again",
      `\`${MISSING}\`, exit 1`,
      read(ref),
      (r) => r.code === 1 && r.err.includes(MISSING),
    );
  } catch (e) {
    ok = false;
    report.push(`**Run stopped:** ${(e as Error).message}`, "");
  } finally {
    rmSync(dir, { recursive: true, force: true });
    // A create whose answer was lost may still have made its ref.
    const left = await listed(lsRemote);
    for (const name of new Set([...live, ...left.refs]))
      await run("gh", remove(name).slice(1));
  }
  const after = await listed(lsRemote);
  const clean = after.r.code === 0 && after.refs.length === 0;
  note("Nothing left", `no ref under \`${ns}/\``, [lsRemote], [after.r], clean);
  if (!clean)
    report.push(
      `Delete what is left: ${after.refs.map((n) => `\`${remove(n).map(quote).join(" ")}\``).join(", ") || `check \`${lsRemote.map(quote).join(" ")}\``}`,
      "",
    );
  return {
    ok,
    report: [
      `Claim ref proof on ${o.repo}, run ${o.run}: ${ok ? "every answer matched §D8" : "an answer differed from §D8"}.`,
      "",
      ...report,
    ].join("\n"),
  };
}

/** Runs a command without a shell. */
export const exec: Run = (command, args, cwd) =>
  new Promise((done) =>
    execFile(
      command,
      args,
      {
        cwd,
        encoding: "utf8",
        timeout: 300000,
        maxBuffer: 64 * 1024 * 1024,
        env: {
          ...process.env,
          GH_PROMPT_DISABLED: "1",
          GIT_TERMINAL_PROMPT: "0",
        },
      },
      (e, out, err) =>
        done({
          code: e ? (typeof e.code === "number" ? e.code : 1) : 0,
          out,
          err,
        }),
    ),
  );

const argv1 = process.argv[1];
if (
  argv1 &&
  realpathSync(argv1) === realpathSync(fileURLToPath(import.meta.url))
)
  try {
    const { ok, report } = await claimRefProof(
      parseArgs(process.argv.slice(2)),
      exec,
      (t) => console.error(t),
    );
    console.log(report);
    if (!ok) process.exitCode = 1;
  } catch (e) {
    console.error((e as Error).message);
    process.exitCode = 1;
  }
