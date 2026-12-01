// Serial run members (serial-task-runs SR1): one test per criterion, each
// on a list like §D1's.
import assert from "node:assert/strict";
import test from "node:test";
import { deliveryPolicy, runTasksFor } from "../../delivery/delivery.ts";
import { linkedReader, runMembers } from "../order.ts";

const leaf = (indent: string, id: string, title: string, mark = " ") => [
  `${indent}- [${mark}] \`${id}\` ${title}`,
  `${indent}  - Done`,
];

// §D1's phase, then a second phase; `marks` ticks a leaf by ID.
const tree = ({
  marks = {},
  titles = {},
}: {
  marks?: Record<string, string>;
  titles?: Record<string, string>;
} = {}) =>
  [
    "### Phase 1: Parser",
    "",
    ...["p-1", "p-2", "p-3"].flatMap((id) =>
      leaf("", id, titles[id] ?? `Task ${id}`, marks[id]),
    ),
    "- [ ] `p-4` Write reports (**PARALLEL**)",
    ...leaf("  ", "p-5", "Write a text report"),
    ...leaf("  ", "p-6", "Write a JSON report"),
    "  - [ ] `p-7` Write an HTML report",
    ...leaf("    ", "p-8", "Lay out the page"),
    ...leaf("    ", "p-9", "Style the page"),
    ...leaf("", "p-10", "Name the report files"),
    "",
    "### Phase 2: Checker",
    "",
    ...leaf("", "q-1", "Check the tokens"),
    "",
  ].join("\n");

const run = (start: string, options = {}, text = tree()) =>
  runMembers("parser", text, start, { size: 8, ...options });

test("SR1.1: a run starts at the leaf the runner picked", () => {
  assert.deepEqual(run("p-2"), ["p-2", "p-3"]);
  assert.deepEqual(run("p-10"), ["p-10"]);
});

test("SR1.2: the next sibling leaf under the same phase or untagged group joins", () => {
  assert.deepEqual(run("p-1"), ["p-1", "p-2", "p-3"]);
  // p-7 is an untagged group, so its leaves are serial siblings.
  assert.deepEqual(run("p-8"), ["p-8", "p-9"]);
});

test("SR1.3: a group, a manual leaf, a ticked leaf, a claimed leaf or the parent's end ends the run", () => {
  // The group p-4 ends it.
  assert.deepEqual(run("p-1"), ["p-1", "p-2", "p-3"]);
  assert.deepEqual(
    run("p-1", {}, tree({ titles: { "p-2": "Check it (**MANUAL**)" } })),
    ["p-1"],
  );
  assert.deepEqual(run("p-1", {}, tree({ marks: { "p-3": "x" } })), [
    "p-1",
    "p-2",
  ]);
  // Kiro's running mark is not a tick.
  assert.deepEqual(run("p-1", {}, tree({ marks: { "p-2": "-" } })), [
    "p-1",
    "p-2",
    "p-3",
  ]);
  assert.deepEqual(run("p-1", { held: new Set(["p-2"]) }), ["p-1"]);
  // The phase's end: p-10 is its last leaf, and q-1 is in the next phase.
  assert.deepEqual(run("p-10"), ["p-10"]);
  // The group's end: p-9 is p-7's last leaf.
  assert.deepEqual(run("p-9"), ["p-9"]);
});

test("SR1.3: in a single-file spec, a leaf that links another spec is a group and ends the run", () => {
  const text = [
      "### Phase 1: App",
      "",
      ...leaf("", "a-1", "Read the config"),
      "- [ ] `a-2` Build [the parser](parser.md)",
      ...leaf("", "a-3", "Wire the parser in"),
      "",
    ].join("\n"),
    linked = linkedReader([{ name: "app", text, flat: true }]);
  assert.deepEqual(runMembers("app", text, "a-1", { size: 8, linked }), [
    "a-1",
  ]);
  assert.deepEqual(runMembers("app", text, "a-3", { size: 8, linked }), [
    "a-3",
  ]);
});

test("SR1.3: a start that is a group, a manual leaf or a ticked leaf takes no siblings", () => {
  assert.deepEqual(run("p-7"), ["p-7"]);
  assert.deepEqual(
    run("p-1", {}, tree({ titles: { "p-1": "Check it (**MANUAL**)" } })),
    ["p-1"],
  );
  assert.deepEqual(run("p-1", {}, tree({ marks: { "p-1": "x" } })), ["p-1"]);
});

test("SR1.4: children of a parallel group never share a run, and a lane inside one runs its own leaves", () => {
  assert.deepEqual(run("p-5"), ["p-5"]);
  assert.deepEqual(run("p-6"), ["p-6"]);
  assert.deepEqual(run("p-8"), ["p-8", "p-9"]);
});

test("SR1.5: a labeled issue or pull request task is never in a run", () => {
  // This covers ID lookup only: a task in no spec's list runs alone, and no
  // spec's run names one. The claim caller (str-2.2) tests a labeled task.
  assert.deepEqual(run("issue-12"), ["issue-12"]);
  assert.deepEqual(run("pr-40"), ["pr-40"]);
  for (const id of ["p-1", "p-2", "p-3", "p-8", "p-10"])
    assert.ok(!run(id).some((member) => /^(issue|pr)-/.test(member)));
});

test("SR1.6: delivery.runTasks caps a run, defaults to 8, and 1 turns runs off", () => {
  const ids = Array.from({ length: 10 }, (_, i) => `s-${i + 1}`),
    long = [
      "### Phase 1: Steps",
      "",
      ...ids.flatMap((id) => leaf("", id, id)),
    ].join("\n"),
    policy = deliveryPolicy({ delivery: {} });
  assert.equal(policy.runTasks, 8);
  assert.deepEqual(
    run("s-1", { size: runTasksFor(policy, "app") }, long),
    ids.slice(0, 8),
  );
  const off = deliveryPolicy({ delivery: { runTasks: 1 } });
  assert.deepEqual(run("s-1", { size: runTasksFor(off, "app") }, long), [
    "s-1",
  ]);
  assert.deepEqual(run("p-1", { size: 2 }), ["p-1", "p-2"]);
  for (const out of [0, 21, 1.5])
    assert.throws(
      () => deliveryPolicy({ delivery: { runTasks: out } }),
      /delivery\.runTasks must be a whole number 1–20/,
    );
});

test("SR1.7: delivery.repositories.<id>.runTasks overrides it for one repository", () => {
  const policy = deliveryPolicy({
    delivery: { runTasks: 4, repositories: { app: { runTasks: 2 } } },
  });
  assert.equal(runTasksFor(policy, "app"), 2);
  assert.equal(runTasksFor(policy, "docs"), 4);
  assert.deepEqual(run("p-1", { size: runTasksFor(policy, "app") }), [
    "p-1",
    "p-2",
  ]);
  for (const out of [0, 21])
    assert.throws(
      () =>
        deliveryPolicy({
          delivery: { repositories: { app: { runTasks: out } } },
        }),
      /delivery\.repositories\.app\.runTasks must be a whole number 1–20/,
    );
});
