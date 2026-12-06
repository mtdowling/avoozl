import { handoff } from "../src/handoff.ts";
import { test } from "node:test";
import assert from "node:assert/strict";
import { compile, revision } from "../src/plan.ts";
import { runPass } from "../src/pass.ts";
import {
  Contention,
  Ledger,
  parseState,
  stateBlock,
  stateLimit,
} from "../src/state.ts";
import { heartbeat } from "../src/health.ts";
import { StoredField, landedShape, storable } from "../src/stored.ts";
import {
  slug,
  now,
  atMinute,
  settings,
  setup,
  folder,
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

const child = {
  ...folder,
  name: "child",
  files: {
    "child.md":
      "# Child\n## Tasks\n- [ ] `implement` Implement it\n  - It passes.\n",
  },
};
// The root spec `mapping` links the child spec `child`.
function nested() {
  const parent = {
      ...folder,
      files: {
        "mapping.md":
          "---\nrepo: sdk\n---\n# Mapping\n## Tasks\n- [ ] `write` Write component design\n  - A reviewer can read it.\n- [ ] `execute` Execute [child](child.md)\n",
      },
    },
    made = setup(parent);
  made.c.plan = compile("mapping", [parent, child]);
  assert.deepEqual(made.c.plan.diagnostics, []);
  made.c.approvals.child = {
    ...made.c.approvals.mapping!,
    revision: revision(child),
  };
  made.c.policy = { ...settings, tasks: {} };
  return made;
}
/** The tasks each state comment holds, in comment order. */
const packed = (hub: ReturnType<typeof setup>["hub"], issue?: number) =>
  hub
    .stateComments(issue)
    .map((n) => parseState<{ spec?: string; tasks: object }>(n.body)!)
    .filter((r) => r.spec)
    .map((r) => Object.keys(r.tasks));

test("IS1.1, IS1.2, IS1.5: a pass on a fresh epic opens one issue per spec, none per task, and no avoozl-run branch", () => {
  const { c, hub } = nested();
  runPass(c, true);
  hub.pulls.set(
    branch("write"),
    pull("write", { merged: now, contained: true, commit: "landed" }),
  );
  runPass(c, true);
  runPass(c, true);
  const marked = (spec: string) =>
    hub.tickets.filter((t) =>
      t.body?.split("\n").includes(`<!-- avoozl-spec:${spec} -->`),
    );
  assert.equal(marked("mapping").length, 1);
  assert.equal(marked("child").length, 1);
  assert.equal(hub.tickets.length, 2);
  assert.ok(!hub.tickets.some((t) => t.body?.includes("avoozl-task:")));
  assert.deepEqual(
    [...hub.branches.keys()].filter(
      (b) => b.startsWith("avoozl-run") || b.startsWith("avoozl-lease/"),
    ),
    [],
  );
  const [root] = marked("mapping"),
    [sub] = marked("child");
  // The epic comment and the root spec's tasks sit on the root spec issue;
  // the child spec's tasks sit on the child spec issue.
  assert.deepEqual(packed(hub, root.number), [["write"]]);
  assert.deepEqual(packed(hub, sub.number), [["implement"]]);
  const state = c.ledger.read().state;
  assert.equal(state.tasks.write.finished?.commit, "landed");
  assert.ok(state.tasks.implement.attempt);
  assert.deepEqual(new Ledger(hub, slug, "mapping").read().state, state);
  for (const t of Object.values(state.tasks)) assert.equal(t.issue, undefined);
});

test("IS1.1: no pass calls the sub-issue API", () => {
  const { c, hub } = nested();
  const calls: string[] = [],
    api = hub.api.bind(hub);
  hub.api = <T>(endpoint: string, method?: string, input?: unknown): T => {
    calls.push(`${method ?? "GET"} ${endpoint} ${JSON.stringify(input)}`);
    return api<T>(endpoint, method, input);
  };
  runPass(c, true);
  runPass(c, true);
  assert.ok(calls.length);
  assert.deepEqual(
    calls.filter((x) => /sub_issue|parentIssueId|graphql/i.test(x)),
    [],
  );
});

test("IS1.3: a spec's task states share state comments in task ID order, and a change to one task edits one comment", () => {
  const { c, hub } = setup();
  runPass(c, true);
  const snap = c.ledger.read(),
    state = structuredClone(snap.state);
  // Each task's history fills a bit more than a third of a comment.
  for (const id of ["design", "fixtures", "generate", "release"])
    (state.tasks[id] ??= {}).history = Array.from({ length: 250 }, (_, i) => ({
      kind: "checks",
      since: atMinute(i),
      end: atMinute(i + 1),
    }));
  c.ledger.save(snap, state, "base");
  const spec = hub.tickets[0].number,
    groups = packed(hub, spec);
  assert.deepEqual(groups, [
    ["design", "fixtures"],
    ["generate", "release"],
  ]);
  for (const n of hub.stateComments(spec))
    assert.ok(n.body.length <= stateLimit);
  assert.equal(JSON.stringify(c.ledger.read().state), JSON.stringify(state));
  // One task's change rewrites only the comment that holds it.
  const before = c.ledger.read(),
    changed = structuredClone(before.state),
    bodies = hub.comments.map((n) => n.body),
    writes = hub.writes;
  changed.tasks.generate.humanMs = 5;
  c.ledger.save(before, changed, "base");
  assert.equal(hub.writes, writes + 1);
  const edited = hub.comments.filter((n, i) => n.body !== bodies[i]);
  assert.equal(edited.length, 1);
  assert.deepEqual(
    Object.keys(parseState<{ tasks: object }>(edited[0].body)!.tasks),
    ["generate", "release"],
  );
  assert.deepEqual(packed(hub, spec), groups);
});

test("IS1.4: each state comment shows a readable summary and parses back to the same state", () => {
  const { c, hub } = setup();
  runPass(c, true);
  hub.pulls.set(
    branch("design"),
    pull("design", { merged: now, contained: true, commit: "landed" }),
  );
  runPass(c, true);
  runPass(c, true);
  const spec = hub.tickets[0].number,
    state = c.ledger.read().state,
    [epic, tasks, ...rest] = hub.stateComments(spec);
  assert.deepEqual(rest, []);
  assert.match(
    epic.body,
    /^\(from Avoozl bot\)\n\n\*\*Avoozl state\*\* for epic `mapping`: 4 tasks, 1 landed, 2 claimed\./,
  );
  const summary = tasks.body.slice(0, tasks.body.indexOf("<!--"));
  assert.match(
    summary,
    /^\(from Avoozl bot\)\n\n\*\*Avoozl state\*\* for spec `mapping`:\n- `design`: phase `done`, landed landed\n- `fixtures`: phase `\S+`, attempt `[^`]+`\n/,
  );
  assert.deepEqual(parseState(tasks.body), {
    version: 1,
    epic: "mapping",
    spec: "mapping",
    tasks: Object.fromEntries(
      Object.keys(state.tasks)
        .sort()
        .map((id) => [id, state.tasks[id]]),
    ),
  });
  assert.deepEqual(parseState<{ tasks: object }>(epic.body)!.tasks, {});
});

test("IS1.2: a task state saved on its own task issue before IS1 moves onto the spec issue", () => {
  const { c, hub } = setup();
  runPass(c, true);
  const spec = hub.tickets[0].number,
    design = c.ledger.read().state.tasks.design,
    [epic, tasks] = hub.stateComments(spec);
  // Rewrite the state into its pre-IS1 form: the epic comment names the
  // task issue, which holds the task's state.
  const legacy = hub.openIssue(slug, "Old task issue", "", []).number,
    record = parseState<{ tasks: object }>(epic.body)!;
  hub.comments = hub.comments.filter((n) => n !== tasks);
  epic.body = stateBlock({ ...record, tasks: { design: { issue: legacy } } });
  hub.post(
    legacy,
    stateBlock({ version: 1, epic: "mapping", task: "design", state: design }),
  );
  const snap = c.ledger.read();
  assert.deepEqual(snap.state.tasks.design, { ...design, issue: legacy });
  c.ledger.save(snap, snap.state, "base", { design: "mapping" });
  assert.deepEqual(packed(hub, spec), [["design"]]);
  assert.deepEqual(c.ledger.read().state.tasks.design, {
    ...design,
    issue: legacy,
  });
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

test("IS1.4: a state containing -- stays inside its HTML comment", () => {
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

test("IS1.3: an oversized task state drops old wait history and keeps claims, attempts and landings", () => {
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
  const held = hub.stateComments().filter((n) => n.body.includes("`design`:"));
  assert.equal(held.length, 1);
  assert.ok(held[0].body.length <= stateLimit);
  const kept = c.ledger.read().state.tasks.design;
  assert.ok(kept.history!.length > 0 && kept.history!.length < 2000);
  assert.deepEqual(kept.history!.at(-1), design.history.at(-1));
  assert.notDeepEqual(kept.history![0], design.history[0]);
  // IS11.2: a landed task keeps its claim in the short form.
  assert.equal(kept.attempt?.claimSha, design.attempt?.claimSha);
  assert.deepEqual(kept.attempt, storable(design, landedShape, slug).attempt);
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
