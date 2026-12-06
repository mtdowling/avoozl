import assert from "node:assert/strict";
import test from "node:test";
import { runPass, type Context } from "../src/pass.ts";
import {
  atMinute,
  designRow as design,
  mergeDesign,
  revise as reviseSpec,
  settings,
  setup,
} from "./epic-fixtures.ts";

// A pass where `design` landed at `now` under the first approved revision.
function landed() {
  const { c, hub } = setup();
  c.policy = { ...settings, tasks: { design: { landing: "auto" } } };
  mergeDesign(c, hub);
  assert.equal(design(runPass(c, true)).phase.kind, "done");
  return { c, hub };
}
// The owner merges a spec revision that edits the spec's markdown.
const revise = (c: Context, edit: (text: string) => string) =>
  reviseSpec(c, edit, atMinute(5));
const reopened = (r: ReturnType<typeof runPass>) =>
  r.actions.filter((a) => a.startsWith("Reopened"));

test("a revision that changes a landed task's text reopens it once with a fresh claim", () => {
  const { c, hub } = landed();
  // The base moved past the merged PR, so a new claim's lookup skips it.
  hub.unrelated.add("head-design");
  const later = revise(c, (m) =>
    m.replace("Review the mapping.", "Review the mapping twice."),
  );
  const read = runPass(later, false);
  assert.equal(design(read).phase.kind, "ready");
  assert.equal(
    design(read).phase.next,
    "Reopen on a writing pass: its approved text changed.",
  );
  assert.ok(c.ledger.read().state.tasks.design.finished);
  const first = runPass(later, true);
  assert.deepEqual(reopened(first), [
    "Reopened design for its changed task text",
  ]);
  assert.notEqual(design(first).phase.kind, "done");
  assert.deepEqual(
    first.assignments.map((a) => a.task),
    ["design"],
  );
  const { state } = c.ledger.read();
  assert.equal(state.tasks.design.finished, undefined);
  assert.equal(state.tasks.design.attempt?.assignment.generation, 2);
  // IS5.3: the state records the spent claim's release and its reason.
  const gone = () => {
    const r = c.ledger.read().state.tasks.design.released;
    return [r?.generation, r?.reason];
  };
  assert.deepEqual(gone(), [1, "revised"]);
  assert.deepEqual(
    hub.liveClaims.filter((x) => x.startsWith("design/")),
    ["design/2"],
  );
  // Later passes find the fresh claim's text current and reopen nothing.
  for (const write of [true, false]) {
    const again = runPass(later, write);
    assert.deepEqual(reopened(again), []);
    assert.notEqual(design(again).phase.kind, "done");
  }
  assert.deepEqual(gone(), [1, "revised"]);
});

test("a revision that leaves a landed task's own text alone keeps it done", () => {
  const edits: [string, (m: string) => string][] = [
    // Another task's text changed.
    [
      "untouched",
      (m) =>
        m.replace(
          "Fixtures compile.",
          "Fixtures compile.\n    - They run on CI.",
        ),
    ],
    // Only its box changed, beside another task's edit: a progress tick.
    [
      "tick",
      (m) =>
        m
          .replace("[ ] `design`", "[x] `design`")
          .replace("Fixtures compile.", "Fixtures compile on CI."),
    ],
    // Only formatting changed: rewrapped, re-indented, another bullet marker.
    [
      "format",
      (m) =>
        m
          .replace(
            "`design` Define union mapping",
            "`design`  Define  union mapping ",
          )
          .replace("  - Review the mapping.", "  * Review\n    the   mapping."),
    ],
  ];
  for (const [name, edit] of edits) {
    const { c } = landed();
    const later = revise(c, edit);
    for (const write of [true, false]) {
      const pass = runPass(later, write);
      assert.equal(design(pass).phase.kind, "done", name);
      assert.equal(design(pass).artifact?.commit, "merged-design", name);
      assert.deepEqual(reopened(pass), [], name);
    }
    assert.equal(
      c.ledger.read().state.tasks.design.finished?.commit,
      "merged-design",
      name,
    );
  }
});
