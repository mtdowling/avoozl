// A quota limit is read only from the harness's own output, by its
// definition's `quota` key (stalled-workers SW7.1, design D7).
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseHarnessDefinition } from "../harness-definitions.ts";
import { quotaOf } from "../process.ts";
import { NO_RESULT_FILE } from "../supervisor.ts";

const file = (relative: string) =>
  fileURLToPath(new URL(relative, import.meta.url));
const shipped = (name: string) =>
  parseHarnessDefinition(
    JSON.parse(
      fs.readFileSync(file(`../../../../examples/harnesses/${name}`), "utf8"),
    ),
  );
const fixture = (name: string) => file(`fixtures/quota/${name}.txt`);
const failed = { status: "exited 1" };

// Each shipped definition, by its fixture's name, with its D7 table values.
const DEFINITIONS = {
  "claude-code": "claude-code.json",
  "bedrock-claude-code": "bedrock/claude-code.json",
  codex: "codex.json",
  "bedrock-codex": "bedrock/codex.json",
};
const both = (pattern: string) => [
  { field: "error.message", pattern },
  { field: "message", pattern },
];
const TABLE = {
  "claude-code": {
    from: "output",
    match: [
      {
        field: "result",
        pattern: "usage limit|limit reached|rate_limit_error",
      },
    ],
    reset: { field: "result", pattern: "\\|([0-9]{10})$" },
  },
  "bedrock-claude-code": {
    from: "output",
    match: [
      {
        field: "result",
        pattern:
          "ThrottlingException|ServiceQuotaExceededException|Too many tokens",
      },
    ],
  },
  codex: { from: "output", match: both("usage limit|usage_limit_reached") },
  "bedrock-codex": {
    from: "output",
    match: both("ThrottlingException|ServiceQuotaExceededException"),
  },
};

const example = (quota: unknown) => ({
  name: "example-cli",
  start: ["example-cli"],
  permission: { write: "w", read: "r" },
  quota,
});

test("the shipped definitions carry the D7 quota values", () => {
  for (const [name, json] of Object.entries(DEFINITIONS))
    assert.deepEqual(
      shipped(json).quota,
      TABLE[name as keyof typeof TABLE],
      name,
    );
});

test("parseHarnessDefinition refuses a bad quota, naming the key", () => {
  const match = (pattern: unknown) => ({
    from: "output",
    match: [{ field: "result", pattern }],
  });
  for (const [quota, pattern] of [
    [match("x".repeat(201)), /quota\.match\[0\]\.pattern is over 200/],
    [match("usage (limit"), /quota\.match\[0\]\.pattern does not compile/],
    [{ ...match("limit"), extra: 1 }, /quota must be/],
    [{ ...match("limit"), from: "file" }, /quota must be/],
    [
      { from: "output", match: [{ field: "result", pattern: "x", flags: "" }] },
      /quota\.match\[0\] must be/,
    ],
    [{ from: "output", match: [] }, /quota\.match must list/],
    [
      { ...match("limit"), reset: { field: "result", pattern: "[0-9]+" } },
      /quota\.reset\.pattern must have exactly one capture group/,
    ],
    [
      { ...match("limit"), reset: { field: "result", pattern: "(" } },
      /quota\.reset\.pattern does not compile/,
    ],
    [
      { from: "output", match: [{ field: "a..b", pattern: "x" }] },
      /quota\.match\[0\]\.field/,
    ],
  ] as [unknown, RegExp][])
    assert.throws(() => parseHarnessDefinition(example(quota)), pattern);
  assert.ok(parseHarnessDefinition(example(match("x".repeat(200)))).quota);
});

test("each fixture matches its definition and each plain failure none", () => {
  const all = Object.entries(DEFINITIONS).map(([name, json]) => ({
    name,
    definition: shipped(json),
  }));
  for (const { name, definition } of all) {
    assert.ok(quotaOf(definition, fixture(name), failed), name);
    for (const other of all)
      assert.equal(
        quotaOf(other.definition, fixture(`${name}.plain`), failed),
        null,
        `${name}.plain under ${other.name}`,
      );
  }
  assert.deepEqual(
    quotaOf(shipped("claude-code.json"), fixture("claude-code"), failed),
    { resetAt: "2025-12-01T08:00:00.000Z" },
  );
  assert.deepEqual(quotaOf(shipped("codex.json"), fixture("codex"), failed), {
    resetAt: null,
  });
});

test("the tail is read only while working or after a failed exit", () => {
  const definition = shipped("claude-code.json"),
    log = fixture("claude-code");
  const read = (status: string, state?: string | null, problem?: string) =>
    quotaOf(definition, log, {
      status,
      result: status.startsWith("exited ") ? { state, problem } : null,
    });
  assert.ok(read("working"));
  assert.ok(read("exited 1"));
  assert.ok(read("exited 0", null, NO_RESULT_FILE));
  assert.equal(read("exited 0", "done"), null);
  assert.equal(read("exited 0", "blocked"), null);
  assert.equal(read("gone"), null);
  // A refusal before the run never ran, and keeps the earlier log.
  assert.equal(read("exited -1"), null);
  assert.equal(quotaOf(definition, null, failed), null);
  assert.equal(quotaOf(definition, fixture("missing"), failed), null);
});

test("an earlier run's quota line in the same log never counts", (t) => {
  // One log holds every run of a session: run 1 hit the limit, the resumed
  // run 2 works or fails for a plain reason.
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), "avoozl-quota-"));
  t.after(() => fs.rmSync(folder, { recursive: true, force: true }));
  const log = path.join(folder, "log");
  const first = fs.readFileSync(fixture("claude-code"));
  fs.writeFileSync(log, first);
  fs.appendFileSync(log, fs.readFileSync(fixture("claude-code.plain")));
  const definition = shipped("claude-code.json");
  const logStart = first.length;
  for (const status of ["working", "exited 1"])
    assert.equal(quotaOf(definition, log, { status, logStart }), null, status);
  // Run 1's own read still sees its limit.
  assert.ok(quotaOf(definition, log, { status: "exited 1", logStart: 0 }));
  // A run 2 that hits the limit again is one.
  fs.appendFileSync(log, first);
  assert.ok(quotaOf(definition, log, { status: "working", logStart }));
});

test("no quota key, and a kirocrew session, never have a quota state", () => {
  const { quota, ...plain } = shipped("claude-code.json");
  assert.ok(quota);
  assert.equal(quotaOf(plain, fixture("claude-code"), failed), null);
  // A kirocrew session has no harness definition.
  assert.equal(quotaOf(null, fixture("claude-code"), failed), null);
  assert.equal(
    quotaOf(parseHarnessDefinition(example(undefined)), fixture("codex"), {
      status: "working",
    }),
    null,
  );
});
