import { test } from "node:test";
import assert from "node:assert/strict";
import { runPass, type Context } from "../src/pass.ts";
import {
  slug,
  settings,
  setup,
  pull,
  atMinute,
  designRow as design,
  type Forge,
} from "./epic-fixtures.ts";

// IS7: a login that leaves the spec issue's assignees gives up its claims.
const unassign = (hub: Forge, login: string, minute: number) =>
  hub.events.push({
    issue: 1,
    event: "unassigned",
    assignee: { login },
    actor: { login: "owner" },
    created_at: atMinute(minute),
  });
// IS5.3: each task's state records its last release.
const releases = (c: Context) =>
  Object.values(c.ledger.read().state.tasks).flatMap(({ released: r }) =>
    r ? [{ task: r.task, generation: r.generation, reason: r.reason }] : [],
  );
const stop = /Released by reassignment of the spec issue\. Stop working/;

test("a holder that goes quiet or was unassigned before its claim keeps it", () => {
  const { c, hub } = setup();
  const [a] = runPass(c, true).assignments;
  assert.equal(a.task, "design");
  // Unassigned before the claim was posted, and never assigned since.
  unassign(hub, "driver", -5);
  hub.tickets[0].assignees = [{ login: "bob" }];
  const quiet = runPass({ ...c, login: "bob", session: "two" }, true);
  assert.deepEqual(releases(c), []);
  assert.equal(
    c.ledger.read().state.tasks.design.attempt?.assignment.attempt,
    a.attempt,
  );
  assert.ok(!quiet.assignments.some((x) => x.task === "design"));
  // Unassigned again but assigned back: still the holder.
  unassign(hub, "driver", 5);
  hub.tickets[0].assignees = [{ login: "bob" }, { login: "driver" }];
  runPass({ ...c, login: "bob", session: "two" }, true);
  assert.deepEqual(releases(c), []);
});

test("reassigning the spec issue moves the claim to the new assignee and keeps the PR", () => {
  const { c, hub } = setup();
  const [a] = runPass(c, true).assignments;
  hub.branches.set(a.branch, "head-design");
  hub.pulls.set(a.branch, pull("design", { head: "head-design" }));
  hub.tickets[0].assignees = [{ login: "bob" }];
  unassign(hub, "driver", 5);
  hub.clock = atMinute(6);
  const bob = { ...c, login: "bob", session: "two" };
  // A read-only pass only says what a writing pass will do.
  assert.match(design(runPass(bob, false)).phase.next, /left the spec issue/);
  assert.deepEqual(releases(c), []);
  const moved = runPass(bob, true);
  assert.ok(
    moved.actions.includes("Released design from @driver after reassignment"),
  );
  assert.deepEqual(releases(c), [
    { task: "design", generation: 1, reason: "reassigned" },
  ]);
  // IS7.2: the assignee's claim keeps the branch, its work and its PR.
  assert.ok(moved.actions.includes("Claimed design"));
  const attempt = c.ledger.read().state.tasks.design.attempt!,
    next = attempt.assignment;
  assert.equal(next.branch, a.branch);
  assert.equal(next.existingHead, "head-design");
  assert.equal(next.start, a.start);
  assert.equal(next.generation, 2);
  assert.equal(hub.ref(slug, a.branch), "head-design");
  assert.equal(attempt.session, "two");
  assert.equal(attempt.actor, "bob");
  assert.equal(
    design(runPass(bob, true)).pullUrl,
    `https://github.com/${slug}/pull/11`,
  );
  // IS7.3: the released session hears it once, with the stop request.
  const told = runPass(c, true);
  assert.equal(design(told).phase.kind, "paused");
  assert.match(design(told).phase.next, stop);
  assert.ok(!told.assignments.some((x) => x.task === "design"));
  assert.doesNotMatch(design(runPass(c, true)).phase.next, stop);
  assert.equal(c.ledger.read().state.tasks.design.attempt?.session, "two");
});

test("the released session that sees the reassignment itself stops at once", () => {
  const { c, hub } = setup();
  runPass(c, true);
  hub.tickets[0].assignees = [{ login: "bob" }];
  unassign(hub, "driver", 5);
  const own = runPass(c, true);
  assert.match(design(own).phase.next, stop);
  assert.equal(c.ledger.read().state.tasks.design.attempt, undefined);
  assert.equal(c.ledger.read().state.tasks.design.reassigned, undefined);
  // The task waits for its assignee, not for the released session.
  const later = design(runPass(c, true));
  assert.equal(later.phase.kind, "ready");
  assert.equal(later.phase.owner, "bob");
});

test("a remote run released by reassignment gets one stop request", () => {
  const { c, hub } = setup();
  delete c.session;
  const calls: string[] = [];
  c.worker = {
    call(op) {
      calls.push(op);
      return { state: "accepted", id: "run-1" };
    },
  };
  runPass(c, true);
  assert.equal(c.ledger.read().state.tasks.design.attempt?.run, "run-1");
  hub.tickets[0].assignees = [{ login: "bob" }];
  unassign(hub, "driver", 5);
  const r = runPass(c, true);
  assert.ok(r.actions.includes("Requested stop for design"));
  assert.equal(calls.filter((op) => op === "stop").length, 1);
  runPass(c, true);
  assert.equal(calls.filter((op) => op === "stop").length, 1);
});

test("an adopted PR's author who leaves the assignees hands its PR to the new assignee", () => {
  const { c, hub } = setup();
  c.policy = {
    ...settings,
    tasks: {},
    repositories: {
      sdk: { ...settings.repositories.sdk, branch: "{login}/{task}" },
    },
  };
  hub.open = [
    {
      number: 34,
      url: `https://github.com/${slug}/pull/34`,
      repo: slug,
      branch: "bob/design",
      head: "head-34",
      author: "bob",
    },
  ];
  hub.branches.set("bob/design", "head-34");
  hub.pulls.set(
    "bob/design",
    pull("design", { number: 34, head: "head-34", author: "bob" }),
  );
  assert.ok(runPass(c, true).actions.includes("Adopted PR #34 for design"));
  hub.tickets[0].assignees = [{ login: "alice" }];
  unassign(hub, "bob", 5);
  hub.clock = atMinute(6);
  const alice = runPass({ ...c, login: "alice", session: "a" }, true);
  assert.ok(
    alice.actions.includes("Released design from @bob after reassignment"),
  );
  assert.ok(!alice.actions.includes("Adopted PR #34 for design"));
  assert.ok(alice.actions.includes("Claimed design"));
  // The new claim kept PR #34, which landed in the same pass.
  const design = c.ledger.read().state.tasks.design,
    attempt = design.attempt!;
  assert.equal(attempt.assignment.branch, "bob/design");
  assert.equal(design.finished?.head, "head-34");
  assert.equal(attempt.assignment.generation, 2);
  assert.equal(attempt.actor, "alice");
  assert.equal(attempt.host, "local");
});
