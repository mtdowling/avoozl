import { test } from "node:test";
import assert from "node:assert/strict";
import { GitHub, GitHubHttpError, type PullFact } from "../src/github.ts";
import { runPass } from "../src/pass.ts";
import { RateLimited } from "../src/poll-cache.ts";
import { policy } from "../src/policy.ts";
import { compile } from "../src/plan.ts";
import { splitRefs } from "../src/spec/spec-refs.ts";
import {
  firstJump,
  jumpReason,
  passed,
  waitingOn,
  type Jump,
} from "../src/queue-jump.ts";
import {
  atMinute,
  branch,
  folder,
  markdown,
  pull,
  settings,
  setup,
  slug,
} from "./epic-fixtures.ts";

const allGreen = { merge_method: "SQUASH", grouping_strategy: "ALLGREEN" };
// design waits on nothing, and generate, fixtures and release wait on it.
const tagged = {
  ...folder,
  files: {
    "mapping.md": markdown.replace(
      "`design` Define union mapping",
      "`design` Define union mapping (**CI-SPEED**)",
    ),
  },
};
// Two tasks that run side by side, so two PRs into main can jump at once.
const pair = (generate: string, fixtures: string) => ({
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
      `  - [ ] \`generate\` Generate unions${generate}`,
      "    - The generator emits a union.",
      `  - [ ] \`fixtures\` Write fixtures${fixtures}`,
      "    - Fixtures compile.",
    ].join("\n"),
  },
});
type Spec = ReturnType<typeof pair> | typeof folder;
// design's PR #11 into a squash queue base on `main`, whose head is `base`.
// `dest` overrides the destination; `gate` says whether the rules require
// avoozl/gate. Unblocks needs 10 waiting tasks unless `dest` says otherwise.
function jumpBase(
  over: Partial<PullFact> = {},
  {
    spec = folder as Spec,
    gate = false,
    dest = {} as Record<string, unknown>,
  } = {},
) {
  const { c, hub } = setup(spec);
  c.policy = policy({
    ...settings,
    repositories: {
      sdk: {
        ...settings.repositories.sdk,
        method: "squash",
        landing: "auto",
        queueJumpUnblocks: 10,
        ...dest,
      },
    },
    tasks: {},
    progress: "pull",
  });
  hub.gate = gate;
  hub.strictBase = () => false;
  hub.queues.set("main", allGreen);
  runPass(c, true);
  const pr = pull("design", { baseHead: "base", ...over });
  hub.pulls.set(branch("design"), pr);
  const design = () => c.ledger.read().state.tasks.design;
  return { c, hub, pr, design };
}
const row = (r: ReturnType<typeof runPass>, task = "design") =>
  r.rows.find((x) => x.task === task)!;
const puts = (hub: ReturnType<typeof jumpBase>["hub"]) =>
  hub.mergeAsync.filter((m) => m.method === "PUT");
// Entries of PRs no task owns, at positions 1 up, `built` of them built.
function queueOf(hub: ReturnType<typeof jumpBase>["hub"], n = 2, built = 0) {
  for (let i = 0; i < n; i++)
    hub.outsiders.set(41 + i, {
      position: i + 1,
      state: i < built ? "AWAITING_CHECKS" : "QUEUED",
      ...(i < built ? { built: true } : {}),
    });
}
const redBase = (hub: ReturnType<typeof jumpBase>["hub"]) =>
  hub.pushed.set("base", { failed: ["test"], missing: [] });
const jumped = (id = "design", head = `head-${id}`) => `PR_${id} ${head} jump`;
const comments = (hub: ReturnType<typeof jumpBase>["hub"], n = 11) =>
  hub.comments.filter((x) => x.issue === n && x.body.startsWith("Jumped"));

test("MQ11.1, MQ13.1, MQ15.1: a red base and a head that holds it and passes the check give one jump, its comment and actions line", () => {
  const { c, hub, design } = jumpBase();
  redBase(hub);
  queueOf(hub, 2, 1);
  const r = runPass(c, true);
  assert.deepEqual(hub.queueAdds, [jumped()]);
  assert.deepEqual(puts(hub), []);
  assert.deepEqual(hub.autoMerges, []);
  assert.equal(row(r).phase.kind, "merge-queue");
  assert.match(row(r).phase.next, /jumped .* for base-red/);
  const text =
    "Jumped the main queue: base-red, test fails on base, 2 PRs held, 2 entries passed, 1 rebuilt";
  assert.deepEqual(
    comments(hub).map((x) => x.body),
    [`${text}.`],
  );
  assert.ok(r.actions.includes(`${text}: ${pull("design").url}`));
  assert.equal(design().attempt?.jump?.state, "accepted");
  assert.equal(design().attempt?.jump?.reason, "base-red");
  // MQ12.4, MQ15.2: no second jump for the head, and the row names it.
  const again = runPass(c, true);
  assert.deepEqual(hub.queueAdds, [jumped()]);
  assert.equal(comments(hub).length, 1);
  assert.equal(row(again).phase.kind, "merge-queue");
  assert.match(row(again).phase.next, /It jumped the queue for base-red\./);
  assert.ok(!again.actions.some((a) => a.startsWith("Jumped")));
});

test("MQ11.1: a red base and a head behind it give a jump only when the PR changes a workflow", () => {
  for (const [file, jumps] of [
    ["src/union.ts", false],
    [".github/workflows/ci.yml", true],
  ] as const) {
    const { c, hub } = jumpBase({ behind: true, mergeable: true });
    redBase(hub);
    queueOf(hub);
    hub.compares.set("base...head-design", { files: [{ filename: file }] });
    runPass(c, true);
    assert.deepEqual(hub.queueAdds, jumps ? [jumped()] : [], file);
    assert.equal(puts(hub).length, jumps ? 0 : 1, file);
  }
});

test("MQ11.1: a green base, or one failing a check the destination doesn't name, gives no base-red jump", () => {
  const { c, hub } = jumpBase();
  queueOf(hub);
  runPass(c, true);
  assert.deepEqual(hub.queueAdds, []);
  assert.equal(puts(hub).length, 1);
  // A base failing a check the destination doesn't name isn't red.
  const other = jumpBase();
  other.hub.pushed.set("base", { failed: ["lint"], missing: [] });
  queueOf(other.hub);
  runPass(other.c, true);
  assert.deepEqual(other.hub.queueAdds, []);
});

test("MQ11.1, MQ16.2: enough waiting tasks give an unblocks jump, and fewer than queueJumpUnblocks give none", () => {
  // generate, fixtures and release wait on design.
  for (const [unblocks, jumps] of [
    [3, true],
    [4, false],
  ] as const) {
    const { c, hub } = jumpBase({}, { dest: { queueJumpUnblocks: unblocks } });
    queueOf(hub);
    runPass(c, true);
    assert.deepEqual(hub.queueAdds, jumps ? [jumped()] : [], `${unblocks}`);
    if (jumps)
      assert.deepEqual(
        comments(hub).map((x) => x.body),
        [
          "Jumped the main queue: unblocks, 3 tasks wait on design, 2 entries passed, 0 rebuilt.",
        ],
      );
  }
});

test("MQ11.3: waiting tasks that don't outnumber the entries GitHub started ahead give no jump", () => {
  for (const [built, jumps] of [
    [3, false],
    [2, true],
  ] as const) {
    const { c, hub } = jumpBase({}, { dest: { queueJumpUnblocks: 3 } });
    queueOf(hub, 3, built);
    runPass(c, true);
    assert.deepEqual(hub.queueAdds, jumps ? [jumped()] : [], `${built}`);
  }
});

test("MQ11.1, MQ11.2: a (**CI-SPEED**) task gives one ci-speed jump, and an untagged one none", () => {
  for (const spec of [tagged, folder]) {
    const { c, hub } = jumpBase({}, { spec });
    queueOf(hub, 1);
    runPass(c, true);
    assert.deepEqual(hub.queueAdds, spec === tagged ? [jumped()] : []);
    if (spec === tagged)
      assert.deepEqual(
        comments(hub).map((x) => x.body),
        [
          "Jumped the main queue: ci-speed, design is tagged (**CI-SPEED**), 1 entry passed, 0 rebuilt.",
        ],
      );
  }
});

test("MQ11.3: an empty queue, or a PR at position 1, gives no jump", () => {
  const empty = jumpBase({}, { spec: tagged });
  runPass(empty.c, true);
  assert.deepEqual(empty.hub.queueAdds, []);
  assert.equal(puts(empty.hub).length, 1);
  const first = jumpBase(
    { queue: { position: 1, state: "AWAITING_CHECKS" } },
    { spec: tagged },
  );
  first.hub.outsiders.set(41, { position: 2, state: "QUEUED" });
  assert.equal(row(runPass(first.c, true)).phase.kind, "merge-queue");
  assert.deepEqual(first.hub.dequeues, []);
  assert.deepEqual(first.hub.queueAdds, []);
});

test("MQ12.1: a jump in flight in the queue gives no other jump", () => {
  const { c, hub } = jumpBase({}, { spec: tagged });
  hub.outsiders.set(41, { position: 1, state: "QUEUED", jump: true });
  runPass(c, true);
  assert.deepEqual(hub.queueAdds, []);
  assert.equal(puts(hub).length, 1);
});

test("MQ12.1, MQ12.2: of two PRs that could jump into one base, base-red goes first and the other gets MQ3's add", () => {
  const { c, hub } = jumpBase({}, { spec: pair(" (**CI-SPEED**)", "") });
  redBase(hub);
  queueOf(hub);
  hub.pulls.clear();
  hub.pulls.set(branch("generate"), pull("generate", { number: 21 }));
  hub.pulls.set(
    branch("fixtures"),
    pull("fixtures", { number: 22, baseHead: "base" }),
  );
  // generate's head is behind the red base and changes no workflow.
  hub.pulls.get(branch("generate"))!.behind = true;
  hub.pulls.get(branch("generate"))!.mergeable = true;
  const r = runPass(c, true);
  assert.deepEqual(hub.queueAdds, [jumped("fixtures")]);
  assert.deepEqual(
    puts(hub).map((m) => m.endpoint),
    [`repos/${slug}/pulls/21/merge-async`],
  );
  // Each row stays in its task's place.
  assert.deepEqual(
    r.rows.map((x) => [x.task, x.phase.kind]),
    [
      ["generate", "landing"],
      ["fixtures", "merge-queue"],
    ],
  );
});

test("MQ12.2: of two ci-speed PRs into one base, the lower PR number jumps", () => {
  const { c, hub } = jumpBase(
    {},
    { spec: pair(" (**CI-SPEED**)", " (**CI-SPEED**)") },
  );
  queueOf(hub);
  hub.pulls.clear();
  hub.pulls.set(branch("generate"), pull("generate", { number: 23 }));
  hub.pulls.set(branch("fixtures"), pull("fixtures", { number: 22 }));
  runPass(c, true);
  assert.deepEqual(hub.queueAdds, [jumped("fixtures")]);
  assert.equal(puts(hub).length, 1);
});

test("MQ12.2: firstJump orders base-red, ci-speed, the most waiting, then the lowest PR", () => {
  const j = (reason: Jump["reason"], number: number, waiting = 0): Jump => ({
    reason,
    number,
    waiting,
    ahead: 1,
    building: 0,
  });
  const list = [
    j("unblocks", 1, 3),
    j("unblocks", 2, 5),
    j("ci-speed", 4),
    j("ci-speed", 3),
    j("base-red", 9),
  ].sort(firstJump);
  assert.deepEqual(
    list.map((x) => x.number),
    [9, 3, 4, 2, 1],
  );
});

test("MQ12.3: a required check pending on the head gives no jump, and no auto-merge on a gated base", () => {
  const { c, hub, pr } = jumpBase(
    { missing: ["test"], pending: ["test"] },
    { spec: tagged, gate: true },
  );
  queueOf(hub);
  const r = row(runPass(c, true));
  assert.equal(r.phase.kind, "checks");
  assert.match(r.phase.next, /Avoozl jumps it to the front/);
  assert.deepEqual(hub.autoMerges, []);
  assert.deepEqual(hub.queueAdds, []);
  // MQ12.3: the checks pass, and the jump waits for the gate on the head.
  Object.assign(pr, { missing: [], pending: [] });
  const waiting = row(runPass(c, true));
  assert.equal(waiting.phase.kind, "landing");
  assert.match(waiting.phase.next, /once avoozl\/gate passes on head-design/);
  assert.deepEqual(hub.autoMerges, []);
  assert.deepEqual(hub.queueAdds, []);
  hub.gates.set("head-design", "success");
  runPass(c, true);
  assert.deepEqual(hub.queueAdds, [jumped()]);
  assert.deepEqual(hub.autoMerges, []);
});

test("MQ12.3: a gated base arms a PR waiting on checks when it has no reason to jump", () => {
  const { c, hub } = jumpBase(
    { missing: ["test"], pending: ["test"] },
    { gate: true },
  );
  queueOf(hub);
  runPass(c, true);
  assert.deepEqual(hub.autoMerges, ["arm PR_design head-design"]);
});

test("MQ12.4: a jump GitHub refused for another reason isn't tried again for the head, and the PR gets MQ3's add", () => {
  const { c, hub, pr, design } = jumpBase({}, { spec: tagged });
  queueOf(hub);
  hub.queueAnswers = [
    new GitHubHttpError(
      422,
      "GraphQL: Failed to add PR #11: expected head oid does not match the current head oid",
    ),
  ];
  runPass(c, true);
  assert.equal(design().attempt?.jump?.state, "failed");
  assert.equal(puts(hub).length, 1);
  runPass(c, true);
  assert.deepEqual(hub.queueAdds, [jumped()]);
  assert.equal(comments(hub).length, 0);
  // A new head may jump once.
  pr.head = "head-2";
  hub.asyncAnswer = { status: "pending", details: { uuid: "uuid-2" } };
  runPass(c, true);
  assert.deepEqual(hub.queueAdds, [jumped(), jumped("design", "head-2")]);
});

test("MQ13.2, MQ14.1: a queued PR with ADMIN gets one dequeue and one jump enqueue with its head", () => {
  const { c, hub, design } = jumpBase(
    { queue: { position: 3, state: "QUEUED" } },
    { spec: tagged },
  );
  queueOf(hub, 2, 2);
  const r = row(runPass(c, true));
  assert.deepEqual(hub.dequeues, ["PR_design"]);
  assert.deepEqual(hub.queueAdds, [jumped()]);
  assert.equal(r.phase.kind, "merge-queue");
  assert.match(r.phase.next, /Avoozl jumped it to the front for ci-speed/);
  assert.equal(design().attempt?.jump?.dequeued, design().attempt?.jump?.at);
  assert.deepEqual(
    comments(hub).map((x) => x.body),
    [
      "Jumped the main queue: ci-speed, design is tagged (**CI-SPEED**), 2 entries passed, 2 rebuilt.",
    ],
  );
  // MQ6.3, MQ13.4: the jump's dequeue isn't MQ6's, so the PR still lands,
  // with no removal read, and a later stop still takes it out.
  for (let i = 0; i < 2; i++)
    assert.equal(row(runPass(c, true)).phase.kind, "merge-queue");
  assert.deepEqual(hub.removalReads, []);
  assert.equal(design().attempt?.queue?.dequeued, undefined);
});

test("MQ12.3: a queued PR waits for avoozl/gate on its head before its dequeue", () => {
  const { c, hub } = jumpBase(
    { queue: { position: 3, state: "QUEUED" } },
    { spec: tagged, gate: true },
  );
  queueOf(hub);
  runPass(c, true);
  assert.deepEqual(hub.dequeues, []);
  hub.gates.set("head-design", "success");
  runPass(c, true);
  assert.deepEqual(hub.dequeues, ["PR_design"]);
});

test("MQ12.1: once a queued PR's jump is taken, no other queued PR into the base jumps", () => {
  const { c, hub } = jumpBase(
    {},
    { spec: pair(" (**CI-SPEED**)", " (**CI-SPEED**)") },
  );
  queueOf(hub);
  hub.pulls.clear();
  for (const [id, n, at] of [
    ["generate", 21, 3],
    ["fixtures", 22, 4],
  ] as const)
    hub.pulls.set(
      branch(id),
      pull(id, { number: n, queue: { position: at, state: "QUEUED" } }),
    );
  runPass(c, true);
  assert.deepEqual(hub.dequeues, ["PR_generate"]);
  assert.deepEqual(hub.queueAdds, [jumped("generate")]);
});

test("MQ15.1: a queued PR's base-red jump counts the other PRs, not itself", () => {
  const { c, hub } = jumpBase({ queue: { position: 3, state: "QUEUED" } }, {});
  redBase(hub);
  queueOf(hub);
  runPass(c, true);
  assert.deepEqual(
    comments(hub).map((x) => x.body),
    [
      "Jumped the main queue: base-red, test fails on base, 2 PRs held, 2 entries passed, 0 rebuilt.",
    ],
  );
});

test("MQ14.1: a queued PR without ADMIN and no accepted jump gets no dequeue, and one after an accepted jump does", () => {
  const { c, hub, pr } = jumpBase({}, { spec: tagged });
  hub.permission = "WRITE";
  queueOf(hub);
  pr.queue = { position: 3, state: "QUEUED" };
  runPass(c, true);
  assert.deepEqual(hub.dequeues, []);
  assert.deepEqual(hub.queueAdds, []);
  // A PR out of the queue may jump on any role, and GitHub takes it.
  pr.queue = null;
  pr.head = "head-2";
  runPass(c, true);
  assert.deepEqual(hub.queueAdds, [jumped("design", "head-2")]);
  assert.deepEqual(c.ledger.read().state.jumps?.[slug]?.accepted, c.now);
  pr.head = "head-3";
  pr.queue = { position: 3, state: "QUEUED" };
  runPass(c, true);
  assert.deepEqual(hub.dequeues, ["PR_design"]);
  assert.equal(hub.queueAdds.at(-1), jumped("design", "head-3"));
});

test("MQ14.1: a viewerPermission that reads null gives no jump, and the PR gets MQ3's add", () => {
  const { c, hub } = jumpBase({}, { spec: tagged });
  hub.permission = null;
  queueOf(hub);
  runPass(c, true);
  assert.deepEqual(hub.queueAdds, []);
  assert.equal(puts(hub).length, 1);
  assert.deepEqual(hub.permissionReads, [slug]);
});

test("MQ14.1, §D7: a pass reads viewerPermission at most once per repository", () => {
  const { c, hub } = jumpBase(
    {},
    { spec: pair(" (**CI-SPEED**)", " (**CI-SPEED**)") },
  );
  hub.permission = null;
  queueOf(hub);
  hub.pulls.clear();
  hub.pulls.set(branch("generate"), pull("generate", { number: 21 }));
  hub.pulls.set(branch("fixtures"), pull("fixtures", { number: 22 }));
  runPass(c, true);
  assert.deepEqual(hub.permissionReads, [slug]);
});

test("MQ14.2, MQ14.3: a jump refused for permission gives an MQ3 add, one notice owned by the owner, and no later jump in the repository", () => {
  const { c, hub, pr, design } = jumpBase({}, { spec: tagged });
  hub.permission = "WRITE";
  queueOf(hub);
  hub.queueAnswers = [
    new GitHubHttpError(
      422,
      "GraphQL: driver does not have permission to jump the queue",
    ),
  ];
  const r = runPass(c, true);
  assert.equal(design().attempt?.jump?.state, "refused");
  assert.equal(puts(hub).length, 1);
  const notices = (x: ReturnType<typeof runPass>) =>
    x.waits.filter((w) => w.task === `queue jumps in ${slug}`);
  assert.equal(notices(r).length, 1);
  const [n] = notices(r);
  assert.equal(n.phase.owner, "driver");
  assert.equal(n.notice, "configuration");
  for (const word of [
    "driver",
    slug,
    "Jump to the front of the queue",
    "queueJump to off",
  ])
    assert.ok(n.phase.next.includes(word), word);
  // MQ14.3: a new head doesn't try again while the login isn't ADMIN.
  pr.head = "head-2";
  hub.asyncAnswer = { status: "pending", details: { uuid: "uuid-2" } };
  const later = runPass(c, true);
  assert.deepEqual(hub.queueAdds, [jumped()]);
  assert.equal(notices(later).length, 1);
  // queueJump off drops the notice.
  const auto = c.policy;
  c.policy = policy({
    ...settings,
    repositories: {
      sdk: { ...settings.repositories.sdk, queueJump: "off" },
    },
  });
  assert.equal(notices(runPass(c, false)).length, 0);
  // ADMIN lifts the refusal.
  c.policy = auto;
  hub.permission = "ADMIN";
  pr.head = "head-3";
  runPass(c, true);
  assert.equal(hub.queueAdds.at(-1), jumped("design", "head-3"));
});

// generate's and fixtures' PRs #21 and #22 into main, at `position` when
// queued, with design landed.
function twoPRs(spec = pair(" (**CI-SPEED**)", " (**CI-SPEED**)")) {
  const base = jumpBase({}, { spec });
  base.hub.pulls.clear();
  for (const [id, n] of [
    ["generate", 21],
    ["fixtures", 22],
  ] as const)
    base.hub.pulls.set(branch(id), pull(id, { number: n, baseHead: "base" }));
  const pr = (id: string) => base.hub.pulls.get(branch(id))!;
  return { ...base, pr };
}

test("MQ14.3: a queued PR's refusal in this pass stops the next queued PR's dequeue", () => {
  const { c, hub, pr } = twoPRs();
  hub.permission = "WRITE";
  queueOf(hub);
  // An accepted jump lets a WRITE login jump a queued PR.
  runPass(c, true);
  assert.deepEqual(hub.queueAdds, [jumped("generate")]);
  pr("generate").head = "g2";
  pr("generate").queue = { position: 3, state: "QUEUED" };
  pr("fixtures").head = "f2";
  pr("fixtures").queue = { position: 4, state: "QUEUED" };
  hub.queueAnswers = [new GitHubHttpError(422, "GraphQL: permission denied")];
  runPass(c, true);
  assert.deepEqual(hub.dequeues, ["PR_generate"]);
  assert.deepEqual(hub.queueAdds.slice(1), [
    jumped("generate", "g2"),
    "PR_generate g2 add",
  ]);
});

test("MQ15.1: a base-red jump counts another candidate into the base as held", () => {
  const { c, hub } = twoPRs(pair("", ""));
  redBase(hub);
  queueOf(hub);
  runPass(c, true);
  assert.deepEqual(
    comments(hub, 21).map((x) => x.body),
    [
      "Jumped the main queue: base-red, test fails on base, 3 PRs held, 2 entries passed, 0 rebuilt.",
    ],
  );
});

test("MQ12.4, MQ13.3, MQ13.4: a pass stopped by a rate limit after the jump's dequeue leads the next pass to add the PR back once", () => {
  for (const at of ["jump", "back"] as const) {
    const { c, hub, design } = jumpBase(
      { queue: { position: 3, state: "QUEUED" } },
      { spec: tagged },
    );
    queueOf(hub);
    hub.removals.set(11, { reason: "dequeued by driver", at: c.now });
    hub.queueAnswers =
      at === "jump"
        ? [new RateLimited(Date.parse(c.now) + 60000)]
        : [
            new GitHubHttpError(422, "GraphQL: Jump not allowed"),
            new RateLimited(Date.parse(c.now) + 60000),
          ];
    assert.throws(() => runPass(c, true), RateLimited);
    assert.ok(design().attempt?.jump?.dequeued, at);
    const sent = hub.queueAdds.length;
    runPass(c, false);
    assert.equal(hub.queueAdds.length, sent, at);
    const next = runPass(c, true),
      r = row(next);
    assert.equal(r.phase.kind, "landing", at);
    // GitHub's answer, when it came, is kept.
    assert.match(
      r.phase.next,
      at === "jump"
        ? /the pass stopped before GitHub answered\. Avoozl added it back/
        : /GraphQL: Jump not allowed\. Avoozl added it back/,
    );
    assert.ok(
      next.actions.includes(
        `Added ${pull("design").url} back to the main merge queue after its jump`,
      ),
    );
    assert.equal(hub.queueAdds.at(-1), "PR_design head-design add", at);
    const adds = hub.queueAdds.length;
    for (let i = 0; i < 2; i++)
      assert.equal(row(runPass(c, true)).phase.kind, "merge-queue", at);
    assert.equal(hub.queueAdds.length, adds);
    assert.deepEqual(hub.dequeues, ["PR_design"]);
  }
});

test("MQ14.2, MQ14.3: a permission refusal is saved before the add back, so a rate limit there leaves no later jump in the repository", () => {
  const { c, hub, pr } = twoPRs();
  hub.permission = "WRITE";
  queueOf(hub);
  // An accepted jump lets a WRITE login jump a queued PR.
  runPass(c, true);
  pr("generate").head = "g2";
  pr("generate").queue = { position: 3, state: "QUEUED" };
  pr("fixtures").head = "f2";
  pr("fixtures").queue = { position: 4, state: "QUEUED" };
  hub.queueAnswers = [
    new GitHubHttpError(422, "GraphQL: permission denied"),
    new RateLimited(Date.parse(c.now) + 60000),
  ];
  assert.throws(() => runPass(c, true), RateLimited);
  const saved = c.ledger.read().state;
  assert.equal(saved.jumps?.[slug]?.refused, c.now);
  assert.equal(saved.tasks.generate.attempt?.jump?.state, "refused");
  const r = runPass(c, true);
  assert.deepEqual(hub.dequeues, ["PR_generate"]);
  assert.equal(hub.queueAdds.at(-1), "PR_generate g2 add");
  assert.match(row(r, "generate").phase.next, /GraphQL: permission denied/);
  assert.ok(r.waits.some((w) => w.task === `queue jumps in ${slug}`));
});

test("MQ13.3: a next-pass add back GitHub refuses leaves the PR for a person", () => {
  const { c, hub } = jumpBase(
    { queue: { position: 3, state: "QUEUED" } },
    { spec: tagged },
  );
  queueOf(hub);
  hub.queueAnswers = [
    new RateLimited(Date.parse(c.now) + 60000),
    new GitHubHttpError(422, "GraphQL: Queue is locked"),
  ];
  assert.throws(() => runPass(c, true), RateLimited);
  for (let i = 0; i < 2; i++) {
    const r = row(runPass(c, true));
    assert.equal(r.phase.kind, "human-merge");
    assert.match(
      r.phase.next,
      /It refused to add it back: GraphQL: Queue is locked\./,
    );
  }
  assert.equal(hub.queueAdds.length, 2);
  assert.deepEqual(hub.removalReads, []);
});

test("MQ13.3: a pass that doesn't control the attempt makes no next-pass add back", () => {
  const { c, hub } = jumpBase(
    { queue: { position: 3, state: "QUEUED" } },
    { spec: tagged },
  );
  queueOf(hub);
  hub.queueAnswers = [new RateLimited(Date.parse(c.now) + 60000)];
  assert.throws(() => runPass(c, true), RateLimited);
  const snap = c.ledger.read(),
    state = structuredClone(snap.state);
  state.tasks.design.attempt!.host = "remote";
  c.ledger.save(snap, state, "base");
  runPass(c, true);
  assert.deepEqual(hub.queueAdds, [jumped()]);
});

test("MQ13.3: a dequeue that took but answered with a network error leads the next pass to add the PR back", () => {
  const { c, hub, pr } = jumpBase(
    { queue: { position: 3, state: "QUEUED" } },
    { spec: tagged },
  );
  queueOf(hub);
  hub.removals.set(11, { reason: "dequeued by driver", at: c.now });
  hub.dequeue = () => {
    pr.queue = null;
    throw Error("socket hang up");
  };
  const first = row(runPass(c, true));
  assert.equal(first.phase.kind, "configuration");
  assert.match(first.phase.next, /socket hang up/);
  const r = row(runPass(c, true));
  assert.equal(r.phase.kind, "landing");
  assert.deepEqual(hub.queueAdds, ["PR_design head-design add"]);
  assert.deepEqual(hub.removalReads, []);
});

// GitHub removes design's PR for failed checks, and the next row says so.
function removedByGitHub(
  c: ReturnType<typeof jumpBase>["c"],
  hub: ReturnType<typeof jumpBase>["hub"],
  pr: PullFact,
) {
  pr.queue = null;
  hub.removals.set(11, { reason: "failed checks", at: atMinute(5) });
  const r = row(runPass(c, true));
  assert.equal(r.phase.kind, "human-merge");
  assert.match(r.phase.next, /GitHub removed .*: failed checks/);
}

test("MQ13.4: a stopped jump whose PR stayed queued leaves a later GitHub removal as GitHub's, with no add back", () => {
  const { c, hub, pr } = jumpBase(
    { queue: { position: 3, state: "QUEUED" } },
    { spec: tagged },
  );
  queueOf(hub);
  const dequeue = hub.dequeue.bind(hub);
  hub.dequeue = () => {
    throw new RateLimited(Date.parse(c.now) + 60000);
  };
  assert.throws(() => runPass(c, true), RateLimited);
  hub.dequeue = dequeue;
  // A read-only pass saves nothing.
  runPass(c, false);
  assert.ok(c.ledger.read().state.tasks.design.attempt?.jump?.dequeued);
  assert.equal(row(runPass(c, true)).phase.kind, "merge-queue");
  assert.equal(
    c.ledger.read().state.tasks.design.attempt?.jump?.dequeued,
    undefined,
  );
  removedByGitHub(c, hub, pr);
  assert.deepEqual(hub.queueAdds, []);
});

test("MQ12.4: a rate limit at the jump of a PR out of the queue gives MQ3's add on the next pass, with no second jump", () => {
  const { c, hub } = jumpBase({}, { spec: tagged });
  queueOf(hub);
  hub.queueAnswers = [new RateLimited(Date.parse(c.now) + 60000)];
  assert.throws(() => runPass(c, true), RateLimited);
  runPass(c, true);
  assert.deepEqual(hub.queueAdds, [jumped()]);
  assert.equal(puts(hub).length, 1);
});

test("MQ6.4, MQ13.4: a queued PR GitHub removes after an accepted jump shows the removal and isn't added back", () => {
  const { c, hub, pr } = jumpBase(
    { queue: { position: 3, state: "QUEUED" } },
    { spec: tagged },
  );
  queueOf(hub);
  runPass(c, true);
  removedByGitHub(c, hub, pr);
  assert.deepEqual(hub.queueAdds, [jumped()]);
});

test("MQ12.4: a pass stopped by a rate limit at the jump's dequeue makes no second jump for the head", () => {
  const { c, hub } = jumpBase(
    { queue: { position: 3, state: "QUEUED" } },
    { spec: tagged },
  );
  queueOf(hub);
  let calls = 0;
  hub.dequeue = () => {
    calls++;
    throw new RateLimited(Date.parse(c.now) + 60000);
  };
  assert.throws(() => runPass(c, true), RateLimited);
  runPass(c, true);
  assert.equal(calls, 1);
  assert.deepEqual(hub.queueAdds, []);
});

test("MQ14.3: a refusal in this pass stops every other PR's jump in the repository", () => {
  const { c, hub } = jumpBase(
    {},
    { spec: pair(" (**CI-SPEED**)", " (**CI-SPEED**)") },
  );
  hub.permission = "WRITE";
  queueOf(hub);
  hub.pulls.clear();
  hub.pulls.set(branch("generate"), pull("generate", { number: 21 }));
  hub.pulls.set(branch("fixtures"), pull("fixtures", { number: 22 }));
  hub.queueAnswers = [new GitHubHttpError(422, "GraphQL: permission denied")];
  runPass(c, true);
  assert.deepEqual(hub.queueAdds, [jumped("generate")]);
  assert.equal(puts(hub).length, 2);
});

test("MQ13.3: a failed enqueue after the dequeue gives one add back, and both answers show on the row", () => {
  const { c, hub, design } = jumpBase(
    { queue: { position: 3, state: "QUEUED" } },
    { spec: tagged },
  );
  queueOf(hub);
  hub.queueAnswers = [new GitHubHttpError(422, "GraphQL: Jump not allowed")];
  const r = row(runPass(c, true));
  assert.deepEqual(hub.queueAdds, [jumped(), "PR_design head-design add"]);
  assert.equal(r.phase.kind, "merge-queue");
  assert.match(
    r.phase.next,
    /refused its jump: GraphQL: Jump not allowed\. Avoozl added it back/,
  );
  assert.equal(design().attempt?.jump?.back, "added");
  runPass(c, true);
  assert.equal(hub.queueAdds.length, 2);
  assert.equal(comments(hub).length, 0);
});

test("MQ13.3, MQ13.4: a PR the add back also failed for waits for a person, with no removal read and no other add", () => {
  const { c, hub } = jumpBase(
    { queue: { position: 3, state: "QUEUED" } },
    { spec: tagged },
  );
  queueOf(hub);
  hub.queueAnswers = [
    new GitHubHttpError(422, "GraphQL: Jump not allowed"),
    new GitHubHttpError(422, "GraphQL: Queue is locked"),
  ];
  for (let i = 0; i < 2; i++) {
    const r = row(runPass(c, true));
    assert.equal(r.phase.kind, "human-merge");
    assert.match(
      r.phase.next,
      /Jump not allowed\. It refused to add it back: GraphQL: Queue is locked\./,
    );
  }
  assert.equal(hub.queueAdds.length, 2);
  assert.deepEqual(puts(hub), []);
  assert.deepEqual(hub.removalReads, []);
});

test("MQ12.3: a gated PR waiting on checks is armed when its login can't jump, or its base has no queue", () => {
  for (const [permission, queue] of [
    [null, true],
    ["ADMIN", false],
  ] as const) {
    const { c, hub } = jumpBase(
      { missing: ["test"], pending: ["test"] },
      { spec: tagged, gate: true },
    );
    hub.permission = permission;
    // GP7.1: off a queue base, a strict base covers the destination.
    if (!queue) {
      hub.queues.clear();
      hub.strictBase = () => true;
    }
    queueOf(hub);
    runPass(c, true);
    assert.deepEqual(hub.autoMerges, ["arm PR_design head-design"]);
  }
});

test("MQ13.1: a PR with no node ID, a read-only pass, a human landing or a pass that doesn't control the attempt makes no jump", () => {
  const queued = { queue: { position: 3, state: "QUEUED" } };
  for (const over of [{ id: undefined }, { ...queued, id: undefined }]) {
    const { c, hub } = jumpBase(over, { spec: tagged });
    queueOf(hub);
    runPass(c, true);
    assert.deepEqual(hub.queueAdds, []);
  }
  for (const over of [{}, queued]) {
    const { c, hub } = jumpBase(over, { spec: tagged });
    queueOf(hub);
    runPass(c, false);
    assert.deepEqual(hub.queueAdds, []);
    const human = jumpBase(over, { spec: tagged, dest: { landing: "human" } });
    queueOf(human.hub);
    runPass(human.c, true);
    assert.deepEqual(human.hub.queueAdds, []);
  }
  // A remote attempt with no worker is not this pass's to take out.
  const { c, hub } = jumpBase(queued, { spec: tagged });
  queueOf(hub);
  const snap = c.ledger.read(),
    state = structuredClone(snap.state);
  state.tasks.design.attempt!.host = "remote";
  c.ledger.save(snap, state, "base");
  runPass(c, true);
  assert.deepEqual(hub.dequeues, []);
  assert.deepEqual(hub.queueAdds, []);
});

test("MQ13.2: a queued PR in a stack makes no jump", () => {
  const { c, hub } = jumpBase(
    {
      queue: { position: 3, state: "QUEUED" },
      stack: { number: 1, position: 1, size: 2, base: "main" },
    },
    { spec: tagged },
  );
  queueOf(hub);
  runPass(c, true);
  assert.deepEqual(hub.dequeues, []);
  assert.deepEqual(hub.queueAdds, []);
});

test("MQ13.2: a dequeue GitHub refuses leaves the PR in the queue with no jump", () => {
  const { c, hub, design } = jumpBase(
    { queue: { position: 3, state: "QUEUED" } },
    { spec: tagged },
  );
  queueOf(hub);
  hub.dequeue = () => {
    throw new GitHubHttpError(422, "GraphQL: Queue is locked");
  };
  const r = row(runPass(c, true));
  assert.equal(r.phase.kind, "merge-queue");
  assert.match(
    r.phase.next,
    /GitHub refused its jump: GraphQL: Queue is locked/,
  );
  assert.deepEqual(hub.queueAdds, []);
  assert.equal(design().attempt?.jump?.state, "failed");
  assert.equal(design().attempt?.jump?.dequeued, undefined);
});

test("IS5.4: a claim ref gone before the jump makes no jump", () => {
  for (const over of [{}, { queue: { position: 3, state: "QUEUED" } }]) {
    const { c, hub } = jumpBase(over, { spec: tagged });
    queueOf(hub);
    // The claim goes after the pass read it for the row.
    hub.viewerPermission = () => (hub.dropClaim("design"), "ADMIN");
    runPass(c, true);
    assert.deepEqual(hub.queueAdds, []);
    assert.deepEqual(hub.dequeues, []);
  }
});

test("MQ14.3: another login's refusal doesn't stop this login's jump", () => {
  const { c, hub, pr } = jumpBase({}, { spec: tagged });
  hub.permission = "WRITE";
  queueOf(hub);
  hub.queueAnswers = [new GitHubHttpError(422, "GraphQL: permission denied")];
  runPass(c, true);
  const snap = c.ledger.read(),
    state = structuredClone(snap.state);
  state.jumps![slug].login = "carol";
  c.ledger.save(snap, state, "base");
  assert.ok(
    !runPass(c, false).waits.some((w) => w.task === `queue jumps in ${slug}`),
  );
  pr.head = "head-2";
  hub.asyncAnswer = { status: "pending", details: { uuid: "uuid-2" } };
  const r = runPass(c, true);
  assert.equal(hub.queueAdds.at(-1), jumped("design", "head-2"));
  assert.ok(!r.waits.some((w) => w.task === `queue jumps in ${slug}`));
});

test("MQ16.1: queueJump off makes no jump and no permission read", () => {
  const { c, hub } = jumpBase({}, { spec: tagged, dest: { queueJump: "off" } });
  redBase(hub);
  queueOf(hub);
  runPass(c, true);
  assert.deepEqual(hub.queueAdds, []);
  assert.deepEqual(hub.permissionReads, []);
  assert.equal(puts(hub).length, 1);
});

test("MQ16.1, MQ16.2: queueJump defaults to auto and queueJumpUnblocks to 3, and bad values are refused", () => {
  const sdk = settings.repositories.sdk,
    dest = (over: Record<string, unknown>) =>
      policy({ ...settings, repositories: { sdk: { ...sdk, ...over } } })
        .repositories.sdk;
  assert.equal(dest({}).queueJump, undefined);
  assert.equal(dest({}).queueJumpUnblocks, undefined);
  assert.equal(dest({ queueJump: "off" }).queueJump, "off");
  assert.equal(dest({ queueJumpUnblocks: 5 }).queueJumpUnblocks, 5);
  assert.throws(() => dest({ queueJump: "on" }), /queueJump to auto or off/);
  assert.throws(() => dest({ queueJumpUnblocks: 0 }), /at least 1/);
  // With no setting, three waiting tasks jump.
  const { c, hub } = jumpBase({}, { dest: { queueJumpUnblocks: undefined } });
  queueOf(hub);
  runPass(c, true);
  assert.deepEqual(hub.queueAdds, [jumped()]);
});

test("MQ11.4: avoozl validate refuses (**CI-SPEED**) on a group, and takes it on a leaf after its refs", () => {
  const plan = (text: string) =>
    compile("mapping", [
      { name: "mapping", exists: true, files: { "tasks.md": text } },
    ]).diagnostics.map((d) => d.code);
  assert.ok(
    plan(
      "- [ ] `group` Group (**CI-SPEED**)\n  - [ ] `leaf` Child\n    - Checked",
    ).includes("ci-speed.group"),
  );
  assert.deepEqual(
    plan("- [ ] `leaf` Speed up CI (**CI-SPEED**)\n  - Faster"),
    [],
  );
  assert.deepEqual(splitRefs("Speed up CI [MQ1.1] (§D2) (**CI-SPEED**)"), {
    title: "Speed up CI (**CI-SPEED**)",
    requirements: ["MQ1.1"],
    design: ["§D2"],
  });
});

test("MQ11.1, MQ11.3: jumpReason, passed and waitingOn count what a jump pays for", () => {
  const entries = new Map([
    [41, { position: 1, state: "AWAITING_CHECKS", built: true }],
    [42, { position: 2, state: "QUEUED" }],
    [11, { position: 3, state: "QUEUED" }],
  ]);
  assert.deepEqual(passed(entries, 3), { ahead: 2, building: 1 });
  assert.deepEqual(passed(entries, 2), { ahead: 1, building: 1 });
  assert.deepEqual(passed(entries), { ahead: 3, building: 1 });
  const base = {
    number: 11,
    ahead: 2,
    building: 1,
    ciSpeed: false,
    threshold: 3,
  };
  assert.equal(jumpReason({ ...base, waiting: 2 }), undefined);
  assert.equal(jumpReason({ ...base, waiting: 3 })?.reason, "unblocks");
  assert.equal(
    jumpReason({ ...base, waiting: 3, ciSpeed: true })?.reason,
    "ci-speed",
  );
  assert.deepEqual(
    jumpReason({
      ...base,
      waiting: 0,
      ciSpeed: true,
      red: { check: "test", baseHead: "b" },
    }),
    {
      reason: "base-red",
      check: "test",
      baseHead: "b",
      number: 11,
      ahead: 2,
      building: 1,
      waiting: 0,
    },
  );
  const tasks = [
    { id: "a", requires: [] },
    { id: "b", requires: ["a"] },
    { id: "c", requires: ["b"] },
    { id: "d", requires: ["c", "a"] },
  ];
  assert.equal(
    waitingOn(tasks, "a", () => true),
    3,
  );
  assert.equal(
    waitingOn(tasks, "a", (id) => id !== "c"),
    2,
  );
});

test("MQ13, MQ14.1: GitHub's viewerPermission and enqueuePullRequest calls, and the entries' jump and headCommit", () => {
  const sent: { input: { query: string; variables: unknown } }[] = [];
  const hub = (answer: unknown) => {
    const h = new GitHub();
    h.api = <T>(_e: string, _m?: string, input?: unknown) => {
      sent.push({ input } as (typeof sent)[number]);
      if (answer instanceof Error) throw answer;
      return answer as T;
    };
    return h;
  };
  assert.equal(
    hub({
      data: { repository: { viewerPermission: "ADMIN" } },
    }).viewerPermission(slug),
    "ADMIN",
  );
  assert.equal(
    hub({ data: { repository: { viewerPermission: null } } }).viewerPermission(
      slug,
    ),
    null,
  );
  assert.deepEqual(sent[0].input.variables, { owner: "test", name: "sdk" });
  sent.length = 0;
  hub({ data: {} }).queueAdd("PR_x", "h1", true);
  assert.match(
    sent[0].input.query,
    /enqueuePullRequest\(input: \{ pullRequestId: \$id, expectedHeadOid: \$head, jump: \$jump \}\)/,
  );
  assert.deepEqual(sent[0].input.variables, {
    id: "PR_x",
    head: "h1",
    jump: true,
  });
  assert.throws(
    () =>
      hub(Error("GraphQL: Pull request is already in the queue")).queueAdd(
        "PR_x",
        "h1",
        true,
      ),
    (e: unknown) =>
      e instanceof GitHubHttpError && /already in the queue/.test(e.message),
  );
  const entries = hub({
    data: {
      repository: {
        mergeQueue: {
          entries: {
            nodes: [
              {
                position: 1,
                state: "AWAITING_CHECKS",
                jump: true,
                headCommit: { oid: "q1" },
                pullRequest: { number: 4 },
              },
              {
                position: 2,
                state: "QUEUED",
                jump: false,
                headCommit: null,
                pullRequest: { number: 9 },
              },
            ],
          },
        },
      },
    },
  }).queueEntries(slug, "main");
  assert.deepEqual(
    [...entries],
    [
      [4, { position: 1, state: "AWAITING_CHECKS", jump: true, built: true }],
      [9, { position: 2, state: "QUEUED" }],
    ],
  );
});

test("MQ11.1: GitHub.changedPaths lists a compare's files with renamed paths, in one read", () => {
  const reads: string[] = [];
  const h = new GitHub();
  h.api = <T>(e: string) => {
    reads.push(e);
    return {
      files: [
        { filename: ".github/workflows/ci.yml", previous_filename: "ci.yml" },
        { filename: "src/a.ts" },
      ],
    } as T;
  };
  assert.deepEqual(h.changedPaths(slug, "base", "head"), [
    ".github/workflows/ci.yml",
    "ci.yml",
    "src/a.ts",
  ]);
  assert.deepEqual(reads, [`repos/${slug}/compare/base...head`]);
});
