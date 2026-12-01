#!/usr/bin/env node
// Maps changed paths to the tests that can be affected. Pull requests and
// `npm run test:changed` use it; main and the nightly run always run it with
// --full. Anything it cannot classify selects every test.
//
//   node scripts/test/select-tests.ts [--base REV] [--full] [--json] [--github-output]
//
// shortcut: the "reads" tables below were taken from a trace of which repo
// files each test opens. A new test that reads docs, examples or app files is
// not in a table until someone adds it. Main and the nightly run cover it.
import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const root = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
  "..",
);
// Test files and their helpers sit in a test/ folder beside the modules.
const IN_TEST_DIR = /^src\/app\/(.+\/)?test\//;

// Tests that read repository files outside src/ while they run.
const READS: Record<"docs" | "examples" | "ui", string[]> = {
  docs: [
    "docs-json",
    "docs-links",
    "no-sage",
    "policy-docs",
    "proof-p32",
    "release-scan",
    "spec-manifests-on-tree",
  ],
  examples: [
    "codex-definition",
    "mcp-tools",
    "no-sage",
    "process-executor",
    "process-roles",
    "proof-rc-p7",
    "release-scan",
    "workspace",
  ],
  ui: [
    "executor-boundary",
    "github-branch-rules",
    "installed-app-files",
    "kirocrew-app",
    "kirocrew-app-package",
    "no-sage",
    "page-operations",
    "release-scan",
    "role-prompts",
  ],
};

const SCANNERS = ["no-sage", "release-scan"];

const list = (cmd: string, args: string[]) =>
  execFileSync(cmd, args, { cwd: root, encoding: "utf8" })
    .split("\n")
    .filter(Boolean);
export const nodeTestFiles = () =>
  [
    ...list("git", [
      "ls-files",
      "-co",
      "--exclude-standard",
      "src/*.test.ts",
      "src/app/*test/*.test.ts",
    ]),
  ].sort();
export const uiTestFiles = () =>
  list("git", [
    "ls-files",
    "-co",
    "--exclude-standard",
    "hosts/kirocrew/ui/test/*.test.ts",
  ]).sort();

// The local files a module imports, by static import, re-export, or a
// literal import() call.
const IMPORT =
  /(?:\bfrom\s*|\bimport\s*\(\s*|\bimport\s+)["'](\.{1,2}\/[^"']+)["']/g;
type Imports = Map<string, string[]>;
function closure(entry: string, cache: Imports = new Map()) {
  const seen = new Set<string>(),
    todo = [entry];
  while (todo.length) {
    const file = todo.pop()!;
    if (seen.has(file)) continue;
    seen.add(file);
    let deps = cache.get(file);
    if (!deps) {
      deps = [];
      let text = "";
      try {
        text = fs.readFileSync(path.join(root, file), "utf8");
      } catch {}
      for (const m of text.matchAll(IMPORT)) {
        const rel = path.posix.join(path.posix.dirname(file), m[1]);
        if (fs.existsSync(path.join(root, rel))) deps.push(rel);
      }
      cache.set(file, deps);
    }
    todo.push(...deps);
  }
  return seen;
}

// A test that starts a node process may run any file the command line loads.
const STARTS_PROCESS =
  /process\.execPath|cli\.(mjs|ts)|avoozl\.mjs|\bfork\s*\(/;
const SPAWN_ENTRIES = ["cli.ts", "hosts/kirocrew/bin/avoozl.mjs"];

const texts = new Map<string, string>();
const textOf = (file: string) => {
  let text = texts.get(file);
  if (text === undefined) {
    try {
      text = fs.readFileSync(path.join(root, file), "utf8");
    } catch {
      text = "";
    }
    texts.set(file, text);
  }
  return text;
};

const directImports = (file: string) => {
  const text = fs.readFileSync(path.join(root, file), "utf8");
  return [...text.matchAll(IMPORT)].map((m) =>
    path.posix.join(path.posix.dirname(file), m[1]),
  );
};
const base = (f: string) =>
  path.posix.basename(f).replace(/\.test\.(mjs|ts)$/, "");
const pick = (names: string[], files: string[]) =>
  files.filter((f) => IN_TEST_DIR.test(f) && names.includes(base(f)));

export function select(
  changed: string[],
  { all = nodeTestFiles(), ui = uiTestFiles() } = {},
) {
  const out = {
    full: false,
    reasons: [] as string[],
    node: new Set<string>(),
    ui: false,
    specLint: false,
  };
  const full = (why: string) => {
    out.full = true;
    out.reasons.push(why);
  };
  if (!changed.length) full("no changed files could be read");
  const cache: Imports = new Map(),
    srcChanged: string[] = [],
    // Test helpers and non-module files under src: run by who reads them.
    read: string[] = [];
  for (const f of changed) {
    if (out.full) break;
    const isTest = /\.test\.(mjs|ts)$/.test(f);
    if (f === "scripts/test/run-tests.ts")
      full(`${f}: the selector or runner changed`);
    else if (/^scripts\/proofs\//.test(f)) {
      for (const t of pick(SCANNERS, all)) out.node.add(t);
      out.reasons.push(`${f}: live proof script, read only by the scanners`);
    } else if (
      /^(package(-lock)?\.json|\.github\/|scripts\/|bin\/|\.nvmrc|\.node-version|biome\.json$)/.test(
        f,
      )
    )
      full(`${f}: package, CI or script file`);
    else if (IN_TEST_DIR.test(f) && !isTest) read.push(f);
    else if (isTest && all.includes(f)) {
      out.node.add(f);
      out.reasons.push(`${f}: changed test`);
    } else if (/^hosts\/kirocrew\/ui\/test\//.test(f)) {
      // Page tests and their browser helpers; only the repository scanners read them.
      out.ui = true;
      for (const t of pick(SCANNERS, all)) out.node.add(t);
      out.reasons.push(`${f}: page test or helper`);
    } else if (/^scripts\/proofs\//.test(f)) {
      for (const t of pick(SCANNERS, all)) out.node.add(t);
      out.reasons.push(`${f}: live proof script, read only by the scanners`);
    } else if (/^hosts\/kirocrew\/ui\/(src|assets)\//.test(f)) {
      out.ui = true;
      for (const t of pick(READS.ui, all)) out.node.add(t);
      out.reasons.push(`${f}: UI source`);
    } else if (f.startsWith("hosts/kirocrew/") && !/\.md$/.test(f))
      full(`${f}: app file`);
    else if (f.startsWith("prompts/")) full(`${f}: prompt read at run time`);
    else if (/^src\/.+\.(mjs|ts)$/.test(f)) srcChanged.push(f);
    else if (f.startsWith("src/")) read.push(f);
    else if (f === "cli.ts") srcChanged.push(f);
    else if (f.startsWith("examples/")) {
      for (const t of pick(READS.examples, all)) out.node.add(t);
      out.reasons.push(`${f}: example read by tests`);
    } else if (
      /^docs\//.test(f) ||
      f.startsWith("specs/") ||
      /^\.kiro\/(specs|skills)\//.test(f) ||
      /^[A-Za-z_-]+\.md$/.test(f) ||
      /^hosts\/kirocrew\/.*\.md$/.test(f)
    ) {
      for (const t of pick(READS.docs, all)) out.node.add(t);
      out.specLint = true;
      out.reasons.push(`${f}: docs or spec`);
    } else full(`${f}: not classified`);
  }
  // A helper or data file reaches the tests that import it, or that import
  // a module naming its file (a schema read by path, a fixture by name).
  // shortcut: a file read under a computed name is missed; when no test
  // names it, every test runs, and CI's full runs on main cover the rest.
  for (const f of read) {
    if (out.full) break;
    // The file's name, not inside a longer name (schema.json in
    // avoozl-config.schema.json).
    const named = new RegExp(
        `(?:^|[^\\w.-])${path.posix.basename(f).replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`,
      ),
      readers = all.filter((t) =>
        [...closure(t, cache)].some((m) => m === f || named.test(textOf(m))),
      );
    if (!readers.length) full(`${f}: no test names it`);
    else {
      // Page tests start the app on src, as for a source change below.
      out.ui = true;
      for (const t of readers) out.node.add(t);
      out.reasons.push(`${f}: read by ${readers.length} test file(s)`);
    }
  }
  if (!out.full && srcChanged.length) {
    out.ui = true;
    const map = JSON.parse(
      fs.readFileSync(path.join(root, "scripts/test/test-map.json"), "utf8"),
    ).files as Record<string, string[]>;
    for (const s of srcChanged) {
      const ran = (map[s] ?? []).filter((t) => all.includes(t));
      for (const t of ran) out.node.add(t);
      // A file no test ran a function of (or that is not in the map) falls
      // back to the tests that import it or start the CLI.
      if (!ran.length) {
        const cli = new Set(
          SPAWN_ENTRIES.flatMap((e) => [...closure(e, cache)]),
        );
        for (const t of all) {
          const text = fs.readFileSync(path.join(root, t), "utf8");
          if (
            closure(t, cache).has(s) ||
            (STARTS_PROCESS.test(text) && cli.has(s))
          )
            out.node.add(t);
        }
      }
      // Tests that import the file directly always run.
      for (const t of all)
        if (closure(t, cache).has(s) && directImports(t).includes(s))
          out.node.add(t);
    }
    out.reasons.push(
      `${srcChanged.length} source file(s): tests that run their functions (scripts/test/test-map.json) or import them`,
    );
  }
  if (out.full) {
    out.node = new Set(all);
    out.ui = true;
    out.specLint = true;
  }
  return {
    ...out,
    node: [...out.node].sort(),
    nodeTotal: all.length,
    uiFiles: out.ui ? ui : [],
    uiTotal: ui.length,
  };
}

const isAncestor = (a: string, b: string) => {
  try {
    execFileSync("git", ["merge-base", "--is-ancestor", a, b], { cwd: root });
    return true;
  } catch {
    return false;
  }
};

// The commit a change is diffed from: its merge base with `base`, or the
// task's start commit (`start`, AVOOZL_START on Avoozl's task check runs),
// whichever is newer. The start alone would count what a merge of main
// brought in; the merge base alone is wrong when `base` is stale.
export function diffBase(base: string, start = process.env.AVOOZL_START) {
  const merge = list("git", ["merge-base", base, "HEAD"])[0];
  if (!start || !isAncestor(start, "HEAD")) return merge;
  return merge && isAncestor(start, merge) ? merge : start;
}

export function changedFiles(base: string) {
  const merge = diffBase(base);
  return [
    ...new Set([
      ...list("git", ["diff", "--name-only", "--no-renames", merge]),
      ...list("git", ["ls-files", "--others", "--exclude-standard"]),
    ]),
  ];
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2),
    at = (flag: string) =>
      args.includes(flag) ? args[args.indexOf(flag) + 1] : null;
  const files = args.includes("--full")
    ? []
    : changedFiles(at("--base") ?? "origin/main");
  const sel = select(files);
  if (args.includes("--full")) sel.reasons = ["--full: every test runs"];
  if (args.includes("--json")) console.log(JSON.stringify(sel, null, 2));
  else {
    console.log(`Changed files: ${files.length}`);
    for (const r of sel.reasons.slice(0, 12)) console.log(`  ${r}`);
    if (sel.reasons.length > 12)
      console.log(`  ... ${sel.reasons.length - 12} more`);
    console.log(
      `Node tests: ${sel.node.length} of ${sel.nodeTotal}${sel.full ? " (full run)" : ""}`,
    );
    console.log(`UI tests: ${sel.uiFiles.length} of ${sel.uiTotal}`);
    if (!sel.full)
      console.log(
        `Skipped: ${sel.nodeTotal - sel.node.length} node test files, ${sel.uiTotal - sel.uiFiles.length} UI test files; their inputs did not change`,
      );
  }
  if (args.includes("--github-output") && process.env.GITHUB_OUTPUT)
    fs.appendFileSync(
      process.env.GITHUB_OUTPUT,
      `any=${sel.node.length || sel.uiFiles.length ? "true" : "false"}\n`,
    );
}
