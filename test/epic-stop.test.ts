import { test } from "node:test";
import assert from "node:assert/strict";
import { runPass, type Context } from "../src/pass.ts";
import { settings, setup, pull, slug, branch } from "./epic-fixtures.ts";

// CS7: two tasks that run side by side, so one can stop while the other lands.
const parallel = {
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
      "- [ ] `build` Build the mapping (**PARALLEL**)",
      "  - [ ] `generate` Generate unions",
      "    - The generator emits a union.",
      "  - [ ] `fixtures` Write fixtures",
      "    - Fixtures compile.",
    ].join("\n"),
  },
};
const issueUrl = `https://github.com/${slug}/issues/1`;
const pr = (id: string, number: number) =>
  pull(id, {
    number,
    url: `https://github.com/${slug}/pull/${number}`,
    missing: ["test"],
  });

function claimed(worker?: Context["worker"]) {
  const { c, hub } = setup(parallel);
  c.policy = { ...settings, tasks: {} };
  if (worker) {
    delete c.session;
    c.worker = worker;
  }
  runPass(c, true);
  const generate = pr("generate", 12),
    fixtures = pr("fixtures", 13);
  hub.pulls.set(branch("generate"), generate);
  hub.pulls.set(branch("fixtures"), fixtures);
  runPass(c, true);
  const row = (r: ReturnType<typeof runPass>, task: string) =>
    r.rows.find((x) => x.task === task)!;
  const state = () => c.ledger.read().state.tasks;
  return { c, hub, generate, fixtures, row, state };
}

test("a stop pauses only its task, and the spec's other tasks keep landing", () => {
  const { c, hub, generate, fixtures, row, state } = claimed();
  const stop = hub.command(1, "/avoozl stop generate", "alice");
  generate.missing = fixtures.missing = [];
  const report = runPass(c, true);
  const paused = row(report, "generate");
  assert.equal(paused.phase.kind, "paused");
  assert.match(
    paused.phase.next,
    new RegExp(`Stopped by ${issueUrl}#issuecomment-${stop.id}\\.`),
  );
  // CS7.3: the laptop session reads the stop on the task's row.
  assert.match(
    paused.phase.next,
    /Stop working on this task, and keep its branch and PR\./,
  );
  assert.ok(!report.assignments.some((a) => a.task === "generate"));
  assert.equal(generate.merged, null);
  assert.ok(fixtures.merged);
  // CS7.4: the claim, branch, PR and attempt stay.
  const kept = state().generate;
  assert.ok(kept.attempt?.claimSha);
  assert.equal(hub.ref(slug, branch("generate")), "base");
  assert.equal(kept.stopped?.comment, stop.id);
  assert.ok(kept.stopped?.sent);
  // A second stop on a stopped task changes nothing.
  hub.command(12, "/avoozl stop generate", "alice");
  runPass(c, true);
  assert.equal(state().generate.stopped?.comment, stop.id);
  assert.equal(generate.merged, null);
});

test("a stopped task gets no repair, branch update or landing", () => {
  const { c, hub, generate, row } = claimed();
  hub.command(12, "/avoozl stop generate", "alice");
  // The stop posted on the task's own PR holds it in the same pass.
  generate.missing = [];
  generate.failed = ["test"];
  let report = runPass(c, true);
  assert.equal(row(report, "generate").phase.kind, "paused");
  assert.ok(!report.actions.some((a) => a.includes("repair")));
  Object.assign(generate, {
    failed: [],
    incorporated: false,
    behind: true,
    baseHead: "moved",
  });
  let updates = 0;
  hub.updateBranch = () => void updates++;
  report = runPass(c, true);
  assert.equal(row(report, "generate").phase.kind, "paused");
  assert.equal(updates, 0);
  assert.equal(generate.merged, null);
});

test("a running remote attempt gets one stop request, and resume starts a new attempt on the same branch and claim", () => {
  const calls: {
    operation: string;
    attempt: string;
    run?: string;
    sources?: unknown[];
  }[] = [];
  let run = 0;
  const { c, hub, row, state } = claimed({
    call(operation, a, r, round) {
      calls.push({
        operation,
        attempt: a.attempt,
        run: r,
        ...(round ? { sources: structuredClone(round.sources) } : {}),
      });
      return {
        state: "accepted",
        id: operation === "dispatch" ? `run-${++run}` : r!,
      };
    },
  });
  const before = state().generate.attempt!;
  hub.command(1, "/avoozl stop generate", "alice");
  runPass(c, true);
  // CS7.4: a steer handled while stopped waits for the resume.
  const steer = hub.command(
    1,
    "/avoozl steer generate\nKeep one decoder.",
    "bob",
  );
  runPass(c, true);
  assert.ok(!calls.some((x) => x.operation === "repair"));
  assert.equal(state().generate.steers?.length, 1);
  assert.deepEqual(
    calls.filter((x) => x.operation === "stop"),
    [
      {
        operation: "stop",
        attempt: before.assignment.attempt,
        run: before.run,
      },
    ],
  );
  // CS7.5: a resume on the task's own PR restarts it on the next pass.
  hub.branches.set(branch("generate"), "pushed");
  hub.command(12, "/avoozl resume generate", "alice");
  const report = runPass(c, true);
  // The restart carries the waiting steer, so the row is a repair.
  assert.equal(row(report, "generate").phase.kind, "repair");
  assert.ok(report.actions.includes("Restarted generate"));
  const after = state().generate.attempt!;
  const dispatched = calls.filter((x) => x.operation === "dispatch").at(-1)!;
  assert.notEqual(after.assignment.attempt, before.assignment.attempt);
  assert.equal(dispatched.attempt, after.assignment.attempt);
  assert.deepEqual(dispatched.sources, [
    {
      kind: "comment",
      name: "bob",
      url: `${issueUrl}#issuecomment-${steer.id}`,
      head: "pushed",
    },
  ]);
  assert.equal(state().generate.steers, undefined);
  assert.equal(after.assignment.branch, before.assignment.branch);
  assert.equal(after.assignment.existingHead, "pushed");
  assert.equal(after.claimSha, before.claimSha);
  assert.equal(after.run, `run-${run}`);
  assert.equal(state().generate.stopped, undefined);
  // The restart happens once.
  runPass(c, true);
  assert.equal(calls.filter((x) => x.operation === "dispatch").length, run);
});

test("a local task resumed by command gets a new assignment on its branch", () => {
  const { c, hub, row, state } = claimed();
  const first = state().generate.attempt!.assignment.attempt;
  hub.command(1, "/avoozl stop generate", "alice");
  runPass(c, true);
  hub.command(1, "/avoozl resume generate", "alice");
  const report = runPass(c, true);
  assert.equal(row(report, "generate").phase.kind, "running");
  const [sent] = report.assignments.filter((a) => a.task === "generate");
  assert.notEqual(sent.attempt, first);
  assert.equal(sent.branch, branch("generate"));
});

test("a resume older than the stop changes nothing", () => {
  const { c, hub, state } = claimed();
  const resume = hub.command(12, "/avoozl resume generate", "alice");
  const stop = hub.command(1, "/avoozl stop generate", "alice");
  assert.ok(resume.id < stop.id);
  runPass(c, true);
  assert.equal(state().generate.stopped?.comment, stop.id);
});

test("the spec issue's paused label still pauses every task, even one resumed by command", () => {
  const { c, hub, row } = claimed();
  hub.command(1, "/avoozl stop generate", "alice");
  runPass(c, true);
  hub.tickets[0].labels = [{ name: "spec:paused" }];
  hub.command(1, "/avoozl resume generate", "alice");
  const report = runPass(c, true);
  for (const task of ["generate", "fixtures"])
    assert.equal(row(report, task).phase.kind, "paused");
  assert.doesNotMatch(row(report, "generate").phase.next, /Stopped by/);
});
