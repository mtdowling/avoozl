import { test } from "node:test";
import assert from "node:assert/strict";
import { runPass, type Context } from "../src/pass.ts";
import { policy } from "../src/policy.ts";
import {
  parseState,
  type Assignment,
  type LensReview,
  type Repair,
} from "../src/state.ts";
import { claimTask, claims, releaseClaim } from "../src/claims.ts";
import type { StopReason } from "../src/host.ts";
import {
  atMinute,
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
type Call = {
  operation: string;
  run?: string;
  stop?: StopReason;
  feedback?: Repair;
  review?: LensReview;
};
const lens = "avoozl/lens/correctness";
const reconcile = "Reconcile the changed assignment with its existing claim.";

function pushed(how: "remote" | "local" | "adopted", lensed = false) {
  const { c, hub } = setup(before);
  c.policy = policy({
    ...settings,
    tasks: {},
    ...(lensed && {
      lenses: { correctness: "review/correctness.md" },
      repositories: {
        sdk: { ...settings.repositories.sdk, lenses: ["correctness"] },
      },
    }),
  });
  hub.files.set("review/correctness.md", "Check the fixtures.\n");
  const calls: Call[] = [],
    dispatched: Assignment[] = [];
  let ended = false;
  if (how === "remote") {
    delete c.session;
    c.worker = {
      call(operation, a, run, feedback, review, stop) {
        calls.push({
          operation,
          run,
          ...(stop ? { stop } : {}),
          ...(feedback ? { feedback } : {}),
          ...(review ? { review } : {}),
        });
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

test("IS5.6: a read-only pass after the run ended releases nothing", () => {
  const f = pushed("remote");
  runPass(f.c, true);
  f.end();
  const row = f.row(runPass(f.c, false));
  assert.equal(row.phase.kind, "claim");
  assert.equal(
    row.phase.next,
    "Claim the changed task text on a writing pass.",
  );
  assert.deepEqual(f.released(), []);
  assert.equal(f.state().attempt?.claim, f.first.claim);
});

test("IS5.6: another laptop session's writing pass neither tells nor releases the owner's claim", () => {
  const f = pushed("local");
  const other: Context = { ...f.c, session: "two" };
  for (let i = 0; i < 2; i++) {
    assert.equal(f.row(runPass(other, true)).phase.kind, "claim");
    assert.equal(f.state().revised, undefined);
    assert.deepEqual(f.released(), []);
    assert.equal(f.state().attempt?.claim, f.first.claim);
  }
  runPass(f.c, true);
  assert.ok(f.state().revised?.sent);
  assert.deepEqual(f.released(), []);
  runPass(f.c, true);
  assert.equal(f.released().length, 1);
});

test("IS5.6, RL2.5: after the revised claim, a lens verdict from before it is asked again and holds the landing", () => {
  const f = pushed("remote", true);
  // The lens passed on the pushed head before the revision.
  f.pr.lensAt = { [lens]: atMinute(1) };
  runPass(f.c, true);
  f.end();
  f.hub.open = [openFrom(f.pr, "driver")];
  runPass(f.c, true);
  assert.equal(f.dispatched.length, 2);
  const claimed = f.state().attempt!.revisedAt!;
  assert.ok(claimed);
  // Every required check, the old lens verdict included, is green.
  f.pr.missing = [];
  const r = runPass({ ...f.c, now: atMinute(7) }, true);
  assert.ok(!r.actions.some((x) => x.startsWith("Requested merge")));
  assert.equal(f.row(r).phase.kind, "checks");
  const asked = f.calls.filter((x) => x.operation === "review");
  assert.equal(asked.length, 1);
  assert.deepEqual(asked[0].review?.acceptance, ["Fixtures compile on CI."]);
  assert.equal(asked[0].review?.head, f.pr.head);
  // BU10: an older head's approval from before the claim doesn't carry
  // over a clean base merge either.
  f.hub.lensHistory = () => [
    {
      head: "older",
      state: "success",
      reviewUrl: `https://github.com/${slug}/pull/11#r300`,
      at: atMinute(1),
    },
  ];
  f.hub.sameChange = () => true;
  Object.assign(f.pr, { missing: [], baseHead: "base" });
  const kept = runPass({ ...f.c, now: atMinute(40) }, true);
  assert.ok(!kept.actions.some((x) => x.startsWith("Carried")));
  assert.ok(kept.actions.includes("Requested correctness review for fixtures"));
  f.hub.lensHistory = () => [];
  // The fresh verdict, posted after the claim, lets the head land.
  // The fake hands each pass the same fact, so it is reset as GitHub would.
  Object.assign(f.pr, { missing: [], lensAt: { [lens]: atMinute(8) } });
  const landed = runPass({ ...f.c, now: atMinute(9) }, true);
  assert.ok(landed.actions.some((x) => x.startsWith("Requested merge")));
});

test("IS5.6: an old lens failure after the revised claim sends no repair of its findings", () => {
  const f = pushed("remote", true);
  const source = {
    kind: "check" as const,
    name: lens,
    head: f.pr.head,
    url: `https://github.com/${slug}/pull/11#pullrequestreview-9`,
  };
  runPass(f.c, true);
  f.end();
  f.hub.open = [openFrom(f.pr, "driver")];
  runPass(f.c, true);
  // The lens failed on the head before the revision, and CI fails now.
  Object.assign(f.pr, {
    missing: [],
    failed: ["test", lens],
    sources: [source],
    lensAt: { [lens]: atMinute(1) },
  });
  runPass({ ...f.c, now: atMinute(7) }, true);
  const repairs = f.calls.filter((x) => x.operation === "repair");
  assert.equal(repairs.length, 1);
  assert.equal(repairs[0].feedback?.finding, "Failed checks: test");
  assert.deepEqual(repairs[0].feedback?.sources, []);
});
