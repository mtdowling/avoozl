import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { statusFields, type Verdict } from "../src/gate.ts";

// GP6.2, GP6.3, GP8.1, GP8.3, GP8.5, GP8.6: the caller templates other
// repos copy, and the reusable workflow's steps they reach.
const read = (path: string) =>
  readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
const caller = read(".github/workflows/avoozl.yml"),
  hop = read(".github/workflows/avoozl-hop.yml"),
  reusable = read(".github/workflows/avoozl-gate.yml"),
  template = read("templates/gate/avoozl.yml"),
  hopTemplate = read("templates/gate/avoozl-hop.yml");
const code = (file: string) =>
  file
    .split("\n")
    .filter((l) => l.trim() && !l.trimStart().startsWith("#"))
    .join("\n");
// The template as setup fills it for this repository.
const filled = template
  .replaceAll("__DEFAULT_BRANCH__", "main")
  .replaceAll("__CI_WORKFLOWS__", "Test Avoozl")
  .replace(/__(TRACKER|REPOSITORIES|DESTINATIONS)__/g, '""');
const step = (name: string) => {
  const s = reusable.split("\n      - ").find((s) => s.includes(name));
  assert.ok(s, name);
  return s;
};
// A step's `run: |` script, unindented.
const script = (name: string) =>
  step(name)
    .split("run: |\n")[1]
    .split("\n")
    .map((l) => l.slice(10))
    .join("\n");

test("GP8.1: the package's caller template is this repo's caller at @v0, with inputs and no steps", () => {
  const files = JSON.parse(read("package.json")).files as string[];
  assert.ok(files.includes("templates/"));
  // Every assertion gate.test.ts makes of this repo's caller holds for it.
  assert.equal(
    code(filled)
      .replace(
        "uses: mtdowling/avoozl/.github/workflows/avoozl-gate.yml@v0",
        "uses: ./.github/workflows/avoozl-gate.yml",
      )
      .replace(/\n {4}with:(\n {6}[a-z]+: "")+/, ""),
    code(caller),
  );
  assert.doesNotMatch(template, /steps:|runs-on:/);
  assert.match(template, /^ {4}permissions:\n {6}actions: read$/m);
  // Each input it sets is one the reusable workflow takes.
  for (const input of ["tracker", "repositories", "destinations"]) {
    assert.match(template, new RegExp(`^ {6}${input}: __[A-Z]+__$`, "m"));
    assert.match(
      reusable,
      new RegExp(`^ {6}${input}:\\n {8}description:`, "m"),
    );
  }
  assert.equal(hopTemplate, hop);
});

test("GP6.2, GP8.6: callers pass the key by name, and one that passes none fails", () => {
  for (const file of [caller, template]) {
    assert.match(
      file,
      /^ {4}secrets:\n {6}AVOOZL_APP_KEY: \$\{\{ secrets\.AVOOZL_APP_KEY \}\}$/m,
    );
    assert.doesNotMatch(file, /secrets: inherit/);
  }
  // GitHub fails a call that doesn't pass a required secret.
  assert.match(
    reusable,
    /^ {4}secrets:\n(?: {6}#.*\n)* {6}AVOOZL_APP_KEY:\n {8}required: true$/m,
  );
  assert.match(reusable, /^ {4}environment: avoozl-gate$/m);
});

test("GP6.3: the template's triggers run only the default branch's file", () => {
  assert.match(template, /^ {2}push:\n {4}branches: \[__DEFAULT_BRANCH__]$/m);
  assert.match(template, /workflows: \[__CI_WORKFLOWS__, Avoozl hop]/);
  assert.doesNotMatch(template, /^ {2}pull_request/m);
});

// The scripts run in bash, as on GitHub's Linux runners, with gh a shell
// function that logs its arguments and prints `out`, or fails without it.
const unix = process.platform === "win32" && "bash steps run on Linux";
function bash(source: string, env: Record<string, string>, out = "") {
  const dir = mkdtempSync(join(tmpdir(), "avoozl-central-"));
  try {
    const log = join(dir, "calls"),
      output = join(dir, "output");
    writeFileSync(log, "");
    writeFileSync(output, "");
    const gh = `gh() { echo "$*" >> "$CALLS"; printf '%s' "$OUT"; [ -n "$OUT" ]; }\n`;
    execFileSync("bash", ["-e", "-c", gh + source], {
      env: {
        ...process.env,
        ...env,
        CALLS: log,
        OUT: out,
        GITHUB_OUTPUT: output,
      },
    });
    return {
      calls: readFileSync(log, "utf8").split("\n").filter(Boolean),
      output: readFileSync(output, "utf8"),
    };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test("GP8.3: a tracker event sends one avoozl-gate dispatch to each destination", {
  skip: unix,
}, () => {
  const send = "Send the event to each destination";
  const { calls } = bash(
    script(send),
    { OWNER: "example", DESTINATIONS: "widget,gadget" },
    "ok",
  );
  assert.deepEqual(calls, [
    "api repos/example/widget/dispatches -f event_type=avoozl-gate",
    "api repos/example/gadget/dispatches -f event_type=avoozl-gate",
  ]);
  // The token names only the destinations and asks only for Contents write.
  const token = step("id: dispatcher");
  assert.match(token, /^ {10}owner: \$\{\{ github\.repository_owner \}\}$/m);
  assert.match(token, /^ {10}repositories: \$\{\{ inputs\.destinations \}\}$/m);
  assert.deepEqual(token.match(/permission-[a-z-]+: [a-z]+/g), [
    "permission-contents: write",
  ]);
  assert.match(
    step(send),
    /GH_TOKEN: \$\{\{ steps\.dispatcher\.outputs\.token \}\}/,
  );
  // A destination's run, with no destinations, sends none.
  for (const s of [token, step(send)])
    assert.match(s, /\n {8}if: .*&& inputs\.destinations != ''\n/);
});

test("GP8.5: a public destination of a private tracker logs only status fields", {
  skip: unix,
}, () => {
  const visibility = script("Keep a private tracker out of public logs");
  const run = (env: Record<string, string>, out: string) =>
    bash(
      visibility,
      {
        REPO: "example/widget",
        TRACKER: "example/plans",
        PUBLIC: "true",
        ...env,
      },
      out,
    );
  const only = "flags=--status-only\n";
  assert.equal(run({}, "true").output, only);
  // An API error counts as private.
  assert.equal(run({}, "").output, only);
  assert.equal(run({}, "false").output, "");
  assert.equal(run({ PUBLIC: "false" }, "true").output, "");
  // A repo that is its own tracker has nothing to hide from itself.
  const self = run({ TRACKER: "Example/Widget" }, "true");
  assert.deepEqual([self.output, self.calls], ["", []]);
  // The log, summary and artifact all come from the CLI's output.
  assert.match(
    step("Evaluate the gate"),
    /--json \$FLAGS \| tee gate-log\.json/,
  );
  assert.match(step("Record the pilot log"), /cat gate-log\.json/);
  assert.match(step("actions/upload-artifact@"), /path: gate-log\.json/);
  const v: Verdict = {
    repo: "example/widget",
    pr: 7,
    url: "https://github.com/example/widget/pull/7",
    head: "abc",
    kind: "task",
    task: "secret-task",
    state: "pending",
    reason: "Checks running",
    pass: "checks",
  };
  assert.deepEqual(statusFields(v), {
    repository: "example/widget",
    pr: 7,
    head: "abc",
    state: "pending",
    description: "Checks running [pass: checks]",
  });
});
