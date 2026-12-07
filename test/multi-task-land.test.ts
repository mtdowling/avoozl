import assert from "node:assert/strict";
import test from "node:test";
import { runPass, type Context } from "../src/pass.ts";
import { bind, fromRow, type Pull } from "../src/gate.ts";
import type { PullFact } from "../src/github.ts";
import { atMinute, branch, pull, setup, slug } from "./epic-fixtures.ts";
import { StackForge, stackable, stackOf, url } from "./stack-fixtures.ts";
import {
  body,
  claimed,
  ids,
  land,
  leaf,
  parser,
  row,
  rules,
  spec,
} from "./set-fixtures.ts";

// MT9, MT10, §D6, §D7: `p-read` leads a set of the four leaves of one list,
// and its worker's PR #21 lists them.

/** The gate's binding of PR `pr` in pass `r`, and the state it posts. */
function gated(r: ReturnType<typeof runPass>, pr: PullFact, c: Context) {
  const shaped = {
    number: pr.number,
    state: "open",
    draft: false,
    html_url: pr.url,
    head: { ref: pr.branch, sha: pr.head },
    base: { ref: "main" },
    user: { login: "driver" },
  } as Pull;
  const found = bind(
    [{ report: r, state: c.ledger.read().state }],
    shaped,
    c.policy.repositories.sdk,
  )!;
  return { task: found.task, state: fromRow(found.row!)[0] };
}

test("MT9.1, MT9.4: a set's PR with a member's claim ref gone doesn't land, and the gate binds it to the lead's row", () => {
  const { c, hub, pr, tasks } = claimed();
  pr.missing = [];
  hub.dropClaim("p-name");
  // A read-only pass can't claim p-name again, so the set doesn't land.
  const r = runPass({ ...c, now: atMinute(2) }, false);
  assert.notEqual(row(r, "p-read").phase.kind, "landing");
  assert.deepEqual(gated(r, pr, c), { task: "p-read", state: "failure" });
  // Another attempt holds it on a writing pass: still no landing.
  hub.claimElsewhere("p-name", 2, { lead: "z", leadGeneration: 1 });
  const w = runPass({ ...c, now: atMinute(3) }, true);
  assert.equal(row(w, "p-read").phase.kind, "repair");
  assert.equal(pr.merged, null);
  assert.ok(!pr.autoMerge);
  assert.equal(gated(w, pr, c).task, "p-read");
  for (const id of ids) assert.equal(tasks()[id].finished, undefined, id);
});

test("MT9.1, MT9.4: a set's PR with a member stopped doesn't land, and the gate binds it to the lead's row", () => {
  const { c, hub, pr, tasks } = claimed();
  pr.missing = [];
  hub.command(1, "/avoozl stop p-out", "alice");
  for (const minute of [2, 3]) {
    const r = runPass({ ...c, now: atMinute(minute) }, true);
    for (const id of ids) assert.equal(row(r, id).phase.kind, "paused", id);
    assert.deepEqual(gated(r, pr, c), { task: "p-read", state: "failure" });
  }
  assert.equal(pr.merged, null);
  for (const id of ids) assert.equal(tasks()[id].finished, undefined, id);
  // Once every claim holds and nothing is stopped, the lead's row lands
  // and every member's row shows it.
  hub.command(1, "/avoozl resume p-out", "alice");
  runPass({ ...c, now: atMinute(4) }, true);
  const r = runPass({ ...c, now: atMinute(5) }, false);
  for (const id of ids) {
    assert.equal(row(r, id).phase.kind, "landing", id);
    assert.equal(row(r, id).pullUrl, pr.url, id);
  }
  assert.deepEqual(gated(r, pr, c), { task: "p-read", state: "success" });
  land(c, pr, 6);
  for (const id of ids) assert.ok(tasks()[id].finished, id);
});

test("MT9.2, MT9.3, MT9.5: a squash merge gives each listed task a receipt with the same merge commit in one state write, deletes every claim ref, and the checklist shows the PR on each line", () => {
  const { c, hub, pr, tasks } = claimed(parser, rules({ method: "squash" }));
  const saves: string[][] = [];
  const save = c.ledger.save.bind(c.ledger);
  c.ledger.save = (snap, next) => {
    saves.push(ids.filter((id) => next.tasks[id]?.finished));
    return save(snap, next);
  };
  const before = runPass({ ...c, now: atMinute(1) }, true);
  for (const id of ids) assert.equal(row(before, id).pullUrl, pr.url, id);
  const lines = () =>
    hub.tickets[0].body!.split("\n").filter((l) => l.startsWith("- ["));
  for (const id of ids)
    assert.ok(
      lines().some(
        (l) =>
          l.includes(`\`${id}\``) &&
          l.endsWith("(#21)") &&
          l.includes("claimed by @driver"),
      ),
      `${id}: ${lines().join("\n")}`,
    );
  const r = land(c, pr, 2);
  const t = tasks();
  for (const id of ids) {
    assert.equal(row(r, id).phase.kind, "done", id);
    assert.equal(t[id].finished!.commit, "landed-head-p-read", id);
    assert.equal(t[id].finished!.head, pr.head, id);
    assert.equal(t[id].finished!.url, pr.url, id);
    assert.equal(t[id].finished!.task, id, id);
  }
  // No state write holds some of the set's receipts and not the rest.
  assert.ok(saves.every((s) => s.length === 0 || s.length === ids.length));
  assert.ok(saves.some((s) => s.length === ids.length));
  assert.deepEqual(hub.liveClaims, []);
  for (const id of ids)
    assert.ok(
      lines().some(
        (l) => l.startsWith(`- [x] \`${id}\``) && l.endsWith("(#21)"),
      ),
      `${id}: ${lines().join("\n")}`,
    );
});

test("MT9.3: a set merged after its body dropped p-name gives receipts to the tasks the body lists and releases p-name dropped", () => {
  const { c, hub, pr, tasks } = claimed();
  // The worker drops p-name and p-out from the body, and GitHub merges the
  // green PR before any pass reads the change.
  pr.body = body(["p-read", "p-report"]);
  pr.missing = [];
  hub.merge(c.policy.repositories.sdk, pr);
  pr.merged = atMinute(2);
  const r = runPass({ ...c, now: atMinute(3) }, true);
  const t = tasks();
  for (const id of ["p-read", "p-report"]) {
    assert.equal(row(r, id).phase.kind, "done", id);
    assert.equal(t[id].finished!.commit, "landed-head-p-read", id);
  }
  for (const id of ["p-name", "p-out"]) {
    assert.equal(t[id].finished, undefined, id);
    assert.equal(t[id].released!.reason, "dropped", id);
    assert.notEqual(row(r, id).phase.kind, "done", id);
  }
  // Every claim of the set is gone, and p-name then leads a set of its own
  // on its own branch.
  assert.deepEqual(hub.liveClaims, ["p-name/2", "p-out/2"]);
  assert.equal(t["p-name"].attempt!.assignment.branch, branch("p-name"));
});

test("MT9.3: a set whose branch was deleted after its merge recovers every member's landing", () => {
  const { c, hub, pr, tasks } = claimed();
  pr.missing = [];
  hub.merge(c.policy.repositories.sdk, pr);
  pr.merged = atMinute(2);
  hub.branches.delete(branch("p-read"));
  const r = runPass({ ...c, now: atMinute(3) }, true);
  for (const id of ids) {
    assert.equal(
      row(r, id).phase.kind,
      "done",
      `${id}: ${row(r, id).phase.next}`,
    );
    assert.equal(tasks()[id].finished!.commit, "landed-head-p-read", id);
  }
});

/** Drops every task's stored state, as a pass that never saw the set. */
function forget(c: Context) {
  const snap = c.ledger.read(),
    next = structuredClone(snap.state);
  next.tasks = {};
  c.ledger.save(snap, next);
}

test("MT9.3: a set whose stored attempts are gone recovers every member's landing from the branch its claim records, after that branch is deleted", () => {
  const { c, hub, pr, tasks } = claimed();
  pr.missing = [];
  hub.merge(c.policy.repositories.sdk, pr);
  pr.merged = atMinute(2);
  hub.branches.delete(branch("p-read"));
  forget(c);
  const r = runPass({ ...c, now: atMinute(3) }, true);
  for (const id of ids) {
    assert.equal(
      row(r, id).phase.kind,
      "done",
      `${id}: ${row(r, id).phase.next}`,
    );
    assert.equal(tasks()[id].finished!.commit, "landed-head-p-read", id);
  }
});

test("MT9.3: a recovery leaves out a member the merged body doesn't list", () => {
  const { c, hub, pr } = claimed();
  pr.body = body(["p-read", "p-report"]);
  pr.missing = [];
  hub.merge(c.policy.repositories.sdk, pr);
  pr.merged = atMinute(2);
  hub.branches.delete(branch("p-read"));
  forget(c);
  const r = runPass({ ...c, now: atMinute(3) }, true);
  const t = c.ledger.read().state.tasks;
  for (const id of ["p-read", "p-report"])
    assert.equal(row(r, id).phase.kind, "done", id);
  for (const id of ["p-name", "p-out"]) {
    assert.notEqual(row(r, id).phase.kind, "done", id);
    assert.equal(t[id]?.finished, undefined, id);
  }
  // p-name is released dropped, with no branch or start, and its next claim
  // takes its own branch.
  assert.equal(t["p-name"].released!.reason, "dropped");
  assert.equal(t["p-name"].released!.branch, undefined);
  assert.equal(t["p-name"].released!.start, undefined);
  runPass({ ...c, now: atMinute(4) }, true);
  assert.equal(
    c.ledger.read().state.tasks["p-name"].attempt!.assignment.branch,
    branch("p-name"),
  );
});

test("MT9.8: --only naming a member selects the whole set", () => {
  const { c, pr, tasks } = claimed();
  pr.missing = [];
  const off = runPass({ ...c, only: ["p-out"], now: atMinute(2) }, true);
  assert.ok(pr.merged, row(off, "p-read").phase.next);
  runPass({ ...c, only: ["p-out"], now: atMinute(3) }, true);
  for (const id of ids) assert.ok(tasks()[id].finished, id);
  // An unclaimed lead isn't selected by its next sibling.
  const other = setup(spec(parser));
  other.c.policy = rules();
  const r = runPass({ ...other.c, only: ["p-report"] }, true);
  assert.equal(row(r, "p-read").phase.kind, "ready");
  assert.equal(other.c.ledger.read().state.tasks["p-read"]?.attempt, undefined);
});

test("MT9.8: --land naming a member lands the whole set from a laptop session", () => {
  for (const [land, merges] of [
    ["p-name", true],
    ["p-read", true],
    ["other", false],
  ] as const) {
    const { c, hub } = setup(spec(parser));
    c.policy = rules();
    c.land = land;
    runPass(c, true);
    assert.deepEqual(c.ledger.read().state.tasks["p-read"].members, [
      "p-report",
      "p-name",
      "p-out",
    ]);
    const pr = pull("p-read", {
      number: 21,
      url: `https://github.com/${slug}/pull/21`,
      body: body(ids),
    });
    hub.pulls.set(branch("p-read"), pr);
    runPass({ ...c, now: atMinute(2) }, true);
    assert.equal(!!pr.merged, merges, land);
  }
});
