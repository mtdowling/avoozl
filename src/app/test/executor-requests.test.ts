import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import {
  enqueueSessionRequests,
  type RequestRow,
  type SessionRequest,
  takeSessionRequest,
} from "../sessions/session-requests.ts";
import type { Store } from "../store/store.ts";
import {
  kirocrewRequest,
  persistKirocrewConfiguration,
} from "../executors/kirocrew.ts";
import { Operations } from "../api/operations.ts";
import { fixture } from "./fixtures.ts";
import { found } from "./view-shapes.ts";

const context = (id: string) => ({ caller: { sessionKey: `cron:${id}` } });
const start = (extra: Record<string, unknown> = {}) => ({
  executor: "kirocrew",
  role: "worker",
  task: "sample-task",
  title: "avoozl:sample-task work",
  brief: "Do the synthetic work.",
  worktree: null as string | null,
  model: "fake-model",
  permissionClass: "write",
  ...extra,
});
const env = (t: TestContext) => {
  const value = fixture(t);
  return {
    ...value,
    ops: new Operations(value.store, { workspaceRoot: value.root }),
  };
};
// A claim the native cron took.
interface Claim {
  claimToken: string;
}
const call = (
  ops: Operations,
  name: string,
  input: Record<string, unknown>,
  consumer = "one",
) =>
  ops.execute<Claim | null>(
    `executor.kirocrew.${name}`,
    input,
    undefined,
    context(consumer),
  );
const input = (request: SessionRequest) => ({
  id: request.id,
  version: typeof request.version === "string" ? request.version : undefined,
});
interface PlanRow {
  id: string;
  [key: string]: unknown;
}
// A take that found nothing to open names why.
const refusal = (taken: unknown) =>
  String((taken as { refused?: { reason?: string } } | null)?.refused?.reason);
const row = (store: Store, id: string) =>
  found(store.get<RequestRow>("session_requests", id), id);

test("native consumers cannot take process requests or complete another consumer's claim", async (t) => {
  const { store, ops } = env(t),
    queued = enqueueSessionRequests(store, {
      starts: [start(), start({ executor: "process" })],
      sends: [
        { executor: "process", slot: "s", text: "Feedback" },
        { executor: "kirocrew", slot: "s", text: "Feedback" },
      ],
    });
  const native = queued.starts[0],
    foreign = queued.starts[1],
    before = store.get("session_requests", foreign.id);
  assert.equal(
    refusal(
      await call(ops, "take", {
        ...input(foreign),
        executor: "process",
        consumer: "process-owner",
      }),
    ),
    "it is for the process executor",
  );
  assert.deepEqual(store.get("session_requests", foreign.id), before);
  await assert.rejects(
    ops.execute("executor.kirocrew.take", input(native), undefined, {
      mcp: true,
      caller: { sessionKey: "dashboard:worker" },
    }),
    /Only the native executor cron/,
  );
  const claim = found(await call(ops, "take", input(native)));
  assert.ok(claim.claimToken);
  assert.equal(
    refusal(await call(ops, "take", input(native))),
    "it is already claimed",
  );
  await assert.rejects(
    ops.execute(
      "session.bind",
      {
        taskId: native.task,
        slot: "s-native",
        role: native.role,
        source: "tick",
        executor: "kirocrew",
        model: native.model,
        permissionClass: native.permissionClass,
        requestId: native.id,
        claimToken: claim.claimToken,
      },
      undefined,
      context("two"),
    ),
    /does not own/,
  );
  assert.equal(store.get("session_bindings", "s-native"), null);
  const message = queued.sends[1],
    messageClaim = found(await call(ops, "take", input(message)));
  await assert.rejects(
    call(ops, "complete", { id: message.id, outcome: "sent" }),
    /does not own/,
  );
  await assert.rejects(
    call(
      ops,
      "complete",
      { id: message.id, claimToken: messageClaim.claimToken, outcome: "sent" },
      "two",
    ),
    /does not own/,
  );
  await call(ops, "complete", {
    id: message.id,
    claimToken: messageClaim.claimToken,
    outcome: "sent",
  });
  assert.equal(row(store, message.id).state, "sent");
  const foreignMessage = queued.sends[0],
    processClaim = found(
      takeSessionRequest(store, input(foreignMessage), {
        executor: "process",
        consumer: "process-owner",
      }),
    );
  await assert.rejects(
    call(ops, "complete", {
      id: foreignMessage.id,
      claimToken: processClaim.claimToken,
      outcome: "sent",
      executor: "process",
    }),
    /does not own/,
  );
});

test("a version change fences stale starts, and a claim never expires from age", async (t) => {
  const { store, ops } = env(t),
    first = enqueueSessionRequests(store, { starts: [start()] }).starts[0],
    latest = enqueueSessionRequests(store, {
      starts: [start({ brief: "Updated synthetic work." })],
    }).starts[0];
  assert.equal(first.id, latest.id);
  assert.notEqual(first.version, latest.version);
  assert.equal(
    refusal(await call(ops, "take", input(first))),
    "it changed after the tick released it",
  );
  const taken = found(await call(ops, "take", input(latest)));
  const claimed = row(store, latest.id);
  store.put("session_requests", {
    ...claimed,
    claim: { ...found(claimed.claim), claimedAt: "1970-01-01T00:00:00Z" },
  });
  assert.equal(
    refusal(await call(ops, "take", input(latest), "two")),
    "it is already claimed",
  );
  await assert.rejects(
    call(ops, "release", {
      id: latest.id,
      claimToken: taken.claimToken,
      reason: "quiet",
    }),
    /before opening/,
  );
  await call(ops, "release", {
    id: latest.id,
    claimToken: taken.claimToken,
    reason: "before-open",
  });
  assert.equal(row(store, latest.id).state, "pending");
});

test("a successful binding accepts reordered context and replay cannot start it again", async (t) => {
  const { store, ops } = env(t),
    request = enqueueSessionRequests(store, {
      starts: [
        start({
          context: {
            spec: "synthetic",
            revisionHash: "h",
            nested: { left: 1, right: 2 },
          },
        }),
      ],
    }).starts[0],
    claim = found(await call(ops, "take", input(request)));
  await ops.execute(
    "session.bind",
    {
      taskId: request.task,
      slot: "s",
      context: {
        nested: { right: 2, left: 1 },
        revisionHash: "h",
        spec: "synthetic",
      },
      role: request.role,
      source: "tick",
      executor: "kirocrew",
      model: request.model,
      permissionClass: request.permissionClass,
      requestId: request.id,
      claimToken: claim.claimToken,
    },
    undefined,
    context("one"),
  );
  assert.equal(row(store, request.id).state, "bound");
  assert.equal(
    refusal(await call(ops, "take", input(request))),
    "it is already bound",
  );
  const again = enqueueSessionRequests(store, { starts: [start()] }).starts[0];
  assert.equal(again.id, request.id);
  assert.match(refusal(await call(ops, "take", input(again))), /^it /);
});

test("worker consumption rechecks prerequisites, owner approval and the approved hash", async (t) => {
  for (const mutate of [
    (store: Store) =>
      store.mutate("add blocker", (data) => {
        data.tasks.push({ ...data.tasks[0], id: "blocker" });
        data.edges.push({
          from: "blocker",
          to: "sample-task",
          kind: "requires",
        });
      }),
    (store: Store) =>
      store.put("plans", {
        ...found(store.get<PlanRow>("plans", "p")),
        state: "draft",
      }),
    (store: Store) =>
      store.put("plans", {
        ...found(store.get<PlanRow>("plans", "p")),
        hash: "new-hash",
      }),
  ]) {
    const { store, ops } = env(t);
    store.put("plans", { id: "p", state: "approved", hash: "approved-hash" });
    store.mutate("link synthetic plan", (data) => {
      data.tasks[0].planId = "p";
    });
    const request = enqueueSessionRequests(store, { starts: [start()] })
      .starts[0];
    mutate(store);
    assert.match(
      refusal(await call(ops, "take", input(request))),
      /^canceled: ./,
    );
    assert.equal(row(store, request.id).state, "canceled");
  }
  const { store, ops } = env(t),
    request = enqueueSessionRequests(store, { starts: [start()] }).starts[0];
  store.setMeta("unrelated-reading", { at: "now" });
  assert.ok(
    await call(ops, "take", input(request)),
    "unrelated writes do not invalidate a request",
  );
});

test("native configuration stays outside planner objects and durable neutral rows", async (t) => {
  const { store } = env(t),
    request = kirocrewRequest(store, {
      ...start(),
      folder: "Avoozl/synthetic",
      project: false,
      agent: "synthetic-agent",
      mode: "trust_reads",
    });
  for (const field of ["folder", "project", "agent", "mode"])
    assert.equal(Object.hasOwn(request, field), false);
  persistKirocrewConfiguration(store, request);
  const queued = enqueueSessionRequests(store, { starts: [request] }).starts[0];
  assert.doesNotMatch(
    JSON.stringify(store.get("session_requests", queued.id)),
    /Avoozl\/synthetic|synthetic-agent|trust_reads/,
  );
});

test("request IDs cannot be reassigned to another executor or start target", (t) => {
  const { store } = env(t),
    request = { ...start(), id: "fixed-start" };
  enqueueSessionRequests(store, { starts: [request] });
  for (const change of [
    { executor: "process" },
    { task: "another-task" },
    { role: "verifier" },
    { attempt: 2 },
  ])
    assert.throws(
      () =>
        enqueueSessionRequests(store, { starts: [{ ...request, ...change }] }),
      /cannot change/,
    );
  assert.equal(row(store, request.id).executor, "kirocrew");
});

test("later real ticks reoffer pending transport rows but never claimed or completed ones", async (t) => {
  const { store, ops } = env(t);
  const queued = enqueueSessionRequests(store, {
    starts: [start()],
    sends: [
      { executor: "kirocrew", slot: "s", text: "Recovered feedback" },
      { executor: "process", slot: "p", text: "Other executor" },
    ],
  });
  const tick = () =>
    ops.execute<{ dispatch: { id: string }[]; messages: { id: string }[] }>(
      "workspace.tick",
      { cron: true, sessions: [] },
    );
  const replay = await tick();
  assert.equal(
    replay.dispatch.some((request) => request.id === queued.starts[0].id),
    true,
  );
  assert.deepEqual(
    replay.messages.map((request) => request.id).sort(),
    queued.sends.map((request) => request.id).sort(),
  );
  await call(ops, "take", input(queued.starts[0]));
  const claim = found(await call(ops, "take", input(queued.sends[0])));
  await call(ops, "complete", {
    id: queued.sends[0].id,
    claimToken: claim.claimToken,
    outcome: "sent",
  });
  const again = await tick();
  assert.equal(
    again.dispatch.some((request) => request.id === queued.starts[0].id),
    false,
  );
  assert.deepEqual(
    again.messages.map((request) => request.id),
    [queued.sends[1].id],
  );
});
