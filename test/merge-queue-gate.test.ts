import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import type { ApiRequest } from "../src/github-api.ts";
import { GitHub, type QueuedCommit } from "../src/github.ts";
import { Evaluation, statusFields } from "../src/gate.ts";
import { branch, slug } from "./epic-fixtures.ts";
import { gate, green, other, type GateForge } from "./gate-fixtures.ts";

// MQ4.2: `main` requires the gate and has a merge queue holding `entries`.
function queued(entries: QueuedCommit[][]) {
  const { c, hub } = green();
  const reads: string[] = [];
  hub.queueGated = (_repo, base) => base === "main";
  hub.mergeQueue = (repo, base) => {
    reads.push(`${repo} ${base}`);
    return structuredClone(entries[Math.min(reads.length, entries.length) - 1]);
  };
  const run = () => new Evaluation(gate(c)).runAll().filter((v) => v.commit);
  return { c, hub, reads, run };
}
const entry = (commit?: string, head = "head-design"): QueuedCommit => ({
  number: 11,
  head,
  commit,
  state: "AWAITING_CHECKS",
});
const onCommit = (hub: GateForge, sha: string) =>
  hub.posts.filter((p) => p.startsWith(`${sha} `));

test("MQ4.2: a queued commit whose PR still lands on the same head gets success, and a stop fails it", () => {
  const { hub, run } = queued([[entry("q1")]]);
  const [v] = run();
  assert.deepEqual(
    [v.pr, v.head, v.commit, v.state],
    [11, "head-design", "q1", "success"],
  );
  assert.match(onCommit(hub, "q1")[0], /^q1 success Queued #11: /);
  assert.equal(statusFields(v).commit, "q1");
  // The PR head keeps its own status as well.
  assert.equal(hub.statuses.get("head-design")?.[0].state, "success");
  hub.command(11, "/avoozl stop design", "alice");
  const [stopped] = run();
  assert.equal(stopped.state, "failure");
  assert.match(stopped.reason, /^Queued #11: Task stopped/);
  assert.equal(hub.statuses.get("q1")?.[0].state, "failure");
});

test("MQ5.2: a queued commit of a head the PR no longer has fails, and so does a head that doesn't land", () => {
  const moved = queued([[entry("q1", "old-head")]]);
  const [v] = moved.run();
  assert.equal(v.state, "failure");
  assert.match(
    v.reason,
    /entered with old-head, and its head is now head-design/,
  );
  // MQ5.3: the PR head's own row carries its checks and lenses into the
  // queue, so a head that still waits doesn't pass its queued commit.
  const waiting = queued([[entry("q2")]]);
  waiting.hub.pulls.get(branch("design"))!.missing = ["test"];
  const [w] = waiting.run();
  assert.equal(w.state, "failure");
  assert.match(w.reason, /^Queued #11: checks: /);
});

test("MQ4.2: a queued commit stays pending while an epic can't be read", () => {
  const { c, hub } = green();
  hub.queueGated = () => true;
  hub.mergeQueue = () => [entry("q1")];
  const out = new Evaluation({
    ...gate(c),
    epics: () => {
      throw Error("rate limited");
    },
  })
    .runAll()
    .filter((v) => v.commit);
  assert.equal(out[0].state, "pending");
  assert.match(out[0].reason, /^Queued #11: Avoozl state unreadable/);
});

test("MQ4.3: an entry that left the queue or moved before success gets no status, and an unbuilt one gets none", () => {
  // Left: the reread finds no entry.
  const left = queued([[entry("q1")], []]);
  assert.equal(left.run()[0].posted, false);
  assert.deepEqual(onCommit(left.hub, "q1"), []);
  // Moved: the reread names another PR head.
  const moved = queued([[entry("q1")], [entry("q1", "other")]]);
  assert.equal(moved.run()[0].posted, false);
  assert.deepEqual(onCommit(moved.hub, "q1"), []);
  // Rebuilt: GitHub put the entry on a new queued commit.
  const rebuilt = queued([[entry("q1")], [entry("q1b")]]);
  assert.equal(rebuilt.run()[0].posted, false);
  assert.deepEqual(onCommit(rebuilt.hub, "q1"), []);
  // Another PR: the reread holds the same commit for another PR.
  const swapped = queued([[entry("q1")], [{ ...entry("q1"), number: 12 }]]);
  assert.equal(swapped.run()[0].posted, false);
  assert.deepEqual(onCommit(swapped.hub, "q1"), []);
  // D3: an entry with no queued commit yet waits for a later run.
  const unbuilt = queued([[entry(undefined)]]);
  assert.deepEqual(
    new Evaluation(gate(unbuilt.c)).runAll().map((v) => v.pr),
    [11],
  );
  assert.deepEqual(
    unbuilt.hub.posts.filter((p) => p.includes("Queued")),
    [],
  );
});

test("MQ4.4: the queue is read once per queue base per run, plus one reread before success", () => {
  const { hub, reads, run } = queued([
    [
      entry("q1"),
      { ...entry("q2"), number: 12, head: "h12" },
      { ...entry("q3"), number: 13 },
    ],
  ]);
  // #12 is an ordinary PR whose checks pass, #13 isn't an open PR the gate
  // covers, and #14 goes into a base no destination names.
  hub.others.push(other(12, "h12"), {
    ...other(14, "h14"),
    base: { ref: "release" },
  });
  hub.pushed.set("h12", { failed: [], missing: [] });
  const asked: string[] = [];
  hub.queueGated = (_repo, base) => {
    asked.push(base);
    return base === "main";
  };
  assert.deepEqual(
    run().map((v) => [v.commit, v.state]),
    [
      ["q1", "success"],
      ["q2", "success"],
    ],
  );
  assert.deepEqual(reads, [`${slug} main`, `${slug} main`]);
  assert.deepEqual(asked, ["main"]);
  // A failure needs no reread.
  hub.command(11, "/avoozl stop design", "alice");
  reads.length = 0;
  run();
  assert.deepEqual(reads, [`${slug} main`]);
  // A base without a gated queue isn't read.
  hub.queueGated = () => false;
  reads.length = 0;
  assert.deepEqual(run(), []);
  assert.deepEqual(reads, []);
});

test("MQ4.2, MQ4.4: the queue and its rule come from one GraphQL read and one rules read", () => {
  const sent: string[] = [];
  const rules = [
    { type: "merge_queue", parameters: {} },
    {
      type: "required_status_checks",
      parameters: { required_status_checks: [{ context: "avoozl/gate" }] },
    },
  ];
  class Hub extends GitHub {
    answer: unknown = rules;
    status = 200;
    override login() {
      return "me";
    }
    override exchange(requests: ApiRequest[]) {
      return requests.map((r) => {
        sent.push(`${r.method} ${r.endpoint}`);
        return {
          status: this.status,
          headers: new Map(),
          text: JSON.stringify(this.answer),
        };
      });
    }
  }
  const hub = new Hub();
  assert.equal(hub.queueGated("o/r", "main"), true);
  hub.answer = [rules[0]];
  assert.equal(hub.queueGated("o/r", "main"), false);
  hub.answer = [rules[1]];
  assert.equal(hub.queueGated("o/r", "main"), false);
  // A queue base whose required checks leave out the gate isn't gated.
  hub.answer = [
    rules[0],
    {
      type: "required_status_checks",
      parameters: { required_status_checks: [{ context: "test" }] },
    },
  ];
  assert.equal(hub.queueGated("o/r", "main"), false);
  assert.deepEqual(
    sent,
    Array(4).fill("GET repos/o/r/rules/branches/main?per_page=100&page=1"),
  );
  // A rules read GitHub refuses counts as no gated queue.
  hub.status = 404;
  hub.answer = { message: "Not Found" };
  assert.equal(hub.queueGated("o/r", "main"), false);
  hub.status = 200;
  sent.length = 0;
  hub.answer = {
    data: {
      repository: {
        mergeQueue: {
          entries: {
            nodes: [
              {
                state: "AWAITING_CHECKS",
                headCommit: { oid: "q1" },
                pullRequest: { number: 4, headRefOid: "h4" },
              },
              {
                state: "QUEUED",
                headCommit: null,
                pullRequest: { number: 5, headRefOid: "h5" },
              },
              // An entry whose PR the token can't see names nothing.
              { state: "QUEUED", headCommit: null, pullRequest: null },
            ],
          },
        },
      },
    },
  };
  assert.deepEqual(hub.mergeQueue("o/r", "main"), [
    { number: 4, head: "h4", commit: "q1", state: "AWAITING_CHECKS" },
    { number: 5, head: "h5", commit: undefined, state: "QUEUED" },
  ]);
  assert.deepEqual(sent, ["POST graphql"]);
  hub.answer = { data: { repository: { mergeQueue: null } } };
  assert.deepEqual(hub.mergeQueue("o/r", "main"), []);
});

const read = (path: string) =>
  readFileSync(new URL(`../${path}`, import.meta.url), "utf8");

test("MQ4.5: the hop and its template take merge_group, and the caller runs the gate for its workflow_run", () => {
  for (const hop of [
    read(".github/workflows/avoozl-hop.yml"),
    read("templates/gate/avoozl-hop.yml"),
  ]) {
    assert.match(hop, /^ {2}merge_group:\n {4}types: \[checks_requested]$/m);
    assert.match(hop, /^permissions: \{\}$/m);
    assert.doesNotMatch(hop, /secrets|environment|uses:/);
  }
  for (const caller of [
    read(".github/workflows/avoozl.yml"),
    read("templates/gate/avoozl.yml"),
  ]) {
    // The caller itself can't take merge_group, which runs the queued
    // commit's copy of the file.
    assert.doesNotMatch(caller, /^ {2}merge_group:/m);
    assert.match(
      caller,
      /\(github\.event_name != 'workflow_run' \|\|\n {8}github\.event\.workflow_run\.event == 'merge_group' \|\|\n/,
    );
  }
});

test("MQ4.6: no step checks out or runs the queued commit", () => {
  const reusable = read(".github/workflows/avoozl-gate.yml");
  for (const file of [
    reusable,
    read(".github/workflows/avoozl.yml"),
    read("templates/gate/avoozl.yml"),
  ])
    assert.doesNotMatch(
      file,
      /workflow_run\.head_sha|merge_group\.|gh-readonly-queue|github\.sha\b/,
    );
  // Each checkout names this workflow's commit or the tracker's default
  // branch.
  const refs = [
    ...reusable.matchAll(
      /uses: actions\/checkout@\S+\n {8}with:\n((?: {10}.*\n)+)/g,
    ),
  ].map((m) => m[1].match(/ref: (.*)/)?.[1] ?? "default");
  assert.deepEqual(refs, ["${{ job.workflow_sha }}", "default"]);
});
