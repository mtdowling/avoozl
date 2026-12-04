import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { answer } from "../src/answer.ts";
import { Evaluation } from "../src/gate.ts";
import { GitHub } from "../src/github.ts";
import type { ApiRequest } from "../src/github-api.ts";
import { runPass, type Context } from "../src/pass.ts";
import { APP_LOGIN, slug } from "./epic-fixtures.ts";
import { gate, green, type GateForge } from "./gate-fixtures.ts";

const STOPPED = "spec:paused";

const issueUrl = `https://github.com/${slug}/issues/1`,
  pullUrl = `https://github.com/${slug}/pull/11`;

// design's PR #11 is green. mallory can't write; everyone else can.
function setup() {
  const t = green();
  Object.assign(t.hub, {
    writer: (_repo: string, login: string) => login !== "mallory",
  });
  return t;
}
/** One workflow run: the App answers, then the gate evaluates every PR. */
function run(c: Context, hub: GateForge, payload = {}) {
  const e = new Evaluation(gate(c));
  hub.asApp = true;
  try {
    const answered = answer(e, payload);
    return { ...answered, verdicts: e.runAll() };
  } finally {
    hub.asApp = false;
  }
}
const fromApp = (hub: GateForge) =>
  hub.comments.filter((x) => x.user.login === APP_LOGIN);

test("GP9.3, GP9.4: a writer's steer gets one App receipt, and the pass delivers it", () => {
  const { c, hub } = setup();
  const steer = hub.post(11, "/avoozl steer design\nKeep one decoder.", "bob");
  const first = run(c, hub);
  assert.deepEqual(first.answers, [
    { url: `${pullUrl}#issuecomment-${steer.id}`, word: "steer" },
  ]);
  const [receipt] = fromApp(hub);
  assert.equal(fromApp(hub).length, 1);
  assert.equal(receipt.issue, 11);
  assert.ok(
    receipt.body.endsWith(`<!-- avoozl:accepted ${steer.id} steer design -->`),
  );
  assert.ok(!receipt.body.startsWith("/avoozl"));
  // The receipt not yet read holds the head.
  assert.match(first.verdicts[0].reason, /Steer not yet read by the pass/);
  // A second run answers nothing again.
  assert.deepEqual(run(c, hub).answers, []);
  assert.equal(fromApp(hub).length, 1);
  // The pass reads the receipt and sends the round.
  assert.deepEqual(
    runPass(c, true).commands.map((x) => [x.word, x.task, x.author, x.id]),
    [["steer", "design", "bob", steer.id]],
  );
  assert.match(run(c, hub).verdicts[0].reason, /Steering round open/);
  assert.deepEqual(runPass(c, true).commands, []);
});

test("GP9.3: a steer or stop for a finished task gets one refusal, and a resume a receipt", () => {
  const { c, hub } = setup();
  // design lands, and the next pass records the verified landing.
  runPass(c, true);
  runPass(c, true);
  assert.ok(c.ledger.read().state.tasks.design.finished);
  const steer = hub.post(1, "/avoozl steer design\nMore tests.", "alice");
  hub.post(1, "/avoozl resume design", "alice");
  const { answers } = run(c, hub);
  assert.deepEqual(
    answers.map((x) => x.refusal ?? x.word),
    ["`design` already landed.", "resume"],
  );
  const [refusal] = fromApp(hub);
  assert.match(
    refusal.body,
    /Avoozl refused this command\. `design` already landed\./,
  );
  assert.ok(refusal.body.includes("> /avoozl steer design"));
  assert.ok(refusal.body.includes(`${issueUrl}#issuecomment-${steer.id}`));
  assert.deepEqual(run(c, hub).answers, []);
  assert.equal(fromApp(hub).length, 2);
});

test("GP9.3: each bad command gets one refusal quoting its line", () => {
  const { c, hub } = setup();
  const bad = [
    "/avoozl rewind design",
    "/avoozl stop",
    "/avoozl",
    "/avoozl stop design now",
    "/avoozl steer design\n   \n",
    "/avoozl stop unknown",
    "/avoozl stop release",
  ].map((body) => hub.post(1, body, "alice"));
  const { answers } = run(c, hub);
  assert.equal(answers.length, bad.length);
  const sent = fromApp(hub);
  for (const [i, comment] of bad.entries()) {
    assert.equal(sent[i].issue, 1);
    assert.ok(sent[i].body.includes(`> ${comment.body.split("\n")[0]}`));
    assert.ok(sent[i].body.includes(`<!-- avoozl:refused ${comment.id} -->`));
  }
  assert.match(sent[0].body, /`rewind` is not a command/);
  assert.match(sent[1].body, /names no task/);
  assert.match(sent[3].body, /words after the task ID/);
  assert.match(sent[4].body, /needs input/);
  assert.match(sent[5].body, /`unknown` is not a worker task of `mapping`/);
  assert.match(sent[6].body, /`release` is not a worker task/);
  assert.deepEqual(runPass(c, true).commands, []);
});

test("GP9.3: a non-writer's, a bot's, the runner's and Avoozl's own commands get no answer", () => {
  const { c, hub } = setup();
  const writers: string[] = [];
  Object.assign(hub, {
    writer: (_repo: string, login: string) => (
      writers.push(login), login !== "mallory"
    ),
  });
  hub.post(11, "/avoozl stop design", "mallory");
  hub.post(11, "/avoozl stop design", "mallory");
  hub.post(11, "/avoozl stop design", "driver");
  hub.post(11, "/avoozl stop design", "ci[bot]");
  hub.post(11, "/avoozl stop design\n<!-- avoozl:note -->", "alice");
  assert.deepEqual(run(c, hub).answers, []);
  assert.deepEqual(fromApp(hub), []);
  // CS2.7: each author's write access is read once a run.
  assert.equal(writers.filter((l) => l === "mallory").length, 1);
});

test("GP9.3: without the App's ID nothing is answered", () => {
  const { c, hub } = setup();
  hub.app = undefined;
  hub.post(11, "/avoozl stop design", "alice");
  assert.deepEqual(run(c, hub).answers, []);
  assert.deepEqual(fromApp(hub), []);
});

const label = (hub: GateForge, login: string, name = STOPPED) => {
  hub.tickets[0].labels = [{ name }];
  hub.events.push({
    issue: 1,
    event: "labeled",
    label: { name },
    actor: { login },
    created_at: "2026-01-01T12:10:00.000Z",
  });
};

test("GP9.5: a writer's spec:paused fails the open task PR's gate, and removing it clears it", () => {
  const { c, hub } = setup();
  assert.equal(run(c, hub).verdicts[0].state, "success");
  label(hub, "alice");
  const stopped = run(c, hub);
  assert.deepEqual(stopped.unstopped, []);
  assert.deepEqual(hub.tickets[0].labels, [{ name: STOPPED }]);
  assert.deepEqual(
    stopped.verdicts.map((v) => [v.pr, v.state]),
    [[11, "failure"]],
  );
  hub.tickets[0].labels = [];
  assert.equal(run(c, hub).verdicts[0].state, "success");
});

test("GP9.5: a non-writer's spec:paused is removed with one reply", () => {
  const { c, hub } = setup();
  label(hub, "mallory");
  const writes = hub.writes;
  assert.deepEqual(run(c, hub).unstopped, [1]);
  assert.deepEqual(hub.tickets[0].labels, []);
  const [reply] = fromApp(hub);
  assert.equal(fromApp(hub).length, 1);
  assert.match(
    reply.body,
    /removed `spec:paused`, because mallory can't write/,
  );
  // The label removal and the reply are the run's only issue writes.
  assert.equal(hub.writes, writes + 2);
  const next = run(c, hub);
  assert.deepEqual(next.unstopped, []);
  assert.equal(next.verdicts[0].state, "success");
  assert.equal(fromApp(hub).length, 1);
});

test("GP9.5: the policy's paused label pauses, resumes and is removed from a non-writer", () => {
  const { c, hub } = setup();
  hub.labels = { spec: "plan:run", paused: "plan:hold" };
  // The default name means nothing once the policy names another.
  label(hub, "alice");
  assert.equal(run(c, hub).verdicts[0].state, "success");
  label(hub, "alice", "plan:hold");
  assert.equal(run(c, hub).verdicts[0].state, "failure");
  hub.tickets[0].labels = [];
  assert.equal(run(c, hub).verdicts[0].state, "success");
  label(hub, "mallory", "plan:hold");
  assert.deepEqual(run(c, hub).unstopped, [1]);
  assert.deepEqual(hub.tickets[0].labels, []);
  assert.match(fromApp(hub)[0].body, /removed `plan:hold`, because mallory/);
});

test("GP9.5: the pass reads only whether the label is present", () => {
  const { c, hub } = setup();
  // A writer's label that a later event list no longer shows still stops.
  hub.tickets[0].labels = [{ name: STOPPED }];
  const events = hub.list.bind(hub);
  hub.list = <T>(endpoint: string): T[] => {
    assert.ok(!endpoint.endsWith("/events"), endpoint);
    return events<T>(endpoint);
  };
  assert.equal(runPass(c, true).rows[0].phase.kind, "paused");
});

/** A GitHub whose reads count, answering each comment list with `[]`. */
class Counted extends GitHub {
  reads: string[] = [];
  override login() {
    return "driver";
  }
  override exchange(requests: ApiRequest[]) {
    return requests.map((r) => {
      if (r.method === "GET") this.reads.push(r.endpoint);
      return { status: 200, headers: new Map(), text: "[]" };
    });
  }
}

test("a write makes a snapshot read its thread and issue again, and nothing else", () => {
  const snap = new Counted().snapshot(),
    comments = "repos/org/sdk/issues/5/comments";
  snap.list(comments);
  snap.api("repos/org/sdk/issues/5");
  snap.api("repos/org/sdk/issues/6");
  snap.api("repos/org/sdk");
  snap.api(comments, "POST", { body: "hi" });
  snap.api(
    `repos/org/sdk/issues/6/labels/${encodeURIComponent(STOPPED)}`,
    "DELETE",
  );
  snap.reads.length = 0;
  snap.list(comments);
  snap.api("repos/org/sdk/issues/5");
  snap.api("repos/org/sdk/issues/6");
  snap.api("repos/org/sdk");
  assert.deepEqual(snap.reads, [
    `${comments}?per_page=100&page=1`,
    "repos/org/sdk/issues/5",
    "repos/org/sdk/issues/6",
  ]);
});

test("GP9.3: no workflow step reads a comment or issue body from an expression", () => {
  for (const name of ["avoozl.yml", "avoozl-gate.yml", "avoozl-hop.yml"]) {
    const text = readFileSync(
      new URL(`../.github/workflows/${name}`, import.meta.url),
      "utf8",
    );
    // Bodies reach the CLI from GitHub's API, never through an expression
    // in a `run:` script.
    for (const step of text.split(/\n\s+- /).filter((s) => /\brun:/.test(s)))
      assert.doesNotMatch(step, /\.body\b/, name);
  }
  const caller = readFileSync(
    new URL("../.github/workflows/avoozl.yml", import.meta.url),
    "utf8",
  );
  assert.doesNotMatch(caller, /\brun:/);
});
