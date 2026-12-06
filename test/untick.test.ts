import assert from "node:assert/strict";
import test from "node:test";
import { runPass, type Context } from "../src/pass.ts";
import { git, Source } from "../src/source.ts";
import {
  atMinute,
  branch,
  designRow as design,
  markdown,
  mergeDesign,
  pull,
  settings,
  setup,
  specRepo,
} from "./epic-fixtures.ts";

// A pass where `design` landed at `now`, then had its box read as open.
function landed() {
  const { c, hub } = setup();
  c.policy = {
    ...settings,
    progress: "pull",
    tasks: { design: { landing: "auto" } },
  };
  mergeDesign(c, hub);
  assert.equal(runPass(c, true).rows[0].phase.kind, "done");
  return { c, hub };
}
const untick = (c: Context, at: string) => {
  c.unticked = { design: { commit: "0123456789untick", at } };
};

test("a box unticked after its landing reopens the task once", () => {
  const { c, hub } = landed();
  // The base moved past the merged PR, so a new claim's lookup skips it.
  hub.unrelated.add("head-design");
  untick(c, atMinute(5));
  const read = runPass(c, false);
  assert.equal(design(read).phase.kind, "ready");
  assert.match(design(read).phase.next, /Reopen on a writing pass: 012345678/);
  const first = runPass(c, true);
  assert.notEqual(design(first).phase.kind, "done");
  assert.deepEqual(
    first.actions.filter((a) => a.startsWith("Reopened")),
    ["Reopened design, unticked in 012345678"],
  );
  assert.deepEqual(
    first.assignments.map((a) => a.task),
    ["design"],
  );
  const { state } = c.ledger.read();
  assert.equal(state.tasks.design.finished, undefined);
  assert.equal(state.tasks.design.issue, undefined);
  // The old claim's merged PR does not bring the landing back.
  const again = runPass(c, true);
  assert.notEqual(design(again).phase.kind, "done");
  assert.equal(again.actions.filter((a) => a.startsWith("Reopened")).length, 0);
  // IS5.3: the spent claim is recorded as released, once.
  const gone = c.ledger.read().state.tasks.design.released;
  assert.deepEqual([gone?.generation, gone?.reason], [1, "reopened"]);
  // The redo lands after the untick, and its box lags as usual.
  const claimed = c.ledger.read().state.tasks.design.attempt!.assignment;
  hub.clock = atMinute(10);
  hub.pulls.set(
    claimed.branch,
    pull("design", {
      number: 12,
      head: "head-redo",
      merged: atMinute(10),
      contained: true,
      commit: "merged-redo",
      open: false,
    }),
  );
  const redone = runPass(c, true);
  assert.equal(design(redone).phase.kind, "done");
  assert.equal(design(redone).artifact?.commit, "merged-redo");
  // Its tick after the redo is a normal tick.
  delete c.unticked;
  c.plan.tasks.find((t) => t.id === "design")!.checked = true;
  assert.equal(design(runPass(c, true)).phase.kind, "done");
});

test("a box still open from before the landing leaves the task done", () => {
  const { c } = landed();
  untick(c, atMinute(-5));
  const r = runPass(c, true);
  assert.equal(design(r).phase.kind, "done");
  assert.ok(c.ledger.read().state.tasks.design.finished);
  delete c.unticked;
  assert.equal(design(runPass(c, true)).phase.kind, "done");
});

// `design` reopened by an untick with its spent claim's ref left and no
// release recorded, and the base moved past its merged PR.
function reopenedUnreleased() {
  const { c, hub } = landed();
  const spent = c.ledger.read().state.tasks.design.attempt!.claimSha!;
  untick(c, atMinute(5));
  const session = c.session;
  delete c.session;
  runPass(c, true);
  c.session = session;
  hub.claimRefs.set("refs/avoozl/claims/mapping/design/1", spent);
  const snap = c.ledger.read();
  delete snap.state.tasks.design.released;
  c.ledger.save(snap, snap.state);
  hub.branches.delete(branch("design"));
  hub.branches.set("main", "moved");
  hub.commits.set("moved", { ...hub.commits.get("base")!, sha: "moved" });
  c.tip = "moved";
  hub.compare = (_r, ancestor, tip) =>
    !(tip === "head-design" && ancestor === "moved");
  return { c, hub };
}
const claimLines = (hub: ReturnType<typeof landed>["hub"]) => [
  ...hub.claimRefs,
];

test("a reopened task claims afresh past its spent, unreleased claim", () => {
  const { c, hub } = reopenedUnreleased();
  assert.equal(c.ledger.read().state.tasks.design.finished, undefined);
  const r = runPass(c, true);
  assert.equal(design(r).phase.kind, "running");
  assert.deepEqual(
    r.assignments.map((a) => a.task),
    ["design"],
  );
  assert.equal(r.assignments[0].start, "moved");
  // IS5.3, IS5.8: the spent claim is released and its ref deleted.
  assert.deepEqual(
    hub.liveClaims.filter((x) => x.startsWith("design/")),
    ["design/2"],
  );
  const gone = c.ledger.read().state.tasks.design.released;
  assert.deepEqual([gone?.generation, gone?.reason], [1, "reopened"]);
});

test("a reopened task never takes a live claim with no merged PR", () => {
  const { c, hub } = reopenedUnreleased();
  // Another session claims the reopened task and opens its PR.
  runPass({ ...c, session: "two" }, true);
  const snap = c.ledger.read(),
    live = snap.state.tasks.design.attempt!.assignment;
  hub.pulls.set(
    live.branch,
    pull("design", { number: 12, head: "head-live", open: true }),
  );
  // This session can't see that session's attempt, only its claim.
  delete snap.state.tasks.design.attempt;
  c.ledger.save(snap, snap.state);
  hub.branches.delete(live.branch);
  const before = claimLines(hub),
    r = runPass(c, true);
  assert.equal(design(r).phase.kind, "conflict");
  assert.deepEqual(r.assignments, []);
  assert.deepEqual(claimLines(hub), before);
});

test("the newest commit that unticked a box is read from the spec's history", (t) => {
  const { root, commit } = specRepo(t, "untick"),
    ticked = markdown.replace("[ ] `design`", "[x] `design`");
  commit(markdown);
  commit(ticked);
  commit(markdown);
  commit(ticked);
  const unticked = commit(markdown),
    tip = commit(markdown.replace("Review the mapping.", "Review it."));
  const found = new Source(root, "specs").unticks(
    tip,
    "mapping",
    new Set(["design", "generate"]),
  );
  assert.deepEqual(Object.keys(found), ["design"]);
  assert.equal(found.design.commit, unticked);
  assert.equal(
    found.design.at,
    git(root, ["show", "-s", "--format=%cI", unticked]).trim(),
  );
});
