import assert from "node:assert/strict";
import test from "node:test";
import { runPass } from "../src/pass.ts";
import { policy } from "../src/policy.ts";
import type { PullStack } from "../src/github.ts";
import { branch, pull, settings, setup, slug } from "./epic-fixtures.ts";
import { chains } from "./stack-fixtures.ts";

// MQ21.4, §D16: design's PR #11 is the bottom of a stack and generate's
// PR #12 is stacked on it; docs' PR #13 stands alone. All pass their checks
// into a gated squash queue base on `main` whose cap is 2.
const url = (n: number) => `https://github.com/${slug}/pull/${n}`;
const stackOf = (position: number, size: number): PullStack => ({
  number: 7,
  position,
  size,
  base: "main",
});
const row = (r: ReturnType<typeof runPass>, task: string) =>
  r.rows.find((x) => x.task === task)!;
const spec = chains([
  "- [ ] `lanes` Build (**PARALLEL**)",
  "  - [ ] `chain` Chain",
  "    - [ ] `design` Define union mapping",
  "      - Review the mapping.",
  "    - [ ] `generate` Generate unions",
  "      - The generator emits a union.",
  "  - [ ] `docs` Write docs",
  "    - Docs build.",
]);
function stack(entries: number, queueCap = 2) {
  const { c, hub } = setup(spec);
  c.policy = policy({
    ...settings,
    tasks: {},
    repositories: {
      sdk: {
        ...settings.repositories.sdk,
        method: "squash",
        tasksPerPull: 1,
        queueJump: "off",
        queueCap,
      },
    },
  });
  hub.rules = [{ type: "non_fast_forward" }];
  hub.queues.set("main", {
    merge_method: "SQUASH",
    grouping_strategy: "ALLGREEN",
  });
  c.stackTool = () => true;
  runPass(c, true);
  const design = pull("design", {
    number: 11,
    url: url(11),
    base: "main",
    stack: null,
    missing: ["test"],
  });
  hub.pulls.set(branch("design"), design);
  runPass(c, true);
  assert.equal(
    c.ledger.read().state.tasks.generate!.attempt!.assignment.stack?.task,
    "design",
  );
  hub.pulls.set(
    branch("generate"),
    pull("generate", {
      number: 12,
      url: url(12),
      base: branch("design"),
      stack: stackOf(2, 2),
      baseHead: design.head,
    }),
  );
  hub.pulls.set(
    branch("docs"),
    pull("docs", { number: 13, url: url(13), base: "main", stack: null }),
  );
  Object.assign(design, { missing: [], stack: stackOf(1, 2) });
  hub.gate = true;
  for (let i = 0; i < entries; i++)
    hub.outsiders.set(41 + i, { position: i + 1, state: "QUEUED" });
  return { c, hub };
}
const kinds = (r: ReturnType<typeof runPass>) =>
  ["design", "generate", "docs"].map((id) => row(r, id).phase.kind);
const puts = (hub: ReturnType<typeof stack>["hub"]) =>
  hub.mergeAsync.filter((m) => m.method === "PUT").map((m) => m.endpoint);

test("MQ21.4: a stack first in line that doesn't fit holds itself and the single PR behind it until it fits", () => {
  // One entry under a cap of 2 leaves room 1; the stack needs 2.
  const { c, hub } = stack(1);
  const r = runPass(c, true);
  assert.deepEqual(kinds(r), ["queue-full", "queue-full", "queue-full"]);
  assert.match(row(r, "design").phase.next, /1 of 2 entries, .*, 1st in line/);
  assert.match(row(r, "docs").phase.next, /, 2nd in line/);
  assert.deepEqual(puts(hub), []);
  // Room 2: the stack enters whole with one request, and docs waits.
  hub.outsiders.clear();
  const room = runPass(c, true);
  assert.deepEqual(kinds(room), ["landing", "landing", "queue-full"]);
  assert.deepEqual(puts(hub), [`repos/${slug}/pulls/12/merge-async`]);
});

test("MQ21.4: a stack larger than the cap enters once the queue is empty", () => {
  const { c, hub } = stack(1, 1);
  assert.deepEqual(kinds(runPass(c, true)).slice(0, 2), [
    "queue-full",
    "queue-full",
  ]);
  hub.outsiders.clear();
  assert.deepEqual(kinds(runPass(c, true)), [
    "landing",
    "landing",
    "queue-full",
  ]);
  assert.deepEqual(puts(hub), [`repos/${slug}/pulls/12/merge-async`]);
});

test("MQ21.4, MQ18.2: a stack whose request GitHub is still answering counts and keeps landing in a full queue", () => {
  const { c, hub } = stack(0);
  hub.asyncAnswer = { status: "pending", details: { uuid: "uuid-1" } };
  hub.asyncResults.set("uuid-1", { status: "pending", details: {} });
  assert.deepEqual(kinds(runPass(c, true)), [
    "landing",
    "landing",
    "queue-full",
  ]);
  hub.outsiders.set(41, { position: 1, state: "QUEUED" });
  const r = runPass(c, true);
  assert.deepEqual(kinds(r), ["landing", "landing", "queue-full"]);
  assert.match(row(r, "docs").phase.next, /3 of 2 entries/);
  assert.deepEqual(puts(hub), [`repos/${slug}/pulls/12/merge-async`]);
  // GitHub added the stack, and the PR reads don't show it yet.
  hub.asyncResults.set("uuid-1", { status: "enqueued", details: {} });
  hub.outsiders.set(42, { position: 2, state: "QUEUED" });
  assert.deepEqual(kinds(runPass(c, true)), [
    "landing",
    "landing",
    "queue-full",
  ]);
  assert.equal(puts(hub).length, 1);
});
