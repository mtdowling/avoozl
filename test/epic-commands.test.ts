import { test } from "node:test";
import assert from "node:assert/strict";
import { runPass } from "../src/pass.ts";
import { handleThread } from "../src/commands.ts";
import { BOT_LINE } from "../src/github-api.ts";
import { settings, setup, pull, slug } from "./epic-fixtures.ts";

const issueUrl = `https://github.com/${slug}/issues/1`,
  pullUrl = `https://github.com/${slug}/pull/11`;

// CS1-CS4: design is claimed and its PR #11 is open, ready to land.
function steering() {
  const { c, hub } = setup();
  c.policy = { ...settings, tasks: {} };
  const [assignment] = runPass(c, true).assignments;
  const pr = pull("design", { missing: ["test"], author: "alice" });
  hub.pulls.set(assignment.branch, pr);
  runPass(c, true);
  const reads: string[] = [],
    writers: string[] = [],
    list = hub.list.bind(hub);
  hub.list = <T>(endpoint: string): T[] => {
    reads.push(endpoint);
    return list<T>(endpoint);
  };
  Object.assign(hub, {
    writer: (_repo: string, login: string) => {
      writers.push(login);
      return login !== "mallory";
    },
  });
  const replies = () =>
    hub.comments.filter((x) => x.body.includes("<!-- avoozl:refused "));
  return { c, hub, pr, assignment, reads, writers, replies };
}

test("a writer's steer on the spec issue and on a task PR is read once and names the task, author and comment", () => {
  const { c, hub } = steering();
  const onIssue = hub.post(
      1,
      "/avoozl steer design\nReuse the existing decoder.",
      "alice",
    ),
    onPull = hub.post(11, "  /avoozl steer design  \nKeep one decoder.", "bob");
  const first = runPass(c, true);
  assert.deepEqual(first.commands, [
    {
      word: "steer",
      task: "design",
      author: "alice",
      id: onIssue.id,
      url: `${issueUrl}#issuecomment-${onIssue.id}`,
    },
    {
      word: "steer",
      task: "design",
      author: "bob",
      id: onPull.id,
      url: `${pullUrl}#issuecomment-${onPull.id}`,
    },
  ]);
  // CS3.1-CS3.3: a second pass, and an edit after handling, act on nothing.
  assert.deepEqual(runPass(c, true).commands, []);
  onIssue.body = "/avoozl stop design";
  onPull.body = "/avoozl stop design";
  assert.deepEqual(runPass(c, true).commands, []);
  const state = c.ledger.read().state;
  assert.equal(state.specIssues.mapping.handled, onIssue.id);
  assert.deepEqual(state.tasks.design.handled, { 11: onPull.id });
});

test("a command on one task's PR applies to the task it names", () => {
  const { c, hub } = steering();
  hub.post(11, "/avoozl stop generate", "alice");
  assert.deepEqual(
    runPass(c, true).commands.map((x) => [x.word, x.task]),
    [["stop", "generate"]],
  );
});

test("plain comments, other prefixes, reviews and line comments are not commands", () => {
  const { c, hub, reads, replies } = steering();
  hub.post(1, "Please /avoozl steer design\nlater", "alice");
  hub.post(11, "/avoozlx steer design\nnot a command", "alice");
  hub.post(11, "", "alice");
  hub.reviews.push({
    id: 7,
    user: { login: "alice", type: "User" },
    state: "COMMENTED",
    commit_id: "head-design",
    submitted_at: "2026-01-01T12:00:00.000Z",
  });
  const report = runPass(c, true);
  assert.deepEqual(report.commands, []);
  assert.deepEqual(replies(), []);
  // CS1.1: no read of review bodies' line comments for commands.
  assert.ok(reads.every((e) => !/\/pulls\/\d+\/comments/.test(e)));
});

test("only writers count, the PR author included, and Avoozl's own comments never do", () => {
  const { c, hub, writers, replies } = steering();
  hub.post(11, "/avoozl stop design", "alice");
  hub.post(11, "/avoozl stop design", "driver");
  hub.post(11, `${BOT_LINE}\n\n/avoozl stop design`, "alice");
  hub.post(11, "/avoozl stop design\n<!-- avoozl:note -->", "alice");
  hub.post(11, "/avoozl stop design", "mallory");
  hub.post(1, "/avoozl nope design", "mallory");
  hub.post(1, "/avoozl resume design", "alice");
  const report = runPass(c, true);
  assert.deepEqual(
    report.commands.map((x) => [x.word, x.author]),
    [
      ["resume", "alice"],
      ["stop", "alice"],
    ],
  );
  // CS2.6: a reader's command gets no reply.
  assert.deepEqual(replies(), []);
  // CS2.7: each author's write access is read once per pass.
  assert.deepEqual(writers.filter((login) => login !== "driver").sort(), [
    "alice",
    "mallory",
  ]);
});

test("each bad command gets one reply quoting its line, and nothing else changes", () => {
  const { c, hub, pr, replies } = steering();
  const bad = [
    "/avoozl rewind design",
    "/avoozl stop",
    "/avoozl",
    "/avoozl stop design now",
    "/avoozl steer design\n   \n",
    "/avoozl stop unknown",
    "/avoozl stop release",
  ].map((body) => hub.post(1, body, "alice"));
  const before = JSON.stringify(c.ledger.read().state.tasks);
  const report = runPass(c, true);
  assert.deepEqual(report.commands, []);
  const sent = replies();
  assert.equal(sent.length, bad.length);
  for (const [i, comment] of bad.entries()) {
    const reply = sent[i];
    assert.equal(reply.issue, 1);
    assert.ok(!reply.body.startsWith("/avoozl"));
    assert.ok(reply.body.includes(`> ${comment.body.split("\n")[0]}`));
    assert.ok(reply.body.includes(`${issueUrl}#issuecomment-${comment.id}`));
  }
  assert.match(sent[0].body, /`rewind` is not a command/);
  assert.match(sent[1].body, /names no task/);
  assert.match(sent[3].body, /words after the task ID/);
  assert.match(sent[4].body, /needs input/);
  assert.match(sent[5].body, /`unknown` is not a worker task of `mapping`/);
  assert.match(sent[6].body, /`release` is not a worker task/);
  assert.equal(JSON.stringify(c.ledger.read().state.tasks), before);
  assert.equal(pr.merged, null);
  // CS4.1: a later pass replies to none of them again.
  runPass(c, true);
  assert.equal(replies().length, bad.length);
});

test("a steer or stop for a landed task gets one reply and a resume none", () => {
  const { c, hub, pr, replies } = steering();
  pr.missing = [];
  runPass(c, true);
  assert.equal(runPass(c, true).rows[0].phase.kind, "done");
  const steer = hub.post(1, "/avoozl steer design\nMore tests.", "alice");
  hub.post(1, "/avoozl stop design", "alice");
  hub.post(1, "/avoozl resume design", "alice");
  const report = runPass(c, true);
  assert.deepEqual(
    report.commands.map((x) => x.word),
    ["resume"],
  );
  const sent = replies();
  assert.equal(sent.length, 2);
  assert.match(sent[0].body, /`design` already landed/);
  assert.ok(sent[0].body.includes(`#issuecomment-${steer.id}`));
});

test("a reply already in the thread isn't posted again when its mark was lost", () => {
  const { hub } = steering();
  const command = hub.post(1, "/avoozl rewind design", "alice");
  hub.post(1, `refused\n<!-- avoozl:refused ${command.id} -->`, "driver");
  const writes = hub.writes;
  const result = handleThread(
    hub,
    { repo: slug, number: 1, url: issueUrl, spec: "mapping", tasks: [] },
    hub.comments.filter((x) => x.issue === 1),
    undefined,
    { runner: "driver", writer: () => true, landed: () => false },
  );
  assert.deepEqual(result.replies, []);
  assert.equal(hub.writes, writes);
});

test("a pass reads each open task PR's comments once and no PR comments without one", () => {
  const { c, hub, pr, reads } = steering();
  runPass(c, true);
  assert.equal(
    reads.filter((e) => e === `repos/${slug}/issues/11/comments`).length,
    1,
  );
  reads.length = 0;
  pr.open = false;
  runPass(c, true);
  assert.ok(!reads.includes(`repos/${slug}/issues/11/comments`));
});

test("spec issue commands come from the comments the ledger already read", () => {
  const { c } = steering();
  // A command only the ledger's read holds shows the pass reads no other copy.
  const ledger = c.ledger,
    command = {
      id: 900,
      body: "/avoozl stop design",
      user: { login: "alice" },
    };
  c.ledger = {
    read: () => {
      const snap = ledger.read();
      snap.threads![1].push(command);
      return snap;
    },
    save: ledger.save.bind(ledger),
  };
  assert.deepEqual(
    runPass(c, true).commands.map((x) => x.id),
    [900],
  );
});

test("handled IDs ride in the state comment edit with no other write", () => {
  const { c, hub } = steering();
  runPass(c, true);
  const idle = hub.writes;
  runPass(c, true);
  assert.equal(hub.writes, idle);
  hub.post(11, "/avoozl stop design", "alice");
  assert.equal(runPass(c, true).commands.length, 1);
  assert.equal(hub.writes, idle + 1);
  assert.equal(
    c.ledger.read().state.tasks.design.handled?.[11],
    hub.comments.find((x) => x.body === "/avoozl stop design")!.id,
  );
});

test("an assignment and a repair round tell the worker never to start a comment with /avoozl", () => {
  const { c, pr, assignment } = steering();
  const rule = /Never start a PR or issue comment with \/avoozl/;
  assert.match(assignment.commentRule!, rule);
  Object.assign(pr, { missing: [], failed: ["test"] });
  const report = runPass(c, true);
  assert.equal(report.rows[0].phase.kind, "repair");
  assert.match(report.assignments[0].commentRule!, rule);
  assert.ok(!JSON.stringify(c.ledger.read().state).includes("commentRule"));
});
