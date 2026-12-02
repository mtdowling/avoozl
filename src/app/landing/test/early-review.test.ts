// Early review (pf-6.3, PF11, PF12, feedback routing §D12, §D13). Real git
// (a bare "origin" and a checkout), a fake GitHub; nothing live.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test, { type TestContext } from "node:test";
import { listCheckpoints } from "../../delivery/checkpoints.ts";
import type { Checkpoint } from "../../delivery/checkpoints.ts";
import {
  git,
  leaf as fixtureLeaf,
  originCheckout,
} from "../../test/delivery-fixture.ts";
import { snapshot } from "../../test/fixtures.ts";
import { temporaryDirectory } from "../../test/temporary.ts";
import { Store } from "../../store/store.ts";
import { digest } from "../../../model.ts";
import { seedClaims, verifiedTask } from "../../test/fixtures.ts";
import { POSTED } from "../../github/github-posted.ts";
import {
  earlyPull,
  type EarlyGitHub,
  restoreCheckpoints,
  takeCheckpoints,
} from "../early-review.ts";
import { earlyBody, readEarlyBody } from "../early-body.ts";

interface FakePull {
  number: number;
  state: string;
  head: { ref: string; sha: string };
  base: string;
  draft: boolean;
  title: string;
  body: string;
  closedBy?: string;
}

const leaf = (id: string) =>
  fixtureLeaf(id, {
    acceptance: ["It reports an unknown token.", "It goes on after it."],
    planId: "s",
  });

// The workspace: task t1 running in `pr` landing with early review on, and
// a worktree with its first commit.
async function early(t: TestContext) {
  const root = temporaryDirectory("avoozl-early-"),
    { origin, checkout } = originCheckout(root),
    store = new Store(path.join(root, "workspace.sqlite"));
  t.after(() => store.close());
  store.initialize({ ...snapshot(), tasks: [leaf("t1")], edges: [] });
  for (const [table, row] of [
    [
      "repositories",
      {
        id: "app",
        root: checkout,
        baseBranch: "main",
        landing: "pr",
        earlyReview: true,
        github: "acme/app",
        worktreeRoot: path.join(root, "wt"),
      },
    ],
    ["plans", { id: "s", spec: "s", hash: digest("plan s") }],
  ] as const)
    store.put(table, row);
  const w = { root, origin, checkout, store },
    work = verifiedTask(w, "t1", "t1.txt", {
      delivery: () => ({ state: "running" }),
    });
  return { ...w, ...work };
}
type World = Awaited<ReturnType<typeof early>>;

// A new commit in the task's worktree, and its checkpoint as `pending`.
let numbers = 0;
function checkpoint(
  w: World,
  {
    file = `f${++numbers}.txt`,
    text = "work\n",
    ready = "The first part is ready.",
    underway = "The rest.",
    criteria = [1],
  } = {},
) {
  fs.mkdirSync(path.dirname(path.join(w.wt, file)), { recursive: true });
  fs.writeFileSync(path.join(w.wt, file), text);
  git(w.wt, "add", ".");
  git(w.wt, "commit", "-qm", `Change ${file}`);
  const commit = git(w.wt, "rev-parse", "HEAD"),
    rows = listCheckpoints(w.store, "t1"),
    number = (rows.at(-1)?.number ?? 0) + 1;
  return w.store.put<Checkpoint>("task_checkpoints", {
    id: `t1#${number}`,
    taskId: "t1",
    attempt: 1,
    number,
    commit,
    ready,
    underway,
    criteria,
    state: "pending",
    reason: null,
    at: "2026-11-25T10:00:00Z",
  });
}

// GitHub as far as early review reads and writes it.
function fakeGithub(w: World) {
  const pulls: FakePull[] = [],
    calls = { created: [] as FakePull[], updated: [] as string[], reads: 0 };
  const fake = {
    calls,
    pulls,
    failWith: null as Error | null,
    async pullRequestHeads(_repo: string, branches: string[]) {
      return Object.fromEntries(
        branches.map((branch) => {
          const pull = pulls.find(
            (p) => p.state === "open" && p.head.ref === branch,
          );
          return [
            branch,
            pull ? { number: pull.number, url: `u/${pull.number}` } : null,
          ];
        }),
      );
    },
    async listPullRequests(
      _repo: string,
      { head }: { state?: string; head?: string },
    ) {
      return pulls
        .filter((p) => p.state === "open" && `acme:${p.head.ref}` === head)
        .map((p) => ({ number: p.number, html_url: `u/${p.number}` }));
    },
    async pullRequest(_repo: string, number: number) {
      calls.reads += 1;
      const pull = pulls.find((p) => p.number === number);
      if (!pull) return null;
      if (pull.state === "open")
        pull.head.sha = git(w.origin, "rev-parse", pull.head.ref);
      return { ...structuredClone(pull), html_url: `u/${number}` };
    },
    async createPullRequest(_repo: string, input: Record<string, unknown>) {
      if (fake.failWith) throw fake.failWith;
      const pull: FakePull = {
        number: pulls.length + 1,
        state: "open",
        head: {
          ref: String(input.head),
          sha: git(w.origin, "rev-parse", String(input.head)),
        },
        base: String(input.base),
        draft: Boolean(input.draft),
        title: String(input.title),
        body: String(input.body),
      };
      pulls.push(pull);
      calls.created.push(structuredClone(pull));
      return { number: pull.number, html_url: `u/${pull.number}` };
    },
    async updatePullRequest(
      _repo: string,
      number: number,
      { body }: { body: string },
    ) {
      if (fake.failWith) throw fake.failWith;
      const pull = pulls.find((p) => p.number === number);
      if (pull) pull.body = body;
      calls.updated.push(body);
    },
    async issue(_repo: string, number: number) {
      const pull = pulls.find((p) => p.number === number);
      return { closed_by: pull?.closedBy ? { login: pull.closedBy } : null };
    },
  };
  return fake as typeof fake & EarlyGitHub;
}

// The task's worker binding, changed.
const rebind = (w: World, change: Record<string, unknown>) =>
  w.store.put("session_bindings", {
    ...(w.store.get("session_bindings", "slot-t1") as { id: string }),
    ...change,
  });

const tick = (w: World, github: EarlyGitHub) =>
  takeCheckpoints(w.store, {
    github,
    workspaceRoot: w.root,
    // This machine's own name: a pushed diff may not carry it.
    machine: { hostname: "zorghost", username: "zorg" },
  });
const rows = (w: World) => listCheckpoints(w.store, "t1");
const remote = (w: World, branch: string) => {
  try {
    return git(w.origin, "rev-parse", branch);
  } catch {
    return null;
  }
};

test("the first checkpoint pushes the claim branch and opens one draft pull request to the base", async (t) => {
  const w = await early(t),
    github = fakeGithub(w),
    one = checkpoint(w);
  const result = await tick(w, github);
  assert.deepEqual(result.messages, []);
  assert.equal(remote(w, "avoozl/t1"), one.commit);
  assert.equal(github.calls.created.length, 1);
  const [pull] = github.pulls;
  assert.equal(pull.draft, true);
  assert.equal(pull.base, "main");
  assert.equal(pull.head.ref, "avoozl/t1");
  assert.equal(pull.title, "Land t1: Task t1");
  // The body follows D13: the checkpoint, its text, the acceptance with
  // the covered line marked, and the one marker.
  assert.match(
    pull.body,
    /^Early review of `s\/t1`: Task t1\.\nCheckpoint 1, commit [0-9a-f]{12}\. The task is in progress\./,
  );
  assert.match(
    pull.body,
    /Ready to inspect:\nThe first part is ready\.\n\nStill underway:\nThe rest\./,
  );
  assert.match(
    pull.body,
    /- Ready: It reports an unknown token\.\n- Underway: It goes on after it\./,
  );
  assert.equal(pull.body.split(POSTED).length - 1, 1);
  assert.deepEqual([rows(w)[0].state, rows(w)[0].pr?.number], ["pushed", 1]);
  assert.equal(earlyPull(w.store, "t1")?.number, 1);
});

test("a later checkpoint pushes a fast-forward and edits the same pull request, keeping a person's text", async (t) => {
  const w = await early(t),
    github = fakeGithub(w);
  checkpoint(w);
  await tick(w, github);
  // A person adds notes after the marker.
  github.pulls[0].body += "\n\nMy notes.";
  const two = checkpoint(w, {
    ready: "All of it.",
    underway: "",
    criteria: [1, 2],
  });
  await tick(w, github);
  assert.equal(remote(w, "avoozl/t1"), two.commit);
  assert.equal(github.calls.created.length, 1, "no second pull request");
  assert.equal(github.calls.updated.length, 1);
  const [pull] = github.pulls;
  assert.equal(pull.draft, true, "never marked ready");
  assert.match(pull.body, /Checkpoint 2, commit/);
  assert.match(pull.body, /Still underway:\nNothing noted\./);
  assert.match(pull.body, /- Ready: It goes on after it\./);
  assert.ok(pull.body.endsWith(`${POSTED}\n\nMy notes.`), pull.body);
  // A body with no marker is a person's rewrite: Avoozl's part goes above it.
  pull.body = "A rewrite.";
  checkpoint(w);
  await tick(w, github);
  assert.ok(pull.body.endsWith(`${POSTED}\n\nA rewrite.`), pull.body);
  assert.equal(pull.body.split(POSTED).length - 1, 1);
});

test("three pending checkpoints cost one pull request write, and an unchanged body costs none", async (t) => {
  const w = await early(t),
    github = fakeGithub(w);
  checkpoint(w);
  checkpoint(w);
  const three = checkpoint(w);
  await tick(w, github);
  assert.deepEqual(
    rows(w).map((row) => [row.number, row.state, row.reason]),
    [
      [1, "pushed", "superseded"],
      [2, "pushed", "superseded"],
      [3, "pushed", null],
    ],
  );
  assert.equal(github.calls.created.length + github.calls.updated.length, 1);
  assert.equal(remote(w, "avoozl/t1"), three.commit);
  assert.match(github.pulls[0].body, /Checkpoint 3, commit/);
  // The same checkpoint taken again writes nothing.
  w.store.put("task_checkpoints", { ...three, state: "pending" });
  await tick(w, github);
  assert.equal(github.calls.updated.length, 0);
  assert.equal(rows(w)[2].state, "pushed");
});

test("a content hit in the push pushes and opens nothing, and the worker is told the file and line", async (t) => {
  const w = await early(t),
    github = fakeGithub(w);
  rebind(w, { status: "idle" });
  checkpoint(w);
  await tick(w, github);
  const open = github.pulls[0].body;
  const bad = checkpoint(w, {
    file: "src/parse.ts",
    text: "const a = 1;\nconst host = 'zorghost';\n",
  });
  const result = await tick(w, github);
  assert.notEqual(remote(w, "avoozl/t1"), bad.commit, "nothing was pushed");
  assert.equal(
    github.pulls[0].body,
    open,
    "the pull request stays at the last checkpoint",
  );
  assert.equal(github.pulls.length, 1);
  assert.equal(rows(w)[1].state, "refused");
  assert.equal(result.messages.length, 1);
  const [message] = result.messages;
  assert.equal(message.slot, "slot-t1");
  assert.match(
    message.text,
    /^Avoozl task t1: checkpoint 2 was not published\./,
  );
  assert.match(message.text, /src\/parse\.ts line 2: rule \S+\n/);
  assert.match(
    message.text,
    /Remove these from the work, commit, and report a checkpoint again\.$/,
  );
  assert.ok(!message.text.includes("zorghost"), "no matched text");
  // Told once.
  assert.deepEqual((await tick(w, github)).messages, []);
});

test("a content hit in the pull request text pushes nothing and writes nothing", async (t) => {
  const w = await early(t),
    github = fakeGithub(w),
    bad = checkpoint(w, { ready: "Look at /Users/alice/notes." });
  await tick(w, github);
  assert.equal(remote(w, "avoozl/t1"), null);
  assert.equal(github.pulls.length, 0);
  assert.equal(rows(w)[0].state, "refused");
  assert.equal(rows(w)[0].commit, bad.commit);
  assert.match(
    JSON.stringify(rows(w)[0].findings),
    /"target":"body","line":\d+,"rule":/,
  );
});

test("a busy worker is told at its next idle turn, and a process child by a send request", async (t) => {
  const w = await early(t),
    github = fakeGithub(w);
  checkpoint(w, { file: "a.ts", text: "zorghost\n" });
  assert.deepEqual((await tick(w, github)).messages, [], "working: later");
  rebind(w, { status: "idle" });
  assert.equal((await tick(w, github)).messages.length, 1);
  checkpoint(w, { file: "b.ts", text: "zorghost again\n" });
  rebind(w, { executor: "process" });
  assert.deepEqual((await tick(w, github)).messages, []);
  const sends = w.store
    .list<{ kind?: string; request: { text: string } }>("session_requests")
    .filter((row) => row.kind === "send");
  assert.equal(sends.length, 1);
  assert.match(sends[0].request.text, /checkpoint 2 was not published/);
});

test("a runner without the newest lease pushes nothing, and a full pacer leaves the row pending", async (t) => {
  const w = await early(t),
    github = fakeGithub(w);
  checkpoint(w);
  await seedClaims(w.store, { other: ["t1"] });
  await tick(w, github);
  assert.equal(remote(w, "avoozl/t1"), null);
  assert.equal(rows(w)[0].state, "pending");
  await seedClaims(w.store, { own: ["t1"] });
  github.failWith = Object.assign(Error("GitHub writes are paced"), {
    status: 429,
    paced: true,
  });
  await tick(w, github);
  assert.equal(rows(w)[0].state, "pending");
  assert.equal(rows(w)[0].error, undefined, "a paced write is no error");
  // The push is already there; the next tick opens the pull request.
  github.failWith = null;
  await tick(w, github);
  assert.equal(rows(w)[0].state, "pushed");
  assert.equal(github.pulls.length, 1);
  // A GitHub refusal shows on the row and keeps it pending.
  checkpoint(w);
  github.failWith = Object.assign(Error("GitHub said no"), { status: 422 });
  await tick(w, github);
  assert.deepEqual(
    [rows(w)[1].state, rows(w)[1].error],
    ["pending", "GitHub said no"],
  );
});

test("a closed early review pull request is not reopened or replaced, and shows who closed it", async (t) => {
  const w = await early(t),
    github = fakeGithub(w);
  checkpoint(w);
  await tick(w, github);
  Object.assign(github.pulls[0], { state: "closed", closedBy: "dana" });
  const two = checkpoint(w);
  await tick(w, github);
  assert.equal(github.pulls.length, 1, "no other pull request");
  assert.equal(github.calls.updated.length, 0);
  assert.equal(remote(w, "avoozl/t1"), two.commit, "the work is still pushed");
  assert.equal(rows(w)[1].state, "pushed");
  assert.equal(earlyPull(w.store, "t1")?.closedBy, "dana");
});

test("avoozl rebuild restores the newest pushed checkpoint from the body", async (t) => {
  const w = await early(t),
    github = fakeGithub(w);
  checkpoint(w);
  const two = checkpoint(w, { ready: "Second.", underway: "", criteria: [2] });
  await tick(w, github);
  const second = await early(t);
  const restored = await restoreCheckpoints(
    second.store,
    {
      ...github,
      async pullRequest(repo: string, number: number) {
        return github.pullRequest(repo, number);
      },
    },
    [{ repository: "acme/app", task: "t1", branch: "avoozl/t1" }],
  );
  assert.deepEqual(restored, ["t1"]);
  const [row] = listCheckpoints(second.store, "t1");
  assert.partialDeepStrictEqual(row, {
    number: 2,
    commit: two.commit,
    ready: "Second.",
    underway: "",
    criteria: [2],
    state: "pushed",
  });
});

test("the body reads back what it wrote", () => {
  const input = {
    name: "s/t1",
    title: "Title",
    number: 4,
    commit: "a".repeat(40),
    ready: "Ready.",
    underway: "Later.",
    acceptance: ["One.", "Two.", "Three."],
    criteria: [1, 3],
    closes: ["Closes #9"],
    done: false,
  };
  assert.deepEqual(readEarlyBody(earlyBody(input, null)), {
    number: 4,
    short: "a".repeat(12),
    ready: "Ready.",
    underway: "Later.",
    criteria: [1, 3],
  });
  const done = earlyBody(
    { ...input, done: true },
    earlyBody(input, null) + "\n\nNotes",
  );
  assert.match(done, /The task is done\./);
  assert.match(done, /- One\.\n- Two\./);
  assert.ok(done.endsWith("Notes"));
});
