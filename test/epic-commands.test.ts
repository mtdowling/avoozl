import { test } from "node:test";
import assert from "node:assert/strict";
import { runPass } from "../src/pass.ts";
import { acceptedMark } from "../src/commands.ts";
import { setup, pull, settings, slug } from "./epic-fixtures.ts";

const issueUrl = `https://github.com/${slug}/issues/1`,
  pullUrl = `https://github.com/${slug}/pull/11`;

// CS1-CS3, GP9.4: design is claimed and its PR #11 is open, ready to land.
function steering() {
  const { c, hub } = setup();
  c.policy = { ...settings, tasks: {} };
  const [assignment] = runPass(c, true).assignments;
  const pr = pull("design", { missing: ["test"], author: "alice" });
  hub.pulls.set(assignment.branch, pr);
  runPass(c, true);
  const reads: string[] = [],
    list = hub.list.bind(hub);
  hub.list = <T>(endpoint: string): T[] => {
    reads.push(endpoint);
    return list<T>(endpoint);
  };
  return { c, hub, pr, assignment, reads };
}

test("the App's receipts on the spec issue and on a task PR are read once and name the task, author and comment", () => {
  const { c, hub } = steering();
  const onIssue = hub.command(
      1,
      "/avoozl steer design\nReuse the existing decoder.",
      "alice",
    ),
    onPull = hub.command(
      11,
      "  /avoozl steer design  \nKeep one decoder.",
      "bob",
    );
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
  assert.deepEqual(runPass(c, true).commands, []);
  const state = c.ledger.read().state;
  assert.ok(state.specIssues.mapping.handled! > onIssue.id);
  assert.ok(state.tasks.design.handled![11] > onPull.id);
});

test("a receipt on one task's PR applies to the task it names", () => {
  const { c, hub } = steering();
  hub.command(11, "/avoozl stop generate", "alice");
  assert.deepEqual(
    runPass(c, true).commands.map((x) => [x.word, x.task]),
    [["stop", "generate"]],
  );
});

test("a command with no receipt, and a receipt from anyone but the App, count for nothing", () => {
  const { c, hub, reads } = steering();
  const plain = hub.post(11, "/avoozl stop design", "alice");
  // A person can copy the receipt text, but not the App that posted it.
  hub.post(
    11,
    `Avoozl accepted this command.\n${acceptedMark(plain.id, "stop", "design")}`,
    "alice",
  );
  assert.deepEqual(runPass(c, true).commands, []);
  // CS1.1: no read of review line comments for commands.
  assert.ok(reads.every((e) => !/\/pulls\/\d+\/comments/.test(e)));
});

test("a receipt whose command was deleted counts for nothing", () => {
  const { c, hub } = steering();
  const command = hub.command(11, "/avoozl stop design", "alice");
  hub.comments = hub.comments.filter((x) => x !== command);
  assert.deepEqual(runPass(c, true).commands, []);
});

test("a receipt for a task that landed since takes no steer or stop", () => {
  const { c, hub, pr } = steering();
  pr.missing = [];
  runPass(c, true);
  assert.equal(runPass(c, true).rows[0].phase.kind, "done");
  hub.command(1, "/avoozl steer design\nMore tests.", "alice");
  hub.command(1, "/avoozl stop design", "alice");
  hub.command(1, "/avoozl resume design", "alice");
  assert.deepEqual(
    runPass(c, true).commands.map((x) => x.word),
    ["resume"],
  );
});

test("a pass reads each open task PR's comments once and no PR comments without one", () => {
  const { c, pr, reads } = steering();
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

test("spec issue receipts come from the comments the ledger already read", () => {
  const { c, hub } = steering();
  // A receipt only the ledger's read holds shows the pass reads no other copy.
  const ledger = c.ledger,
    command = {
      id: 900,
      body: "/avoozl stop design",
      user: { login: "alice" },
    },
    receipt = {
      id: 901,
      body: acceptedMark(900, "stop", "design"),
      user: { login: "avoozl-gate[bot]", type: "Bot" },
      performed_via_github_app: { id: hub.app! },
    };
  c.ledger = {
    read: () => {
      const snap = ledger.read();
      snap.threads![1].push(command, receipt);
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
  hub.command(11, "/avoozl stop design", "alice");
  assert.equal(runPass(c, true).commands.length, 1);
  assert.equal(hub.writes, idle + 1);
  assert.equal(
    c.ledger.read().state.tasks.design.handled?.[11],
    Math.max(...hub.comments.filter((x) => x.issue === 11).map((x) => x.id)),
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
