import { test } from "node:test";
import assert from "node:assert/strict";
import { runPass, type Context } from "../src/pass.ts";
import { handoff } from "../src/handoff.ts";
import { policy } from "../src/policy.ts";
import {
  parseState,
  type Assignment,
  type LensReview,
  type Repair,
} from "../src/state.ts";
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
  assert.ok(first.claimSha);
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
    // IS5.3: the task's state records its last release.
    released: () => (state().released ? [state().released!] : []),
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
  assert.equal(f.state().attempt?.claimSha, f.first.claimSha);
  assert.deepEqual(f.released(), []);
  // A second pass while the run still works sends no stop and keeps waiting.
  row = f.row(runPass(f.c, true));
  assert.equal(row.phase.kind, "claim");
  assert.match(row.phase.next, /^Its task text changed\./);
  assert.equal(f.stops().length, 1);
  assert.equal(f.state().attempt?.claimSha, f.first.claimSha);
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
  assert.deepEqual(
    {
      task: release.task,
      generation: release.generation,
      reason: release.reason,
    },
    { task: "fixtures", generation: 1, reason: "revised" },
  );
  const now = f.hub.liveClaim("fixtures")!;
  assert.equal(now.generation, 2);
  assert.equal(now.branch, branch("fixtures"));
  const a = f.state().attempt!.assignment;
  assert.equal(f.state().attempt?.claimSha, now.sha);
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
  const { generation, login } = f.hub.liveClaim("fixtures")!;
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
  // Another writer deletes generation 1's ref and claims generation 2.
  f.hub.dropClaim("fixtures");
  const newer = f.hub.claimElsewhere("fixtures", 2, { login: "alice" });
  runPass(f.c, true);
  const now = f.hub.liveClaim("fixtures")!;
  assert.equal(now.generation, 2);
  assert.equal(now.sha, newer);
  assert.deepEqual(f.hub.liveClaims, ["fixtures/2"]);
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
    assert.equal(f.state().attempt?.claimSha, f.first.claimSha);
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
  assert.equal(f.state().attempt?.claimSha, f.first.claimSha);
});

test("IS5.6: another laptop session's writing pass neither tells nor releases the owner's claim", () => {
  const f = pushed("local");
  const other: Context = { ...f.c, session: "two" };
  for (let i = 0; i < 2; i++) {
    assert.equal(f.row(runPass(other, true)).phase.kind, "claim");
    assert.equal(f.state().revised, undefined);
    assert.deepEqual(f.released(), []);
    assert.equal(f.state().attempt?.claimSha, f.first.claimSha);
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
  const claimed = f.state().revisedAt!;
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

// IS5.6, RL2.5: the claim after a `revised` release, with a lens that
// passed on the pushed head before the text changed.
function revisedClaim(how: "remote" | "local" | "adopted") {
  const f = pushed(how, true);
  f.pr.lensAt = { [lens]: atMinute(1) };
  runPass(f.c, true);
  f.end();
  if (how !== "adopted") f.hub.open = [openFrom(f.pr, "driver")];
  runPass(f.c, true);
  if (how === "local") runPass(f.c, true);
  assert.ok(f.state().revisedAt);
  assert.equal(f.state().attempt?.assignment.generation, 2);
  return f;
}
// With every required check green, the old lens verdict holds the landing
// and a fresh review is asked for the new text.
function heldForLens(f: ReturnType<typeof pushed>, c: Context) {
  Object.assign(f.pr, { missing: [], lensAt: { [lens]: atMinute(1) } });
  const r = runPass(c, true);
  assert.ok(
    !r.actions.some((x) => x.startsWith("Requested merge")),
    JSON.stringify(r.actions),
  );
  assert.deepEqual(
    r.reviews.filter((x) => x.task === "fixtures").map((x) => x.acceptance),
    [["Fixtures compile on CI."]],
  );
}

test("IS5.6: an adopted PR's revised claim asks its lens again", () => {
  const f = revisedClaim("adopted");
  assert.equal(f.state().attempt?.host, "adopted");
  heldForLens(f, { ...f.c, now: atMinute(9) });
});

// A revision then puts an inclusion above the task, which holds it.
const child = {
  name: "cache",
  exists: true,
  flat: true,
  files: {
    "cache.md": [
      "---",
      "repo: sdk",
      "---",
      "# Cache",
      "## Tasks",
      "- [ ] `cache-build` Build the cache",
      "  - It caches.",
    ].join("\n"),
  },
};
const included = {
  ...after,
  files: {
    "mapping.md": after.files["mapping.md"].replace(
      "## Tasks\n",
      "## Tasks\n- [ ] `cache` Include the [cache design](cache.md)\n",
    ),
  },
};

test("IS5.6: a hold after the revised claim keeps the old lens verdict stale", () => {
  const f = revisedClaim("remote");
  const held = mergeLater(f.c, [included, child]);
  for (let i = 0; i < 2; i++) runPass({ ...held, now: atMinute(10 + i) }, true);
  assert.ok(f.state().held);
  // The next revision drops the inclusion, and the hold ends.
  const dropped = mergeLater(f.c, [after]);
  for (let i = 0; i < 2; i++)
    runPass({ ...dropped, now: atMinute(20 + i) }, true);
  assert.equal(f.state().attempt?.assignment.generation, 3);
  heldForLens(f, { ...dropped, now: atMinute(30) });
});

test("IS5.6: a release and new claim after the revised claim keeps the old lens verdict stale", () => {
  const f = revisedClaim("local");
  handoff(f.c, "pause");
  assert.equal(handoff(f.c, "release").tasks[0].claim?.released, true);
  handoff(f.c, "resume");
  runPass({ ...f.c, now: atMinute(9) }, true);
  assert.equal(f.state().attempt?.assignment.generation, 3);
  heldForLens(f, { ...f.c, now: atMinute(10) });
});

test("IS5.6: a stop and resume after the revised claim keeps the old lens verdict stale", () => {
  const f = revisedClaim("remote");
  f.hub.command(11, "/avoozl stop fixtures", "alice");
  runPass({ ...f.c, now: atMinute(9) }, true);
  assert.ok(f.state().stopped);
  f.hub.command(11, "/avoozl resume fixtures", "alice");
  runPass({ ...f.c, now: atMinute(10) }, true);
  assert.equal(f.state().stopped, undefined);
  heldForLens(f, { ...f.c, now: atMinute(11) });
});

test("IS5.6: a run that never acknowledged gets no stop, and its claim gives way at once", () => {
  const f = pushed("remote");
  const snap = f.c.ledger.read(),
    next = structuredClone(snap.state);
  delete next.tasks.fixtures.attempt!.ack;
  f.c.ledger.save(snap, next);
  runPass(f.c, true);
  assert.deepEqual(f.stops(), []);
  assert.equal(f.released().length, 1);
  assert.equal(f.state().attempt?.assignment.generation, 2);
});

test("IS5.6: a claim another writer released gives way on the next pass", () => {
  const f = pushed("remote");
  // IS5.9: another writer deleted its claim ref.
  f.hub.dropClaim("fixtures");
  runPass(f.c, true);
  runPass(f.c, true);
  assert.equal(f.state().attempt?.assignment.generation, 2);
  assert.equal(f.state().attempt?.assignment.existingHead, f.pr.head);
  assert.equal(f.released().length, 1);
});

test("IS5.6, IS5.9: a claim ref deleted after the revised stop ends that stop, and the next claim keeps the branch", () => {
  const f = pushed("remote");
  runPass(f.c, true);
  assert.equal(f.state().revised?.sent, f.c.now);
  f.hub.dropClaim("fixtures");
  runPass(f.c, true);
  runPass(f.c, true);
  const at = f.state().attempt!;
  assert.equal(at.assignment.generation, 2);
  assert.equal(at.assignment.existingHead, f.pr.head);
  assert.equal(f.state().revised, undefined);
});

test("IS5.6: the stop is recorded before it is sent, so a failed send isn't repeated", () => {
  const f = pushed("remote");
  const worker = f.c.worker!;
  let sent = 0,
    saved: string | undefined;
  f.c.worker = {
    call(operation, ...rest) {
      if (operation === "stop" && !sent++) {
        // What a crash during the send would leave behind.
        saved = f.state().revised?.sent;
        throw Error("runner down");
      }
      return worker.call(operation, ...rest);
    },
  };
  // The pass records the task's error and goes on.
  runPass(f.c, true);
  assert.equal(saved, f.c.now);
  runPass(f.c, true);
  assert.equal(sent, 1);
});
