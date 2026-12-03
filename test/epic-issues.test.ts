import { handoff } from "../src/handoff.ts";
import { test } from "node:test";
import assert from "node:assert/strict";
import { GitHub } from "../src/github.ts";
import { runPass } from "../src/pass.ts";
import {
  Contention,
  Ledger,
  parseState,
  stateBlock,
  stateLimit,
} from "../src/state.ts";
import { heartbeat } from "../src/health.ts";
import { StoredField } from "../src/stored.ts";
import {
  slug,
  now,
  atMinute,
  settings,
  setup,
  pull,
  branch,
} from "./epic-fixtures.ts";

test("concurrent journal compare-and-swap rejects the stale writer", () => {
  const { c } = setup();
  runPass(c, true);
  const both = c.ledger.read();
  c.ledger.save(both, { ...both.state, paused: true }, "base");
  assert.throws(
    () => c.ledger.save(both, { ...both.state, heartbeat: now }, "base"),
    Contention,
  );
  assert.equal(c.ledger.read().state.paused, true);
});

test("a fresh epic keeps its state in one comment per tracking issue and no branch", () => {
  const { c, hub } = setup();
  runPass(c, true);
  hub.pulls.set(
    branch("design"),
    pull("design", { merged: now, contained: true, commit: "landed" }),
  );
  runPass(c, true);
  runPass(c, true);
  const tasks = hub.tickets.filter((t) => t.body?.includes("avoozl-task:")),
    spec = hub.tickets.find((t) => t.body?.includes("avoozl-spec:"))!;
  assert.ok(tasks.length >= 3);
  for (const t of [spec, ...tasks])
    assert.equal(hub.stateComments(t.number).length, 1);
  assert.equal(hub.stateComments().length, tasks.length + 1);
  assert.deepEqual(
    [...hub.branches.keys()].filter((b) => b.startsWith("avoozl-run")),
    [],
  );
  const [epic] = hub.stateComments(spec.number);
  assert.match(
    epic.body,
    /^\(from Avoozl bot\)\n\n\*\*Avoozl state\*\* for epic `mapping`: 4 tasks, 1 landed, 2 claimed\./,
  );
  const design = hub.stateComments(tasks[0].number)[0].body;
  assert.match(
    design,
    /^\(from Avoozl bot\)\n\n\*\*Avoozl state\*\* for task `design`: phase `done`/,
  );
  const state = c.ledger.read().state;
  assert.deepEqual(new Ledger(hub, slug, "mapping").read().state, state);
  assert.equal(state.tasks.design.issue, tasks[0].number);
  assert.deepEqual(parseState(design), {
    version: 1,
    epic: "mapping",
    task: "design",
    state: state.tasks.design,
  });
});

test("a task issue is created as a sub-issue of its spec issue, and an orphan is linked once", () => {
  const { c, hub } = setup();
  runPass(c, true);
  const [spec, task] = hub.tickets;
  assert.match(task.body ?? "", new RegExp(`Part of #${spec.number}\\.`));
  assert.deepEqual(hub.issueWrites, [
    `create #${task.number} parent #${spec.number}`,
    `body #${spec.number}`,
  ]);
  hub.issueWrites = [];
  task.parent_issue_url = null;
  runPass(c, true);
  assert.deepEqual(hub.issueWrites, [
    `link #${task.number} parent #${spec.number}`,
  ]);
  hub.issueWrites = [];
  runPass(c, true);
  assert.deepEqual(hub.issueWrites, []);
});

test("the spec issue lists its tasks and ticks only verified landings", () => {
  const { c, hub } = setup();
  runPass(c, true);
  const spec = hub.tickets[0],
    lines = () =>
      (spec.body ?? "").split("\n").filter((l) => l.startsWith("- ["));
  assert.ok(spec.body?.split("\n").includes("<!-- avoozl-spec:mapping -->"));
  assert.deepEqual(lines(), [
    "- [ ] `design` Define union mapping, claimed by @driver",
    "- [ ] `generate` Generate unions",
    "- [ ] `fixtures` Write fixtures",
    "- [ ] `release` Authorize release (**MANUAL**)",
  ]);
  hub.pulls.set(branch("design"), pull("design", { missing: ["test"] }));
  runPass(c, true);
  assert.equal(
    lines()[0],
    "- [ ] `design` Define union mapping, claimed by @driver (#11)",
  );
  // A person's notes survive, and a tick on unlanded work is reverted.
  spec.body = `${spec.body!.replace("- [ ] `generate`", "- [x] `generate`")}\r\n\r\nNotes from a person.`;
  runPass(c, true);
  assert.equal(lines()[1], "- [ ] `generate` Generate unions");
  assert.match(spec.body!, /\r\n\r\nNotes from a person\.$/);
  // A merge without its required checks is not a verified landing.
  Object.assign(hub.pulls.get(branch("design"))!, {
    merged: now,
    contained: true,
    commit: "merged-design",
    open: false,
  });
  runPass(c, true);
  assert.match(lines()[0], /^- \[ \] `design`/);
  hub.pulls.get(branch("design"))!.missing = [];
  runPass(c, true);
  assert.equal(lines()[0], "- [x] `design` Define union mapping (#11)");
  // Unticking a landed task is reverted on the next pass.
  spec.body = spec.body!.replace("- [x] `design`", "- [ ] `design`");
  runPass(c, true);
  assert.equal(lines()[0], "- [x] `design` Define union mapping (#11)");
  hub.issueWrites = [];
  runPass(c, true);
  assert.ok(!hub.issueWrites.includes(`body #${spec.number}`));
});

test("two passes with no GitHub changes in between edit no comment", () => {
  const { c, hub } = setup();
  c.scheduled = true;
  const [assignment] = runPass(c, true).assignments;
  hub.pulls.set(assignment.branch, pull("design", { missing: ["test"] }));
  c.now = atMinute(5);
  runPass(c, true);
  const writes = hub.writes,
    bodies = hub.comments.map((n) => n.body);
  for (const minute of [10, 15]) {
    c.now = atMinute(minute);
    assert.ok(runPass(c, true).rows.every((r) => r.phase.until > c.now));
  }
  assert.equal(hub.writes, writes);
  assert.deepEqual(
    hub.comments.map((n) => n.body),
    bodies,
  );
  for (const { body } of hub.stateComments())
    assert.doesNotMatch(body, /"until"/);
});

test("an unattended epic edits its heartbeat at most once an hour", () => {
  const { c, hub } = setup();
  c.scheduled = true;
  const [assignment] = runPass(c, true).assignments;
  hub.pulls.set(assignment.branch, pull("design", { missing: ["test"] }));
  const beats: string[] = [];
  for (let minute = 0; minute <= 125; minute += 5) {
    c.now = atMinute(minute);
    runPass(c, true);
    const spec = hub.tickets.find((t) => t.body?.includes("avoozl-spec:"))!,
      [epic] = hub.stateComments(spec.number),
      beat = parseState<{ heartbeat?: string }>(epic.body)?.heartbeat;
    if (beat && beat !== beats.at(-1)) beats.push(beat);
  }
  assert.deepEqual(beats, [atMinute(0), atMinute(60), atMinute(120)]);
  const last = c.ledger.read().state.heartbeat;
  assert.equal(last, atMinute(120));
  assert.equal(heartbeat(last, atMinute(239), settings).overdue, false);
  assert.equal(heartbeat(last, atMinute(240), settings).overdue, true);
  assert.equal(heartbeat(undefined, now, settings).overdue, true);
  assert.equal(
    heartbeat(last, atMinute(240), { unattended: false }).overdue,
    false,
  );
});

test("a state containing -- stays inside its HTML comment", () => {
  const { c, hub } = setup();
  runPass(c, true);
  const snap = c.ledger.read(),
    state = structuredClone(snap.state),
    tricky = "a--b --> <!-- c-";
  state.tasks.design.attempt!.session = tricky;
  state.freeze = { [tricky]: tricky };
  c.ledger.save(snap, state, "base");
  for (const { body } of hub.stateComments()) {
    const block = body.slice(body.indexOf("<!--"));
    assert.equal(block.indexOf("-->"), block.length - 3);
    assert.equal(block.lastIndexOf("<!--"), 0);
  }
  const back = c.ledger.read().state;
  assert.equal(back.tasks.design.attempt?.session, tricky);
  assert.deepEqual(back.freeze, { [tricky]: tricky });
  assert.deepEqual(parseState(stateBlock({ n: -1, s: tricky })), {
    n: -1,
    s: tricky,
  });
});

test("an oversized task state drops old wait history and keeps claims, attempts and landings", () => {
  const { c, hub } = setup();
  runPass(c, true);
  const snap = c.ledger.read(),
    state = structuredClone(snap.state),
    design = state.tasks.design;
  design.history = Array.from({ length: 2000 }, (_, i) => ({
    kind: "checks",
    since: atMinute(i),
    end: atMinute(i + 1),
  }));
  design.finished = {
    task: "design",
    repository: slug,
    head: "head-design",
    commit: "landed",
    url: `https://github.com/${slug}/pull/12`,
    at: now,
  };
  c.ledger.save(snap, state, "base");
  const body = hub.stateComments(design.issue)[0].body;
  assert.ok(body.length <= stateLimit);
  const kept = c.ledger.read().state.tasks.design;
  assert.ok(kept.history!.length > 0 && kept.history!.length < 2000);
  assert.deepEqual(kept.history!.at(-1), design.history.at(-1));
  assert.notDeepEqual(kept.history![0], design.history[0]);
  assert.deepEqual(kept.attempt, design.attempt);
  assert.deepEqual(kept.finished, design.finished);
  assert.deepEqual(kept.incidents, design.incidents);
});

test("a runner detail, an error message and a task title never reach a state comment, and status still shows the detail", () => {
  const { c, hub } = setup();
  delete c.session;
  const detail = "Waiting on the mapping review in the private channel.",
    lookups: string[] = [];
  c.worker = {
    call(operation, assignment, run) {
      if (operation === "lookup") lookups.push(run!);
      return { state: "accepted", id: `run-${assignment.task}`, detail };
    },
  };
  const first = runPass(c, true);
  assert.equal(first.rows[0].phase.next, detail);
  const observe = hub.observe;
  hub.observe = () => {
    throw Error("Token leak in a GitHub error");
  };
  const failed = runPass(c, true);
  assert.equal(failed.rows[0].phase.kind, "configuration");
  assert.equal(failed.rows[0].phase.next, "Token leak in a GitHub error");
  hub.observe = observe;
  const title = c.plan.tasks.find((t) => t.id === "design")!.title;
  assert.ok(hub.stateComments().length);
  for (const { body } of hub.stateComments()) {
    assert.doesNotMatch(body, /private channel|Token leak|Review the mapping/);
    assert.ok(!body.includes(title));
  }
  lookups.length = 0;
  const status = runPass(c, false);
  assert.equal(status.rows[0].phase.next, detail);
  assert.deepEqual(lookups, ["run-design"]);
  assert.equal(status.assignments.length, 0);
});

test("a write with a disallowed field fails before any GitHub call and the pass names the field", () => {
  const { c, hub } = setup();
  delete c.session;
  c.worker = {
    call: () => ({ state: "accepted", id: "run-1\nThe runner wrote prose." }),
  };
  const writes = hub.writes,
    report = runPass(c, true),
    refused = report.waits.find((w) => w.phase.kind === "configuration");
  assert.equal(refused?.task, "tasks.design.attempt.run");
  assert.match(refused!.phase.next, /tasks\.design\.attempt\.run/);
  assert.equal(refused!.notice, "configuration");
  assert.equal(report.done, false);
  assert.equal(c.ledger.read().state.tasks.design.attempt?.run, undefined);
  assert.ok(hub.writes > writes);
  const snap = c.ledger.read(),
    after = hub.comments.map((n) => n.body);
  const offline = () => {
    throw Error("GitHub was called");
  };
  hub.api = offline;
  hub.list = offline;
  hub.trackingIssue = offline;
  assert.throws(
    () =>
      c.ledger.save(
        snap,
        { ...snap.state, note: "free text" } as typeof snap.state,
        "base",
      ),
    (e: unknown) => e instanceof StoredField && e.field === "note",
  );
  assert.deepEqual(
    hub.comments.map((n) => n.body),
    after,
  );
});

test("one failed repair opens one incident and read-only passes leave Git untouched", () => {
  const { c, hub } = setup();
  const untouched = hub.writes;
  runPass(c, false);
  assert.equal(hub.writes, untouched);
  runPass(c, true);
  const pr = pull("design", { failed: ["test"] });
  hub.pulls.set(branch("design"), pr);
  runPass(c, true);
  pr.head = "repair-head";
  const row = runPass(c, true).rows[0];
  assert.equal(row.phase.kind, "repair-failed");
  assert.match(row.phase.next, /head-design and repair-head/);
  runPass(c, true);
  assert.equal(hub.notices.length, 1);
});

test("cycling CI and base updates alert on one PR and clear on recovery", () => {
  const { c, hub } = setup();
  const [assignment] = runPass(c, true).assignments;
  const pr = pull("design", { missing: ["test"] });
  hub.pulls.set(assignment.branch, pr);
  const observe = (minute: number, write = true) => {
    c.now = atMinute(minute);
    return runPass(c, write).rows[0];
  };
  assert.equal(observe(0).phase.kind, "checks");
  pr.incorporated = false;
  assert.equal(observe(16).phase.kind, "base-update");
  Object.assign(pr, { head: "new-base", incorporated: true });
  assert.equal(observe(25).phase.kind, "checks");
  assert.equal(observe(34).notice, null);
  const sha = c.ledger.read().sha;
  const slow = observe(35, false);
  assert.equal(
    slow.notice,
    `PR stalled across phase or head changes since ${atMinute(0)}`,
  );
  assert.equal(slow.pullUrl, pr.url);
  assert.equal(slow.claim?.attempt, assignment.attempt);
  assert.equal(c.ledger.read().sha, sha);
  assert.equal(hub.notices.length, 0);
  observe(40);
  observe(41);
  assert.equal(hub.notices.length, 1);
  assert.ok(hub.notices[0].body.includes(slow.notice));
  Object.assign(pr, { missing: [], failed: ["test"] });
  const repair = observe(42);
  assert.equal(repair.phase.kind, "repair");
  assert.equal(repair.claim?.attempt, assignment.attempt);
  Object.assign(pr, { head: "fixed", failed: [], reviewed: false });
  assert.equal(observe(43).phase.kind, "human-review");
  assert.match(hub.notices[0].body, /cleared/);
  Object.assign(pr, { missing: ["test"], head: "after-review" });
  assert.equal(observe(120).notice, null);
  handoff(c, "pause");
  c.now = atMinute(240);
  handoff(c, "resume");
  pr.head = "after-pause";
  assert.equal(observe(241).notice, null);
  Object.assign(pr, {
    missing: [],
    reviewed: true,
    open: false,
    merged: atMinute(242),
    contained: true,
    commit: "landed",
  });
  assert.equal(observe(243).artifact?.commit, "landed");
  assert.equal(hub.notices.length, 1);
});
