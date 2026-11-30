// Avoozl on a stock Kiro Crew: the script cron has no
// ScriptContext.session_status, so the tick gets no roster and the app
// backend reads each session the cron opened (session-observer.mjs). One
// test per rule; each lists the nearby inputs it checks.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHmac } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import test, { type TestContext } from "node:test";
import type { Task } from "../../types.ts";
import { startAppBackend } from "../executors/kirocrew/app-backend.ts";
import { workspaceConfig } from "../settings/config.ts";
import { Operations } from "../api/operations.ts";
import {
  gatewaySlotReader,
  observeSessions,
  slotStatus,
} from "../executors/kirocrew/session-observer.ts";
import { slotServed } from "../executors/kirocrew.ts";
import { servedModel } from "../delivery/delivery.ts";
import {
  GONE_GRACE_MS,
  type SessionBinding,
} from "../sessions/session-bindings.ts";
import { Store } from "../store/store.ts";
import { tickHealth } from "../tick/tick.ts";
import { UNREAD_HOLD_MS } from "../tick/stalled-work.ts";
import { snapshot } from "./fixtures.ts";
import { temporaryDirectory } from "./temporary.ts";
import { gitCheckout } from "./delivery-fixture.ts";
import { loopOn } from "./fixtures.ts";
import { SECRET, sign } from "./signed-principal.ts";
import { found, type TickResult } from "./view-shapes.ts";

// A tick as these tests read it: what it held back and what it queued.
type Tick = TickResult & {
  held?: unknown;
  notify: { title: string; link?: string }[];
};
// A task_deliveries row, for the fields read here.
interface Delivery {
  state: string;
  cause?: unknown;
  attempts?: { vanished?: boolean; outcome?: string }[];
}

// The tick starts and lands work only with the server loop on.
loopOn();

function git(cwd: string, ...args: string[]) {
  return execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
}

const leaf = (id: string): Task => ({
  id,
  title: "Task " + id,
  kind: "leaf",
  scope: "catalog",
  status: "planned",
  epic: "sample",
  track: "catalog",
  tags: [],
  acceptance: ["Works."],
  checks: ["npm test"],
  repository: "app",
});

function setup(t: TestContext, tasks = [leaf("a")]) {
  const root = temporaryDirectory("avoozl-stock-"),
    checkout = gitCheckout(path.join(root, "app"));
  const store = new Store(path.join(root, "workspace.sqlite"));
  t.after(() => store.close());
  store.initialize({ ...snapshot(), tasks, edges: [] });
  store.put("repositories", {
    id: "app",
    root: fs.realpathSync.native(checkout),
    baseBranch: "main",
    localCheckout: fs.realpathSync.native(checkout),
  });
  fs.writeFileSync(
    path.join(root, ".avoozl.json"),
    JSON.stringify({
      version: 1,
      lanes: { local: 4 },
      delivery: { retries: 1 },
    }),
  );
  return { store, ops: new Operations(store, { workspaceRoot: root }) };
}

const cronTick = (ops: Operations) =>
  ops.execute<Tick>("workspace.tick", { cron: true });
const bind = (ops: Operations, taskId: string, slot: string, attempt = 1) =>
  ops.execute("session.bind", {
    taskId,
    slot,
    role: "worker",
    attempt,
    source: "tick",
    title: `avoozl:${taskId} worker`,
  });
const status = (ops: Operations, slot: string, value: string) =>
  ops.execute("session.status", { slot, status: value });

test("a cron tick without a roster dispatches, then holds until the backend observes", async (t) => {
  // Nearby inputs: the page's tick (no cron flag) and a roster tick.
  const { store, ops } = setup(t, [leaf("a"), leaf("b")]);
  const first = await cronTick(ops);
  assert.deepEqual(
    first.dispatch.map((d) => d.task),
    ["a", "b"],
  );
  assert.equal(tickHealth(store).lastRun?.observer, "app");
  await bind(ops, "a", "avoozl_a");
  const held = await cronTick(ops);
  assert.deepEqual(held.held, { reason: "unobserved", slots: ["avoozl_a"] });
  assert.deepEqual(held.dispatch, []);
  await status(ops, "avoozl_a", "working");
  assert.deepEqual(
    (await cronTick(ops)).dispatch.map((d) => d.task),
    ["b"],
    "an observed session no longer holds dispatch",
  );
  // The page's plan-only tick keeps the cron's answer in the receipt.
  await ops.execute("workspace.tick", {});
  assert.equal(tickHealth(store).lastRun?.observer, "app");
  await ops.execute("workspace.tick", { cron: true, sessions: [] });
  assert.equal(tickHealth(store).lastRun?.observer, "roster");
});

test("an unread session holds new starts for a bounded time, then shows in Needs you", async (t) => {
  // Nearby inputs: a session still inside the hold, and one the backend read.
  const { store, ops } = setup(t, [leaf("a"), leaf("b"), leaf("c")]);
  await cronTick(ops);
  await bind(ops, "a", "avoozl_a");
  assert.deepEqual((await cronTick(ops)).held, {
    reason: "unobserved",
    slots: ["avoozl_a"],
  });
  assert.equal(tickHealth(store).lastRun?.outcome, "ok");
  const old = new Date(Date.now() - UNREAD_HOLD_MS - 1000).toISOString();
  store.put("session_bindings", {
    ...binding(store, "avoozl_a"),
    boundAt: old,
  });
  const past = await cronTick(ops);
  assert.equal(past.held, undefined, "past the hold, other work starts");
  assert.ok(past.dispatch.length > 0);
  assert.ok(
    past.dispatch.every((d) => d.task !== "a"),
    "the unread session keeps its task",
  );
  assert.deepEqual(past.stalled, { sessions: ["avoozl_a"] });
  assert.equal(tickHealth(store).lastRun?.outcome, "stalled");
  assert.ok(
    past.notify.some((n) => n.title === "Avoozl cannot read avoozl:a worker"),
  );
  const view = await ops.execute<{ items: { id: string; taskId: string }[] }>(
    "conflicts.view",
    {},
  );
  assert.ok(
    view.items.some(
      (item) => item.id === "unread-session:avoozl_a" && item.taskId === "a",
    ),
  );
  await status(ops, "avoozl_a", "working");
  const read = await cronTick(ops);
  assert.equal(read.stalled, undefined, "a read session is no stall");
  assert.equal(tickHealth(store).lastRun?.outcome, "ok");
});

// Gone for longer than the grace a restart needs to restore its chats.
const binding = (store: Store, slot: string) =>
  found(store.get<SessionBinding>("session_bindings", slot), slot);
const delivery = (store: Store, id = "a") =>
  found(store.get<Delivery>("task_deliveries", id), id);
const age = (store: Store, slot: string) =>
  store.put("session_bindings", {
    ...binding(store, slot),
    statusAt: new Date(Date.now() - GONE_GRACE_MS - 1000).toISOString(),
  });

test("a gone worker is resumed once, and a second vanish opens one decision", async (t) => {
  // Nearby inputs: a quiet session, its last report, the same session reading
  // live again, and the person's retry.
  const { store, ops } = setup(t);
  await bind(ops, "a", "avoozl_a");
  await status(ops, "avoozl_a", "idle");
  assert.deepEqual((await cronTick(ops)).dispatch, [], "quiet is not gone");
  await ops.execute(
    "session.report",
    { taskId: "a", kind: "progress", text: "Halfway through the parser." },
    undefined,
    { caller: { sessionKey: "dashboard:avoozl_a" } },
  );
  await status(ops, "avoozl_a", "gone");
  // P50: after a gateway restart a live chat reads gone until it is restored.
  assert.deepEqual(
    (await cronTick(ops)).dispatch,
    [],
    "gone within the grace opens nothing",
  );
  await status(ops, "avoozl_a", "idle");
  assert.equal(
    store.get<Delivery>("task_deliveries", "a")?.attempts?.length ?? 0,
    0,
  );
  await status(ops, "avoozl_a", "gone");
  age(store, "avoozl_a");
  let resumed = (await cronTick(ops)).dispatch;
  if (!resumed.length) resumed = (await cronTick(ops)).dispatch;
  assert.deepEqual(
    resumed.map((d) => [d.task, d.attempt]),
    [["a", 2]],
    "Kiro Crew's gone answer opens one new chat",
  );
  const brief = String(resumed[0].brief);
  assert.match(brief, /This is attempt 2\./);
  assert.match(brief, /Kiro Crew no longer lists session avoozl_a/);
  assert.match(brief, /```text\nHalfway through the parser\.\n```/);
  assert.equal(binding(store, "avoozl_a").status, "lost");
  const one = delivery(store);
  assert.equal(one.state, "failed");
  assert.equal(one.attempts?.at(-1)?.vanished, true);

  await bind(ops, "a", "avoozl_a2", 2);
  await status(ops, "avoozl_a2", "gone");
  age(store, "avoozl_a2");
  const first = await cronTick(ops);
  assert.deepEqual(first.dispatch, [], "no third chat on its own");
  assert.equal(delivery(store).state, "decision");
  assert.equal(first.notify.length, 1);
  assert.match(first.notify[0].title, /its session is gone/);
  const again = await cronTick(ops);
  assert.deepEqual(again.notify, [], "one decision, not one per tick");
  assert.deepEqual(again.dispatch, []);

  await status(ops, "avoozl_a2", "working");
  await cronTick(ops);
  const back = delivery(store);
  assert.equal(back.state, "running", "a session that reads live resumes");
  assert.equal(back.cause, undefined);

  await status(ops, "avoozl_a2", "gone");
  age(store, "avoozl_a2");
  await cronTick(ops);
  assert.equal(delivery(store).state, "decision");
  await ops.execute("delivery.retry", { taskId: "a" }, undefined, {
    local: true,
  });
  assert.equal(binding(store, "avoozl_a2").status, "lost");
  const retried = await cronTick(ops);
  assert.equal(delivery(store).attempts?.at(-1)?.outcome, "failed");
  assert.deepEqual(
    retried.dispatch.map((d) => [d.task, d.attempt]),
    [["a", 3]],
  );
});

test("the backend records what each live session it reads is doing", async (t) => {
  // Nearby inputs: a failed read, a finished attempt, a session not the tick's.
  const { store, ops } = setup(t, [leaf("a"), leaf("b"), leaf("c")]);
  await bind(ops, "a", "avoozl_a");
  await bind(ops, "b", "avoozl_b");
  await bind(ops, "c", "avoozl_c");
  await status(ops, "avoozl_c", "closed");
  await ops.execute("session.bind", {
    taskId: "a",
    slot: "mine",
    role: "responder",
  });
  const reads: string[] = [];
  const result = await observeSessions(store, async (slot: string) => {
    reads.push(slot);
    if (slot === "avoozl_b") throw Error("refused (403)");
    return "idle";
  });
  assert.deepEqual(reads, ["avoozl_a", "avoozl_b"]);
  assert.deepEqual(result, {
    observed: 1,
    errors: [{ slot: "avoozl_b", error: "refused (403)" }],
  });
  assert.equal(binding(store, "avoozl_a").status, "idle");
  assert.equal(
    binding(store, "avoozl_b").status,
    undefined,
    "an unreadable session keeps its last status",
  );
});

test("a slot read maps Kiro Crew's answer and never reads a refusal as gone", async () => {
  // Nearby inputs: an expired token, a 403, and an untrusted origin.
  assert.equal(slotStatus({ running: true, queue: [] }), "working");
  assert.equal(slotStatus({ running: false, queue: [{ id: 1 }] }), "queued");
  assert.equal(slotStatus({ running: false, queue: [] }), "idle");
  const secret = "s".repeat(32),
    origin = "http://127.0.0.1:5999",
    env = {
      KIROCREW_GATEWAY_ORIGIN: origin,
      KIROCREW_PROXY_SECRET: secret,
      KIROCREW_GATEWAY_ORIGIN_PROOF: createHmac("sha256", secret)
        .update(origin)
        .digest("hex"),
    };
  assert.equal(
    gatewaySlotReader({
      ...env,
      KIROCREW_GATEWAY_ORIGIN_PROOF: "0".repeat(64),
    }),
    null,
  );
  const calls: [string, string][] = [],
    answers: Record<string, [number, unknown]> = {
      avoozl_live: [401, { running: true, queue: [] }],
      avoozl_model: [200, { running: false, served_model: "fake-model" }],
      avoozl_gone: [404, {}],
      avoozl_refused: [403, {}],
      avoozl_expired: [403, { error: "Forbidden", code: "forbidden" }],
      avoozl_usage: [200, { running: false }],
      avoozl_busy: [200, { running: true }],
    },
    usage: Record<string, unknown[]> = {
      avoozl_usage: [{ model: "fake-old" }, { model: "fake-served" }],
    };
  let tokens = 0,
    expiredOnce = 0;
  const reply = (status: number, body: unknown) =>
    new Response(JSON.stringify(body), { status });
  const gateway = async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    calls.push([String(init?.method), url.replace(origin, "")]);
    if (url.endsWith("/api/apps/avoozl/token"))
      return reply(200, { token: `t${++tokens}` });
    if (url.includes("/api/usage/turns")) {
      const slot = new URL(url).searchParams.get("slot") ?? "";
      return reply(200, { turns: usage[slot] ?? [] });
    }
    const slot = decodeURIComponent(found(url.match(/slots\/([^?]+)/))[1]),
      [code, body] = answers[slot];
    // The first read's token has expired; the next one is fresh.
    // An expired token is 401 on older Kiro Crew and 403 on 0.12.2.4.
    const status =
        code === 401 && url.includes("token=t2")
          ? 200
          : slot === "avoozl_expired" && expiredOnce++
            ? 200
            : code,
      answer = status === 200 && slot === "avoozl_expired" ? {} : body;
    return reply(status, answer);
  };
  const read = found(gatewaySlotReader(env, gateway));
  assert.equal(await read("avoozl_live"), "working");
  assert.deepEqual(await read("avoozl_model"), {
    status: "idle",
    served: {
      requested: null,
      model: "fake-model",
      withheld: false,
      changed: false,
    },
  });
  // A read that names no model falls back to the last usage row, idle only.
  assert.deepEqual(await read("avoozl_usage"), {
    status: "idle",
    served: {
      requested: null,
      model: "fake-served",
      withheld: false,
      changed: false,
    },
  });
  const before = calls.length;
  assert.equal(await read("avoozl_busy"), "working");
  assert.ok(!calls.slice(before).some(([, u]) => u.includes("usage")));
  assert.equal(await read("avoozl_gone"), "gone");
  await assert.rejects(read("avoozl_refused"), /403/);
  const minted = tokens;
  assert.equal(await read("avoozl_expired"), "idle");
  assert.equal(tokens, minted + 1, "a 403 mints one new token");
  // A second client in the same backend reuses that token instead of minting
  // one that would end the first client's.
  const other = found(gatewaySlotReader(env, gateway)),
    model = await other("avoozl_model");
  assert.ok(typeof model === "object");
  assert.equal(model.status, "idle");
  assert.equal(tokens, minted + 1, "clients share one token");
  assert.deepEqual(calls.slice(0, 4), [
    ["POST", "/api/apps/avoozl/token"],
    ["GET", "/api/chat/slots/avoozl_live?limit=1&token=t1"],
    ["POST", "/api/apps/avoozl/token"],
    ["GET", "/api/chat/slots/avoozl_live?limit=1&token=t2"],
  ]);
});

test("the backend keeps the served model a slot read names", async (t) => {
  // Nearby inputs: no served model, an empty one, a withheld pin, a string reader.
  assert.equal(slotServed({ model: "fake-pin" }), null);
  assert.equal(slotServed({ served_model: "" }), null);
  assert.deepEqual(
    slotServed({
      model: "fake-pin",
      served_model: "fake-default",
      model_withheld: true,
    }),
    {
      requested: "fake-pin",
      model: "fake-default",
      withheld: true,
      changed: false,
    },
  );
  const { store, ops } = setup(t, [leaf("a"), leaf("b")]);
  await bind(ops, "a", "avoozl_a");
  await bind(ops, "b", "avoozl_b");
  await observeSessions(store, async (slot: string) =>
    slot === "avoozl_a"
      ? {
          status: "idle",
          served: slotServed({ model: "", served_model: "fake-writer" }),
        }
      : "idle",
  );
  const a = binding(store, "avoozl_a"),
    b = binding(store, "avoozl_b");
  assert.equal(a.status, "idle");
  assert.deepEqual(servedModel(a), {
    model: "fake-writer",
    reported: true,
    cause: null,
  });
  assert.equal(b.status, "idle");
  assert.equal(b.served, undefined, "a read without a model reports none");
});

// A workspace under `root` with one task bound to `slot`, as the backend
// tests read it.
async function boundWorkspace(
  t: TestContext,
  root: string,
  name: string,
  slot: string,
) {
  const workspace = path.join(root, name),
    target = workspaceConfig({ workspace, env: {} });
  fs.mkdirSync(path.dirname(target.dbPath), { recursive: true });
  const store = new Store(target.dbPath);
  t.after(() => store.close());
  store.initialize({ ...snapshot(), tasks: [leaf("a")], edges: [] });
  await bind(new Operations(store, { workspaceRoot: workspace }), "a", slot);
  return {
    workspace,
    store,
    health: path.join(path.dirname(target.dbPath), "tick-health.json"),
  };
}

// A backend that serves no workspace, with its own machine catalog, and the
// slots its reader read.
async function catalogBackend(t: TestContext, root: string) {
  const reads: string[] = [];
  const server = startAppBackend({
    config: workspaceConfig({ workspace: path.join(root, "none"), env: {} }),
    secret: SECRET,
    notifier: null,
    slotReader: async (slot: string) => (reads.push(slot), "working"),
    registryOptions: {
      configPath: path.join(root, "machine", "config.json"),
      catalogPath: path.join(root, "machine", "catalog.sqlite"),
    },
  });
  t.after(() => server.close());
  await new Promise((resolve) => server.once("listening", resolve));
  const address = server.address();
  assert.ok(address && typeof address === "object");
  const add = async (id: string, root: string) => {
    const body = JSON.stringify({
      operation: "workspaces.add",
      input: { id, root },
    });
    const added = await fetch(`http://127.0.0.1:${address.port}/api/command`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-KiroCrew-Principal": sign(body),
      },
      body,
    });
    assert.equal(added.status, 200);
  };
  const settle = async () => {
    for (let i = 0; i < 50 && !reads.length; i++)
      await new Promise((resolve) => setTimeout(resolve, 40));
  };
  return { reads, add, settle };
}

const settleStatus = async (store: Store, slot: string) => {
  for (let i = 0; i < 50 && !binding(store, slot).status; i++)
    await new Promise((resolve) => setTimeout(resolve, 40));
  return binding(store, slot).status;
};

test("a backend that started before any workspace reads sessions once one is added", async (t) => {
  // Nearby inputs: a receipt from a roster tick, which the backend leaves alone.
  const root = temporaryDirectory("avoozl-stock-backend-"),
    { workspace, store, health } = await boundWorkspace(
      t,
      root,
      "workspace",
      "avoozl_a",
    ),
    { reads, add, settle } = await catalogBackend(t, root);
  await add("w", workspace);
  fs.writeFileSync(
    health,
    JSON.stringify({ outcome: "ok", observer: "roster" }),
  );
  await settle();
  assert.deepEqual(reads, [], "a roster tick needs no backend read");
  fs.writeFileSync(health, JSON.stringify({ outcome: "ok", observer: "app" }));
  await settle();
  // Windows can report one write as two watch events; each reads the slot.
  assert.deepEqual([...new Set(reads)], ["avoozl_a"]);
  assert.equal(await settleStatus(store, "avoozl_a"), "working");
});

test("the backend reads the sessions of a workspace that is not the default", async (t) => {
  // Nearby inputs: the default workspace, whose receipt says a roster tick.
  const root = temporaryDirectory("avoozl-stock-backends-"),
    first = await boundWorkspace(t, root, "first", "avoozl_first"),
    second = await boundWorkspace(t, root, "second", "avoozl_second"),
    { reads, add, settle } = await catalogBackend(t, root);
  await add("first", first.workspace);
  await add("second", second.workspace);
  fs.writeFileSync(
    first.health,
    JSON.stringify({ outcome: "ok", observer: "roster" }),
  );
  fs.writeFileSync(
    second.health,
    JSON.stringify({ outcome: "ok", observer: "app" }),
  );
  await settle();
  assert.deepEqual([...new Set(reads)], ["avoozl_second"]);
  assert.equal(await settleStatus(second.store, "avoozl_second"), "working");
});
