// GitHub counts a skipped required job as passing. A job that produces a
// required check may skip only through a job-level `if`, and only when its
// name comes from the matrix, so the skipped job keeps the unexpanded label.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const root = new URL("../", import.meta.url);
const toolkit = JSON.parse(
  readFileSync(new URL(".github/avoozl-toolkit.json", root), "utf8"),
);
const required: string[] = toolkit.repositories.self.checks;

// shortcut: a line-based reader for the block-style YAML these workflows
// use; switch to a YAML parser if a workflow needs flow-style jobs.
function jobs(yaml: string): Map<string, string[]> {
  const out = new Map<string, string[]>();
  let current: string[] | undefined;
  let inJobs = false;
  for (const line of yaml.split("\n")) {
    if (/^\S/.test(line)) {
      inJobs = line.startsWith("jobs:");
      current = undefined;
      continue;
    }
    if (!inJobs) continue;
    const key = /^ {2}([\w-]+):\s*$/.exec(line);
    if (key) out.set(key[1], (current = []));
    else current?.push(line);
  }
  return out;
}

function value(lines: string[], key: string): string | undefined {
  const re = new RegExp(`^ {4}${key}:\\s*(.*)$`);
  for (const line of lines) {
    const m = re.exec(line);
    if (m) return m[1].trim();
  }
  return undefined;
}

function block(lines: string[], key: string): string[] {
  const start = lines.findIndex((l) => l.startsWith(`    ${key}:`));
  if (start < 0) return [];
  const end = lines.findIndex((l, i) => i > start && /^ {4}\S/.test(l));
  return lines.slice(start, end < 0 ? undefined : end);
}

function names(lines: string[], job: string): string[] {
  const name = (value(lines, "name") ?? job).replace(/^(["'])(.*)\1$/, "$2");
  const ref = /\$\{\{\s*matrix\.([\w-]+)\s*\}\}/.exec(name);
  if (!ref) return [name];
  const values = block(lines, "strategy")
    .join("\n")
    .matchAll(new RegExp(`\\b${ref[1]}:\\s*(\\[[^\\]]*\\]|[^,}\\s]+)`, "g"));
  return [...values].flatMap((m) =>
    m[1]
      .replace(/^\[|\]$/g, "")
      .split(",")
      .map((v) => name.replace(ref[0], v.trim())),
  );
}

function requiredSkips(yaml: string, checks: string[]): string[] {
  const problems: string[] = [];
  for (const [job, lines] of jobs(yaml)) {
    if (!names(lines, job).some((n) => checks.includes(n))) continue;
    const name = value(lines, "name") ?? job;
    if (value(lines, "if") !== undefined && !name.includes("${{ matrix.")) {
      problems.push(`${job}: a skipped job would carry a required name`);
    }
    if (block(lines, "strategy").some((l) => l.includes("${{"))) {
      problems.push(`${job}: the matrix must not be computed`);
    }
    for (const line of lines) {
      if (/^\s+continue-on-error:/.test(line)) {
        problems.push(`${job}: continue-on-error can hide a failure`);
      }
      const cond = /^ {6,}(?:- )?if:\s*(.*)$/.exec(line);
      if (cond && !/^runner\.os [!=]= '\w+'$/.test(cond[1].trim())) {
        problems.push(`${job}: step condition "${cond[1].trim()}"`);
      }
    }
  }
  return problems;
}

const workflow = readFileSync(
  new URL(".github/workflows/test.yml", root),
  "utf8",
);

test("required checks skip only through a job-level if", () => {
  assert.deepEqual(requiredSkips(workflow, required), []);
  const produced = [...jobs(workflow)].flatMap(([job, l]) => names(l, job));
  for (const check of required) assert.ok(produced.includes(check), check);
});

test("a skip outside the job-level if is refused", () => {
  const job = (body: string) => `name: CI
on: [push]
jobs:
  test:
    name: test (\${{ matrix.os }})
    runs-on: \${{ matrix.os }}
${body}`;
  const matrix = `    strategy:
      matrix:
        include:
          - { os: ubuntu-latest }
`;
  const cases: [string, string][] = [
    [
      "step condition",
      job(`${matrix}    steps:
      - run: npm test
        if: needs.pr-tree.outputs.covered != 'true'
`),
    ],
    [
      "computed matrix",
      job(`    strategy:
      matrix:
        os: \${{ fromJSON(needs.pr-tree.outputs.os) }}
        include:
          - { os: ubuntu-latest }
`),
    ],
    ["continue-on-error", job(`${matrix}    continue-on-error: true\n`)],
    [
      "literal name",
      `jobs:
  test:
    name: test (ubuntu-latest)
    if: needs.pr-tree.outputs.covered != 'true'
`,
    ],
  ];
  for (const [label, yaml] of cases) {
    assert.notDeepEqual(requiredSkips(yaml, required), [], label);
  }
  assert.deepEqual(
    requiredSkips(
      job(`    if: needs.pr-tree.outputs.covered != 'true'\n${matrix}`),
      required,
    ),
    [],
  );
});
