// The delivered mark (pf-3.3, PF3, §D6): after a round is sent, the lease
// holder renews its lease with `Feedback:` lines that cover the sent items.
// Real git with a bare origin (the workflow kit's world) holds the claim
// and lease refs, so a renewal, a new lease and a rebuild read real commits.
import assert from "node:assert/strict";
import path from "node:path";
import test, { type TestContext } from "node:test";
import { Operations } from "../../api/operations.ts";
import type { PullFeedback } from "../../github/github.ts";
import { Store } from "../../store/store.ts";
import { snapshot } from "../../test/fixtures.ts";
import { temporaryDirectory } from "../../test/temporary.ts";
import { found } from "../../test/view-shapes.ts";
import { gitSync, REPOSITORY, World } from "../../test/workflow-kit-world.ts";
import {
  cacheClaim,
  claimFirst,
  claimOf,
  type FeedbackMark,
  leaseSigner,
  parseLease,
  refreshClaims,
  resumeClaim,
} from "../../workers/claims.ts";
import {
  type FeedbackRow,
  keepFeedback,
  deliveredMarks,
  itemKey,
  markCovers,
  pendingFeedback,
  recordDelivery,
} from "../feedback-routing.ts";

const TASK = {
    id: "p-2",
    title: "Report unknown tokens",
    kind: "leaf",
    scope: "catalog",
    status: "planned",
    epic: "sample",
    track: "catalog",
    tags: [],
    acceptance: ["An unknown token is reported"],
    checks: ["npm test"],
    repository: "app",
    planId: "parser",
  },
  SOURCE = { kind: "pull", number: 41 } as const,
  ROUTE = { kind: "pull", branch: "avoozl/parser/p-2" } as const,
  LEASE = "avoozl-lease/parser/p-2",
  COUNT = async () => "writer" as const;

// Pull request #41's feedback: a conversation comment per `[id, at]`.
function read(comments: [number, string][]): PullFeedback {
  return {
    number: 41,
    url: "u",
    updatedAt: "2026-11-25T11:00:00Z",
    head: "c1",
    base: "main",
    mergeable: "MERGEABLE",
    autoMerge: false,
    mergeState: null,
    reviewDecision: null,
    baseHead: null,
    checks: [],
    reviews: [],
    threads: [],
    comments: comments.map(([id, at]) => ({
      id: String(id),
      body: `Comment ${id}.`,
      url: `u#${id}`,
      login: "dana",
      authorType: "User",
      editedAt: null,
      minimized: false,
      commit: null,
      at,
    })),
  };
}
const FIRST: [number, string][] = [
  [1, "2026-11-25T10:00:00Z"],
  [2, "2026-11-25T10:05:00Z"],
  [3, "2026-11-25T10:12:00Z"],
];

function world(t: TestContext) {
  const made = new World({ files: { "README.md": "# Test\n" } });
  t.after(() => made.close());
  return made;
}

// A runner of `world` with its own checkout (so its own runner ID) and
// store, at `dbPath` when given.
function runner(t: TestContext, origin: World, name: string, dbPath?: string) {
  const checkout = origin.clone(name),
    store = new Store(
      dbPath ??
        path.join(temporaryDirectory("avoozl-mark-"), "workspace.sqlite"),
    );
  t.after(() => store.close());
  gitSync(checkout, ["config", "user.name", "Test"]);
  gitSync(checkout, ["config", "user.email", "test@example.com"]);
  store.initialize({ ...snapshot(), tasks: [TASK], edges: [] });
  store.put("repositories", { id: "app", root: checkout, github: REPOSITORY });
  return { checkout, store, github: origin.github(name) };
}
type Runner = ReturnType<typeof runner>;

// Runner `a` claims p-2 and reads the first comments, with its first
// lease commit as `before`.
async function claimed(t: TestContext) {
  const origin = world(t),
    a = runner(t, origin, "a");
  await claimFirst(
    a.github,
    [{ task: TASK, repository: { github: REPOSITORY, root: a.checkout } }],
    { baseOf: () => "main" },
  );
  await refreshClaims(a.store, a.github);
  await keepFeedback(a.store, REPOSITORY, SOURCE, read(FIRST), COUNT, ROUTE);
  return { origin, a, before: origin.head(`${LEASE}/1`) };
}

// Runner `a` claims p-2, reads the first comments and sends them.
async function delivered(t: TestContext) {
  const claim = await claimed(t),
    { a } = claim,
    sent = pendingFeedback(a.store, "p-2");
  assert.equal(sent.length, 3);
  await recordDelivery(a.store, a.github, REPOSITORY, "p-2", sent);
  return claim;
}

const leaseOf = (origin: World, generation: number) =>
  origin.git(["log", "-1", "--format=%B", `refs/heads/${LEASE}/${generation}`]);
const marksOf = (origin: World, generation: number) =>
  (parseLease(leaseOf(origin, generation)).feedback ?? []).map((mark) => ({
    ...mark,
    keys: [...mark.keys].sort(),
  }));
const states = (store: Store) =>
  Object.fromEntries(
    store
      .list<FeedbackRow>("pr_feedback")
      .map((row) => [row.id, row.state])
      .sort(),
  );

// Runner `b` takes the next lease on p-2's claim, as the loop does.
async function takeOver(origin: World, b: Runner) {
  await refreshClaims(b.store, b.github);
  const claim = found(claimOf(b.store, REPOSITORY, "p-2")),
    resumed = found(
      await resumeClaim(b.github, {
        repository: REPOSITORY,
        claim,
        task: TASK,
        signer: await leaseSigner(b.checkout),
      }),
    );
  cacheClaim(b.store, REPOSITORY, {
    ...claim,
    sha: resumed.head,
    own: true,
    lease: resumed.lease,
  });
  assert.equal(origin.has(`${LEASE}/2`), true);
}

test("a renewal after a round writes Feedback lines that cover the sent items", async (t) => {
  const { origin, a, before } = await delivered(t),
    after = origin.head(`${LEASE}/1`);
  // A fast-forward child of the old lease commit, with its task text.
  assert.equal(origin.git(["rev-parse", `${after}^`]), before);
  assert.match(leaseOf(origin, 1), /^Task: Report unknown tokens$/m);
  // comment:1 is older than the window before 10:12; the other two are in it.
  const expected: FeedbackMark[] = [
    {
      source: "pull",
      number: 41,
      through: "2026-11-25T10:12:00Z",
      keys: ["comment:2", "comment:3"],
    },
  ];
  assert.deepEqual(marksOf(origin, 1), expected);
  assert.match(
    leaseOf(origin, 1),
    /^Done: An unknown token is reported\nFeedback: pull 41 through 2026-11-25T10:12:00Z comment:[23] comment:[23]\nRunner: /m,
  );
  assert.deepEqual(Object.values(states(a.store)), [
    "delivered",
    "delivered",
    "delivered",
  ]);
  assert.deepEqual(pendingFeedback(a.store, "p-2"), []);
});

test("an item inside the 10-minute window counts as delivered only when its key is listed", async (t) => {
  const mark: FeedbackMark[] = [
      {
        source: "pull",
        number: 41,
        through: "2026-11-25T10:12:00Z",
        keys: ["comment:3"],
      },
    ],
    covers = (key: string, at: string) => markCovers(mark, SOURCE, key, at);
  assert.equal(covers("comment:3", "2026-11-25T10:07:00Z"), true);
  assert.equal(covers("comment:4", "2026-11-25T10:07:00Z"), false);
  assert.equal(covers("comment:5", "2026-11-25T10:02:00Z"), true);
  assert.equal(covers("comment:6", "2026-11-25T10:12:01Z"), false);
  assert.equal(
    markCovers(
      mark,
      { kind: "issue", number: 41 },
      "comment:5",
      "2026-11-25T10:00:00Z",
    ),
    false,
  );
  // With real leases: a comment GitHub shows late, inside the window and
  // not listed, is pending; the listed ones stay delivered.
  const { a } = await delivered(t);
  await keepFeedback(
    a.store,
    REPOSITORY,
    SOURCE,
    read([...FIRST, [4, "2026-11-25T10:08:00Z"]]),
    COUNT,
    ROUTE,
  );
  assert.deepEqual(
    pendingFeedback(a.store, "p-2").map((row) => row.id),
    [`${REPOSITORY}#comment:4`],
  );
});

test("a new lease on an existing claim copies the Feedback lines, and the new holder sends only later items", async (t) => {
  const { origin } = await delivered(t),
    b = runner(t, origin, "b");
  await takeOver(origin, b);
  assert.deepEqual(marksOf(origin, 2), marksOf(origin, 1));
  await keepFeedback(
    b.store,
    REPOSITORY,
    SOURCE,
    read([...FIRST, [9, "2026-11-25T10:30:00Z"]]),
    COUNT,
    ROUTE,
  );
  const sent = pendingFeedback(b.store, "p-2");
  assert.deepEqual(
    sent.map((row) => row.id),
    [`${REPOSITORY}#comment:9`],
  );
  await recordDelivery(b.store, b.github, REPOSITORY, "p-2", sent);
  // Past the old window, the line lists only the new key.
  assert.deepEqual(marksOf(origin, 2), [
    {
      source: "pull",
      number: 41,
      through: "2026-11-25T10:30:00Z",
      keys: ["comment:9"],
    },
  ]);
});

test("after avoozl rebuild, pr_feedback holds the same states and the next tick sends nothing", async (t) => {
  const { origin, a } = await delivered(t),
    dbPath = path.join(temporaryDirectory("avoozl-mark-"), "workspace.sqlite"),
    rebuilt = new Store(dbPath);
  t.after(() => rebuilt.close());
  rebuilt.initialize({ ...snapshot(), tasks: [TASK], edges: [] });
  rebuilt.put("repositories", {
    id: "app",
    root: a.checkout,
    github: REPOSITORY,
  });
  await new Operations(rebuilt, {
    workspaceRoot: a.checkout,
    github: origin.github("a"),
  }).execute("workspace.rebuild", {}, undefined, { local: true });
  assert.equal(claimOf(rebuilt, REPOSITORY, "p-2")?.own, true);
  await keepFeedback(rebuilt, REPOSITORY, SOURCE, read(FIRST), COUNT, ROUTE);
  assert.deepEqual(states(rebuilt), states(a.store));
  assert.deepEqual(pendingFeedback(rebuilt, "p-2"), []);
});

test("a failed renewal after a send leaves the items pending, so the next holder sends them again", async (t) => {
  const { origin, a, before } = await claimed(t),
    broken = {
      ...a.github,
      async moveBranch() {
        throw Object.assign(Error("Server error"), { status: 502 });
      },
    };
  await assert.rejects(
    recordDelivery(
      a.store,
      broken,
      REPOSITORY,
      "p-2",
      pendingFeedback(a.store, "p-2"),
    ),
    /Server error/,
  );
  assert.equal(origin.head(`${LEASE}/1`), before);
  assert.equal(claimOf(a.store, REPOSITORY, "p-2")?.lease?.feedback, undefined);
  assert.equal(pendingFeedback(a.store, "p-2").length, 3);
  // The next holder's lease has no Feedback line, so it sends all three.
  const b = runner(t, origin, "b");
  await takeOver(origin, b);
  assert.deepEqual(marksOf(origin, 2), []);
  await keepFeedback(b.store, REPOSITORY, SOURCE, read(FIRST), COUNT, ROUTE);
  assert.equal(pendingFeedback(b.store, "p-2").length, 3);
});

test("on a busy source, keys older than the window leave the Feedback line round after round", () => {
  // One comment every 5 minutes from 10:00, each sent in its own round.
  const at = (i: number) =>
      new Date(Date.parse("2026-11-25T10:00:00Z") + i * 300_000).toISOString(),
    row = (i: number) =>
      ({
        id: `${REPOSITORY}#comment:${i}`,
        source: SOURCE,
        at: at(i),
      }) as FeedbackRow,
    rows: FeedbackRow[] = [];
  let marks: FeedbackMark[] = [];
  for (let i = 0; i < 12; i++) {
    marks = deliveredMarks(marks, [row(i)], rows);
    rows.push(row(i));
    // Only the round's item and the one 5 minutes before it are inside the
    // window; every older key is covered by time.
    assert.deepEqual(
      marks[0].keys,
      i ? [`comment:${i - 1}`, `comment:${i}`] : ["comment:0"],
    );
    assert.equal(marks[0].through, at(i));
  }
  // A row this runner does not hold keeps its key while the old line's
  // time is inside the new window.
  assert.deepEqual(deliveredMarks(marks, [row(12)])[0].keys, [
    "comment:10",
    "comment:11",
    "comment:12",
  ]);
});

test("a sent item with no time stays pending, as no Feedback line can cover it", async (t) => {
  const { origin, a } = await claimed(t),
    [first, ...rest] = pendingFeedback(a.store, "p-2"),
    untimed = { ...first, at: null };
  a.store.put("pr_feedback", untimed);
  await recordDelivery(a.store, a.github, REPOSITORY, "p-2", [
    untimed,
    ...rest,
  ]);
  assert.deepEqual(
    pendingFeedback(a.store, "p-2").map((row) => row.id),
    [untimed.id],
  );
  assert.equal(marksOf(origin, 1)[0].keys.includes(itemKey(untimed)), false);
});
