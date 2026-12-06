// pj-docs: the GitHub workflow page documents Projects sync, and the epic
// skill leaves `projects setup` to a person.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const read = (path: string) =>
  readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
const page = read("docs/github-workflow.md");
const section =
  page.split(/^## Show work on GitHub Projects$/m)[1]?.split(/^## /m)[0] ?? "";

test("the workflow page has a Projects section", () => {
  assert.ok(section, "Show work on GitHub Projects section");
  assert.match(page, /\]\(#show-work-on-github-projects\)/);
});

test("PJ1.1, PJ1.4, PJ1.5: the section describes `projects`", () => {
  for (const key of ['"board"', '"epics"', '"epicBoards"'])
    assert.ok(section.includes(key), key);
  assert.match(section, /visibility follows the tracker repository/);
  assert.match(section, /public while the tracker is private/);
});

test("PJ2.1, PJ2.2, PJ2.5: the section says what each board holds", () => {
  assert.match(section, /^### What each board holds$/m);
  assert.match(section, /An epic's board holds/);
  assert.match(section, /copies\]\(https:\/\/docs\.github\.com\//);
});

test("PJ3.1, PJ3.2: the section gives every field value", () => {
  for (const value of [
    "`Status`",
    "`Progress`",
    "`Epic`",
    "`Todo`",
    "`In progress`",
    "`In review`",
    "`Blocked`",
    "`Done`",
  ])
    assert.ok(section.includes(value), value);
});

test("PJ6.1, PJ6.6, PJ6.7: the section names the workflows and setup", () => {
  for (const workflow of [
    "Item added to project",
    "Item reopened",
    "Item closed",
    "Pull request merged",
    "Pull request linked to issue",
    "Code changes requested",
    "Code review approved",
    "Auto-close issue",
    "Sync with issue status",
  ])
    assert.ok(section.includes(workflow), workflow);
  assert.match(section, /avoozl projects setup --repo /);
  assert.match(section, /`--yes` skips only that question/);
  assert.match(section, /exits 1 until none is on/);
});

test("the section links GitHub's docs", () => {
  const links = [
    ...section.matchAll(/\]\((https:\/\/docs\.github\.com\/[^)]+)\)/g),
  ];
  assert.ok(links.length >= 5, `${links.length} GitHub doc links`);
});

test("the epic skill leaves projects setup to a person", () => {
  assert.match(
    read("skill/avoozl-epic/SKILL.md"),
    /Never run `avoozl projects setup`/,
  );
});
