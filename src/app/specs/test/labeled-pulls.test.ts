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
  labels: string[];
  assignees: string[];
  by: Record<string, string>;
  renamedAt?: string;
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
    user: { login: "fork-owner" },
    base: { ref: pull.base },
    head: {
      ref: pull.ref,
      sha: pull.head,
      repo: { full_name: "fork-owner/app" },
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
        id: 501,
        event: "labeled",
        created_at: LABELED_AT,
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
