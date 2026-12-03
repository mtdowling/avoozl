import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { runPass, type Context } from "../src/pass.ts";
import { git, Source } from "../src/source.ts";
import {
  atMinute,
  branch,
  markdown,
  now,
  pull,
  settings,
  setup,
} from "./epic-fixtures.ts";

// A pass where `design` landed at `now`, then had its box read as open.
function landed() {
  const { c, hub } = setup();
  c.policy = {
    ...settings,
    progress: "pull",
    tasks: { design: { landing: "auto" } },
  };
  runPass(c, true);
  hub.pulls.set(
    branch("design"),
    pull("design", {
      merged: now,
      contained: true,
      commit: "merged-design",
      open: false,
    }),
  );
  assert.equal(runPass(c, true).rows[0].phase.kind, "done");
  return { c, hub };
}
const design = (r: ReturnType<typeof runPass>) =>
  r.rows.find((row) => row.task === "design")!;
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
  assert.equal(state.tasks.design.issueClosed, undefined);
  assert.equal(hub.tickets[state.tasks.design.issue! - 1].state, "open");
  // The old claim's merged PR does not bring the landing back.
  const again = runPass(c, true);
  assert.notEqual(design(again).phase.kind, "done");
  assert.equal(again.actions.filter((a) => a.startsWith("Reopened")).length, 0);
  assert.equal(
    hub.comments.filter((n) => n.body.startsWith("Released `design`")).length,
    1,
  );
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

function specRepo(t: TestContext) {
  const root = mkdtempSync(join(tmpdir(), "avoozl-untick-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  git(root, ["init", "-q", "-b", "main"]);
  git(root, ["config", "user.name", "Tester"]);
  git(root, ["config", "user.email", "tester@example.invalid"]);
  mkdirSync(join(root, "specs"));
  const commit = (text: string) => {
    writeFileSync(join(root, "specs/mapping.md"), text);
    git(root, ["add", "."]);
    git(root, ["commit", "-qm", "Edit"]);
    return git(root, ["rev-parse", "HEAD"]).trim();
  };
  return { root, commit };
}

test("the newest commit that unticked a box is read from the spec's history", (t) => {
  const { root, commit } = specRepo(t),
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
