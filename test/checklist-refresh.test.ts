import { test } from "node:test";
import assert from "node:assert/strict";
import { handoff } from "../src/handoff.ts";
import { compile, revision } from "../src/plan.ts";
import { runPass, type Context } from "../src/pass.ts";
import { STOPPED } from "../src/github.ts";
import {
  atMinute,
  branch,
  folder,
  markdown,
  pull,
  setup,
  type Forge,
} from "./epic-fixtures.ts";

// RC1, §D6: the fixture claims `design` and opens its PR, then the owner
// merges a revision that renames `design` to `outline`.
function claimed() {
  const { c, hub } = setup();
  runPass(c, true);
  hub.pulls.set(branch("design"), pull("design", { missing: ["test"] }));
  runPass(c, true);
  assert.equal(
    lines(hub)[0],
    "- [ ] `design` Define union mapping, claimed by @driver (#11)",
  );
  return { c, hub };
}
function renamed(c: Context): Context {
  const next = {
    ...folder,
    files: { "mapping.md": markdown.replace("`design`", "`outline`") },
  };
  return {
    ...c,
    plan: compile(next.name, [next]),
    approvals: {
      mapping: {
        ...c.approvals.mapping!,
        sha: "revised",
        revision: revision(next),
        at: atMinute(5),
      },
    },
  };
}
const lines = (hub: Forge) =>
  (hub.tickets[0].body ?? "").split("\n").filter((l) => l.startsWith("- ["));
// Every GitHub write the fixture counts, except body edits.
const others = (hub: Forge) => ({
  writes: hub.writes,
  comments: hub.comments.map((n) => n.body),
  branches: [...hub.branches],
  merges: [...hub.autoMerges],
  labels: hub.tickets.map((t) => t.labels.map((l) => l.name)),
  state: hub.tickets.map((t) => t.state),
  assignees: hub.tickets.map((t) => t.assignees.map((a) => a.login)),
});
const renamedLines = [
  "- [ ] `outline` Define union mapping",
  "- [ ] `generate` Generate unions",
  "- [ ] `fixtures` Write fixtures",
  "- [ ] `release` Authorize release (**MANUAL**)",
];

test("RC1.1, RC1.5: a writing pass on a paused epic rewrites the checklist to the new ID and writes nothing else", () => {
  const { c, hub } = claimed();
  handoff(c, "pause");
  // With no revision, a paused pass keeps each line's PR and edits nothing.
  hub.issueWrites = [];
  runPass(c, true);
  assert.deepEqual(hub.issueWrites, []);
  const before = others(hub),
    later = renamed(c);
  hub.issueWrites = [];
  const report = runPass(later, true);
  assert.deepEqual(hub.issueWrites, [`body #${hub.tickets[0].number}`]);
  assert.deepEqual(report.actions, [
    `Updated the checklist on #${hub.tickets[0].number}`,
  ]);
  assert.deepEqual(report.assignments, []);
  assert.deepEqual(others(hub), before);
  // The renamed task's old claim shows on no line.
  assert.deepEqual(lines(hub), renamedLines);
  assert.equal(c.ledger.read().state.paused, true);
});

test("RC1.2, RC1.3, RC1.6: --refresh on a running epic edits only spec issue bodies and reports them", () => {
  const { c, hub } = claimed();
  const before = others(hub),
    snap = c.ledger.read(),
    later = renamed(c);
  hub.issueWrites = [];
  const out = handoff(later, "refresh");
  assert.deepEqual(out.refreshed, [hub.tickets[0].number]);
  assert.deepEqual(hub.issueWrites, [`body #${hub.tickets[0].number}`]);
  assert.deepEqual(others(hub), before);
  assert.deepEqual(c.ledger.read(), snap);
  assert.equal(out.paused, false);
  assert.deepEqual(lines(hub), renamedLines);
  // An unchanged task keeps the PR its line shows.
  const { c: kept, hub: same } = claimed();
  same.tickets[0].body = same.tickets[0].body!.replace(
    "Write fixtures",
    "Write the fixtures",
  );
  same.issueWrites = [];
  assert.equal(handoff(kept, "refresh").refreshed?.length, 1);
  assert.equal(
    lines(same)[0],
    "- [ ] `design` Define union mapping, claimed by @driver (#11)",
  );
});

test("RC1.4, RC5.3: a second refresh edits nothing and a stopped spec issue is left alone", () => {
  const { c, hub } = claimed();
  const later = renamed(c);
  handoff(later, "refresh");
  hub.issueWrites = [];
  assert.deepEqual(handoff(later, "refresh").refreshed, []);
  assert.deepEqual(hub.issueWrites, []);

  const { c: other, hub: stopped } = claimed();
  stopped.tickets[0].labels.push({ name: STOPPED });
  const body = stopped.tickets[0].body,
    revised = renamed(other);
  stopped.issueWrites = [];
  assert.deepEqual(handoff(revised, "refresh").refreshed, []);
  runPass(revised, true);
  assert.ok(!stopped.issueWrites.some((w) => w.startsWith("body")));
  assert.equal(stopped.tickets[0].body, body);
});

test("RC1.6: --refresh needs a writer's session or the runner identity", () => {
  const { c, hub } = claimed();
  const later = renamed(c),
    body = hub.tickets[0].body;
  assert.throws(
    () =>
      handoff({ ...later, session: undefined, login: "visitor" }, "refresh"),
    /runner identity/,
  );
  assert.equal(hub.tickets[0].body, body);
  assert.deepEqual(
    handoff({ ...later, session: undefined, scheduled: true }, "refresh")
      .refreshed,
    [hub.tickets[0].number],
  );
});
