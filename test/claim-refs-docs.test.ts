// cr-docs: the docs, README and driver skill describe claims as refs, with
// no claim comments.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const read = (path: string) =>
  readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
const page = read("docs/github-workflow.md");
const section =
  page.split(/^## Claim a task by ref$/m)[1]?.split(/^## /m)[0] ?? "";
const claimComment = /claim comment|release comment|Claimed `/i;

test("IS5.1, IS5.3, IS5.8, IS5.9: the workflow page describes claim refs", () => {
  assert.ok(section, "Claim a task by ref section");
  assert.ok(section.includes("refs/avoozl/claims/<spec>/<task>/<generation>"));
  assert.match(section, /then\s+deletes the claim ref/);
  assert.match(section, /landing is verified, a pass records\s+the landing/);
  assert.match(section, /write access to the tracker can create or delete/);
  assert.match(section, /reason `vanished`/);
  assert.doesNotMatch(page, claimComment);
});

test("the runner page, README and skill name claim refs", () => {
  const runner = read("docs/external-runner.md");
  const readme = read("README.md");
  const skill = read("skill/avoozl-epic/SKILL.md");
  assert.ok(runner.includes("refs/avoozl/claims/<spec>/<task>/<generation>"));
  assert.match(readme, /claim\s+refs/);
  for (const text of [runner, readme, skill])
    assert.doesNotMatch(text, claimComment);
  assert.match(skill, /Before pushing, check that your claim ref still exists/);
  assert.ok(skill.includes("git/ref/$REF"));
});
