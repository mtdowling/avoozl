// The kit's `feedback` case field (pf-5.1): a case's items go through
// Avoozl's routing, counting and delivery, and `deliver` and `show` answer.
import assert from "node:assert/strict";
import test from "node:test";
import type { Case } from "../../../workflow-kit/load.ts";
import { avoozl } from "./workflow-kit-adapter.ts";

const TASKS = `# Tasks: Parser

- [ ] \`p-2\` Report unknown tokens
  - An unknown token is reported with its line and column
`;

const item = (key: string, author: string, extra = {}) => ({
  key,
  kind: "comment",
  author,
  at: "2026-11-24T17:02:11Z",
  body: `Text of ${key}.`,
  ...extra,
});

const feedbackCase = (items: unknown[], extra = {}) =>
  ({
    name: "inline",
    title: "inline",
    files: { ".kiro/specs/parser/tasks.md": TASKS },
    runner: { login: "acme-alice", defaultBranch: "main" },
    origin: { branches: ["main"] },
    writers: ["acme-bob"],
    feedback: {
      source: { kind: "pull", number: 41, task: "parser/p-2" },
      items,
      ...extra,
    },
    expect: { deliver: {}, show: [] },
  }) as unknown as Case;

test("a writer's item on the task's pull request is delivered to the task", async () => {
  const got = await avoozl(
    feedbackCase([
      item("comment:1", "acme-bob"),
      item("comment:2", "acme-eve"),
      item("comment:3", "acme-bob", { hidden: true }),
    ]),
  );
  assert.deepEqual(got.deliver, { "parser/p-2": ["comment:1"] });
  assert.deepEqual(got.show, [
    { key: "comment:2", why: "not-counted" },
    { key: "comment:3", why: "hidden" },
  ]);
});

test("a key is delivered once across ticks, and a runner without the lease delivers nothing", async () => {
  const twice = await avoozl(
    feedbackCase([item("comment:1", "acme-bob")], { ticks: 2 }),
  );
  assert.deepEqual(twice.deliver, { "parser/p-2": ["comment:1"] });
  const other = await avoozl(
    feedbackCase([item("comment:1", "acme-bob")], { holder: false }),
  );
  assert.deepEqual(other.deliver, {});
});
