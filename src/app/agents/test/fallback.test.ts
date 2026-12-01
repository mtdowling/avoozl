// The worker's fallback after a quota limit (stalled-workers stall-3.2,
// SW7.2, SW7.3, SW8.3, §D8): used only when approved here at its current
// hash, and refused, naming the field, when it would loosen the primary's
// sandbox.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test, { type TestContext } from "node:test";
import { fileURLToPath } from "node:url";
import { fallbackFor, validateRoles } from "../role-table.ts";
import {
  approveHarnessByName,
  HARNESS_UNCONFINED,
} from "../../executors/harness-definitions.ts";

const example = (file: string) =>
  JSON.parse(
    fs.readFileSync(
      fileURLToPath(
        new URL(`../../../../examples/harnesses/${file}`, import.meta.url),
      ),
      "utf8",
    ),
  );

// A machine config outside any repository, with the shipped `claude-code`
// as the primary, each definition approved as written.
function machine(t: TestContext) {
  const configDirectory = fs.mkdtempSync(
    path.join(os.tmpdir(), "avoozl-fallback-"),
  );
  t.after(() => fs.rmSync(configDirectory, { recursive: true, force: true }));
  fs.mkdirSync(path.join(configDirectory, "harnesses"));
  const install = (
    name: string,
    definition: Record<string, unknown>,
    approve = true,
  ) => {
    fs.writeFileSync(
      path.join(configDirectory, "harnesses", `${name}.json`),
      JSON.stringify({ ...definition, name }, null, 2),
    );
    return approve
      ? approveHarnessByName({ configDirectory, name }).hash
      : null;
  };
  install("claude-code", example("claude-code.json"));
  const fallback = (harness: string, primary = "claude-code") =>
    fallbackFor(
      { config: { roles: { worker: { fallback: harness } } }, configDirectory },
      primary,
    );
  return { configDirectory, install, fallback };
}

test("the Bedrock claude-code passes as a fallback for claude-code, and codex is refused for its missing allow argv", (t) => {
  const { install, fallback } = machine(t);
  install("claude-code-bedrock", example("bedrock/claude-code.json"));
  install("codex", example("codex.json"));
  assert.deepEqual(fallback("claude-code-bedrock"), {
    harness: "claude-code-bedrock",
    refusal: null,
  });
  assert.deepEqual(fallback("codex"), {
    harness: "codex",
    refusal: "would loosen permissions: allowed commands",
  });
});

test("a fallback not approved here, or changed since approval, is refused", (t) => {
  const { configDirectory, install, fallback } = machine(t);
  install("claude-code-bedrock", example("bedrock/claude-code.json"), false);
  assert.equal(
    fallback("claude-code-bedrock")?.refusal,
    "is not approved on this machine",
  );
  assert.equal(fallback("missing")?.refusal, "is not approved on this machine");
  approveHarnessByName({ configDirectory, name: "claude-code-bedrock" });
  fs.appendFileSync(
    path.join(configDirectory, "harnesses", "claude-code-bedrock.json"),
    "\n",
  );
  assert.equal(
    fallback("claude-code-bedrock")?.refusal,
    "changed since it was approved",
  );
  // Approval hashes bytes only, so an approved file that does not parse is
  // refused with why instead of throwing.
  fs.writeFileSync(path.join(configDirectory, "harnesses", "bad.json"), "{ x");
  approveHarnessByName({ configDirectory, name: "bad" });
  assert.match(
    fallback("bad")?.refusal ?? "",
    /^does not load: .*bad\.json is not valid JSON/,
  );
});

test("each field of the sandbox table that the fallback would loosen is named", (t) => {
  const { configDirectory, install, fallback } = machine(t);
  const base = example("claude-code.json");
  const { writeRoots: _, ...noRoots } = base;
  // Definitions name only the shipped placeholders, so the narrower one is
  // the primary here: it leaves out the repository's cache folders.
  install("narrow-roots", { ...base, writeRoots: ["{worktree}", "{tmp}"] });
  install("read-only", noRoots);
  const unconfined = install("unconfined", noRoots);
  fs.writeFileSync(
    path.join(configDirectory, HARNESS_UNCONFINED),
    JSON.stringify({ unconfined }),
  );
  const refusal = (harness: string) => fallback(harness)?.refusal;
  assert.equal(refusal("kirocrew"), "would loosen permissions: executor");
  assert.equal(
    refusal("read-only"),
    "would loosen permissions: permission class",
  );
  assert.equal(
    fallback("claude-code", "narrow-roots")?.refusal,
    "would loosen permissions: write roots",
  );
  assert.equal(refusal("unconfined"), "would loosen permissions: unconfined");
  // A Kiro Crew primary has no definition to compare, but a fallback that
  // could run the worker only read-only is still refused.
  assert.equal(
    fallback("read-only", "kirocrew")?.refusal,
    "would loosen permissions: permission class",
  );
  assert.deepEqual(fallback("claude-code", "kirocrew"), {
    harness: "claude-code",
    refusal: null,
  });
  // A Kiro Crew chat may fall back to a chat, and a role with none set has
  // no fallback.
  assert.deepEqual(fallback("kirocrew", "kirocrew"), {
    harness: "kirocrew",
    refusal: null,
  });
  assert.equal(
    fallbackFor({ config: {}, configDirectory }, "claude-code"),
    null,
  );
});

test("only the worker's row takes a fallback", () => {
  assert.deepEqual(
    validateRoles({ roles: { worker: { fallback: "claude-code-bedrock" } } }),
    { worker: { fallback: "claude-code-bedrock" } },
  );
  for (const role of ["reviewer", "responder", "checkDecide", "assist"])
    assert.throws(
      () => validateRoles({ roles: { [role]: { fallback: "codex" } } }),
      new RegExp(`roles\\.${role}\\.fallback is not a role setting`),
    );
  assert.throws(
    () => validateRoles({ roles: { worker: { fallback: "Not A Name" } } }),
    /roles\.worker\.fallback must be/,
  );
});
