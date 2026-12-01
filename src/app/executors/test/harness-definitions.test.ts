// Harness definition files load only from machine config, as argv lists
// with known placeholders, at an approved hash (R94.1-R94.3, §4.28).
import test from "node:test";
import type { StatusError } from "../../store/store.ts";

// Patches and the text each refusal names, typed for the loops below.
const patches = (list: [Record<string, unknown>, string][]) => list;
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { temporaryDirectory } from "../../test/temporary.ts";
import { found } from "../../test/view-shapes.ts";
import {
  approveHarnessDefinition,
  fillHarnessArgv,
  harnessDefinitionHash,
  harnessReads,
  loadHarnessDefinition,
  parseHarnessDefinition,
  readRoleProblem,
} from "../harness-definitions.ts";

const example = () => ({
  name: "example-cli",
  start: [
    "example-cli",
    "--cwd",
    "{worktree}",
    "--model={model}",
    "--prompt-file",
    "{brief_file}",
    "--sandbox",
    "{permission}",
  ],
  resume: [
    "example-cli",
    "--resume",
    "{session}",
    "--message-file",
    "{message_file}",
  ],
  permission: { write: "workspace-write", read: "read-only" },
  writeRoots: ["{worktree}", "{tmp}", "{repository_cache_dirs}"],
  allow: ["{repository_allow_commands}"],
  cost: { from: "output", field: "total_cost_usd" },
});

function machine() {
  const configDirectory = temporaryDirectory("avoozl-harness-");
  fs.mkdirSync(path.join(configDirectory, "harnesses"));
  const write = (value: unknown, name = "example-cli") => {
    const file = path.join(configDirectory, "harnesses", name + ".json");
    fs.writeFileSync(file, JSON.stringify(value, null, 2));
    return harnessDefinitionHash(fs.readFileSync(file));
  };
  return { configDirectory, write };
}

test("an approved definition loads with its hash", () => {
  const { configDirectory, write } = machine();
  const hash = write(example());
  approveHarnessDefinition({ configDirectory, name: "example-cli", hash });
  const loaded = loadHarnessDefinition({
    configDirectory,
    name: "example-cli",
  });
  assert.equal(loaded.hash, hash);
  assert.deepEqual(loaded.start, example().start);
  assert.deepEqual(loaded.permission, example().permission);
});

test("an unapproved or changed definition does not load", () => {
  const { configDirectory, write } = machine();
  const first = write(example());
  const load = () =>
    loadHarnessDefinition({ configDirectory, name: "example-cli" });
  assert.throws(
    load,
    (error: StatusError) =>
      error.status === 409 &&
      error.message.includes(first) &&
      !error.message.includes("differs"),
  );
  approveHarnessDefinition({
    configDirectory,
    name: "example-cli",
    hash: first,
  });
  load();
  const second = write({ ...example(), resume: ["example-cli", "--continue"] });
  assert.throws(
    load,
    (error: StatusError) =>
      error.status === 409 &&
      error.message.includes(second) &&
      error.message.includes("differs"),
  );
});

test("loading refuses shell strings and shell commands", () => {
  const cases: [unknown, RegExp][] = [
    ["example-cli --cwd {worktree}", /shell string/],
    [["example-cli --cwd", "{worktree}"], /holds spaces/],
    [["sh", "-c", "example-cli {worktree}"], /runs a shell/],
    [["/bin/bash", "-lc", "example-cli"], /runs a shell/],
    [["C:\\Windows\\System32\\cmd.exe", "/c", "x"], /runs a shell/],
    [["example-cli", "$({model})"], /shell text/],
    [["example-cli", "{worktree};rm"], /shell text/],
    [["example-cli", "`{session}`"], /shell text/],
    [["{worktree}/bin/cli"], /program/],
    [[], /nonempty argv/],
    [["example-cli", 3], /nonempty string/],
  ];
  for (const [start, pattern] of cases)
    assert.throws(
      () => parseHarnessDefinition({ ...example(), start }),
      pattern,
      JSON.stringify(start),
    );
});

test("loading refuses unknown placeholders and stray braces", () => {
  for (const [start, pattern] of [
    [["example-cli", "{home}"], /unknown placeholder \{home\}/],
    [["example-cli", "{WORKTREE}"], /unknown placeholder/],
    [["example-cli", "{worktree"], /stray brace/],
  ])
    assert.throws(
      () => parseHarnessDefinition({ ...example(), start }),
      pattern,
    );
});

test("an old spendCap key loads and is ignored", () => {
  const definition = parseHarnessDefinition({
    ...example(),
    spendCap: ["--max-cost", "{budget_usd}"],
  });
  assert.equal("spendCap" in definition, false);
});

test("loading refuses permission-skipping values", () => {
  for (const [patch, value] of patches([
    [
      { permission: { write: "bypassPermissions", read: "read-only" } },
      "bypassPermissions",
    ],
    [
      { start: ["example-cli", "--sandbox", "danger-full-access"] },
      "danger-full-access",
    ],
    [
      { start: ["example-cli", "--dangerously-skip-permissions"] },
      "--dangerously-skip-permissions",
    ],
  ]))
    assert.throws(
      () => parseHarnessDefinition({ ...example(), ...patch }),
      (error: Error) =>
        error.message.includes(value) &&
        /skips permissions/.test(error.message),
    );
});

// R94.4d, MS7.1: the one exception, a class exactly danger-full-access.
test("a permission class may turn the inner sandbox off; nothing else may", () => {
  const off = parseHarnessDefinition({
    ...example(),
    permission: { write: "danger-full-access", read: "read-only" },
  });
  assert.equal(off.permission.write, "danger-full-access");
  const read = parseHarnessDefinition({
    ...example(),
    permission: { write: "workspace-write", read: "danger-full-access" },
  });
  assert.equal(read.permission.read, "danger-full-access");
  assert.equal(readRoleProblem(read), null);
  assert.throws(
    () =>
      parseHarnessDefinition({
        ...example(),
        permission: { write: "workspace-write", read: "danger-full-access" },
        writeRoots: undefined,
      }),
    /permission\.read is danger-full-access, so writeRoots must name/,
  );
  for (const [patch, value] of patches([
    [
      { permission: { write: "--sandbox=danger-full-access", read: "x" } },
      "danger-full-access",
    ],
    [
      {
        permission: { write: "danger-full-access", read: "bypassPermissions" },
      },
      "bypassPermissions",
    ],
    [
      {
        permission: { write: "danger-full-access", read: "read-only" },
        start: ["example-cli", "--dangerously-bypass-approvals-and-sandbox"],
      },
      "--dangerously-bypass-approvals-and-sandbox",
    ],
  ]))
    assert.throws(
      () => parseHarnessDefinition({ ...example(), ...patch }),
      (error: Error) =>
        error.message.includes(value) &&
        /skips permissions/.test(error.message),
    );
  assert.throws(
    () =>
      parseHarnessDefinition({
        ...example(),
        permission: { write: "danger-full-access", read: "read-only" },
        writeRoots: undefined,
      }),
    /writeRoots must name/,
  );
});

test("loading refuses bad shapes", () => {
  for (const [patch, pattern] of [
    [{ extra: true }, /unknown key extra/],
    [{ name: "Example" }, /name must/],
    [{ resume: "claude --resume" }, /resume is a shell string/],
    [{ permission: { write: "workspace-write" } }, /permission\.read/],
    [{ cost: { from: "output", path: "x" } }, /cost must/],
  ])
    assert.throws(
      () => parseHarnessDefinition({ ...example(), ...patch }),
      pattern,
    );
  // A definition with no resume loads; its children cannot take a message.
  assert.equal(
    parseHarnessDefinition({ ...example(), resume: undefined }).resume,
    undefined,
  );
});

test("the file name must match and be a regular file", () => {
  const { configDirectory, write } = machine();
  const hash = write(example(), "other-cli");
  approveHarnessDefinition({ configDirectory, name: "other-cli", hash });
  assert.throws(
    () => loadHarnessDefinition({ configDirectory, name: "other-cli" }),
    /file is named other-cli/,
  );
  assert.throws(
    () => loadHarnessDefinition({ configDirectory, name: "../x" }),
    /not valid/,
  );
  if (process.platform === "win32") return; // symlinks need privilege there
  const target = path.join(configDirectory, "real.json");
  fs.writeFileSync(target, JSON.stringify(example()));
  fs.symlinkSync(
    target,
    path.join(configDirectory, "harnesses", "link-cli.json"),
  );
  assert.throws(
    () => loadHarnessDefinition({ configDirectory, name: "link-cli" }),
    /symlink/,
  );
});

test("definitions inside a repository are refused", () => {
  const { configDirectory, write } = machine();
  fs.mkdirSync(path.join(configDirectory, ".git"));
  const hash = write(example());
  assert.throws(
    () =>
      approveHarnessDefinition({ configDirectory, name: "example-cli", hash }),
    /never in a repository/,
  );
  assert.throws(
    () => loadHarnessDefinition({ configDirectory, name: "example-cli" }),
    /never in a repository/,
  );
});

test("filling argv keeps one argument per value", () => {
  const definition = parseHarnessDefinition(example());
  assert.deepEqual(
    fillHarnessArgv(definition.start, {
      worktree: "/w t",
      model: "m; rm -rf /",
      brief_file: "/b",
      permission: "workspace-write",
    }),
    [
      "example-cli",
      "--cwd",
      "/w t",
      "--model=m; rm -rf /",
      "--prompt-file",
      "/b",
      "--sandbox",
      "workspace-write",
    ],
  );
  assert.deepEqual(
    fillHarnessArgv(definition.writeRoots ?? [], {
      worktree: "/w",
      tmp: "/t",
      repository_cache_dirs: ["/c1", "/c2"],
    }),
    ["/w", "/t", "/c1", "/c2"],
  );
  assert.throws(
    () => fillHarnessArgv(found(definition.resume), {}),
    /\{session\}/,
  );
});

test("reads names the harness's own config under home, and nothing else", () => {
  const definition = parseHarnessDefinition({
    ...example(),
    reads: ["~/.claude", "~/.claude.json"],
  });
  assert.deepEqual(harnessReads(definition, "/home/me"), [
    path.join("/home/me", ".claude"),
    path.join("/home/me", ".claude.json"),
  ]);
  for (const reads of [
    ["/etc/passwd"],
    ["~"],
    ["~/../other"],
    ["~/a/./b"],
    "~/.claude",
  ])
    assert.throws(
      () => parseHarnessDefinition({ ...example(), reads }),
      /reads must be paths under home/,
    );
  // The shipped definitions name their config.
  for (const [name, expected] of [
    ["claude-code", ["~/.claude", "~/.claude.json", "~/.aws"]],
    ["codex", ["~/.aws"]],
  ])
    assert.deepEqual(
      JSON.parse(
        fs.readFileSync(
          new URL(
            `../../../../examples/harnesses/${name}.json`,
            import.meta.url,
          ),
          "utf8",
        ),
      ).reads,
      expected,
    );
});

test("a definition names its lane home variable, session label and session folder", () => {
  const parsed = parseHarnessDefinition({
    ...example(),
    home: "CLAUDE_CONFIG_DIR",
    label: ["--name", "{lane_header}"],
    sessions: "projects",
  });
  assert.deepEqual(
    [parsed.home, [...(parsed.label ?? [])], parsed.sessions],
    ["CLAUDE_CONFIG_DIR", ["--name", "{lane_header}"], "projects"],
  );
  for (const [value, message] of [
    [{ home: "HOME" }, /home must name/],
    [{ home: "PATH" }, /home must name/],
    [{ home: "GH_CONFIG_DIR" }, /home must name/],
    [{ label: ["--name", "fixed"] }, /label must name \{lane_header\}/],
    [{ sessions: "projects" }, /sessions needs home/],
    [{ home: "CODEX_HOME", sessions: "../x" }, /sessions must be one folder/],
  ])
    assert.throws(
      () => parseHarnessDefinition({ ...example(), ...value }),
      message,
    );
});
