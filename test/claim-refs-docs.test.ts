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

/**
 * Splits Markdown into its fenced code blocks, CommonMark style: a closing
 * fence uses the opener's character, at least as many of it, and nothing
 * else. Throws on a fence-like line with text after it inside a block, or
 * on a block left open at the end.
 */
function fences(text: string): string[][] {
  const blocks: string[][] = [];
  let open: { mark: string; lines: string[]; at: number } | undefined;
  text.split("\n").forEach((line, i) => {
    const fence = /^\s*(`{3,}|~{3,})(.*)$/.exec(line);
    if (!open) {
      if (fence) open = { mark: fence[1], lines: [], at: i + 1 };
      return;
    }
    const closes =
      fence &&
      fence[1][0] === open.mark[0] &&
      fence[1].length >= open.mark.length;
    if (closes && fence[2].trim() === "") {
      blocks.push(open.lines);
      open = undefined;
    } else if (closes) {
      throw new Error(`line ${i + 1}: text after a closing fence`);
    } else open.lines.push(line.trim());
  });
  if (open) throw new Error(`line ${open.at}: fence never closes`);
  return blocks;
}

test("fences() rejects a text-tailed or unclosed fence", () => {
  assert.deepEqual(fences("```sh\na\n```\n\ntext\n"), [["a"]]);
  assert.throws(() => fences("```sh\na\n``` text\n"), /text after/);
  assert.throws(() => fences("```sh\na\n"), /never closes/);
});

test("IS5.1, IS5.3, IS5.8, IS5.9: the workflow page describes claim refs", () => {
  assert.ok(section, "Claim a task by ref section");
  assert.ok(section.includes("refs/avoozl/claims/<spec>/<task>/<generation>"));
  assert.match(section, /then\s+deletes the claim ref/);
  assert.match(section, /landing is verified, a pass records\s+the landing/);
  assert.match(section, /write access to the tracker can create or delete/);
  assert.match(section, /reason `vanished`/);
  assert.doesNotMatch(page, claimComment);
  fences(page);
});

test("the runner page, README and skill name claim refs", () => {
  const runner = read("docs/external-runner.md");
  const readme = read("README.md");
  const skill = read("skill/avoozl-epic/SKILL.md");
  assert.ok(runner.includes("refs/avoozl/claims/<spec>/<task>/<generation>"));
  assert.match(readme, /claim\s+refs/);
  for (const text of [runner, readme, skill]) {
    assert.doesNotMatch(text, claimComment);
    fences(text);
  }
  assert.match(skill, /Before pushing, check that your claim ref still exists/);
  const check = fences(skill).find((lines) =>
    lines.some((line) => line.includes("git/ref/$REF")),
  );
  assert.deepEqual(check, [
    "REF=avoozl/claims/$SPEC/$TASK/$GENERATION",
    'SHA=$(gh api "repos/$TRACKER/git/ref/$REF" --jq .object.sha)',
    'gh api "repos/$TRACKER/git/commits/$SHA" --jq .message',
  ]);
});
