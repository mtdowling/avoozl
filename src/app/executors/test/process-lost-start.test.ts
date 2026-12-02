// A process start whose bind was lost (stalled-workers SW2.5): the drain
// asks the supervisor what happened to that start. An open session is bound
// once, a start it never ran starts again, and a supervisor it cannot read
// leaves the start as it is.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { DatabaseSync } from "node:sqlite";
import { drainProcessRequests, processSessionId } from "../process.ts";
import { supervisorPaths } from "../supervisor.ts";
import {
  CLAIM_EXPIRY_MS,
  enqueueSessionRequests,
  expireStuckStarts,
  type RequestRow,
} from "../../sessions/session-requests.ts";
import type { SessionBinding } from "../../sessions/session-bindings.ts";
import { appStore, machine } from "./process-machine.ts";
import { found } from "../../test/view-shapes.ts";

const children = (stateDirectory: string) => {
  const db = new DatabaseSync(supervisorPaths(stateDirectory).database);
  try {
    return db.prepare("SELECT session_id FROM children").all();
  } finally {
    db.close();
  }
};

// One process worker start, drained once: it opens and binds.
async function opened(t: test.TestContext) {
  const m = machine(t),
    store = appStore(m, {
      root: m.checkout,
      executor: "process",
      harness: "fake-cli",
    });
  enqueueSessionRequests(store, {
    starts: [
      {
        executor: "process",
        role: "worker",
        task: "sample-task",
        title: "avoozl:sample-task work",
        brief: 'Work.\nRESULT:{"state": "blocked", "text": "Need a key."}',
        worktree: m.worktree,
        permissionClass: "write",
      },
    ],
  });
  const drain = () =>
    drainProcessRequests(store, {
      stateDirectory: m.stateDirectory,
      prepareWorktree: async () => ({ path: m.worktree }),
    });
  assert.deepEqual((await drain()).errors, []);
  const [row] = store.list<RequestRow>("session_requests");
  return { ...m, store, drain, row };
}

// The bind never landed: the binding is gone and the start still claimed,
// as a restart between the child's start and its bind leaves them, and the
// claim is past its expiry.
function loseBind(store: ReturnType<typeof appStore>, row: RequestRow) {
  for (const binding of store.list<SessionBinding>("session_bindings"))
    store.remove("session_bindings", binding.id);
  const { slot, completedAt, ...rest } = found(
    store.get<RequestRow>("session_requests", row.id),
  );
  store.put("session_requests", {
    ...rest,
    state: "claimed",
    claim: {
      ...found(row.claim),
      claimedAt: new Date(Date.now() - CLAIM_EXPIRY_MS - 60_000).toISOString(),
    },
  });
  assert.deepEqual(expireStuckStarts(store), []);
  assert.equal(
    store.get<RequestRow>("session_requests", row.id)?.state,
    "unconfirmed",
  );
}

test("a process start whose bind was lost is bound once to the session the supervisor has", async (t) => {
  const w = await opened(t),
    slot = processSessionId(w.row.id);
  assert.deepEqual(
    w.store.list<SessionBinding>("session_bindings").map((b) => b.slot),
    [slot],
    "the session ID comes from the request",
  );
  loseBind(w.store, w.row);
  assert.deepEqual((await w.drain()).errors, []);
  const bindings = w.store.list<SessionBinding>("session_bindings");
  assert.deepEqual(
    bindings.map((b) => [b.slot, b.attempt]),
    [[slot, 1]],
  );
  assert.equal(
    w.store.get<RequestRow>("session_requests", w.row.id)?.state,
    "bound",
  );
  assert.equal(children(w.stateDirectory).length, 1, "no second child");
  // A later drain changes nothing.
  await w.drain();
  assert.equal(w.store.list("session_bindings").length, 1);
  assert.equal(children(w.stateDirectory).length, 1);
});

test("a process start the supervisor never ran starts again, and one it cannot read stays as it is", async (t) => {
  const w = await opened(t);
  loseBind(w.store, w.row);
  // A supervisor database that cannot be opened answers nothing.
  const blocked = path.join(w.root, "not-a-folder");
  fs.writeFileSync(blocked, "");
  const { errors } = await drainProcessRequests(w.store, {
    stateDirectory: blocked,
    prepareWorktree: async () => ({ path: w.worktree }),
  });
  assert.equal(errors.length, 1);
  assert.equal(
    w.store.get<RequestRow>("session_requests", w.row.id)?.state,
    "unconfirmed",
  );
  assert.equal(w.store.list("session_bindings").length, 0);
  // The supervisor confirms it has no such child: the start runs again.
  const db = new DatabaseSync(supervisorPaths(w.stateDirectory).database);
  db.prepare("DELETE FROM children").run();
  db.close();
  assert.deepEqual((await w.drain()).errors, []);
  assert.deepEqual(
    w.store.list<SessionBinding>("session_bindings").map((b) => b.slot),
    [processSessionId(w.row.id)],
  );
  assert.equal(children(w.stateDirectory).length, 1);
});
