// Tasks stall-2.4 and stall-5.5 (stalled-workers SW9.1, §D12): each worker
// state of §D3 that a session or a timed wait reaches, on both executors,
// through the tick. Each test
// reads the state's words and asserts what the tick did: the continue sent,
// the one attempt opened, or nothing. One test per rule; each lists the
// nearby inputs it checks.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test, { type TestContext } from "node:test";
import { Operations } from "../../api/operations.ts";
import { approveHarnessByName } from "../../executors/harness-definitions.ts";
import type { RequestRow } from "../../sessions/session-requests.ts";
import {
  GONE_GRACE_MS,
  type Continues,
  type SessionBinding,
} from "../../sessions/session-bindings.ts";
import { Store } from "../../store/store.ts";
import { git, leaf, originCheckout } from "../../test/delivery-fixture.ts";
import { git as gitIn, testRepository } from "../../test/git-repository.ts";
import { loopOn, snapshot } from "../../test/fixtures.ts";
import { temporaryDirectory } from "../../test/temporary.ts";
import { hit, quotaRoot } from "../../test/quota-fixture.ts";
import { found, type TickResult } from "../../test/view-shapes.ts";
import {
  busyTaskIds,
  deliveryPolicy,
  planReadyDispatches,
  reconcileDeliveries,
  type Delivery as DeliveryRow,
} from "../delivery.ts";
import { quotaStep } from "../quota.ts";
import { quotaState, sessionState, stateContext } from "../worker-facts.ts";
import { WAIT_HOLDS } from "../../test/wait-holds.ts";
import { FakeGitHub } from "../../test/fake-github.ts";
import {
  workerState,
  type Checkpoint,
  type WorkerState,
} from "../worker-state.ts";
import { tickHealth } from "../../tick/tick.ts";
import { reportByToken } from "../../workers/report-match.ts";
import {
  type CanaryReceipt,
  canaryNeedsYou,
  planCanaries,
  recordKirocrewVersion,
} from "../../tick/canary.ts";
import { clock as clockAt, workerStateText } from "../worker-state-text.ts";

// The tick starts and lands work only with the server loop on.
loopOn();

type Tick = TickResult & { notify: { title: string; text?: string }[] };
interface Delivery {
  id: string;
  state: string;
  decisionStage?: string;
  checkpoint?: Checkpoint;
  continues?: Continues;
  updatedAt?: string;
  attempts?: { vanished?: boolean }[];
  wait?: { until: string; reason: string; hold?: string };
}

const MINUTE = 60_000;
const LIMITS = {
  stallMinutes: 30,
  continueMinutes: 10,
  continueMaxMinutes: 15,
  continueAttempts: 2,
  quotaRetryMinutes: 30,
};
const EXECUTORS = ["kirocrew", "process"] as const;
type Executor = (typeof EXECUTORS)[number];

// An isolated workspace whose repository `app` is a clone of a bare remote.
// `github` is the tick's GitHub; left out, the default client, which reads
// nothing for a workspace with no GitHub names or published spec issues.
function setup(t: TestContext, github?: FakeGitHub) {
  const root = temporaryDirectory("avoozl-worker-state-"),
    { checkout } = originCheckout(root);
  const store = new Store(path.join(root, "workspace.sqlite"));
  t.after(() => store.close());
  store.initialize({
    ...snapshot(),
    tasks: [leaf("a", { planId: "plan-1" })],
    edges: [],
  });
  store.put("repositories", { id: "app", root: checkout, baseBranch: "main" });
  store.put("plans", { id: "plan-1", spec: "parser" });
  const { stallMinutes, continueMinutes, continueMaxMinutes } = LIMITS;
  fs.writeFileSync(
    path.join(root, ".avoozl.json"),
    JSON.stringify({
      version: 1,
      lanes: { local: 4 },
      delivery: {
        retries: 0,
        timeboxMinutes: 10080,
        stallMinutes,
        continueMinutes,
        continueMaxMinutes,
        continueAttempts: LIMITS.continueAttempts,
      },
    }),
  );
  return {
    store,
    ops: new Operations(store, {
      workspaceRoot: root,
      // Stop the line's full stop asks the executors to stop; the fakes do.
      sessionStopper: async () => {},
      ...(github ? { github } : {}),
    }),
    // With no settings file the tick has no delivery policy: Autopilot off.
    autopilotOff: () => fs.rmSync(path.join(root, ".avoozl.json")),
  };
}

// One cron tick and what it newly asked the executors for: each continue
// as [executor, slot, text] and each attempt opened as [task, attempt]. The
// fake executors then take every send, so a later tick queues only its own.
async function tick(ops: Operations, store: Store) {
  const rows = () => store.list<RequestRow>("session_requests"),
    seen = new Set(rows().map((row) => row.id));
  const result = await ops.execute<Tick>("workspace.tick", { cron: true }),
    fresh = rows().filter((row) => !seen.has(row.id));
  for (const row of fresh)
    if (row.kind === "send")
      store.put("session_requests", { ...row, state: "sent" });
  const of = (kind: string) => fresh.filter((row) => row.kind === kind);
  return {
    notify: result.notify,
    sends: of("send").map((row) => [
      row.executor,
      row.request.slot,
      row.request.text,
    ]),
    starts: of("start").map((row) => [
      row.request.task,
      row.request.attempt ?? 1,
    ]),
  };
}
const binding = (store: Store, slot: string) =>
  found(store.get<SessionBinding>("session_bindings", slot), slot);
const delivery = (store: Store) =>
  store.get<Delivery>("task_deliveries", "a") ?? null;
const attempts = (store: Store) => delivery(store)?.attempts?.length ?? 0;
const update = (store: Store, slot: string, fields: Partial<SessionBinding>) =>
  store.put("session_bindings", { ...binding(store, slot), ...fields });
const ago = (minutes: number) =>
  new Date(Date.now() - minutes * MINUTE).toISOString();

// The fake executors. A Kiro Crew chat's status arrives as the backend's
// read (session.status); a `process` child's as the supervisor's, which
// drainProcessRequests writes on the binding.
function executor(store: Store, ops: Operations, kind: Executor) {
  return {
    async bind(slot: string, attempt = 1) {
      await ops.execute("session.bind", {
        taskId: "a",
        slot,
        role: "worker",
        attempt,
        source: "tick",
        title: `avoozl:a worker`,
      });
      if (kind === "process")
        update(store, slot, { executor: "process", harness: "fake-cli" });
      // The executor took the start request.
      for (const row of store.list<{ id: string }>("session_requests"))
        store.put("session_requests", { ...row, state: "bound" });
    },
    async read(slot: string, status: string) {
      if (kind === "kirocrew")
        await ops.execute("session.status", { slot, status });
      else update(store, slot, { status, statusAt: new Date().toISOString() });
    },
    report: (slot: string, text: string) =>
      ops.execute(
        "session.report",
        { taskId: "a", kind: "progress", text },
        undefined,
        { caller: { sessionKey: "dashboard:" + slot } },
      ),
  };
}

// The state In flight shows for a binding, from the binding and the task's
// delivery, and its words.
function shown(store: Store, slot: string) {
  const row = delivery(store),
    decision =
      row?.state === "decision"
        ? {
            decision: {
              stage: row.decisionStage,
              at: row.updatedAt,
              checkpoint: row.checkpoint,
            },
          }
        : {};
  const state = found(
    workerState(
      {
        ...binding(store, slot),
        ...(row?.continues ? { continues: row.continues } : {}),
        ...decision,
      },
      LIMITS,
      Date.now(),
    ),
    "a state",
  );
  return { state, text: workerStateText(state, { now: Date.now() }) };
}

// The ids of Needs you's cannot-report rows.
const cannotReportRows = async (ops: Operations) =>
  (
    await ops.execute<{ items: { id?: string; reason?: string }[] }>(
      "conflicts.view",
      {},
    )
  ).items
    .filter((item) => item.reason === "cannot-report")
    .map((item) => item.id);

const clock = (at: string | undefined) =>
  clockAt(found(at, "a time"), { now: Date.now() });

// The tick sent nothing and opened no attempt.
async function quiet(ops: Operations, store: Store, why: string) {
  const before = attempts(store),
    acted = await tick(ops, store);
  assert.deepEqual([acted.sends, acted.starts], [[], []], why);
  assert.equal(attempts(store), before, why);
}

// A worker that ran a while: bound at `minutes` ago, read working.
async function running(
  t: TestContext,
  kind: Executor,
  minutes: number,
  github?: FakeGitHub,
) {
  const { store, ops, autopilotOff } = setup(t, github),
    fake = executor(store, ops, kind);
  assert.deepEqual((await tick(ops, store)).starts, [["a", 1]]);
  const tree = await ops.execute<{ path: string }>("worktree.prepare", {
    taskId: "a",
  });
  await fake.bind("w1");
  await fake.read("w1", "working");
  update(store, "w1", { boundAt: ago(minutes) });
  return {
    store,
    ops,
    fake,
    autopilotOff,
    head: git(tree.path, "rev-parse", "HEAD"),
  };
}

for (const kind of EXECUTORS) {
  test(`${kind}: a working worker reads Working, and the tick leaves it alone`, async (t) => {
    // Nearby inputs: no report yet, then a fresh progress report.
    const { store, ops, fake } = await running(t, kind, 5);
    assert.deepEqual(shown(store, "w1").text, {
      label: "Working",
      cause: "Worker is running. It has not reported yet.",
      next: "Nothing to do.",
    });
    await quiet(ops, store, "working gets nothing");
    await fake.report("w1", "Halfway.");
    update(store, "w1", {
      report: { ...binding(store, "w1").report, at: ago(3) },
    });
    assert.equal(
      shown(store, "w1").text.cause,
      "Worker is running. Last progress report was 3 minutes ago.",
    );
    await quiet(ops, store, "working with a report gets nothing");
  });

  test(`${kind}: a working worker with no progress reads No recent progress, and is not replaced`, async (t) => {
    // Nearby inputs: no report in 45 minutes, then a report 31 minutes old.
    const { store, ops, fake } = await running(t, kind, 45);
    assert.deepEqual(shown(store, "w1").text, {
      label: "No recent progress",
      cause: "Worker is still running. It has not reported in 45 minutes.",
      next: "Avoozl will not replace it. Open or message the session.",
    });
    await fake.report("w1", "Halfway.");
    update(store, "w1", {
      report: { ...binding(store, "w1").report, at: ago(31) },
    });
    assert.equal(
      shown(store, "w1").text.cause,
      "Worker is still running. Last progress report was 31 minutes ago.",
    );
    for (let i = 0; i < 3; i++) await quiet(ops, store, `stalled tick ${i}`);
    assert.equal(binding(store, "w1").interrupted, undefined, "no stop");
    assert.equal(shown(store, "w1").state.state, "stalled");
  });

  test(`${kind}: a turn that ended reads Turn ended, gets its continues, then one Needs you row`, async (t) => {
    // Nearby inputs: inside continueMinutes, past it, the doubled delay
    // (capped) after the first continue, and past continueAttempts.
    const { store, ops, fake, head } = await running(t, kind, 30);
    await fake.read("w1", "idle");
    const ended = binding(store, "w1"),
      first = shown(store, "w1");
    assert.equal(first.state.state, "turn-ended");
    const due = new Date(
      Date.parse(found(ended.statusAt, "statusAt")) + 10 * MINUTE,
    ).toISOString();
    assert.deepEqual(first.text, {
      label: "Turn ended",
      cause: "The worker's turn ended before a done report.",
      next: `Continuing in the same session at ${clock(due)} (try 1 of 2).`,
    });
    await quiet(ops, store, "not due inside continueMinutes");

    update(store, "w1", { statusAt: ago(10) });
    const sent = await tick(ops, store);
    assert.deepEqual(
      sent.sends,
      [
        [
          kind,
          "w1",
          kind === "process"
            ? "Avoozl task a: your run ended before you wrote .avoozl/result.json. Continue in the same folder, then write the result file as your brief says."
            : "Avoozl task a: your turn ended before a done report. Continue in the same worktree. When you reach a stopping point, report done, blocked, question or wait.",
        ],
      ],
      "the continue",
    );
    assert.deepEqual(sent.starts, [], "a continue opens no attempt");
    assert.match(shown(store, "w1").text.next, /\(try 2 of 2\)\.$/);
    await quiet(ops, store, "one continue per delay");

    // The turn ended long ago; continue 2 waits min(10 * 2, 15) minutes
    // after the first.
    update(store, "w1", { statusAt: ago(600) });
    const moveContinue = (minutes: number) => {
      const row = found(delivery(store), "delivery");
      store.put("task_deliveries", {
        ...row,
        continues: { ...row.continues, at: ago(minutes) },
      });
    };
    moveContinue(14);
    await quiet(ops, store, "the delay doubles");
    moveContinue(15);
    assert.equal((await tick(ops, store)).sends.length, 1, "continue 2");
    // A chat with two continues and no report shows in Needs you and the
    // receipt, and is not ended or replaced (COE N1). A child reports by
    // its result file, which its own continue asks for.
    assert.deepEqual(
      [await cannotReportRows(ops), tickHealth(store).lastRun?.stalled],
      kind === "kirocrew"
        ? [["cannot-report:w1"], { reports: ["a"] }]
        : [[], undefined],
    );
    assert.equal(binding(store, "w1").interrupted, undefined, "not ended");
    moveContinue(15);
    const spent = await tick(ops, store);
    assert.deepEqual([spent.sends, spent.starts], [[], []]);
    const decided = found(delivery(store), "delivery");
    assert.deepEqual(
      [decided.state, decided.decisionStage],
      ["decision", "turns"],
    );
    const needsYou = shown(store, "w1");
    assert.deepEqual(decided.checkpoint, { commit: head });
    assert.deepEqual(needsYou.text, {
      label: "Needs you",
      cause: "The worker's turn ended 2 times without progress.",
      next: `Last checkpoint: commit ${head.slice(0, 7)}, report none. Open the session or retry the task.`,
    });
    assert.equal(spent.notify.length, 1, "one Needs you notice");
    assert.ok(
      String(spent.notify[0]?.text).startsWith(
        `${needsYou.text.cause} Last checkpoint: commit ${head.slice(0, 7)}, report none.`,
      ),
    );
    moveContinue(600);
    await quiet(ops, store, "nothing past the bound");
  });

  test(`${kind}: a gone worker is resumed once, and a second vanish opens one Needs you row`, async (t) => {
    // Nearby inputs: gone inside the grace, the settled gone, the resumed
    // attempt's own report, and its settled gone.
    const { store, ops, fake, head } = await running(t, kind, 5);
    await fake.report("w1", "Halfway through the parser.");
    await fake.read("w1", "gone");
    const missing = binding(store, "w1"),
      settles = new Date(
        Date.parse(found(missing.statusAt, "statusAt")) + GONE_GRACE_MS,
      ).toISOString();
    // Kiro Crew's missing chat may come back after a restart; the
    // supervisor's gone is itself the confirmation (§D3, Words: Gone).
    assert.deepEqual(
      shown(store, "w1").text,
      kind === "kirocrew"
        ? {
            label: "Session not listed",
            cause: "Kiro Crew does not list the session.",
            next: `Checking again until ${clock(settles)}.`,
          }
        : {
            label: "Session gone",
            cause: "The supervisor confirmed the fake-cli process is gone.",
            next: `Retrying in the same worktree at ${clock(settles)}.`,
          },
    );
    await quiet(ops, store, "nothing starts inside the grace");

    update(store, "w1", { statusAt: ago(GONE_GRACE_MS / MINUTE + 1) });
    const settled = shown(store, "w1");
    assert.equal(settled.state.state, "gone");
    assert.equal(settled.text.label, "Session gone");
    assert.equal(
      settled.text.next,
      `Retrying in the same worktree at ${clock(settled.state.nextAt)}.`,
    );
    const opened: unknown[] = [];
    for (let i = 0; i < 3; i++) {
      const acted = await tick(ops, store);
      assert.deepEqual(acted.sends, [], "a resume sends nothing");
      opened.push(...acted.starts);
    }
    assert.deepEqual(opened, [["a", 2]], "one attempt opened");
    assert.deepEqual(
      delivery(store)?.attempts?.map((a) => a.vanished),
      [true],
    );

    await fake.bind("w2", 2);
    await fake.read("w2", "working");
    await fake.report("w2", "Parser done; wiring the page.");
    await fake.read("w2", "gone");
    update(store, "w2", { statusAt: ago(GONE_GRACE_MS / MINUTE + 1) });
    const decided = await tick(ops, store);
    assert.deepEqual([decided.sends, decided.starts], [[], []]);
    const row = found(delivery(store), "delivery");
    assert.deepEqual([row.state, row.decisionStage], ["decision", "vanished"]);
    const needsYou = shown(store, "w2"),
      reportAt = found(binding(store, "w2").report?.at, "report at");
    assert.deepEqual(row.checkpoint, {
      commit: head,
      report: "Parser done; wiring the page.",
      at: reportAt,
    });
    assert.deepEqual(needsYou.text, {
      label: "Needs you",
      cause: "The session disappeared twice without a report.",
      next: `Last checkpoint: commit ${head.slice(0, 7)}, report "Parser done; wiring the page." at ${clock(reportAt)}. Open the session or retry the task.`,
    });
    assert.ok(
      decided.notify.some((n) => String(n.text).includes(needsYou.text.next)),
    );
    await quiet(ops, store, "no third attempt");
  });
}

const REASON = "Check the hardware rig result after 2 p.m.";

// A worker that reported a wait until an hour from now and whose session
// then ended: the tick records the task `waiting` and opens nothing. The
// tick's GitHub has the spec's issue #7, assigned to someone else, which a
// hold publishes.
async function waiting(t: TestContext, kind: Executor) {
  const github = new FakeGitHub();
  github.created.push({
    id: 7,
    node_id: "I_7",
    number: 7,
    repository: "app",
    state: "open",
    labels: [],
    title: "Parser",
    body: "",
    html_url: "https://github.com/o/app/issues/7",
    assignees: [{ login: "someone" }],
  });
  const run = await running(t, kind, 5, github),
    { store, ops, fake } = run,
    until = new Date(Date.now() + 60 * MINUTE).toISOString();
  await ops.execute(
    "session.report",
    { taskId: "a", kind: "wait", until, text: REASON },
    undefined,
    { caller: { sessionKey: "dashboard:w1" } },
  );
  await fake.read("w1", "idle");
  // The tick records the waiting attempt, and sends and opens nothing.
  const acted = await tick(ops, store);
  assert.deepEqual([acted.sends, acted.starts], [[], []]);
  assert.equal(delivery(store)?.state, "waiting");
  return { ...run, until };
}

// The row In flight shows for the waiting task: delivery.view's state with
// no live session, and its words.
async function waitRow(ops: Operations) {
  const view = await ops.execute<{
      items: { id: string; waiting?: WorkerState | null }[];
    }>("delivery.view", {}),
    state = found(view.items.find((item) => item.id === "a")?.waiting, "wait");
  return { state, text: workerStateText(state, { now: Date.now() }) };
}

// The wake time passed a minute ago.
function due(store: Store) {
  const row = found(delivery(store), "delivery");
  store.put("task_deliveries", {
    ...row,
    wait: { ...found(row.wait, "wait"), until: ago(1) },
  });
  return found(delivery(store)?.wait, "wait").until;
}

for (const kind of EXECUTORS) {
  test(`${kind}: a waiting worker reads Waiting, and the tick wakes it at the wake time or on Wake now`, async (t) => {
    // Nearby inputs: before the wake time, at it, and a person's wake long
    // before it.
    const { store, ops, until } = await waiting(t, kind);
    assert.deepEqual((await waitRow(ops)).text, {
      label: "Waiting",
      cause: `Worker is waiting: ${REASON}`,
      next: `Resuming at ${clock(until)}, or when you press Wake now.`,
    });
    await quiet(ops, store, "nothing wakes before the wake time");
    due(store);
    assert.deepEqual((await tick(ops, store)).starts, [["a", 2]], "woken");
    assert.equal(delivery(store)?.wait, undefined);
  });

  test(`${kind}: Wake now wakes a waiting worker on the next tick`, async (t) => {
    const { store, ops } = await waiting(t, kind);
    await ops.execute("delivery.wake", { taskId: "a" }, undefined, {
      local: true,
      person: true,
    });
    assert.equal((await waitRow(ops)).state.state, "waiting");
    assert.deepEqual((await tick(ops, store)).starts, [["a", 2]], "woken");
  });

  for (const [hold, setUp] of WAIT_HOLDS)
    test(`${kind}: a due wait held by "${hold}" reads Waiting, held, and the tick does not wake it`, async (t) => {
      const { store, ops, autopilotOff } = await waiting(t, kind);
      await setUp({ store, ops, repository: "app", autopilotOff });
      const at = due(store);
      for (let i = 0; i < 2; i++) await quiet(ops, store, `held tick ${i}`);
      assert.equal(delivery(store)?.state, "waiting");
      assert.equal(delivery(store)?.wait?.hold, hold);
      assert.deepEqual((await waitRow(ops)).text, {
        label: "Waiting, held",
        cause: `Worker is waiting: ${REASON}`,
        next: `Wake-up was due at ${clock(at)}. Held: ${hold}.`,
      });
    });
}

// Task stall-3.4: each quota state of §D3, reached the way the tick reaches
// it. A process child's quota exit closes its session and the tick's quota
// step moves the task on; the state is read from what the step left.
const policy = deliveryPolicy({
  lanes: { local: 4 },
  delivery: { retries: 0, timeboxMinutes: 600, continueAttempts: 2 },
});
const definition = (
  name: string,
  writeRoots: string[] | null = ["{worktree}", "{tmp}"],
) => ({
  name,
  start: ["node", "{worktree}/agent.mjs", "start"],
  // Only the fallbacks resume: the primary retries as a new attempt.
  ...(name === "fake-cli"
    ? {}
    : { resume: ["node", "{worktree}/agent.mjs", "resume"] }),
  promptFrom: "stdin",
  permission: { write: "workspace-write", read: "read-only" },
  ...(writeRoots ? { writeRoots } : {}),
});

// Task `a` ran attempt 1 on `fake-cli` until a quota limit closed it.
// `fake-two` is approved and the same as `fake-cli`; `loose` is approved
// with no write roots; `stale` is approved, then changed.
async function quotaWorkspace(t: TestContext) {
  const { root, configDirectory, store, now } = quotaRoot(
    t,
    "avoozl-worker-quota-",
  );
  const write = (name: string, roots?: string[] | null) =>
    fs.writeFileSync(
      path.join(configDirectory, "harnesses", `${name}.json`),
      JSON.stringify(definition(name, roots)),
    );
  for (const name of ["fake-cli", "fake-two", "stale"]) write(name);
  // No write roots: wider than the primary (§D8).
  write("loose", null);
  for (const name of ["fake-cli", "fake-two", "stale", "loose"])
    approveHarnessByName({ configDirectory, name });
  fs.writeFileSync(
    path.join(configDirectory, "harnesses", "stale.json"),
    JSON.stringify({ ...definition("stale"), start: ["node", "other.mjs"] }),
  );
  store.initialize({
    ...snapshot(),
    tasks: [leaf("a", { repository: "r1" })],
    edges: [],
  });
  const checkout = path.join(root, "r1"),
    worktree = path.join(root, "wt-a");
  testRepository(checkout);
  gitIn(checkout, ["worktree", "add", "-b", "avoozl/a", worktree]);
  store.put("repositories", {
    id: "r1",
    root: checkout,
    executor: "process",
    harness: "fake-cli",
  });
  store.put("task_worktrees", {
    id: "a",
    taskId: "a",
    repository: "r1",
    path: worktree,
  });
  return { store, configDirectory, now };
}

const rowOf = (store: Store) =>
  store.get<DeliveryRow>("task_deliveries", "a") as DeliveryRow;

// The state In flight shows for a task in a quota limit, and its words.
function quotaShown(store: Store, now: number) {
  const state = found(
    quotaState(rowOf(store), { limits: LIMITS, now }),
    "a state",
  );
  return { state, text: workerStateText(state, { now }) };
}

async function settle(
  store: Store,
  configDirectory: string,
  now: number,
  fallback: string | null,
) {
  await reconcileDeliveries(store, policy, { now });
  return quotaStep(store, {
    config: fallback ? { roles: { worker: { fallback } } } : {},
    configDirectory,
    quotaRetryMinutes: LIMITS.quotaRetryMinutes,
    now,
  });
}

test("quota-fallback: the state names the fallback, and the next tick opens one fallback attempt and one active worker", async (t) => {
  const { store, configDirectory, now } = await quotaWorkspace(t);
  const slot = hit(store, 1, now),
    closed = store.get<SessionBinding>("session_bindings", slot);
  // The status is not yet confirmed as an end, so the guard holds (§D2) and
  // the state shows the fallback it will start.
  await reconcileDeliveries(store, policy, { now });
  store.put("session_bindings", { ...closed, id: slot, status: "idle" });
  const held = await settle(store, configDirectory, now, "fake-two");
  assert.deepEqual([held.started, held.messages], [[], []]);
  assert.deepEqual(planReadyDispatches(store, policy), []);
  const shown = quotaShown(store, now);
  assert.equal(shown.state.state, "quota-fallback");
  assert.deepEqual(shown.text, {
    label: "Quota limit",
    cause: "fake-cli hit its usage limit.",
    next: `Starting fake-two in the same worktree at ${clockAt(shown.state.nextAt as string, { now })}.`,
  });
  store.put("session_bindings", { ...closed, id: slot });
  const acted = await settle(store, configDirectory, now, "fake-two");
  assert.deepEqual([acted.started, acted.messages], [["a"], []]);
  const [start] = planReadyDispatches(store, policy);
  assert.deepEqual(
    [start?.task, start?.attempt, start?.harness],
    ["a", 2, "fake-two"],
  );
  // Exactly one active worker: the closed primary and the fallback's
  // session, and the planner offers nothing more.
  store.put("session_bindings", {
    id: "process-s2",
    slot: "process-s2",
    taskId: "a",
    role: "worker",
    attempt: 2,
    source: "tick",
    executor: "process",
    status: "working",
    boundAt: new Date(now).toISOString(),
    fallback: {
      from: "fake-cli",
      harness: "fake-two",
      at: new Date(now).toISOString(),
    },
  });
  await reconcileDeliveries(store, policy, { now: now + MINUTE });
  const active = store
    .list<SessionBinding>("session_bindings")
    .filter(
      (b) =>
        b.taskId === "a" &&
        b.role === "worker" &&
        !["closed", "gone"].includes(b.status ?? ""),
    );
  assert.deepEqual(
    active.map((b) => b.slot),
    ["process-s2"],
  );
  assert.deepEqual(planReadyDispatches(store, policy), []);
  assert.ok(busyTaskIds(store).has("a"));
});

test("quota-retry: with no fallback the state names the reset time, and nothing opens before it", async (t) => {
  const { store, configDirectory, now } = await quotaWorkspace(t);
  const resetAt = new Date(now + 20 * MINUTE).toISOString();
  hit(store, 1, now, { resetAt });
  const early = await settle(store, configDirectory, now + MINUTE, null);
  assert.deepEqual([early.started, early.messages], [[], []]);
  const shown = quotaShown(store, now + MINUTE);
  assert.equal(shown.state.state, "quota-retry");
  assert.deepEqual(shown.text, {
    label: "Quota limit",
    cause: "fake-cli hit its usage limit. No fallback is set.",
    next: `Retrying fake-cli at ${clockAt(resetAt, { now })}.`,
  });
  assert.deepEqual(planReadyDispatches(store, policy), []);
});

for (const [name, refusal, fix] of [
  [
    "missing",
    "is not approved on this machine",
    "Approve it in Settings › Models.",
  ],
  [
    "stale",
    "changed since it was approved",
    "Approve the new version in Settings › Models.",
  ],
  [
    "loose",
    "would loosen permissions",
    "Choose a fallback with the same sandbox.",
  ],
] as const)
  test(`quota-refused: a fallback that ${refusal} is named, and the primary retries`, async (t) => {
    const { store, configDirectory, now } = await quotaWorkspace(t);
    hit(store, 1, now);
    const acted = await settle(store, configDirectory, now, name);
    assert.deepEqual([acted.started, acted.messages.length], [[], 0]);
    const shown = quotaShown(store, now),
      time = clockAt(shown.state.nextAt as string, { now });
    assert.equal(shown.state.state, "quota-refused");
    assert.ok(shown.state.refusal?.startsWith(refusal), shown.state.refusal);
    assert.equal(shown.text.label, "Quota limit");
    assert.ok(
      shown.text.cause.startsWith(
        `fake-cli hit its usage limit. Fallback ${name} ${refusal}`,
      ),
      shown.text.cause,
    );
    assert.equal(shown.text.next, `${fix} Retrying fake-cli at ${time}.`);
    // Nothing opens before the retry time; the primary retries at it.
    assert.deepEqual(planReadyDispatches(store, policy), []);
    const due = now + (LIMITS.quotaRetryMinutes + 1) * MINUTE,
      retried = await settle(store, configDirectory, due, name);
    assert.deepEqual(retried.started, ["a"]);
    assert.equal(planReadyDispatches(store, policy)[0]?.harness, undefined);
  });

for (const fallback of ["fake-two", null])
  test(`quota-running: a session waiting through its limit ${fallback ? "with" : "without"} a fallback is not replaced`, async (t) => {
    const { store, configDirectory, now } = await quotaWorkspace(t);
    const slot = hit(store, 1, now);
    const iso = new Date(now).toISOString();
    store.put("session_bindings", {
      ...store.get<SessionBinding>("session_bindings", slot),
      id: slot,
      status: "working",
      quota: { at: iso, harness: "fake-cli", running: true },
    });
    store.put("task_deliveries", {
      id: "a",
      taskId: "a",
      state: "running",
      attempts: [],
    });
    const acted = await settle(
      store,
      configDirectory,
      now + 5 * MINUTE,
      fallback,
    );
    assert.deepEqual([acted.started, acted.messages], [[], []]);
    const state = found(
      sessionState(
        found(store.get<SessionBinding>("session_bindings", slot), slot),
        rowOf(store),
        true,
        {
          ...stateContext(
            LIMITS,
            fallback ? { roles: { worker: { fallback } } } : {},
            configDirectory,
          ),
          now,
        },
      ),
      "a state",
    );
    assert.equal(state.state, "quota-running");
    assert.deepEqual(workerStateText(state, { now }), {
      label: "Quota limit",
      cause: "fake-cli is waiting for its usage limit to reset.",
      next: fallback
        ? "Avoozl will not replace it while it runs. Stop and fall back to fake-two, or let it wait."
        : "Avoozl will not replace it while it runs.",
    });
    assert.deepEqual(planReadyDispatches(store, policy), []);
    assert.equal(rowOf(store).state, "running");
  });

test("kirocrew: a refused report shows on its attempt until a corrected report clears it", async (t) => {
  // Nearby inputs: a report from outside the worktree (refused), the tick
  // after it, and the same attempt's report from its worktree.
  const { store, ops } = await running(t, "kirocrew", 5),
    tree = (
      await ops.execute<{ path: string }>("worktree.prepare", { taskId: "a" })
    ).path;
  update(store, "w1", { executor: "kirocrew" });
  const report = (cwd: string) =>
    reportByToken(store, ops, { taskId: "a", state: "done", cwd });
  await assert.rejects(report(os.tmpdir()), { status: 403 });
  const refused = await tick(ops, store);
  assert.deepEqual(await cannotReportRows(ops), ["cannot-report:w1"]);
  assert.equal(tickHealth(store).lastRun?.outcome, "stalled");
  assert.deepEqual(tickHealth(store).lastRun?.stalled, { reports: ["a"] });
  assert.deepEqual(
    refused.notify
      .filter((n) => n.title === "The worker on a cannot report")
      .map((n) => n.text),
    [
      `The worker session avoozl:a worker: Avoozl refused its report: Run the report from this task's worktree. (since ${(binding(store, "w1").reportRefused as { at: string }).at}).`,
    ],
  );
  assert.deepEqual([refused.sends, refused.starts], [[], []], "kept");
  assert.equal(binding(store, "w1").interrupted, undefined, "not ended");
  // The same attempt reports again from its worktree, and Avoozl takes it.
  fs.writeFileSync(path.join(tree, "a.txt"), "work\n");
  git(tree, "add", "a.txt");
  git(tree, "commit", "-qm", "Work");
  await report(tree);
  assert.equal(binding(store, "w1").report?.kind, "done");
  await tick(ops, store);
  assert.deepEqual(await cannotReportRows(ops), []);
  assert.notEqual(tickHealth(store).lastRun?.outcome, "stalled");
});

// The report canary (COE N2): a Kiro Crew version change runs one throwaway
// chat that must report before new Kiro Crew starts go on.
const plan = (store: Store, now = Date.now()) => planCanaries(store, { now });
const bindCanary = (ops: Operations, id: string, folder: string) =>
  ops.execute("session.bind", {
    taskId: id,
    slot: "canary-1",
    role: "canary",
    source: "tick",
    title: `avoozl:${id}`,
    worktree: folder,
  });
const receipt = (store: Store, id: string) =>
  found(store.get<CanaryReceipt>("receipts", id), id);

test("a Kiro Crew version change holds its starts until the canary's report is accepted", async (t) => {
  // Nearby inputs: the first version seen (the baseline), an unchanged
  // version, a report from outside the canary's folder, and the pass.
  const { store, ops } = setup(t);
  recordKirocrewVersion(store, "0.14.0.5");
  assert.deepEqual(plan(store).dispatch, [], "the baseline runs none");
  assert.deepEqual([...plan(store).held], []);
  recordKirocrewVersion(store, "0.14.0.6");
  const changed = plan(store);
  assert.deepEqual([...changed.held], ["kirocrew"]);
  const [start] = changed.dispatch;
  assert.equal(start?.role, "canary");
  assert.equal(start?.executor, "kirocrew");
  const id = String(start?.task),
    folder = receipt(store, id).folder;
  assert.match(
    String(start?.brief),
    new RegExp(`runner report ${id} done --role canary`),
  );
  assert.deepEqual(
    plan(store).dispatch.map((d) => d.id),
    [start?.id],
    "the same start until it binds",
  );
  // Through the tick, the worker's start waits and the canary's goes out.
  const ticked = await ops.execute<TickResult>("workspace.tick", {
    cron: true,
  });
  assert.deepEqual(
    ticked.dispatch.map((d) => [d.task, d.role]),
    [[id, "canary"]],
  );
  await bindCanary(ops, id, folder);
  assert.deepEqual(plan(store).dispatch, [], "bound, so not asked again");
  const report = (cwd: string) =>
    reportByToken(store, ops, {
      taskId: id,
      state: "done",
      cwd,
      role: "canary",
    });
  await assert.rejects(report(os.tmpdir()), { status: 403 });
  await report(folder);
  assert.ok(receipt(store, id).passedAt);
  assert.deepEqual([...plan(store).held], [], "passed, so starts go on");
  const after = await ops.execute<TickResult>("workspace.tick", {
    cron: true,
  });
  assert.deepEqual(
    after.dispatch.map((d) => d.task),
    ["a"],
  );
});

test("a canary that does not report fails, shows in Needs you once, and runs again later", async (t) => {
  // Nearby inputs: inside its 15 minutes, past them, the retry, and a pass.
  const { store } = setup(t),
    now = Date.now();
  recordKirocrewVersion(store, "1.0");
  plan(store, now);
  recordKirocrewVersion(store, "1.1");
  const id = String(plan(store, now).dispatch[0]?.task);
  assert.deepEqual(plan(store, now + 14 * MINUTE).notify, []);
  assert.deepEqual(canaryNeedsYou(store), []);
  const failed = plan(store, now + 15 * MINUTE);
  assert.deepEqual(
    failed.notify.map((n) => n.title),
    ["The report canary failed on kirocrew"],
  );
  assert.deepEqual([...failed.held], ["kirocrew"], "still held");
  assert.deepEqual(failed.failed, ["kirocrew"], "the receipt's stall");
  const rows = canaryNeedsYou(store);
  assert.deepEqual(
    rows.map((r) => r.id),
    ["canary-failed:kirocrew"],
  );
  assert.match(rows[0]?.detail ?? "", /did not report within 15 minutes/);
  assert.match(rows[0]?.detail ?? "", /not Chrome or other tools/);
  const later = plan(store, now + 20 * MINUTE);
  assert.deepEqual([later.notify, later.dispatch], [[], []], "one notice");
  const retry = plan(store, now + 45 * MINUTE);
  const next = String(retry.dispatch[0]?.task);
  assert.notEqual(next, id, "a new canary after the retry wait");
  assert.equal(receipt(store, next).version, "1.1");
});
