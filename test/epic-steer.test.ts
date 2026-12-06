import { test } from "node:test";
import assert from "node:assert/strict";
import { runPass } from "../src/pass.ts";
import type { RepairSource } from "../src/github.ts";
import type { Repair } from "../src/state.ts";
import { settings, setup, pull, slug, branch, now } from "./epic-fixtures.ts";

const pullUrl = `https://github.com/${slug}/pull/11`,
  issueUrl = `https://github.com/${slug}/issues/1`;
type Call = {
  operation: string;
  task: string;
  attempt: string;
  run?: string;
  existingHead?: string;
  round?: Repair;
};

// CS5: design is claimed by a remote worker, and its PR #11 waits on checks.
function remote(reply: (operation: string) => string = () => "accepted") {
  const { c, hub } = setup();
  c.policy = { ...settings, tasks: {} };
  delete c.session;
  const calls: Call[] = [];
  let runs = 0;
  c.worker = {
    call(operation, a, run, round) {
      if (operation === "dispatch") runs++;
      calls.push({
        operation,
        task: a.task,
        attempt: a.attempt,
        run,
        existingHead: a.existingHead,
        round: structuredClone(round),
      });
      const state = reply(operation) as "accepted" | "not-started";
      return { state, id: runs > 1 ? `run-${runs}` : "original" };
    },
  };
  runPass(c, true);
  const pr = pull("design", { missing: ["test"] });
  hub.pulls.set(branch("design"), pr);
  runPass(c, true);
  calls.length = 0;
  return { c, hub, pr, calls };
}
const steer = (url: string, head: string, name = "alice"): RepairSource => ({
  kind: "comment",
  name,
  head,
  url,
});
const sent = (calls: Call[], operation = "repair") =>
  calls.filter((x) => x.operation === operation);

test("a steer on a running attempt reaches it as a repair with the author, the head and the URL, without a new head", () => {
  const { c, hub, calls } = remote();
  const comment = hub.command(
    11,
    "/avoozl steer design\nKeep one decoder.",
    "alice",
  );
  const row = runPass(c, true).rows[0];
  const [repair] = sent(calls);
  assert.equal(repair.run, "original");
  assert.deepEqual(repair.round!.sources, [
    steer(`${pullUrl}#issuecomment-${comment.id}`, "head-design"),
  ]);
  // CS5.6: the round asks for a push or a reply on the comment's thread.
  assert.match(
    repair.round!.finding!,
    /push a change for it, or reply on that comment's thread/,
  );
  assert.equal(row.phase.kind, "repair");
  assert.deepEqual(row.feedback, repair.round!.sources);
  // The steer goes once.
  runPass(c, true);
  assert.equal(sent(calls).length, 1);
});

test("a steer shares one round with a failed check found in the same pass", () => {
  const { c, hub, pr, calls } = remote();
  const check: RepairSource = {
    kind: "check",
    name: "test",
    head: "head-design",
    url: `https://github.com/${slug}/actions/runs/1`,
  };
  Object.assign(pr, { missing: [], failed: ["test"], sources: [check] });
  const comment = hub.command(
    1,
    "/avoozl steer design\nAdd a fixture.",
    "alice",
  );
  assert.equal(runPass(c, true).rows[0].phase.kind, "repair");
  const rounds = sent(calls);
  assert.equal(rounds.length, 1);
  assert.deepEqual(rounds[0].round!.sources, [
    check,
    steer(`${issueUrl}#issuecomment-${comment.id}`, "head-design"),
  ]);
  // A later pass on the same head doesn't send the failed check again.
  runPass(c, true);
  assert.equal(sent(calls).length, 1);
});

test("a steer for an unclaimed task goes with its first assignment, on its start", () => {
  const { c, hub, pr, calls } = remote();
  const comment = hub.command(1, "/avoozl steer generate\nReuse it.", "alice");
  runPass(c, true);
  assert.deepEqual(
    calls.filter((x) => x.task === "generate"),
    [],
  );
  assert.equal(c.ledger.read().state.tasks.generate.steers?.length, 1);
  pr.missing = [];
  runPass(c, true);
  runPass(c, true);
  const [first] = sent(calls, "dispatch").filter((x) => x.task === "generate");
  const start = c.ledger.read().state.tasks.generate.attempt!.assignment.start;
  assert.deepEqual(first.round!.sources, [
    steer(`${issueUrl}#issuecomment-${comment.id}`, start),
  ]);
  assert.equal(c.ledger.read().state.tasks.generate.steers, undefined);
  assert.deepEqual(
    sent(calls).filter((x) => x.task === "generate"),
    [],
  );
});

test("a running attempt with no PR gets a steer on its branch head", () => {
  const { c, hub, calls } = remote();
  hub.pulls.delete(branch("design"));
  hub.branches.set(branch("design"), "pushed");
  hub.command(1, "/avoozl steer design\nSplit the change.", "alice");
  const row = runPass(c, true).rows[0];
  assert.equal(row.phase.kind, "repair");
  assert.equal(sent(calls)[0].round!.sources![0].head, "pushed");
  assert.equal(runPass(c, true).rows[0].phase.kind, "running");
  assert.equal(sent(calls).length, 1);
});

test("a local session gets a steer as a repair row with the comment source", () => {
  const { c, hub } = setup();
  c.policy = { ...settings, tasks: {} };
  runPass(c, true);
  const comment = hub.command(1, "/avoozl steer design\nOne decoder.", "alice");
  const report = runPass(c, true),
    row = report.rows[0];
  assert.equal(row.phase.kind, "repair");
  assert.equal(report.assignments[0].task, "design");
  assert.deepEqual(row.feedback, [
    steer(`${issueUrl}#issuecomment-${comment.id}`, row.claim!.start),
  ]);
  assert.equal(runPass(c, true).rows[0].phase.kind, "running");
});

test("a run the host proves gone gets the steer as a new assignment on the same branch and claim", () => {
  let gone = false;
  const { c, hub, calls } = remote((operation) =>
    gone && operation === "repair" ? "not-started" : "accepted",
  );
  const first = c.ledger.read().state.tasks.design.attempt!;
  gone = true;
  hub.command(11, "/avoozl steer design\nKeep one decoder.", "alice");
  const row = runPass(c, true).rows[0];
  const [dispatch] = sent(calls, "dispatch");
  assert.equal(dispatch.task, "design");
  assert.equal(dispatch.run, undefined);
  assert.equal(dispatch.existingHead, "head-design");
  assert.notEqual(dispatch.attempt, first.assignment.attempt);
  assert.equal(dispatch.round!.sources![0].kind, "comment");
  assert.equal(row.phase.kind, "repair");
  const after = c.ledger.read().state.tasks.design.attempt!;
  assert.equal(after.run, "run-2");
  assert.equal(after.claimSha, first.claimSha);
  assert.equal(after.assignment.attempt, first.assignment.attempt);
});

test("a comment-only round on two heads doesn't show repair-failed", () => {
  const { c, hub, pr, calls } = remote();
  hub.command(11, "/avoozl steer design\nFirst.", "alice");
  assert.equal(runPass(c, true).rows[0].phase.kind, "repair");
  pr.head = "head-design-2";
  hub.command(11, "/avoozl steer design\nSecond.", "alice");
  assert.equal(runPass(c, true).rows[0].phase.kind, "repair");
  assert.notEqual(runPass(c, true).rows[0].phase.kind, "repair-failed");
  assert.deepEqual(
    sent(calls).map((x) => x.round!.head),
    ["head-design", "head-design-2"],
  );
});

test("the stored source holds only IDs, logins, SHAs and URLs", () => {
  const { c, hub } = remote();
  const comment = hub.command(1, "/avoozl steer design\nSECRET INPUT", "alice");
  runPass(c, true);
  const stored = hub.stateComments().map((x) => x.body);
  assert.ok(stored.every((body) => !body.includes("SECRET INPUT")));
  assert.ok(stored.every((body) => !body.includes("Steering from")));
  const round = Object.values(
    c.ledger.read().state.tasks.design.attempt!.repairs!,
  ).find((r) => r.sources?.[0]?.kind === "comment")!;
  assert.deepEqual(round.sources, [
    steer(`${issueUrl}#issuecomment-${comment.id}`, "head-design"),
  ]);
  assert.equal(round.finding, undefined);
});

test("a steer waiting in state is stored by author and URL only", () => {
  const { c, hub } = remote();
  // A read-only pass handles no command, so nothing waits.
  hub.command(1, "/avoozl steer generate\nLater.", "alice");
  runPass(c, false);
  assert.equal(c.ledger.read().state.tasks.generate?.steers, undefined);
  runPass(c, true);
  const [waiting] = c.ledger.read().state.tasks.generate.steers!;
  assert.deepEqual(Object.keys(waiting).sort(), ["name", "url"]);
  assert.equal(waiting.name, "alice");
});

// CS6: design's PR #11 passes checks and reviews. With `ended`, a lookup
// reports that the worker ended its turn.
function green() {
  const t = remote(),
    worker = t.c.worker!,
    lookup = { ended: false };
  t.pr.missing = [];
  t.c.worker = {
    call(operation, ...rest) {
      const reply = worker.call(operation, ...rest);
      return operation === "lookup" && lookup.ended
        ? { ...reply, wait: "human" }
        : reply;
    },
  };
  t.hub.command(11, "/avoozl steer design\nKeep one decoder.", "alice");
  return { ...t, lookup };
}
const merges = (report: ReturnType<typeof runPass>) =>
  report.actions.filter((x) => x.startsWith("Requested merge"));

test("a PR with passing checks and reviews and a new steer doesn't land, and its row is repair", () => {
  const { c, pr, calls } = green();
  for (let i = 0; i < 2; i++) {
    const report = runPass(c, true),
      [row] = report.rows;
    assert.equal(row.phase.kind, "repair");
    assert.equal(row.pullUrl, pullUrl);
    assert.ok(row.phase.next.includes(pullUrl));
    assert.deepEqual(merges(report), []);
  }
  assert.equal(pr.merged, null);
  assert.equal(sent(calls).length, 1);
});

test("the PR lands on the next pass after the worker pushes a head that passes", () => {
  const { c, pr } = green();
  runPass(c, true);
  pr.head = "head-design-2";
  const report = runPass(c, true);
  assert.equal(report.rows[0].phase.kind, "landing");
  assert.equal(merges(report).length, 1);
});

test("the PR lands on the next pass after lookup shows the worker ended its turn", () => {
  const { c, lookup } = green();
  runPass(c, true);
  assert.equal(runPass(c, true).rows[0].phase.kind, "repair");
  lookup.ended = true;
  const report = runPass(c, true);
  assert.equal(report.rows[0].phase.kind, "landing");
  assert.equal(merges(report).length, 1);
});

test("after the round closes, the same command doesn't hold the PR again", () => {
  const { c, hub, lookup } = green();
  runPass(c, true);
  lookup.ended = true;
  const strict = hub.strictBase;
  hub.strictBase = () => false;
  assert.equal(runPass(c, true).rows[0].phase.kind, "configuration");
  const round = Object.values(
    c.ledger.read().state.tasks.design.attempt!.repairs!,
  ).find((r) => r.sources?.[0]?.kind === "comment")!;
  assert.equal(round.closed, now);
  // The worker runs again on the same head, and the PR still lands.
  lookup.ended = false;
  hub.strictBase = strict;
  const report = runPass(c, true);
  assert.equal(report.rows[0].phase.kind, "landing");
  assert.equal(merges(report).length, 1);
});
