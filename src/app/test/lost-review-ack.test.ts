// A reviewer whose acknowledgement was lost, then a landing interrupted
// after GitHub merged it (stalled-workers SW2.5, workflow 16.5), end to end
// on a test workspace: a bare origin, a fake GitHub and Kiro Crew's cron
// calls made by hand. Avoozl restarts twice; nothing nudges it.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test, { type TestContext } from "node:test";
import { Operations } from "../api/operations.ts";
import { Store } from "../store/store.ts";
import { integrateVerified } from "../delivery/delivery.ts";
import { landPullRequests } from "../landing/pr-landing.ts";
import { fakeGithub, landingStore, mergeOnGitHub } from "./fake-pull-github.ts";
import {
  CLAIM_EXPIRY_MS,
  enqueueSessionRequests,
  RECHECKS,
  RECHECK_MS,
  type RequestRow,
} from "../sessions/session-requests.ts";
import type { SessionBinding } from "../sessions/session-bindings.ts";
import { reportByToken } from "../workers/report-match.ts";
import { unconfirmedNeedsYou } from "../tick/stalled-work.ts";
import { git, leaf } from "./delivery-fixture.ts";
import { commitIn } from "./fake-crew.ts";
import { loopOn, seedClaims } from "./fixtures.ts";
import { temporaryDirectory } from "./temporary.ts";
import { found } from "./view-shapes.ts";
import type { Task } from "../../types.ts";

loopOn();
process.env.XDG_CONFIG_HOME ??= temporaryDirectory("avoozl-xdg-");

const FILE = ".kiro/specs/s/tasks.md",
  TASKS =
    "# Tasks\n\n- [ ] `1.1` First\n  - It works\n- [ ] `1.2` Second\n  - It works\n",
  ROLE = "review:correctness",
  CRON = { caller: { sessionKey: "cron:tick" } };

interface Dispatched {
  id: string;
  version: string;
  task: string;
  role: string;
  attempt: number;
  brief: string;
}
interface Delivery {
  state: string;
  verifications?: { role?: string; attempt: number; outcome: string }[];
}

// Two epics: t1 then its dependent t2 in spec s, and t3 in another epic.
function workspace(t: TestContext) {
  const root = temporaryDirectory("avoozl-lostack-"),
    origin = path.join(root, "origin.git"),
    checkout = path.join(root, "app"),
    file = path.join(root, "workspace.sqlite");
  git(root, "init", "--bare", "-b", "main", origin);
  git(root, "clone", "-q", origin, checkout);
  git(checkout, "config", "user.name", "Test");
  git(checkout, "config", "user.email", "test@example.com");
  fs.mkdirSync(path.join(checkout, path.dirname(FILE)), { recursive: true });
  fs.writeFileSync(path.join(checkout, FILE), TASKS);
  fs.writeFileSync(path.join(checkout, "README.md"), "app\n");
  git(checkout, "add", ".");
  git(checkout, "commit", "-qm", "Start");
  git(checkout, "push", "-q", "origin", "main");
  fs.writeFileSync(
    path.join(root, ".avoozl.json"),
    JSON.stringify({
      version: 1,
      lanes: { local: 2, reviewers: 2 },
      roles: { worker: { model: "fake-a" } },
      delivery: {
        reviewers: [
          {
            id: "correctness",
            focus: "correctness",
            agent: "avoozl-reviewer",
            model: "fake-c",
          },
        ],
      },
    }),
  );
  const spec = (id: string): Task => leaf(id, { planId: "s" });
  let store = landingStore(
    file,
    { root, checkout },
    {
      tasks: [spec("t1"), spec("t2"), leaf("t3", { epic: "other" })],
      edges: [{ from: "t1", to: "t2", kind: "requires" }],
      plan: { state: "approved", mapping: { "s.1.1": "t1", "s.1.2": "t2" } },
    },
  );
  // Its spec issue is published, so the assignee rule lets it run.
  store.put("receipts", {
    id: "github-parent:plan:s",
    repository: "acme/app",
    number: 7,
  });
  const w = {
    root,
    origin,
    checkout: fs.realpathSync.native(checkout),
    get store() {
      return store;
    },
    ops: new Operations(store, { workspaceRoot: root }),
    slots: [] as string[],
    // Avoozl stops and starts again on the same workspace.
    restart() {
      store.close();
      store = new Store(file);
      w.ops = new Operations(store, { workspaceRoot: root });
    },
    // One cron tick, with every chat the cron bound in its roster.
    tick: () =>
      w.ops.execute<{ dispatch: Dispatched[]; messages?: unknown[] }>(
        "workspace.tick",
        {
          cron: true,
          sessions: w.slots.map((target) => ({ target, status: "idle" })),
        },
      ),
  };
  t.after(() => store.close());
  return w;
}

type World = ReturnType<typeof workspace>;
interface Taken {
  claimToken: string;
  request: Record<string, unknown> & { lane?: { id: string } };
}

// The cron takes a start and marks it opening, as kirocrew.py does before
// it opens the chat.
async function cronTake(w: World, d: Dispatched) {
  const taken = await w.ops.execute<Taken>(
    "executor.kirocrew.take",
    { id: d.id, version: d.version },
    undefined,
    CRON,
  );
  await w.ops.execute(
    "executor.kirocrew.opening",
    { id: d.id, claimToken: taken.claimToken },
    undefined,
    CRON,
  );
  return taken;
}

// The cron's bind of the chat it opened in `slot`: its acknowledgement.
async function cronBind(w: World, d: Dispatched, taken: Taken, slot: string) {
  const r = taken.request;
  w.slots.push(slot);
  await w.ops.execute(
    "session.bind",
    {
      taskId: d.task,
      slot,
      title: r.title,
      source: "tick",
      role: d.role,
      attempt: d.attempt,
      ...(r.model ? { model: r.model } : {}),
      ...(r.commit ? { commit: r.commit } : {}),
      ...(r.lane ? { lane: r.lane.id } : {}),
      ...(r.worktree ? { worktree: r.worktree } : {}),
      ...(r.context ? { context: r.context } : {}),
      permissionClass: r.permissionClass,
      executor: "kirocrew",
      requestId: d.id,
      claimToken: taken.claimToken,
    },
    undefined,
    CRON,
  );
}

test("a reviewer whose acknowledgement was lost reports once, and a merge GitHub made before Avoozl recorded it lands and starts the dependent", async (t) => {
  const w = workspace(t),
    github = fakeGithub(w);
  await seedClaims(w.store, { own: ["t1", "t2", "t3"] });
  // t1's worker opens as Kiro Crew's cron opens it, commits and reports.
  const start = found(
    (await w.tick()).dispatch.find(
      (d) => d.task === "t1" && d.role === "worker",
    ),
  );
  await cronBind(w, start, await cronTake(w, start), "w-1");
  const { path: worktree } = await w.ops.execute<{ path: string }>(
    "worktree.prepare",
    { taskId: "t1" },
  );
  const commit = await commitIn(worktree, "t1.txt", "t1\n", "Do t1");
  await w.ops.execute(
    "session.report",
    { taskId: "t1", kind: "done", commit },
    undefined,
    { caller: { sessionKey: "dashboard:w-1" } },
  );
  // The tick asks for t1's review; Kiro Crew's cron takes it, marks it
  // opening and opens the chat, and then Avoozl stops before the bind.
  const review = found(
    (await w.tick()).dispatch.find((d) => d.task === "t1" && d.role === ROLE),
  );
  await cronTake(w, review);
  w.restart();
  // Past the claim's expiry: the start may have opened, so it waits for an
  // answer. No second reviewer opens, and the other epic's work starts.
  const row = () =>
    found(w.store.get<RequestRow>("session_requests", review.id));
  w.store.put("session_requests", {
    ...row(),
    claim: {
      ...found(row().claim),
      claimedAt: new Date(Date.now() - CLAIM_EXPIRY_MS - 60_000).toISOString(),
    },
  });
  const later = await w.tick();
  assert.equal(row().state, "unconfirmed");
  assert.deepEqual(
    later.dispatch.filter((d) => d.task === "t1"),
    [],
    "no second reviewer while the first may still report",
  );
  assert.ok(
    later.dispatch.some((d) => d.task === "t3" && d.role === "worker"),
    "another epic's work starts",
  );
  // The original reviewer reports with the token file its brief names.
  const tokenFile = found(/--token-file "([^"]+)"/.exec(review.brief))[1],
    reviewTree = path.join(w.root, "review-t1");
  git(w.checkout, "worktree", "add", "-q", "--detach", reviewTree, commit);
  const verdict = path.join(w.root, "verdict.json");
  const report = () =>
    reportByToken(w.store, w.ops, {
      taskId: "t1",
      state: "done",
      token: fs.readFileSync(tokenFile, "utf8"),
      cwd: reviewTree,
      role: ROLE,
      review: { verdict: "approved", findings: [], closures: [] },
    });
  fs.writeFileSync(verdict, "{}");
  await report();
  assert.equal(row().state, "bound");
  // The same verdict again is ignored: one binding, one verification.
  await report().catch(() => null);
  await w.tick();
  const delivery = found(w.store.get<Delivery>("task_deliveries", "t1"));
  assert.equal(delivery.state, "verified");
  assert.deepEqual(
    (delivery.verifications ?? []).map((v) => [v.role, v.attempt, v.outcome]),
    [["correctness", 1, "accepted"]],
  );
  assert.equal(
    w.store
      .list<SessionBinding>("session_bindings")
      .filter((b) => b.taskId === "t1" && b.role === ROLE).length,
    1,
  );
  // The pull request opens; GitHub merges it, and Avoozl stops before it
  // records the merge.
  const land = () =>
    landPullRequests(w.store, { github, workspaceRoot: w.root, rounds: 2 });
  await integrateVerified(w.store);
  github.setChecks("success");
  await land();
  assert.equal(github.pulls.length, 1);
  mergeOnGitHub(w, github.pulls[0]);
  w.restart();
  await land();
  await land();
  // Avoozl found the merge, ticked t1 once, and starts t2 with no nudge.
  assert.equal(
    found(w.store.get<Delivery>("task_deliveries", "t1")).state,
    "integrated",
  );
  const tasks = git(w.origin, "show", `main:${FILE}`);
  assert.match(tasks, /- \[x\] `1\.1`/);
  assert.match(tasks, /- \[ \] `1\.2`/);
  assert.equal(
    git(w.origin, "log", "--format=%H", "main", "--", FILE).split("\n").length,
    2,
    "one tick commit after the start",
  );
  assert.deepEqual(github.calls.merged, [], "Avoozl merged nothing itself");
  const next = await w.tick();
  assert.ok(next.dispatch.some((d) => d.task === "t2" && d.role === "worker"));
  assert.deepEqual(next.messages ?? [], []);
});

test("a start whose host never answers shows in Needs you after its checks, keeps its attempt, and starts again only on Never opened", async (t) => {
  const w = workspace(t);
  await seedClaims(w.store, { own: ["t3"] });
  const [request] = (await w.tick()).dispatch.filter((d) => d.task === "t3");
  await cronTake(w, request);
  const row = () =>
    found(w.store.get<RequestRow>("session_requests", request.id));
  const age = (patch: (r: RequestRow) => RequestRow) =>
    w.store.put("session_requests", patch(row()));
  age((r) => ({
    ...r,
    claim: {
      ...found(r.claim),
      claimedAt: new Date(Date.now() - CLAIM_EXPIRY_MS - 60_000).toISOString(),
    },
  }));
  await w.tick();
  assert.equal(row().state, "unconfirmed");
  // Each due check that no host answers is counted and the next scheduled.
  for (let check = 1; check <= RECHECKS; check++) {
    assert.deepEqual(unconfirmedNeedsYou(w.store), []);
    age((r) => ({
      ...r,
      unconfirmed: {
        ...found(r.unconfirmed),
        checkAt: new Date(Date.now() - 1000).toISOString(),
      },
    }));
    const before = Date.now(),
      result = await w.tick();
    assert.equal(row().unconfirmed?.checks, check);
    assert.ok(
      Date.parse(found(row().unconfirmed).checkAt) >= before + RECHECK_MS,
    );
    assert.deepEqual(
      result.dispatch.filter((d) => d.task === "t3"),
      [],
    );
  }
  const [item] = unconfirmedNeedsYou(w.store);
  assert.equal(item.taskId, "t3");
  assert.match(item.detail, /opens no second session/);
  assert.deepEqual(item.actions[0], {
    label: "Never opened",
    operation: "session.start.retry",
    input: { id: request.id },
  });
  await w.ops.execute("session.start.retry", { id: request.id });
  assert.equal(row().state, "pending");
  assert.deepEqual(unconfirmedNeedsYou(w.store), []);
});

test("a late bind of an unconfirmed start is its acknowledgement, and no other start of its task and role is taken meanwhile", async (t) => {
  const w = workspace(t);
  await seedClaims(w.store, { own: ["t3"] });
  const [request] = (await w.tick()).dispatch.filter((d) => d.task === "t3");
  const taken = await cronTake(w, request),
    row = () => found(w.store.get<RequestRow>("session_requests", request.id));
  w.store.put("session_requests", {
    ...row(),
    claim: {
      ...found(row().claim),
      claimedAt: new Date(Date.now() - CLAIM_EXPIRY_MS - 60_000).toISOString(),
    },
  });
  await w.tick();
  assert.equal(row().state, "unconfirmed");
  // Another start of the same task and role, as a second attempt, waits.
  const {
    starts: [second],
  } = enqueueSessionRequests(w.store, {
    starts: [
      {
        executor: "kirocrew",
        role: "worker",
        task: "t3",
        attempt: 2,
        brief: "Again.",
        permissionClass: "write",
      },
    ],
  });
  const refused = await w.ops.execute<{ refused?: { reason: string } }>(
    "executor.kirocrew.take",
    { id: second.id, version: second.version },
    undefined,
    CRON,
  );
  assert.match(String(refused.refused?.reason), /may still be open/);
  // The cron's bind arrives after all: the start is bound, once.
  await cronBind(w, request, taken, "chat-3");
  assert.equal(row().state, "bound");
  assert.deepEqual(
    w.store
      .list<SessionBinding>("session_bindings")
      .filter((b) => b.taskId === "t3")
      .map((b) => b.slot),
    ["chat-3"],
  );
});
