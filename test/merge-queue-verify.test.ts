import { test } from "node:test";
import assert from "node:assert/strict";
import { GitHub, type PullFact } from "../src/github.ts";
import { receipt, verifyLanding } from "../src/integration.ts";
import { runPass } from "../src/pass.ts";
import { compile, revision } from "../src/plan.ts";
import { policy, requiredChecks, type Destination } from "../src/policy.ts";
import {
  branch,
  folder,
  Forge,
  now,
  pull,
  settings,
  setup,
  slug,
} from "./epic-fixtures.ts";

// MQ7: main requires a merge queue and lands by squash.
const allGreen = { merge_method: "SQUASH", grouping_strategy: "ALLGREEN" };
const sdk = settings.repositories.sdk;
const dest = (over: Partial<Destination> = {}): Destination => ({
  ...sdk,
  method: "squash",
  lenses: ["adversarial"],
  ...over,
});
const lens = "avoozl/lens/adversarial";
const bot = { login: "github-merge-queue[bot]", type: "Bot" };

/** A PR the queue merged as queued commit G1, behind main, lens green on its head. */
const merged = (over: Partial<PullFact> = {}) =>
  pull("design", {
    merged: now,
    commit: "G1",
    contained: true,
    open: false,
    incorporated: false,
    behind: false,
    checkEvidence: [
      { name: "test", head: "head-design", at: now, runs: [] },
      { name: lens, head: "head-design", at: now, runs: [] },
    ],
    ...over,
  });

/**
 * A queue base whose required checks, lenses included, pass on the commits
 * `passed` names, fail where `failed` names them and are missing elsewhere.
 */
function queue(
  passed: Record<string, string[]>,
  failed: Record<string, string[]> = {},
  gate = true,
) {
  const hub = new Forge();
  hub.queues.set("main", allGreen);
  // MQ4.1: the queue base requires the gate with no strict rule.
  hub.gated = () => false;
  hub.gateRule = () => gate && "loose";
  hub.checks = ((d: Destination, head: string) => {
    const names = requiredChecks(d),
      ok = passed[head] ?? [],
      bad = failed[head] ?? [];
    return {
      runs: [],
      statuses: [],
      sources: [],
      failed: names.filter((n) => bad.includes(n)),
      missing: names.filter((n) => !ok.includes(n) && !bad.includes(n)),
      checkEvidence: names
        .filter((n) => ok.includes(n))
        .map((name) => ({ name, head, at: now, runs: [] })),
    };
  }) as Forge["checks"];
  return hub;
}
const green = { G1: ["test", "avoozl/gate"] };

test("MQ7.1, MQ7.2: a queue merge of the recorded head with checks and the gate on the merge commit verifies, and its receipt names both commits", () => {
  const v = verifyLanding(
    queue(green),
    dest(),
    "start",
    merged(),
    "driver",
    "head-design",
  );
  assert.ok(v.proof, v.reason);
  const evidence = receipt("design", slug, v.proof);
  assert.equal(evidence.commit, "G1");
  assert.equal(evidence.queued, "G1");
  assert.deepEqual(
    evidence.checks?.map((e) => `${e.name}@${e.head}`),
    [`${lens}@head-design`, "test@G1", "avoozl/gate@G1"],
  );
});

test("MQ7.1: a queue merge of another head, or with no recorded head, doesn't verify", () => {
  const other = verifyLanding(
    queue(green),
    dest(),
    "start",
    merged(),
    "driver",
    "head-older",
  );
  assert.equal(other.proof, undefined);
  assert.equal(
    other.reason,
    "The queue merged head head-desi, and the landing decision was for head head-olde.",
  );
  const none = verifyLanding(queue(green), dest(), "start", merged());
  assert.match(none.reason!, /with no landing decision recorded for it/);
});

test("MQ7.1: a failed check or a missing gate on the merge commit doesn't verify", () => {
  const failed = verifyLanding(
    queue({ G1: ["avoozl/gate"] }, { G1: ["test"] }),
    dest(),
    "start",
    merged(),
    "driver",
    "head-design",
  );
  assert.equal(failed.proof, undefined);
  assert.equal(
    failed.reason,
    "Required checks failed on the landed commit G1: `test`.",
  );
  // The gate counts only where the base requires it.
  const gateless = { G1: ["test"] };
  assert.match(
    verifyLanding(
      queue(gateless),
      dest(),
      "start",
      merged(),
      "driver",
      "head-design",
    ).reason!,
    /Run `avoozl\/gate` on the landed commit G1/,
  );
  assert.ok(
    verifyLanding(
      queue(gateless, {}, false),
      dest(),
      "start",
      merged(),
      "driver",
      "head-design",
    ).proof,
  );
});

test("MQ5.1: lenses count on the head, not the merge commit, and a failed or missing lens doesn't verify", () => {
  const verdict = (over: Partial<PullFact>) =>
    verifyLanding(
      queue(green),
      dest(),
      "start",
      merged(over),
      "driver",
      "head-design",
    );
  assert.equal(
    verdict({ failed: [lens, "test"] }).reason,
    `Required checks failed on head head-desi: \`${lens}\`.`,
  );
  assert.equal(
    verdict({ missing: [lens] }).reason,
    `\`${lens}\` hadn't passed on head head-desi when it merged.`,
  );
  // The head's own CI result doesn't count; the merge commit's does.
  const late = verdict({ failed: ["test"], missing: ["test"] }).proof;
  assert.ok(late);
  assert.equal(receipt("design", slug, late).commit, "G1");
  assert.match(verdict({ changes: true }).reason!, /requested changes/);
});

test("MQ7.3: a behind head verifies through the queue for every method", () => {
  for (const method of ["merge", "squash", "rebase"] as const)
    assert.ok(
      verifyLanding(
        queue(green),
        dest({ method }),
        "start",
        merged({ incorporated: false }),
        "driver",
        "head-design",
      ).proof,
      method,
    );
});

test("MQ7.4: on landing: human with a bot merger, the enqueuer counts", () => {
  const hub = queue({ G1: ["avoozl/gate"] }),
    asked: number[] = [];
  let enqueuer: { login: string; type: string } | null = {
    login: "owner",
    type: "User",
  };
  hub.enqueuer = (_repo, number) => (asked.push(number), enqueuer);
  const v = verifyLanding(
    hub,
    dest({ landing: "human" }),
    "start",
    merged({ merger: bot }),
    "driver",
  );
  assert.equal(v.proof?.acceptedBy, "owner");
  // `test` never ran on the merge commit. MQ7.3: the queue built the head
  // on its base, so `base` isn't unmet.
  assert.deepEqual(v.proof?.unmet, ["test"]);
  // A failed check on the merge commit is named, not the head's results;
  // a lens missing on the head is named too.
  const failed = queue({ G1: ["avoozl/gate"] }, { G1: ["test"] }),
    reads: string[] = [],
    checks = failed.checks.bind(failed);
  failed.enqueuer = () => enqueuer;
  failed.checks = ((d: Destination, head: string) => (
    reads.push(head), checks(d, head)
  )) as Forge["checks"];
  // §D7: the merge commit's checks are read once, also for the receipt.
  const cases: [Partial<PullFact>, string[]][] = [
    [{}, ["test"]],
    [{ missing: ["test"] }, ["test"]],
  ];
  for (const [head, unmet] of cases) {
    reads.length = 0;
    assert.deepEqual(
      verifyLanding(
        failed,
        dest({ landing: "human" }),
        "start",
        merged({ merger: bot, ...head }),
      ).proof?.unmet,
      unmet,
    );
    assert.deepEqual(reads, ["G1"]);
  }
  // With the gate met and `test` missing on G1, still one read.
  reads.length = 0;
  const late = queue({ G1: ["avoozl/gate"] }),
    lateChecks = late.checks.bind(late);
  late.enqueuer = () => enqueuer;
  late.checks = ((d: Destination, h: string) => (
    reads.push(h), lateChecks(d, h)
  )) as Forge["checks"];
  verifyLanding(
    late,
    dest({ landing: "human" }),
    "start",
    merged({ merger: bot }),
  );
  assert.deepEqual(reads, ["G1"]);
  assert.deepEqual(
    verifyLanding(
      failed,
      dest({ landing: "human" }),
      "start",
      merged({ merger: bot, missing: [lens] }),
    ).proof?.unmet,
    ["test", lens],
  );
  assert.deepEqual(
    verifyLanding(
      failed,
      dest({ landing: "human" }),
      "start",
      merged({ merger: bot, missing: ["test"] }),
    ).proof?.unmet,
    ["test"],
  );
  // A bot or App that added the PR to the queue is no person's acceptance.
  failed.enqueuer = () => ({ login: "github-actions", type: "Bot" });
  assert.equal(
    verifyLanding(
      failed,
      dest({ landing: "human" }),
      "start",
      merged({ merger: bot }),
    ).proof,
    undefined,
  );

  assert.equal(v.proof?.queued, "G1");
  assert.deepEqual(asked, [11]);
  // A human landing needs no recorded head when every check passed.
  const all = queue(green);
  all.enqueuer = () => enqueuer;
  const met = verifyLanding(
    all,
    dest({ landing: "human" }),
    "start",
    merged({ merger: bot }),
  );
  assert.ok(met.proof);
  assert.equal(met.proof.acceptedBy, undefined);
  // With no enqueuer the bot's merge accepts nothing.
  enqueuer = null;
  assert.equal(
    verifyLanding(
      hub,
      dest({ landing: "human" }),
      "start",
      merged({ merger: bot }),
    ).proof,
    undefined,
  );
});

test("MQ7.4: the GitHub layer reads the newest enqueuer with one GraphQL call", () => {
  const calls: unknown[] = [];
  const hub = (nodes: unknown[]) => {
    const h = new GitHub();
    h.api = <T>(endpoint: string, method?: string, input?: unknown) => {
      // The newest event, with the actor's real type.
      const { query } = input as { query: string };
      assert.match(
        query,
        /timelineItems\(last: 1, itemTypes: \[ADDED_TO_MERGE_QUEUE_EVENT\]\)/,
      );
      assert.match(query, /actor \{ __typename login \}/);
      calls.push([
        endpoint,
        method,
        (input as { variables: unknown }).variables,
      ]);
      return {
        data: { repository: { pullRequest: { timelineItems: { nodes } } } },
      } as T;
    };
    return h;
  };
  assert.deepEqual(
    hub([{ actor: { __typename: "User", login: "owner" } }]).enqueuer(slug, 41),
    { login: "owner", type: "User" },
  );
  assert.deepEqual(
    hub([{ actor: { __typename: "Bot", login: "github-actions" } }]).enqueuer(
      slug,
      41,
    ),
    { login: "github-actions", type: "Bot" },
  );
  assert.equal(hub([]).enqueuer(slug, 41), null);
  assert.deepEqual(calls[0], [
    "graphql",
    "POST",
    { owner: "test", name: "sdk", number: 41 },
  ]);
});

// MQ7.1: the pass records the head it armed and verifies the queue's merge.
const squash = policy({
  ...settings,
  repositories: { sdk: { ...sdk, method: "squash", earlyStart: false } },
  tasks: {},
});

test("MQ7.1, MQ7.2: the pass verifies a queue merge of the head it armed, after the merge commit's checks finish", () => {
  const { c, hub } = setup();
  c.policy = squash;
  hub.gate = true;
  hub.queues.set("main", allGreen);
  runPass(c, true);
  const pr = pull("design", { missing: ["test"] });
  hub.pulls.set(branch("design"), pr);
  runPass(c, true);
  assert.deepEqual(hub.autoMerges, ["arm PR_design head-design"]);
  Object.assign(pr, {
    merged: now,
    commit: "G1",
    contained: true,
    open: false,
    incorporated: false,
    merger: bot,
  });
  hub.pushed.set("G1", { failed: [], missing: ["test"] });
  const waiting = runPass(c, true).rows[0].phase;
  assert.equal(waiting.kind, "conflict");
  assert.match(waiting.next, /on the landed commit G1/);
  hub.pushed.set("G1", { failed: [], missing: [] });
  assert.equal(runPass(c, true).rows[0].phase.kind, "done");
  const stored = c.ledger.read().state.tasks.design.finished;
  assert.equal(stored?.commit, "G1");
  assert.equal(stored?.queued, "G1");
});

test("MQ7.1: the pass verifies a queue merge of the head it asked GitHub to add to the queue", () => {
  const { c, hub } = setup();
  c.policy = squash;
  hub.strictBase = () => false;
  hub.queues.set("main", allGreen);
  hub.asyncResults.set("uuid-1", { status: "enqueued", details: {} });
  runPass(c, true);
  const pr = pull("design");
  hub.pulls.set(branch("design"), pr);
  runPass(c, true);
  const attempt = () => c.ledger.read().state.tasks.design.attempt;
  assert.equal(attempt()?.enqueue?.head, "head-design");
  assert.equal(attempt()?.armed, undefined);
  Object.assign(pr, {
    merged: now,
    commit: "G1",
    contained: true,
    open: false,
    merger: bot,
  });
  hub.pushed.set("G1", { failed: [], missing: [] });
  assert.equal(runPass(c, true).rows[0].phase.kind, "done");
  assert.equal(c.ledger.read().state.tasks.design.finished?.queued, "G1");
});

test("MQ7.4: on landing: human, an authoring PR the queue bot merged lands by its enqueuer's sign-off", () => {
  const spec = {
      ...folder,
      files: {
        "mapping.md":
          "# Mapping\n## Tasks\n- [ ] `write` Write the [runtime](runtime.md) spec\n  - A reviewer can read it.\n",
      },
    },
    runtime = {
      ...folder,
      name: "runtime",
      files: {
        "runtime.md": "# Runtime\n## Tasks\n- [ ] `run` Run it\n  - It runs.\n",
      },
    };
  const land = (enqueuer: { login: string; type: string } | null) => {
    const { c, hub } = setup(spec);
    c.plan = compile("mapping", [spec, runtime]);
    c.approvals.runtime = {
      ...c.approvals.mapping!,
      revision: revision(runtime),
    };
    c.policy = policy({
      ...settings,
      repositories: {
        sdk: { ...sdk, landing: "human", method: "squash", earlyStart: false },
      },
      tasks: {},
    });
    hub.queues.set("main", allGreen);
    hub.enqueuer = () => enqueuer;
    const [a] = runPass(c, true).assignments;
    assert.equal(a.task, "write");
    hub.pulls.set(
      a.branch,
      pull("write", {
        author: "alice",
        merged: now,
        commit: "G1",
        contained: true,
        open: false,
        incorporated: false,
        merger: bot,
      }),
    );
    hub.pushed.set("G1", { failed: [], missing: [] });
    return runPass(c, true).rows.find((r) => r.task === "write")!.phase;
  };
  assert.equal(land({ login: "owner", type: "User" }).kind, "done");
  const unsigned = land(null);
  assert.equal(unsigned.kind, "conflict");
  assert.match(unsigned.next, /without a human sign-off of runtime/);
});

test("MQ7.5: on landing: human, two PRs from one queue merge each land", () => {
  const { c, hub } = setup();
  c.policy = policy({
    ...settings,
    repositories: {
      sdk: { ...sdk, landing: "human", method: "squash", earlyStart: false },
    },
    tasks: {},
  });
  hub.queues.set("main", allGreen);
  const asked: number[] = [];
  hub.enqueuer = (_repo, number) => (
    asked.push(number), { login: "owner", type: "User" }
  );
  runPass(c, true);
  const landed = (id: string, number: number, commit: string) =>
    hub.pulls.set(
      branch(id),
      pull(id, {
        number,
        url: `https://github.com/${slug}/pull/${number}`,
        merged: now,
        commit,
        contained: true,
        open: false,
        incorporated: false,
        merger: bot,
      }),
    );
  landed("design", 11, "G0");
  hub.pushed.set("G0", { failed: [], missing: [] });
  runPass(c, true);
  assert.equal(runPass(c, true).assignments.length, 2);
  // One group: G2 = G1 + #13, and GitHub moves main to G2.
  landed("generate", 12, "G1");
  landed("fixtures", 13, "G2");
  for (const g of ["G1", "G2"]) hub.pushed.set(g, { failed: [], missing: [] });
  const rows = Object.fromEntries(
    runPass(c, true).rows.map((r) => [r.task, r.phase.kind]),
  );
  assert.equal(rows.generate, "done");
  assert.equal(rows.fixtures, "done");
  const tasks = c.ledger.read().state.tasks;
  assert.equal(tasks.generate.finished?.queued, "G1");
  assert.equal(tasks.fixtures.finished?.queued, "G2");
  assert.deepEqual(asked.sort(), [11, 12, 13]);
});
