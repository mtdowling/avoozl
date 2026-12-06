import assert from "node:assert/strict";
import test from "node:test";
import { compile, revision } from "../src/plan.ts";
import { runPass, type Context } from "../src/pass.ts";
import {
  atMinute,
  branch,
  designRow as design,
  mergeDesign,
  now,
  pull,
  settings,
  slug,
  setup,
  type Forge,
} from "./epic-fixtures.ts";

const spec = (lines: string[]) => ({
  name: "mapping",
  exists: true,
  flat: true,
  files: {
    "mapping.md": ["---", "repo: sdk", "---", "# Mapping", "## Tasks"]
      .concat(lines)
      .join("\n"),
  },
});
const one = spec(["- [ ] `design` Define union mapping", "  - Review it."]);

// IS4.5: `design`, the spec's only task, landed and its spec issue closed.
function closed() {
  const { c, hub } = setup(one);
  c.policy = { ...settings, tasks: { design: { landing: "auto" } } };
  mergeDesign(c, hub);
  const r = runPass(c, true);
  assert.equal(design(r).phase.kind, "done");
  assert.ok(r.actions.includes("Closed spec issue #1"), r.actions.join("; "));
  assert.equal(hub.tickets[0].state, "closed");
  return { c, hub };
}
const reopens = (r: ReturnType<typeof runPass>) =>
  r.actions.filter((a) => a.startsWith("Reopened spec issue"));
const closes = (r: ReturnType<typeof runPass>) =>
  r.actions.filter((a) => a.startsWith("Closed spec issue"));

// An approved revision at `sha`, merged `at`, that adds `extra` and ticks
// `design` unless it stays unticked.
function addTask(c: Context, sha: string, at?: string, unticked = false) {
  const next = spec([
    `- [${unticked ? " " : "x"}] \`design\` Define union mapping`,
    "  - Review it.",
    "- [ ] `extra` Add more mappings",
    "  - More compile.",
  ]);
  c.plan = compile("mapping", [next]);
  c.approvals = {
    mapping: {
      ...c.approvals.mapping!,
      sha,
      revision: revision(next),
      ...(at ? { at } : {}),
    },
  };
}

test("a spec issue closed with every task done reopens once a new task arrives", () => {
  const { c, hub } = closed();
  addTask(c, "approved-2");
  const r = runPass(c, true);
  assert.deepEqual(reopens(r), ["Reopened spec issue #1"]);
  assert.deepEqual(closes(r), []);
  assert.equal(hub.tickets[0].state, "open");
  assert.equal(c.ledger.read().state.specIssues.mapping.reopened, "approved-2");
  // An open issue with a task left makes no further close or reopen.
  const again = runPass(c, true);
  assert.deepEqual([...reopens(again), ...closes(again)], []);
  // A person's close at the same approved commit stays closed.
  hub.tickets[0].state = "closed";
  hub.clock = atMinute(5);
  assert.deepEqual(reopens(runPass(c, true)), []);
  assert.equal(hub.tickets[0].state, "closed");
  // An untick older than design's landing reopens neither.
  c.approvals.mapping = { ...c.approvals.mapping!, at: atMinute(-10) };
  c.unticked = { design: { commit: "0123456789stale", at: atMinute(-5) } };
  hub.clock = atMinute(6);
  assert.deepEqual(reopens(runPass(c, true)), []);
  assert.equal(hub.tickets[0].state, "closed");
  delete c.unticked;
  // The next approved commit with an open task reopens it again.
  addTask(c, "approved-3");
  assert.deepEqual(reopens(runPass(c, true)), ["Reopened spec issue #1"]);
});

// The pass after a revision adds a task, on an issue closed for `reason`:
// its reopen actions, its reads of issue #1 and its state edits of it.
function revisedPass(reason: string) {
  const { c, hub } = closed();
  (hub as Forge).tickets[0].state_reason = reason;
  addTask(c, "approved-2");
  let reads = 0;
  const tracking = hub.trackingIssue.bind(hub),
    api = hub.api.bind(hub);
  hub.trackingIssue = (repo, marker, known) => (
    reads++, tracking(repo, marker, known)
  );
  hub.api = <T>(endpoint: string, method = "GET", input?: unknown): T => {
    if (method === "GET" && endpoint.endsWith("/issues/1")) reads++;
    return api<T>(endpoint, method, input);
  };
  hub.issueWrites = [];
  const r = runPass(c, true);
  return {
    reopens: reopens(r),
    reads,
    edits: hub.issueWrites.filter((w) => w === "edit #1").length,
  };
}

test("the reopen edits the issue the pass already read, with no extra read", () => {
  const reopened = revisedPass("completed"),
    kept = revisedPass("not_planned");
  assert.deepEqual(reopened.reopens, ["Reopened spec issue #1"]);
  assert.deepEqual(kept.reopens, []);
  // The reopen is one more state edit and no more reads of the issue.
  assert.equal(reopened.edits, kept.edits + 1);
  assert.equal(reopened.reads, kept.reads);
});

test("an open spec issue with a task left is never reopened", () => {
  const { c, hub } = setup(one);
  for (const n of [1, 2]) {
    hub.clock = atMinute(n);
    assert.deepEqual(reopens(runPass(c, true)), []);
  }
  assert.equal(hub.tickets[0].state, "open");
});

test("a spec issue with every task done stays closed", () => {
  const { c, hub } = closed();
  for (const n of [1, 2]) {
    hub.clock = atMinute(n);
    const r = runPass(c, true);
    assert.deepEqual([...reopens(r), ...closes(r)], []);
  }
  assert.equal(hub.tickets[0].state, "closed");
});

test("a spec issue closed as not planned stays closed with a new task", () => {
  const { c, hub } = closed();
  (hub as Forge).tickets[0].state_reason = "not_planned";
  addTask(c, "approved-2");
  assert.deepEqual(reopens(runPass(c, true)), []);
  assert.equal(hub.tickets[0].state, "closed");
});

test("unticking the last landed task reopens it and its spec issue", () => {
  const { c, hub } = closed();
  hub.unrelated.add("head-design");
  c.unticked = { design: { commit: "0123456789untick", at: atMinute(5) } };
  const r = runPass(c, true);
  assert.ok(r.actions.includes("Reopened design, unticked in 012345678"));
  assert.deepEqual(reopens(r), ["Reopened spec issue #1"]);
  assert.notEqual(design(r).phase.kind, "done");
  assert.equal(hub.tickets[0].state, "open");
  assert.equal(c.ledger.read().state.tasks.design.finished, undefined);
});

test("each untick at the same approved commit reopens the spec issue once", () => {
  const { c, hub } = closed();
  // Two unticks of design, with no new approval, each after a landing.
  for (const [n, commit] of [
    [5, "0123456789untick"],
    [30, "abcdef0123second"],
  ] as const) {
    hub.unrelated.add(hub.pulls.get(branch("design"))!.head);
    c.unticked = { design: { commit, at: atMinute(n) } };
    hub.clock = atMinute(n + 1);
    const r = runPass(c, true);
    assert.ok(
      r.actions.includes(`Reopened design, unticked in ${commit.slice(0, 9)}`),
    );
    assert.deepEqual(reopens(r), ["Reopened spec issue #1"]);
    assert.equal(hub.tickets[0].state, "open");
    // A person's close at that untick stays closed.
    hub.tickets[0].state = "closed";
    hub.clock = atMinute(n + 2);
    assert.deepEqual(reopens(runPass(c, true)), []);
    assert.equal(hub.tickets[0].state, "closed");
    // A person reopens it, the redo lands, and the pass closes it.
    hub.tickets[0].state = "open";
    hub.clock = atMinute(n + 3);
    hub.pulls.set(
      branch("design"),
      pull("design", {
        merged: atMinute(n + 3),
        contained: true,
        commit: `merged-design-${n}`,
        head: `head-design-${n}`,
        open: false,
      }),
    );
    const landed = runPass(c, true);
    assert.equal(design(landed).phase.kind, "done");
    assert.deepEqual(closes(landed), ["Closed spec issue #1"]);
  }
});

// IS4.5: the root spec `mapping` links `child`; each spec has its own issue.
const child = (lines: string[]) => ({
  name: "child",
  exists: true,
  flat: true,
  files: {
    "child.md": [
      "---",
      "repo: sdk",
      "---",
      "# Child",
      "## Tasks",
      ...lines,
    ].join("\n"),
  },
});
const root = {
  name: "mapping",
  exists: true,
  flat: true,
  files: {
    "mapping.md": [
      "---",
      "repo: sdk",
      "---",
      "# Mapping",
      "## Tasks",
      "- [ ] `write` Write the design",
      "  - A reviewer can read it.",
      "- [ ] `execute` Execute [child](child.md)",
    ].join("\n"),
  },
};
const implement = ["- [x] `implement` Implement it", "  - It passes."],
  more = (box: string) => [
    `- [${box}] \`more\` Implement more`,
    "  - More passes.",
  ];

// `write` and then `implement`, claimed after it, landed, so both issues
// closed.
function nested() {
  const first = child(["- [ ] `implement` Implement it", "  - It passes."]),
    { c, hub } = setup(root);
  c.plan = compile("mapping", [root, first]);
  c.approvals.child = { ...c.approvals.mapping!, revision: revision(first) };
  c.policy = { ...settings, tasks: {} };
  runPass(c, true);
  // `id`'s PR #`number` from `at` merges, and a pass runs.
  const land = (id: string, number: number, at: string) => {
    hub.pulls.set(
      at,
      pull(id, {
        number,
        url: `https://github.com/${slug}/pull/${number}`,
        merged: now,
        contained: true,
        commit: `landed-${id}`,
      }),
    );
    return runPass(c, true);
  };
  // An approved revision of `child` at `sha`, merged at `minute`.
  const revise = (lines: string[], sha: string, minute: number) => {
    const next = child(lines);
    c.plan = compile("mapping", [root, next]);
    c.approvals.child = {
      ...c.approvals.child!,
      sha,
      revision: revision(next),
      at: atMinute(minute),
    };
    hub.clock = atMinute(minute + 1);
  };
  land("write", 11, branch("write"));
  land("implement", 12, "avoozl/child/implement");
  const [top, sub] = ["mapping", "child"].map(
    (s) =>
      hub.tickets.find((t) =>
        t.body?.split("\n").includes(`<!-- avoozl-spec:${s} -->`),
      )!,
  );
  assert.deepEqual([top.state, sub.state], ["closed", "closed"]);
  return { c, hub, top, sub, land, revise };
}

test("an untick in one spec leaves another spec's closed issue alone", () => {
  const { c, hub, top, sub, revise } = nested();
  // An approved revision of `child` adds a task, so both issues reopen once,
  // and a person closes both again.
  revise([...implement, ...more(" ")], "child-2", 10);
  assert.deepEqual(reopens(runPass(c, true)), [
    `Reopened spec issue #${top.number}`,
    `Reopened spec issue #${sub.number}`,
  ]);
  top.state = sub.state = "closed";
  // Unticking `write` reopens it and `mapping`'s issue; `child`'s stays.
  hub.unrelated.add("head-write");
  c.unticked = { write: { commit: "0123456789untick", at: atMinute(20) } };
  hub.clock = atMinute(21);
  const r = runPass(c, true);
  assert.ok(r.actions.includes("Reopened write, unticked in 012345678"));
  assert.deepEqual(reopens(r), [`Reopened spec issue #${top.number}`]);
  assert.equal(sub.state, "closed");
});

test("a newer approval after an untick reopens the spec issue again", () => {
  const { c, hub } = closed();
  c.approvals.mapping = { ...c.approvals.mapping!, at: atMinute(-10) };
  hub.unrelated.add("head-design");
  c.unticked = { design: { commit: "0123456789untick", at: atMinute(5) } };
  hub.clock = atMinute(6);
  assert.deepEqual(reopens(runPass(c, true)), ["Reopened spec issue #1"]);
  // A person closes it at the untick, then a newer approval adds a task.
  hub.tickets[0].state = "closed";
  hub.clock = atMinute(7);
  assert.deepEqual(reopens(runPass(c, true)), []);
  addTask(c, "approved-2", atMinute(10), true);
  hub.clock = atMinute(11);
  assert.deepEqual(reopens(runPass(c, true)), ["Reopened spec issue #1"]);
});

test("a child spec revision reopens the closed root spec issue", () => {
  const { c, top, sub, land, revise } = nested();
  // `child-2` adds `more`; both issues reopen, and close once it lands.
  revise([...implement, ...more(" ")], "child-2", 10);
  runPass(c, true);
  land("more", 13, "avoozl/child/more");
  assert.deepEqual([top.state, sub.state], ["closed", "closed"]);
  // `child-3` adds `third`, and the root issue reopens with the child's.
  revise(
    [
      ...implement,
      ...more("x"),
      "- [ ] `third` Implement a third",
      "  - It passes too.",
    ],
    "child-3",
    20,
  );
  assert.deepEqual(reopens(runPass(c, true)), [
    `Reopened spec issue #${top.number}`,
    `Reopened spec issue #${sub.number}`,
  ]);
  assert.deepEqual([top.state, sub.state], ["open", "open"]);
});
