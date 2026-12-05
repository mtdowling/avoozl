import { test } from "node:test";
import assert from "node:assert/strict";
import { runPass } from "../src/pass.ts";
import { fromRow } from "../src/gate.ts";
import { policy, target } from "../src/policy.ts";
import type { PullFact, RepairSource } from "../src/github.ts";
import { settings, setup, pull, branch, slug } from "./epic-fixtures.ts";

const lens = "avoozl/lens/correctness",
  pullUrl = `https://github.com/${slug}/pull/11`;
const lensFail = (head: string): RepairSource => ({
  kind: "check",
  name: lens,
  head,
  url: `${pullUrl}#pullrequestreview-${head}`,
});
const ciFail = (head: string): RepairSource => ({
  kind: "check",
  name: "test",
  head,
  url: `https://github.com/${slug}/runs/${head}`,
});

// RL4: design's PR #11 runs the correctness lens for a remote worker that
// counts each repair round it receives.
function capped(over: Record<string, unknown> = {}) {
  const { c, hub } = setup();
  delete c.session;
  const rounds: string[] = [];
  c.worker = {
    call(operation, _a, _run, round) {
      if (operation === "repair") rounds.push(round!.head);
      return { state: "accepted", id: "original" };
    },
  };
  c.policy = policy({
    ...settings,
    lenses: { correctness: "k.md" },
    repositories: {
      sdk: { ...settings.repositories.sdk, lenses: ["correctness"] },
    },
    ...over,
  });
  runPass(c, true);
  const fail = (
    head: string,
    sources = [lensFail(head)],
    over: Partial<PullFact> = {},
  ) => {
    hub.pulls.set(
      branch("design"),
      pull("design", {
        head,
        failed: [...new Set(sources.map((s) => s.name))],
        sources,
        ...over,
      }),
    );
    return runPass(c, true).rows[0];
  };
  return { c, hub, rounds, fail };
}

test("RL4.3: the cap holds a fourth failed lens with a driver row and sends no round", () => {
  const { rounds, fail } = capped();
  for (const head of ["a", "b", "c"])
    assert.equal(fail(head).phase.kind, "repair");
  assert.deepEqual(rounds, ["a", "b", "c"]);
  const row = fail("d");
  assert.equal(row.phase.kind, "review-cap");
  assert.equal(row.phase.owner, settings.runner || "repository writer");
  assert.match(row.phase.next, /used 3 of 3 review rounds/);
  assert.match(row.phase.next, /\/avoozl steer design/);
  assert.match(row.phase.next, /--head d --verdict accept/);
  assert.deepEqual(row.feedback, [lensFail("d")]);
  assert.equal(row.notice, "review-cap");
  assert.deepEqual(rounds, ["a", "b", "c"]);
  // A later pass on the same head stays held and sends nothing.
  assert.equal(fail("d").phase.kind, "review-cap");
  assert.deepEqual(rounds, ["a", "b", "c"]);
});

test("RL4.4: a held head's gate is pending, not green", () => {
  const { c, hub, fail } = capped({
    repositories: {
      sdk: {
        ...settings.repositories.sdk,
        lenses: ["correctness"],
        reviewRounds: 1,
      },
    },
  });
  fail("a");
  // Auto-merge was on for head b, as a pass turns it on for a waiting head.
  const snap = c.ledger.read();
  snap.state.tasks.design.attempt!.armed = {
    head: "b",
    id: "PR_design",
    at: "2026-01-01T00:00:00.000Z",
  };
  c.ledger.save(snap, snap.state);
  const [state, reason] = fromRow(
    fail("b", [lensFail("b")], { autoMerge: true }),
  );
  assert.equal(state, "pending");
  assert.match(reason, /^review-cap: /);
  assert.deepEqual(hub.autoMerges, ["disarm PR_design"]);
});

test("RL4.2: CI and conflict rounds don't count toward the cap", () => {
  const { c, rounds, fail } = capped({
    repositories: {
      sdk: {
        ...settings.repositories.sdk,
        lenses: ["correctness"],
        reviewRounds: 2,
      },
    },
  });
  // A conflict round already sent on this attempt.
  const snap = c.ledger.read(),
    at = snap.state.tasks.design.attempt!;
  at.repairs = {
    conflict: {
      key: "conflict",
      head: "z",
      at: "2026-01-01T00:00:00.000Z",
      attempt: at.assignment.attempt,
      sources: [
        {
          kind: "conflict",
          name: "main",
          head: "z",
          url: pullUrl,
          base: "b0",
          paths: ["x.ts"],
        },
      ],
    },
  };
  c.ledger.save(snap, snap.state);
  assert.equal(fail("a", [ciFail("a")]).phase.kind, "repair");
  assert.equal(fail("b").phase.kind, "repair");
  assert.equal(fail("c").phase.kind, "repair");
  assert.deepEqual(rounds, ["a", "b", "c"]);
  assert.equal(fail("d").phase.kind, "review-cap");
});

test("RL4.1: a task's reviewRounds replaces its destination's, and 0 turns the cap off", () => {
  const one = capped({ tasks: { design: { reviewRounds: 1 } } });
  assert.equal(one.fail("a").phase.kind, "repair");
  assert.equal(one.fail("b").phase.kind, "review-cap");
  const off = capped({ tasks: { design: { reviewRounds: 0 } } });
  for (const head of ["a", "b", "c", "d", "e"])
    assert.equal(off.fail(head).phase.kind, "repair");
  assert.equal(off.rounds.length, 5);
  assert.throws(
    () =>
      target(
        policy({ ...settings, tasks: { design: { reviewRounds: -1 } } }),
        "design",
      ),
    /at least 0/,
  );
});

test("RL4.5: a steer at the cap grants one more round, and its new head doesn't reset the count", () => {
  const { hub, rounds, fail } = capped({
    tasks: { design: { reviewRounds: 1 } },
  });
  fail("a");
  assert.equal(fail("b").phase.kind, "review-cap");
  hub.command(11, "/avoozl steer design\nFix finding 1 only.", "alice");
  const granted = fail("b");
  assert.equal(granted.phase.kind, "repair");
  assert.deepEqual(rounds, ["a", "b"]);
  assert.deepEqual(
    granted.feedback?.map((s) => s.kind),
    ["check", "comment"],
  );
  const again = fail("c");
  assert.equal(again.phase.kind, "review-cap");
  assert.match(again.phase.next, /used 2 of 1 review rounds/);
  assert.deepEqual(rounds, ["a", "b"]);
});

test("RL4.6: an accepted lens verdict lets the held head land", () => {
  const { hub, c, fail } = capped({ tasks: { design: { reviewRounds: 1 } } });
  fail("a");
  assert.equal(fail("b").phase.kind, "review-cap");
  // `avoozl review --verdict accept` sets the lens status to success.
  hub.pulls.set(branch("design"), pull("design", { head: "b" }));
  const row = runPass(c, true).rows[0];
  assert.notEqual(row.phase.kind, "review-cap");
  assert.equal(fromRow(row)[0], "success");
});
