#!/usr/bin/env node
// Writes docs/github-workflow-scenarios.md from the workflow kit's cases:
//
//   node scripts/kit/scenarios-doc.ts          write the page
//   node scripts/kit/scenarios-doc.ts --check  fail when the page is stale
//
// Each case becomes a Given / When / Then section with links to the rules it
// checks. `renderScenarios` is the same function the test calls.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { probesOf, readCases } from "../../workflow-kit/load.ts";
import type { Case } from "../../workflow-kit/load.ts";

// One step of a scenario.
type Step = NonNullable<Case["steps"]>[number];
// A probe's value as entries, or as a list; none when it is neither.
const entriesOf = (value: unknown) =>
  value && typeof value === "object" ? Object.entries(value) : [];
const listOf = (value: unknown): unknown[] =>
  Array.isArray(value) ? value : [];

const root = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../..",
);
const PAGE = "docs/github-workflow-scenarios.md";

// GitHub's anchor for a heading: lower case, punctuation dropped, spaces to
// hyphens, and `-1`, `-2` for a repeated heading.
function slugger() {
  const seen = new Map<string, number>();
  return (text: string) => {
    const slug = text
        .toLowerCase()
        .replace(/[^a-z0-9 _-]/g, "")
        .replace(/ /g, "-"),
      count = seen.get(slug) ?? 0;
    seen.set(slug, count + 1);
    return count ? `${slug}-${count}` : slug;
  };
}

// The pages that hold the numbered rules. The task format holds 1 to 6 and
// Workflow v1 continues from 7.
export const RULE_PAGES = ["docs/task-format.md", "docs/github-workflow.md"];

// A page's path and text.
export type Page = { file: string; text: string };

export const readRulePages = (): Page[] =>
  RULE_PAGES.map((file) => ({
    file,
    text: fs.readFileSync(path.join(root, file), "utf8"),
  }));

// Each section number of the rule pages, and the link to its heading,
// relative to `docs/`.
export function ruleSections(pages: Page[]) {
  const sections = new Map<string, string>();
  for (const { file, text } of pages) {
    const slug = slugger();
    for (const match of text.matchAll(/^## (\d+)\. (.+)$/gm))
      sections.set(
        match[1],
        `${path.basename(file)}#${slug(`${match[1]}. ${match[2]}`)}`,
      );
  }
  return sections;
}

export const ruleAnchor = (rule: string) => `rule-${rule.replace(".", "")}`;

const code = (value: unknown) =>
  `\`${typeof value === "string" ? value : JSON.stringify(value)}\``;
const list = (items: unknown) => listOf(items).map(code).join(", ");

// A step's sentence, from its `do` and arguments.
const SENTENCE: Record<string, (step: Step) => string> = {
  next: () => "reads the ready tasks",
  claim: (step) =>
    `${step.task ? `claims ${code(step.task)}` : "claims the first ready task"}${step.members ? ` with the run members ${list(step.members)}` : ""}`,
  readLeases: (step) => `reads the leases of ${code(step.task)}`,
  renew: (step) =>
    `renews its lease on ${code(step.task)}${step.afterHours ? ` after ${step.afterHours} hours` : ""}${step.wait ? `, waiting until ${code((step.wait as { until?: unknown }).until)}` : ""}`,
  takeOver: (step) =>
    `takes over ${code(step.task)}${step.afterHours ? ` after ${step.afterHours} hours` : ""}`,
  push: (step) =>
    step.branch
      ? `pushes a change to ${code(step.branch)}`
      : `pushes work to the claim branch of ${code(step.task)}`,
  land: (step) =>
    `lands ${code(step.task)}${step.interrupt ? `, interrupted ${String(step.interrupt).replace("-", " ")}` : ""}`,
  recover: (step) => `recovers ${code(step.task)} after an interruption`,
  mergePr: (step) => `merges the pull request of ${code(step.task)}`,
  deleteBranch: (step) =>
    `deletes the claim branch of ${code(step.task ?? step.branch)}`,
  restart: () => "restarts with an empty cache and reads its claims back",
  shorten: (step) =>
    `shortens the run of ${code(step.task)} to ${step.keep ?? 0} later member${step.keep === 1 ? "" : "s"}`,
};

const stepLine = (step: Step, index: number) => {
  const { runner, do: action, expect, pause } = step,
    text = `${code(runner)} ${SENTENCE[action](step)}`,
    notes = [
      expect &&
        `expects ${entriesOf(expect)
          .map(([k, v]) => `${k} ${code(v)}`)
          .join(", ")}`,
      pause && "then waits",
    ].filter(Boolean);
  return `${index + 1}. ${text}${notes.length ? `, and ${notes.join(" and ")}` : ""}.`;
};

// What each probe of a scenario's `then` says, as a sentence.
const THEN: Record<string, (value: unknown) => string[]> = {
  leaseHolder: (value) =>
    entriesOf(value).map(
      ([task, who]) =>
        `The newest lease of ${code(task)} is ${who ? `${code(who)}'s` : "no one's"}.`,
    ),
  leases: (value) =>
    entriesOf(value).map(([task, generations]) =>
      listOf(generations).length
        ? `${code(task)} has the lease generations ${list(generations)}.`
        : `${code(task)} has no lease.`,
    ),
  claims: (value) =>
    entriesOf(value).map(([who, task]) =>
      task
        ? `${code(who)} holds ${code(task)}.`
        : `${code(who)} holds no task.`,
    ),
  rejectedPushes: (value) => [
    listOf(value).length
      ? `GitHub rejects the pushes of ${list(value)}.`
      : "GitHub rejects no push.",
  ],
  ticked: (value) => [
    listOf(value).length
      ? `The done branches tick ${list(value)}.`
      : "The done branches tick no task.",
  ],
  branches: (value) => [
    listOf(value).length
      ? `Origin holds the claim branches ${list(value)}.`
      : "Origin holds no claim branch.",
  ],
  pullRequests: (value) =>
    entriesOf(value).map(([head, found]) => {
      const pull: { state?: unknown; mergedBy?: unknown; verified?: unknown } =
        found && typeof found === "object" ? found : {};
      return `The pull request from ${code(head)} is ${pull.state}${pull.mergedBy ? `, merged by ${code(pull.mergedBy)}${pull.verified ? " with a verified signature" : ""}` : ""}.`;
    }),
  run: (value) => [
    `A claim of the first ready task takes the run ${list(value)}.`,
  ],
  ready: (value) => [
    listOf(value).length
      ? `The ready tasks are ${list(value)}.`
      : "No task is ready.",
  ],
  waiting: (value) => [
    listOf(value).length
      ? `The ready tasks the runner defers are ${list(value)}.`
      : "The runner defers no ready task.",
  ],
  issueTasks: (value) => [
    listOf(value).length
      ? `The labeled issues that are tasks are ${listOf(value)
          .map((item) => {
            const { task, branch } = item as { task?: string; branch?: string };
            return `${code(task)} on ${code(branch)}`;
          })
          .join(", ")}.`
      : "No labeled issue is a task.",
  ],
  issueClose: (value) => [`Landing leaves the issue ${value}.`],
  pullTasks: (value) => [
    listOf(value).length
      ? `The labeled pull requests that are tasks are ${listOf(value)
          .map((item) => {
            const { task, branch, head, held } = item as {
              task?: string;
              branch?: string;
              head?: string;
              held?: boolean;
            };
            return `${code(task)} on ${code(branch)} at ${code(head)}${held ? ", held for a person" : ""}`;
          })
          .join(", ")}.`
      : "No labeled pull request is a task.",
  ],
  pullMerge: (value) => [
    value === "merge"
      ? "Right before merging, the runner may merge the pull request."
      : "Right before merging, the runner holds the pull request for a person.",
  ],
  published: (value) => [
    value
      ? `The runner creates the spec issue, assigned to ${list((value as { assignees?: unknown }).assignees) || "no one"}.`
      : "The runner creates no spec issue.",
  ],
  autoMerge: (value) => [
    value === "armed" ? "Auto-merge is armed." : "Auto-merge is not armed.",
  ],
};

const taskLines = (text: string) =>
  text
    .split("\n")
    .filter((line) => /^\s*- \[[ x~-]\] /.test(line) && !/^\s{2,}/.test(line));

// The sections of one case.
function givenOf(testCase: Case) {
  const out: string[] = [],
    { runner = {}, origin = {} } = testCase;
  if (testCase.runners)
    for (const [name, login] of Object.entries(testCase.runners))
      out.push(`Runner ${code(name)} acts as ${code(login)}.`);
  else out.push(`The runner acts as ${code(runner.login)}.`);
  out.push(
    `The default branch is ${code(runner.defaultBranch)}${runner.specsBranch ? `, and the specs branch is ${code(runner.specsBranch)}` : ""}.`,
  );
  if (runner.staleHours)
    out.push(`A claim or lease is stale after ${runner.staleHours} hours.`);
  if (origin.branches?.length)
    out.push(`Origin holds the branches ${list(origin.branches)}.`);
  if (origin.behind?.length)
    out.push(
      `Origin's ${list(origin.behind)} lacks the default branch's head.`,
    );
  const conflicts = listOf(origin.conflicts);
  if (conflicts.length)
    out.push(`Merging the default branch into ${list(conflicts)} conflicts.`);
  if (runner.localOnly)
    out.push("The runner's repository has no GitHub remote.");
  if (testCase.landing)
    out.push(
      `The landing mode is ${code(testCase.landing.mode)}${testCase.landing.pr ? ` with ${code(testCase.landing.pr)} pull requests` : ""}.`,
    );
  if (testCase.repository?.deleteBranchOnMerge)
    out.push("GitHub deletes a pull request's head branch when it merges.");
  for (const [spec, who] of Object.entries(testCase.issues ?? {}))
    out.push(`The issue of spec ${code(spec)} is assigned to ${list(who)}.`);
  for (const spec of testCase.stops ?? [])
    out.push(`The issue of spec ${code(spec)} has a stop label.`);
  const extras: [string, unknown][] = [
    ["labels setting", runner.labels],
    ["writers", testCase.writers],
    ["readers", testCase.readers],
    ["approvers", testCase.approvers],
    ["approvalTrust", testCase.approvalTrust],
    ["repositories", testCase.repositories],
    ["queueLimit", testCase.queueLimit],
    ["queues", testCase.queues],
    ["symlinks", testCase.symlinks],
    ["labels", testCase.labels],
    ["history", testCase.history?.map(({ files: _files, ...rest }) => rest)],
    ["leases", origin.leases],
    ["claimAgeHours", origin.claimAgeHours],
    ["graph", origin.graph],
    ["heads", origin.heads],
    ["taskFiles", origin.taskFiles],
    ["mergedPullHeads", origin.mergedPullHeads],
    ["land", testCase.land],
    ["push", testCase.push],
    ["revision", testCase.revision],
    ["manual", testCase.manual],
    ["actions", testCase.actions],
    ["resume", testCase.resume],
    ["issueList", testCase.issueList],
    ["labeledIssues", testCase.labeledIssues],
    ["issueLanding", testCase.issueLanding],
    ["labeledPulls", testCase.labeledPulls],
    ["pullLanding", testCase.pullLanding],
    ["publish", testCase.publish],
    ["autoMerge", testCase.autoMerge],
    ["review", testCase.review],
    ["feedback", testCase.feedback],
    ["early", testCase.early],
  ];
  for (const [key, value] of extras)
    if (value !== undefined) out.push(`${code(key)} is ${code(value)}.`);
  return out;
}

// The task lines of each spec file: a folder's tasks.md, or a spec file
// with a `## Tasks` section, either layout.
function specBlocks(testCase: Case) {
  const blocks: string[] = [];
  for (const [file, text] of Object.entries(testCase.files).sort())
    if (
      /^\.kiro\/specs\/.+\.md$/.test(file) &&
      (file.endsWith("tasks.md") || /^## Tasks/m.test(text)) &&
      taskLines(text).length
    )
      blocks.push(
        `The tasks of ${code(file.replace(/^\.kiro\/specs\//, "").replace(/(\/tasks)?\.md$/, ""))}:`,
        "",
        "```markdown",
        ...taskLines(text),
        "```",
      );
  return blocks;
}

function thenOf(testCase: Case) {
  const out: string[] = [];
  for (const [probe, value] of Object.entries(probesOf(testCase))) {
    const lines = THEN[probe]?.(value) ?? [
      `Probe ${code(probe)} is ${code(value)}.`,
    ];
    for (const line of lines)
      out.push(
        testCase.expectFail?.[probe]
          ? `${line} Avoozl does not pass this yet.`
          : line,
      );
  }
  return out;
}

const WHEN_PROBES = (testCase: Case) =>
  `The runner answers ${list(Object.keys(probesOf(testCase)))}.`;

export function renderScenarios(cases: Case[], pages: Page[]) {
  const sections = ruleSections(pages),
    slug = slugger(),
    anchors = new Map<string, string>(),
    ruleCases = new Map<string, Case[]>(),
    scenarios = cases.filter((item) => item.steps),
    snapshots = cases.filter((item) => !item.steps),
    first = scenarios.find((item) => item.then?.claims);
  // Anchors follow the order the headings are written in.
  for (const testCase of [...scenarios, ...snapshots])
    anchors.set(testCase.name, slug(testCase.title));
  for (const testCase of cases)
    for (const rule of testCase.rules ?? [])
      ruleCases.set(rule, [...(ruleCases.get(rule) ?? []), testCase]);
  const link = (rule: string) =>
    `[${rule}](${sections.get(rule.split(".")[0])})`;
  const out = [
    "# Workflow scenarios",
    "",
    "Each scenario states what runners are given, what they do, and what must be",
    "true afterward. The [workflow kit](../workflow-kit/README.md) runs every one",
    "of them, and `npm run kit:docs` writes this page from the kit's cases.",
    "",
    "A scenario is a list of steps, as the kit stores it:",
    "",
    "```json",
    JSON.stringify(
      {
        steps: first?.steps?.slice(0, 4).map(({ expect, ...rest }) => rest),
        then: { claims: first?.then?.claims },
      },
      null,
      2,
    ),
    "```",
    "",
    "The steps and their arguments are in the [adapter contract](../workflow-kit/README.md#adapter-contract).",
    "A case under Cases holds the state a runner read and the answers it gave,",
    "so it has no steps.",
    "",
    "## Scenarios",
  ];
  const render = (testCase: Case) => {
    out.push(
      "",
      `### ${testCase.title}`,
      "",
      `Rules: ${(testCase.rules ?? []).map(link).join(", ")}. Case: ${code(testCase.name)}.`,
      "",
      "Given",
      "",
      ...givenOf(testCase).map((line) => `- ${line}`),
      ...(specBlocks(testCase).length ? ["", ...specBlocks(testCase)] : []),
      "",
      "When",
      "",
    );
    if (testCase.steps) out.push(...testCase.steps.map(stepLine));
    else out.push(`- ${WHEN_PROBES(testCase)}`);
    out.push("", "Then", "", ...thenOf(testCase).map((line) => `- ${line}`));
  };
  for (const testCase of scenarios) render(testCase);
  out.push("", "## Cases");
  for (const testCase of snapshots) render(testCase);
  out.push("", "## Rules");
  const byRule = [...ruleCases.keys()].sort((a, b) => {
    const [x, y] = [a, b].map((rule) => rule.split(".").map(Number));
    return x[0] - y[0] || x[1] - y[1];
  });
  for (const rule of byRule) {
    out.push("", `### Rule ${rule}`, "");
    for (const testCase of ruleCases.get(rule) ?? [])
      out.push(`- [${testCase.title}](#${anchors.get(testCase.name)})`);
  }
  return `${out.join("\n")}\n`;
}

export const pagePath = path.join(root, PAGE);

export function currentPage() {
  return renderScenarios(readCases(), readRulePages());
}

if (
  process.argv[1] &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  const text = currentPage();
  if (process.argv.includes("--check")) {
    if (
      !fs.existsSync(pagePath) ||
      fs.readFileSync(pagePath, "utf8") !== text
    ) {
      console.error(`${PAGE} is stale. Run npm run kit:docs.`);
      process.exit(1);
    }
  } else fs.writeFileSync(pagePath, text);
}
