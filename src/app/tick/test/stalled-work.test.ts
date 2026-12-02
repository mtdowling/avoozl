// Stalled work: an own claim whose task stopped moving shows in Needs you.
// One test per rule; each lists the nearby inputs it checks.
import assert from "node:assert/strict";
import path from "node:path";
import test, { type TestContext } from "node:test";
import { Store } from "../../store/store.ts";
import { snapshot } from "../../test/fixtures.ts";
import { temporaryDirectory } from "../../test/temporary.ts";
import {
  CLAIM_EXPIRY_MS,
  expireStuckStarts,
  takeSessionRequest,
} from "../../sessions/session-requests.ts";
import { queueNotifications } from "../notifications.ts";
import {
  idleClaims,
  idleNeedsYou,
  idleNotice,
  untakenNeedsYou,
  untakenStarts,
} from "../stalled-work.ts";

const HOUR = 3_600_000;
const ago = (hours: number) =>
  new Date(Date.now() - hours * HOUR).toISOString();

function setup(t: TestContext) {
  const store = new Store(
    path.join(temporaryDirectory("avoozl-stalled-"), "workspace.sqlite"),
  );
  t.after(() => store.close());
  store.initialize({ ...snapshot(), tasks: [], edges: [] });
  store.put("repositories", { id: "app", github: "o/r", root: "/x" });
  const claim = (task: string, own: boolean) => ({
    spec: "s",
    task,
    branch: `avoozl/s/${task}`,
    sha: "abc",
    at: ago(100),
    own,
    lease: { at: ago(1) },
  });
  store.setMeta("claims.branches", {
    "o/r": [
      claim("a", true),
      claim("b", true),
      claim("c", false),
      claim("d", true),
    ],
  });
  return store;
}

test("a Kiro Crew start no executor took past the bound shows in Needs you", (t) => {
  // Nearby inputs: a fresh start, a claimed one, and a process start.
  const store = setup(t);
  const start = (
    id: string,
    hours: number,
    extra: Record<string, unknown> = {},
  ) =>
    store.put("session_requests", {
      id,
      kind: "start",
      executor: "kirocrew",
      state: "pending",
      requestedAt: ago(hours),
      request: { task: id, role: "worker" },
      ...extra,
    });
  start("old", 1);
  start("fresh", 0.1);
  start("taken", 1, { state: "claimed" });
  start("child", 1, { executor: "process" });
  assert.deepEqual(
    untakenStarts(store).map((s) => s.task),
    ["old"],
  );
  const [row] = untakenNeedsYou(store);
  assert.equal(row.id, "untaken-start:old");
  assert.match(row.detail, /press Sync on the Avoozl app page/);
});

test("a start claimed but never opened goes back to pending, and a second loss shows in Needs you", (t) => {
  // Nearby inputs: a fresh claim, and a stale claim whose session bound.
  const store = setup(t);
  const claimed = (id: string, minutes: number) =>
    store.put("session_requests", {
      id,
      kind: "start",
      executor: "kirocrew",
      state: "claimed",
      version: "v1",
      requestedAt: ago(0),
      request: { id, task: id, role: "worker", attempt: 1 },
      claim: {
        token: "t",
        consumer: "cron:one",
        claimedAt: ago(minutes / 60),
      },
    });
  const state = (id: string) =>
    store.get<{ state: string; expired?: number; reason?: string }>(
      "session_requests",
      id,
    );
  const minutes = CLAIM_EXPIRY_MS / 60_000;
  claimed("lost", minutes + 1);
  claimed("fresh", minutes - 1);
  claimed("opened", minutes + 1);
  store.put("session_bindings", {
    id: "lane",
    slot: "lane",
    taskId: "opened",
    role: "worker",
    attempt: 1,
  });
  assert.deepEqual(expireStuckStarts(store), ["lost"]);
  assert.equal(state("lost")?.state, "pending");
  assert.equal(state("lost")?.expired, 1);
  assert.match(String(state("lost")?.reason), /cron:one claimed it/);
  assert.equal(state("fresh")?.state, "claimed");
  assert.equal(state("opened")?.state, "bound");
  assert.deepEqual(untakenNeedsYou(store), []);
  // The next consumer takes it, and loses it too.
  const taken = takeSessionRequest(
    store,
    { id: "lost", version: "v1" },
    { executor: "kirocrew", consumer: "cron:two" },
  );
  assert.ok(taken);
  // Past the bound the fresh claim expires too, for the first time.
  const later = Date.now() + CLAIM_EXPIRY_MS + 60_000;
  assert.deepEqual(expireStuckStarts(store, later).sort(), ["fresh", "lost"]);
  assert.equal(state("lost")?.expired, 2);
  assert.equal(state("fresh")?.expired, 1);
  assert.deepEqual(
    untakenNeedsYou(store).map((row) => row.id),
    ["untaken-start:lost"],
  );
});

test("an own claim with no session, report or delivery change past the bound is idle", (t) => {
  // Nearby inputs: an own claim whose session moved lately, another
  // runner's claim, a landed task, and a renewed lease, which is no progress.
  const store = setup(t);
  store.put("task_deliveries", { id: "a", state: "done", updatedAt: ago(30) });
  store.put("session_bindings", {
    id: "s-a",
    slot: "s-a",
    taskId: "a",
    role: "review:review",
    attempt: 1,
    boundAt: ago(29),
  });
  store.put("session_bindings", {
    id: "s-b",
    slot: "s-b",
    taskId: "b",
    role: "worker",
    attempt: 1,
    boundAt: ago(2),
  });
  store.put("task_deliveries", {
    id: "d",
    state: "integrated",
    updatedAt: ago(90),
  });
  const idle = idleClaims(store);
  assert.deepEqual(
    idle.map((c) => [c.task, c.state, c.hours]),
    [["a", "done", 24]],
  );
  const [row] = idleNeedsYou(store);
  assert.equal(row.id, "idle-claim:o/r:avoozl/s/a");
  assert.equal(row.title, "a has not moved for 29 hours");
  assert.match(row.detail, /Its delivery is done/);
  assert.deepEqual(
    row.actions.map((a) => [a.label, a.operation, a.input.branch]),
    [["Release", "claim.delete", "avoozl/s/a"]],
  );
  assert.equal(row.actions[0].confirm.length, 1, "it asks first");
  // The same idle claim notifies once however many ticks see it.
  assert.equal(queueNotifications(store, idle.map(idleNotice)), 1);
  assert.equal(queueNotifications(store, idleClaims(store).map(idleNotice)), 0);
  store.put("repositories", {
    id: "app",
    github: "o/r",
    root: "/x",
    claims: { staleHours: 48 },
  });
  assert.deepEqual(idleClaims(store), [], "the repository's bound counts");
});
