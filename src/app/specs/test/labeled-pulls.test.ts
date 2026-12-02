// Labeled pull requests (workflow v1 rules 11.5 to 11.14): which pull
// requests become task pr-<n>, the run gate, the check again before a
// merge, and release when the label or the pull request goes. Every name is
// made up; no network.
import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import {
  CHECKS_PASS,
  labeledPullRefusal,
  readLabeledPulls,
  runAnyway,
  runGate,
  runSurface,
} from "../labeled-pulls.ts";
import { heldPullNotices } from "../../tick/stalled-work.ts";
import { conflictsView } from "../../api/page-views.ts";
import { fixture } from "../../test/fixtures.ts";
import type { Store } from "../../store/store.ts";
import type { Task } from "../../../types.ts";

const PUSHED_AT = "2026-11-20T09:00:00Z";
const LABELED_AT = "2026-11-20T10:00:00Z";
const AFTER = "2026-11-20T11:00:00Z";
const HEAD = "a".repeat(40);
const LATER = "b".repeat(40);

// One pull request on the fake, as a test sets it.
interface State {
  state: string;
  merged: boolean;
  title: string;
  body: string;
  base: string;
  ref: string;
  head: string;
  author: string;
  headRepo: string;
  labels: string[];
  assignees: string[];
  by: Record<string, string>;
  renamedAt?: string;
  // The label event; LABELED_AT and 501 unless a test labels it again.
  labeled?: { at: string; id: number };
  // lastEditedAt: null when never edited; undefined leaves it out.
  edited?: string | null;
  files: string[] | null;
  // The head repository's push history, oldest first; null fails the read.
  pushes: { after: string; by: string; at: string; type?: string }[] | null;
}

function fake(given: Partial<State> = {}) {
  const pull: State = {
      state: "open",
      merged: false,
      title: "Fix the crash",
      body: "Empty input no longer crashes.",
      base: "main",
      ref: "fix-crash",
      head: HEAD,
      author: "fork-owner",
      headRepo: "fork-owner/app",
      labels: ["avoozl:fix"],
      assignees: ["mona"],
      by: { "avoozl:fix": "mona" },
      edited: null,
      files: ["src/crash.ts"],
      pushes: [{ after: HEAD, by: "fork-owner", at: PUSHED_AT }],
      ...given,
    },
    deleted: string[] = [],
    roles: Record<string, string> = { mona: "write", tri: "triage" };
  const rest = () => ({
    number: 41,
    state: pull.state,
    merged_at: pull.merged ? AFTER : null,
    title: pull.title,
    body: pull.body,
    user: { login: pull.author },
    base: { ref: pull.base },
    head: {
      ref: pull.ref,
      sha: pull.head,
      repo: { full_name: pull.headRepo },
    },
    labels: pull.labels.map((name) => ({ name })),
    assignees: pull.assignees.map((login) => ({ login })),
  });
  return {
    pull,
    deleted,
    personLogin: async () => "mona",
    listPullRequests: async () => (pull.state === "open" ? [rest()] : []),
    pullRequest: async () => rest(),
    issue: async () => rest(),
    issueEvents: async () => [
      ...pull.labels.map((name) => ({
        id: pull.labeled?.id ?? 501,
        event: "labeled",
        created_at: pull.labeled?.at ?? LABELED_AT,
        label: { name },
        actor: { login: pull.by[name] ?? "mona" },
      })),
      ...(pull.renamedAt
        ? [{ id: 700, event: "renamed", created_at: pull.renamedAt }]
        : []),
    ],
    repositoryActivity: async () => {
      if (!pull.pushes) throw Error("unreadable");
      return [...pull.pushes].reverse().map((p) => ({
        after: p.after,
        activity_type: p.type ?? "push",
        timestamp: p.at,
        actor: { login: p.by },
      }));
    },
    permission: async (_repository: string, login: string | undefined) => ({
      permission: roles[login ?? ""] ?? "none",
    }),
    graphql: async () => ({
      repository: {
        p41:
          pull.edited === undefined
            ? {}
            : {
                lastEditedAt: pull.edited,
                files: pull.files
                  ? {
                      totalCount: pull.files.length,
                      nodes: pull.files.map((path) => ({ path })),
                    }
                  : { totalCount: 500, nodes: [] },
              },
      },
    }),
    branchesUnder: async () => [],
    deleteBranch: async (_repository: string, name: string) => {
      deleted.push(name);
    },
  };
}

function workspace(t: TestContext, extra: Record<string, unknown> = {}) {
  const { store } = fixture(t);
  store.put("repositories", {
    id: "app",
    github: "o/app",
    baseBranch: "main",
    labels: { execute: ["avoozl:fix"] },
    ...extra,
  });
  return store;
}
const pullTask = (store: Store) =>
  store.read().tasks.find((task: Task) => task.id === "pr-41");
// The gate's machine has a sandbox in these tests unless one says not.
const read = (store: Store, github: ReturnType<typeof fake>) =>
  readLabeledPulls(store, github, { kind: "fake" });

test("a writer-labeled pull request assigned to this login alone becomes task pr-41 at its authorized head", async (t) => {
  const store = workspace(t);
  assert.deepEqual(await read(store, fake()), []);
  const task = pullTask(store);
  assert.deepEqual(task?.labeledPull, {
    repository: "o/app",
    number: 41,
    author: "fork-owner",
    head: { repository: "fork-owner/app", ref: "fix-crash", sha: HEAD },
    event: { id: "501", createdAt: LABELED_AT },
  });
  assert.equal(task?.title, "Fix the crash");
  assert.deepEqual(task?.acceptance, [
    "Empty input no longer crashes.",
    CHECKS_PASS,
  ]);
  assert.equal(task?.decision, undefined);
});

test("each refusal of the authorization table makes no task", async (t) => {
  // Nearby input: the same pull request edited before the label is taken.
  const cases: [string, Partial<State>, boolean][] = [
    ["edited before the label", { edited: PUSHED_AT }, true],
    ["closed", { state: "closed" }, false],
    ["another base", { base: "dev" }, false],
    ["a claim branch's pull request", { ref: "avoozl/x/y" }, false],
    ["two assignees", { assignees: ["mona", "octo"] }, false],
    ["a triager's label", { by: { "avoozl:fix": "tri" } }, false],
    ["renamed after the label", { renamedAt: AFTER }, false],
    ["edited after the label", { edited: AFTER }, false],
    ["edit time missing", { edited: undefined }, false],
    ["push history unreadable", { pushes: null }, false],
    [
      "no push before the label",
      { pushes: [{ after: HEAD, by: "fork-owner", at: AFTER }] },
      false,
    ],
    [
      "the author pushed after the label",
      {
        head: LATER,
        pushes: [
          { after: HEAD, by: "fork-owner", at: PUSHED_AT },
          { after: LATER, by: "fork-owner", at: AFTER },
        ],
      },
      false,
    ],
    [
      "a force push after the label",
      {
        pushes: [
          { after: HEAD, by: "fork-owner", at: PUSHED_AT },
          { after: HEAD, by: "mona", at: AFTER, type: "force_push" },
        ],
      },
      false,
    ],
  ];
  for (const [name, given, taken] of cases) {
    const store = workspace(t);
    await read(store, fake(given));
    assert.equal(Boolean(pullTask(store)), taken, name);
  }
});

test("a body over 4,000 characters is held with a decision", async (t) => {
  const store = workspace(t);
  await read(store, fake({ body: "x".repeat(4001) }));
  assert.match(String(pullTask(store)?.decision), /over 4000 characters/);
  // Not a run gate hold: no Run anyway to wait for, so no notices.
  assert.deepEqual(heldPullNotices(store, Date.now(), 60), []);
});

test("the run gate holds a run surface change, unknown files and unconfined checks until run anyway", async (t) => {
  assert.deepEqual(
    runSurface(
      [
        "src/a.ts",
        "package.json",
        ".github/workflows/ci.yml",
        ".husky/pre-commit",
        "scripts/check.sh",
      ],
      { id: "app", checks: { test: ["sh", "scripts/check.sh"] } },
    ),
    [
      "package.json",
      ".github/workflows/ci.yml",
      ".husky/pre-commit",
      "scripts/check.sh",
    ],
  );
  const store = workspace(t);
  await read(store, fake({ files: ["src/a.ts", "package.json"] }));
  assert.match(
    String(pullTask(store)?.decision),
    /changes files that decide what runs: `package.json`.*avoozl run-anyway pr-41 --head a{40}/,
  );
  assert.equal(runAnyway(store, { taskId: "pr-41", head: LATER }).ok, false);
  assert.equal(runAnyway(store, { taskId: "pr-41", head: HEAD }).ok, true);
  assert.equal(pullTask(store)?.decision, undefined);
  assert.equal(pullTask(store)?.labeledPull?.runAnyway, HEAD);
  // Read again unchanged: the person's run anyway stands.
  await read(store, fake({ files: ["src/a.ts", "package.json"] }));
  assert.equal(pullTask(store)?.decision, undefined);

  const pull = { number: 41, title: "t", body: "" },
    unconfined = await runGate(
      store,
      { id: "app", isolation: { run: "unconfined" } },
      pull,
      HEAD,
      ["src/a.ts"],
    ),
    nobox = await runGate(store, { id: "app" }, pull, HEAD, ["src/a.ts"], {
      kind: null,
    }),
    unknown = await runGate(store, { id: "app" }, pull, HEAD, null, {
      kind: "fake",
    });
  assert.match(String(unconfined), /would run unconfined/);
  assert.match(String(nobox), /would run unconfined/);
  assert.match(String(unknown), /more files than Avoozl reads/);
});

test("a run gate hold notifies at once, once more after the reminder time, then marks its row overdue", async (t) => {
  const MINUTE = 60_000,
    store = workspace(t),
    github = fake({ files: ["src/a.ts", "package.json"] });
  await read(store, github);
  const since = Date.parse(String(pullTask(store)?.labeledPull?.gate?.since)),
    notices = (minutes: number) =>
      heldPullNotices(store, since + minutes * MINUTE, 60),
    row = () =>
      conflictsView(store, store.read()).items.find(
        (item) => item.taskId === "pr-41" && item.kind === "decision",
      );
  // First notice: the pull request, its author, head, why and the command.
  const [first, ...more] = notices(0);
  assert.equal(more.length, 0);
  assert.equal(first?.channel, "decision");
  assert.equal(
    first?.title,
    "Pull request #41 by fork-owner waits for your OK to run",
  );
  assert.match(
    String(first?.text),
    /changes files that decide what runs: `package\.json`/,
  );
  assert.match(String(first?.text), new RegExp(`at head ${HEAD}`));
  assert.equal(
    first?.resume,
    `Read it, then run \`avoozl run-anyway pr-41 --head ${HEAD}\` to run this exact head.`,
  );
  assert.equal(row()?.overdue, undefined);
  // Nearby: the next tick, and one just before the reminder time.
  assert.deepEqual(notices(1), []);
  assert.deepEqual(notices(59), []);
  const [again] = notices(60);
  assert.match(String(again?.title), /#41 by fork-owner still waits/);
  assert.equal(row()?.overdue, true);
  assert.equal(row()?.openedAt, new Date(since).toISOString());
  // No repeat after that, however long it waits.
  assert.deepEqual(notices(61), []);
  assert.deepEqual(notices(600), []);

  // A new head is a new hold: the push ends the old task, and a new label
  // starts the notices over at the new head.
  github.pull.head = LATER;
  github.pull.pushes?.push({ after: LATER, by: "fork-owner", at: AFTER });
  await read(store, github);
  assert.equal(pullTask(store), undefined);
  github.pull.labeled = { at: "2026-11-20T12:00:00Z", id: 502 };
  await read(store, github);
  const [renewed] = heldPullNotices(store, Date.now(), 60);
  assert.match(String(renewed?.text), new RegExp(`at head ${LATER}`));
  assert.equal(row()?.overdue, undefined);

  // Run anyway stops the notices.
  assert.equal(runAnyway(store, { taskId: "pr-41", head: LATER }).ok, true);
  assert.deepEqual(heldPullNotices(store, Date.now() + 600 * MINUTE, 60), []);

  // So does a removed label, before any reminder.
  const other = workspace(t),
    unlabeled = fake({ files: ["package.json"] });
  await read(other, unlabeled);
  assert.equal(heldPullNotices(other, Date.now(), 60).length, 1);
  unlabeled.pull.labels = [];
  await read(other, unlabeled);
  assert.deepEqual(heldPullNotices(other, Date.now() + 600 * MINUTE, 60), []);
});

test("the check before a merge refuses a later push, a new label or another head", async (t) => {
  const store = workspace(t),
    github = fake();
  await read(store, github);
  const task = pullTask(store);
  assert.equal(await labeledPullRefusal(store, github, task, HEAD), null);
  assert.equal(
    await labeledPullRefusal(store, github, task, LATER),
    "its head is not the head Avoozl checked",
  );
  // Avoozl's own push to the head branch is its own.
  const own = fake({
    head: LATER,
    pushes: [
      { after: HEAD, by: "fork-owner", at: PUSHED_AT },
      { after: LATER, by: "mona", at: AFTER },
    ],
  });
  assert.equal(await labeledPullRefusal(store, own, task, LATER), null);
  const author = fake({
    head: LATER,
    pushes: [
      { after: HEAD, by: "fork-owner", at: PUSHED_AT },
      { after: LATER, by: "fork-owner", at: AFTER },
    ],
  });
  assert.equal(
    await labeledPullRefusal(store, author, task, LATER),
    "its head changed after the label",
  );
  assert.equal(
    await labeledPullRefusal(store, fake({ edited: AFTER }), task, HEAD),
    "its text changed after the label",
  );
});

test("a removed label releases a started task, a merge makes it done, and nothing is written to the pull request", async (t) => {
  const store = workspace(t),
    github = fake();
  await read(store, github);
  store.put("task_deliveries", { id: "pr-41", taskId: "pr-41" });
  github.pull.labels = [];
  await read(store, github);
  assert.match(String(pullTask(store)?.decision), /stopped pr-41/);
  // Merged: done, whoever merged it.
  github.pull.state = "closed";
  github.pull.merged = true;
  await read(store, github);
  const complete = store.read().statuses.find((s) => s.complete)?.id;
  assert.equal(pullTask(store)?.status, complete);

  // Not started: the task goes when its pull request closes unmerged.
  const other = workspace(t),
    closing = fake();
  await read(other, closing);
  closing.pull.state = "closed";
  await read(other, closing);
  assert.equal(pullTask(other), undefined);
});

test("a started task stopped by its author's force push starts again on a new label once its claim is gone", async (t) => {
  const store = workspace(t),
    github = fake();
  await read(store, github);
  store.put("task_deliveries", { id: "pr-41", taskId: "pr-41" });
  github.pull.head = LATER;
  github.pull.pushes = [
    { after: HEAD, by: "fork-owner", at: PUSHED_AT },
    { after: LATER, by: "fork-owner", at: AFTER, type: "force_push" },
  ];
  await read(store, github);
  assert.match(String(pullTask(store)?.decision), /head changed/);
  // A writer labels it again after the push.
  github.pull.labeled = { at: "2026-11-20T12:00:00Z", id: 502 };
  // While a claim is still held, a person decides.
  const claims = {
    "o/app": [
      { spec: "pr-41", task: "pr-41", branch: "avoozl/pr-41/pr-41", sha: HEAD },
    ],
  };
  store.setMeta("claims.branches", claims);
  await read(store, github);
  assert.match(String(pullTask(store)?.decision), /labeled again/);
  assert.equal(pullTask(store)?.labeledPull?.head.sha, HEAD);
  // The stop deleted the claim: the new label starts the task again.
  store.setMeta("claims.branches", { "o/app": [] });
  // An old attempt's session, whose report a tick would record again.
  store.put("session_bindings", {
    id: "lane#1",
    slot: "lane",
    taskId: "pr-41",
    attempt: 1,
    status: "closed",
    report: { kind: "done", commit: HEAD },
  });
  // Its start request, bound, with the ID the new attempt 1 gets.
  store.put("session_requests", {
    id: "start:old",
    kind: "start",
    executor: "kirocrew",
    state: "bound",
    request: { id: "start:old", task: "pr-41", role: "worker", attempt: 1 },
  });
  await read(store, github);
  const task = pullTask(store);
  assert.equal(task?.decision, undefined);
  assert.equal(task?.labeledPull?.head.sha, LATER);
  assert.equal(task?.labeledPull?.event.id, "502");
  assert.equal(store.get("task_deliveries", "pr-41"), null);
  assert.equal(store.get("session_bindings", "lane#1"), null);
  assert.equal(
    store.get("session_requests", "start:old"),
    null,
    "a bound request left behind would swallow the new start",
  );
});

test("a writer's branch in the same repository skips the run gate; a fork or a non-writer's branch does not", async (t) => {
  const unconfined = { isolation: { run: "unconfined" } },
    gated = /outside author's code/;
  // The owner's own branch, with checks that would run unconfined.
  const own = workspace(t, unconfined);
  await read(own, fake({ author: "mona", headRepo: "o/app" }));
  assert.equal(pullTask(own)?.decision, undefined);
  // The same writer's fork still holds.
  const fork = workspace(t, unconfined);
  await read(fork, fake({ author: "mona" }));
  assert.match(String(pullTask(fork)?.decision), gated);
  // A triager's branch in the same repository still holds.
  const triager = workspace(t, unconfined);
  await read(triager, fake({ author: "tri", headRepo: "o/app" }));
  assert.match(String(pullTask(triager)?.decision), gated);
});
