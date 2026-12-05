import { test } from "node:test";
import assert from "node:assert/strict";
import { runPass, type Context } from "../src/pass.ts";
import { policy } from "../src/policy.ts";
import { parseState, type Assignment } from "../src/state.ts";
import { claimTask, claims, releaseClaim } from "../src/claims.ts";
import type { StopReason } from "../src/host.ts";
import {
  branch,
  mergeLater,
  openFrom,
  openTask,
  pull,
  settings,
  setup,
  slug,
} from "./epic-fixtures.ts";

// IS5.6, IS5.7, §D6: `fixtures` is claimed and has pushed work in an open
// PR when a revision rewrites its acceptance bullet.
const spec = (bullet: string) => ({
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
      "- [ ] `fixtures` Write fixtures",
      `  - ${bullet}`,
    ].join("\n"),
  },
});
const before = spec("Fixtures compile."),
  after = spec("Fixtures compile on CI.");
type Call = { operation: string; run?: string; stop?: StopReason };
const reconcile = "Reconcile the changed assignment with its existing claim.";

function pushed(how: "remote" | "local" | "adopted") {
  const { c, hub } = setup(before);
  c.policy = policy({ ...settings, tasks: {} });
  const calls: Call[] = [],
    dispatched: Assignment[] = [];
  let ended = false;
  if (how === "remote") {
    delete c.session;
    c.worker = {
      call(operation, a, run, _feedback, _review, stop) {
        calls.push({ operation, run, ...(stop ? { stop } : {}) });
        if (operation === "dispatch") dispatched.push(structuredClone(a));
        return {
          state: "accepted",
          id: run ?? `run-${dispatched.length}`,
          ...(operation === "stop" ? { detail: "Pushed and stopped." } : {}),
          ...(operation === "lookup" && ended
            ? { wait: "human" as const }
            : {}),
        };
      },
    };
  }
  const pr = pull("fixtures", { missing: ["test"], author: "bob" });
  // The pushed commit is work of its own, past the claim's start.
  hub.ahead.add(pr.head);
  openTask(c, hub, pr, how === "adopted");
  hub.branches.set(branch("fixtures"), pr.head);
  const first = c.ledger.read().state.tasks.fixtures.attempt!;
  assert.ok(first.claim);
  // The owner merges the revision five minutes later.
  const later = mergeLater(c, [after]);
  const state = () => c.ledger.read().state.tasks.fixtures;
  const site = () => ({
    specIssue: first.assignment.specIssue!,
    task: "fixtures",
  });
  return {
    c: later,
    hub,
    pr,
    calls,
    dispatched,
    first,
    state,
    site,
    end: () => void (ended = true),
    row: (r: ReturnType<typeof runPass>) =>
      r.rows.find((x) => x.task === "fixtures")!,
    stops: () => calls.filter((x) => x.operation === "stop"),
    released: () =>
      hub.comments.filter((x) => x.body.startsWith("Released `fixtures`")),
  };
}

test("IS5.6: a claim with pushed work and a revised bullet gets one revised stop and keeps its claim", () => {
  const f = pushed("remote");
  let row = f.row(runPass(f.c, true));
  assert.equal(row.phase.kind, "claim");
  assert.equal(row.phase.next, "Its task text changed. Pushed and stopped.");
  assert.equal(row.phase.head, f.pr.head);
  assert.equal(row.pullUrl, f.pr.url);
  assert.deepEqual(f.stops(), [
    { operation: "stop", run: "run-1", stop: { reason: "revised" } },
  ]);
  assert.equal(f.state().revised?.sent, f.c.now);
  assert.equal(f.state().attempt?.claim, f.first.claim);
  assert.deepEqual(f.released(), []);
  // A second pass while the run still works sends no stop and keeps waiting.
  row = f.row(runPass(f.c, true));
  assert.equal(row.phase.kind, "claim");
  assert.match(row.phase.next, /^Its task text changed\./);
  assert.equal(f.stops().length, 1);
  assert.equal(f.state().attempt?.claim, f.first.claim);
  assert.deepEqual(f.released(), []);
  // Nothing was dispatched, repaired or landed for the new text.
  assert.equal(f.dispatched.length, 1);
  assert.ok(!f.calls.some((x) => x.operation === "repair"));
  assert.equal(f.pr.merged, null);
});

test("IS5.6: once the run stopped, the claim moves to the next generation on the same branch and PR, with existingHead", () => {
  const f = pushed("remote");
  runPass(f.c, true);
  f.end();
  // The PR from the task's branch isn't adopted; the new claim takes it.
  f.hub.open = [openFrom(f.pr, "driver")];
  const report = runPass(f.c, true),
    row = f.row(report);
  const [release, ...more] = f.released();
  assert.deepEqual(more, []);
  assert.deepEqual(parseState(release.body, "release"), {
    task: "fixtures",
    generation: 1,
    reason: "revised",
  });
  const now = claims(f.hub, slug, f.site()).current!;
  assert.equal(now.generation, 2);
  assert.equal(now.released, false);
  assert.equal(now.branch, branch("fixtures"));
  const a = f.state().attempt!.assignment;
  assert.equal(f.state().attempt?.claim, now.id);
  assert.equal(a.branch, f.first.assignment.branch);
  assert.equal(a.start, f.first.assignment.start);
  assert.equal(a.existingHead, f.pr.head);
  // The next assignment carries the branch head and the new text.
  assert.equal(f.dispatched.length, 2);
  assert.equal(f.dispatched[1].existingHead, f.pr.head);
  assert.deepEqual(f.dispatched[1].acceptance, ["Fixtures compile on CI."]);
  assert.equal(f.dispatched[1].attempt, a.attempt);
  assert.equal(row.phase.kind, "running");
  assert.equal(f.state().revised, undefined);
  // The PR stays open, and the branch keeps the pushed commit.
  assert.equal(f.pr.open, true);
  assert.equal(f.hub.branches.get(branch("fixtures")), f.pr.head);
  assert.equal(f.stops().length, 1);
  // The next pass follows the same PR under the new claim.
  const next = f.row(runPass(f.c, true));
  assert.notEqual(next.phase.kind, "conflict");
  assert.notEqual(next.phase.next, reconcile);
  assert.equal(next.pullUrl, f.pr.url);
  assert.equal(f.released().length, 1);
  assert.equal(f.dispatched.length, 2);
});

test("IS5.6: a read-only pass sends no stop and releases nothing", () => {
  const f = pushed("remote");
  const before = JSON.stringify(f.c.ledger.read().state);
  const row = f.row(runPass(f.c, false));
  assert.equal(row.phase.kind, "claim");
  assert.equal(
    row.phase.next,
    "Its task text changed. Stop its worker on a writing pass.",
  );
  assert.deepEqual(f.stops(), []);
  assert.deepEqual(f.released(), []);
  assert.equal(JSON.stringify(f.c.ledger.read().state), before);
});

test("IS5.6: a laptop session is told to push and stop, then its next pass resumes on the branch", () => {
  const f = pushed("local");
  const row = f.row(runPass(f.c, true));
  assert.equal(row.phase.kind, "claim");
  assert.equal(
    row.phase.next,
    `Its task text changed. Commit your work, push it to ${branch("fixtures")} by name with no force push, then stop. Keep the branch and PR.`,
  );
  assert.ok(f.state().revised?.sent);
  assert.deepEqual(f.released(), []);
  const [a] = runPass(f.c, true).assignments;
  const { generation, branch: on, start, existingHead } = a;
  assert.deepEqual(
    { task: a.task, generation, on, start, existingHead },
    {
      task: "fixtures",
      generation: 2,
      on: f.first.assignment.branch,
      start: f.first.assignment.start,
      existingHead: f.pr.head,
    },
  );
  assert.equal(f.released().length, 1);
});

test("IS5.6: an adopted PR with no session gets no stop, and its author's PR is adopted again", () => {
  const f = pushed("adopted");
  runPass(f.c, true);
  const { generation, login } = claims(f.hub, slug, f.site()).current!;
  assert.deepEqual(
    {
      stops: f.stops().length,
      released: f.released().length,
      generation,
      login,
      host: f.state().attempt?.host,
      revised: f.state().revised,
    },
    {
      stops: 0,
      released: 1,
      generation: 2,
      login: "bob",
      host: "adopted",
      revised: undefined,
    },
  );
});

test("IS5.6: a newer claim by another session is left alone", () => {
  const f = pushed("remote");
  runPass(f.c, true);
  f.end();
  // Another writer releases generation 1 and claims generation 2.
  const old = claims(f.hub, slug, f.site()).current!;
  f.hub.poster = "alice";
  releaseClaim(f.hub, slug, f.site(), old, "held");
  const other = {
    ...f.first.assignment,
    attempt: "other-attempt",
    title: "Write fixtures",
    acceptance: ["Fixtures compile on CI."],
  };
  assert.ok("claim" in claimTask(f.hub, slug, other, "alice", "other", 1));
  f.hub.poster = "driver";
  const newer = claims(f.hub, slug, f.site()).current!;
  assert.equal(newer.generation, 2);
  runPass(f.c, true);
  const now = claims(f.hub, slug, f.site()).current!;
  assert.equal(now.id, newer.id);
  assert.equal(now.released, false);
  assert.ok(!f.hub.comments.some((x) => x.body.includes("generation 2 for")));
});

test("IS5.7: a changed destination keeps the reconcile row, with or without pushed work, and sends no stop", () => {
  for (const work of [true, false]) {
    const f = pushed("remote");
    if (!work) {
      f.hub.ahead.delete(f.pr.head);
      f.hub.branches.set(branch("fixtures"), f.first.assignment.start);
    }
    const moved: Context = {
      ...f.c,
      policy: policy({
        ...settings,
        tasks: {},
        repositories: {
          sdk: { ...settings.repositories.sdk, base: "release" },
        },
      }),
    };
    for (const write of [false, true]) {
      const row = f.row(runPass(moved, write));
      assert.equal(row.phase.kind, "approval");
      assert.equal(row.phase.next, reconcile);
    }
    assert.deepEqual(f.stops(), []);
    assert.deepEqual(f.released(), []);
    assert.equal(f.state().attempt?.claim, f.first.claim);
    assert.equal(f.state().revised, undefined);
  }
});
