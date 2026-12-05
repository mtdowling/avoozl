import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { runPass } from "../src/pass.ts";
import { releaseClaim } from "../src/claims.ts";
import {
  parseState,
  stateBlock,
  stateLimit,
  type Evidence,
  type Repair,
  type TaskState,
} from "../src/state.ts";
import { landedShape, storable, taskShape } from "../src/stored.ts";
import { fromBot } from "../src/github-api.ts";
import { slug, now, atMinute, setup } from "./epic-fixtures.ts";

type Hub = ReturnType<typeof setup>["hub"];
const packed = (hub: Hub, issue: number) =>
  hub
    .stateComments(issue)
    .map((n) => ({
      n,
      r: parseState<{ spec?: string; tasks: object }>(n.body)!,
    }))
    .filter(({ r }) => r.spec);
const sha = (s: string) => createHash("sha1").update(s).digest("hex");

// A landed task as a pass stored it before IS11.2, shaped like the live
// ones: a prerequisite, a repair round, per-head events and its receipt.
function landed(base: TaskState, id: string, n: number): TaskState {
  const receipt = (task: string, head: string): Evidence => ({
      task,
      repository: slug,
      head,
      commit: sha(`commit ${task}`),
      url: `https://github.com/${slug}/pull/${100 + n}`,
      at: now,
      base: sha(`base ${task}`),
      checks: [
        {
          name: "test",
          head,
          at: now,
          runs: [
            {
              url: `https://github.com/${slug}/runs/${n}`,
              startedAt: now,
              completedAt: now,
            },
          ],
        },
      ],
      reviews: [],
      acceptedBy: "owner",
      unmet: ["reviews"],
    }),
    head = sha(`head ${id}`),
    fixed = sha(`fixed ${id}`),
    repair: Repair = {
      key: sha(`key ${id}`) + sha(`more ${id}`).slice(0, 24),
      sources: [
        {
          kind: "check",
          name: "test",
          head: fixed,
          url: `https://github.com/${slug}/runs/${n}`,
        },
      ],
      head: fixed,
      at: now,
      attempt: randomUUID(),
    },
    a = structuredClone(base.attempt!);
  Object.assign(a.assignment, {
    task: id,
    branch: `avoozl/mapping/${id}`,
    start: sha(`start ${id}`),
    attempt: randomUUID(),
    prerequisites: [receipt("design", sha("head design"))],
  });
  Object.assign(a, {
    session: randomUUID(),
    claim: 1000 + n,
    repairs: { [repair.key]: repair },
    repair,
    merged: receipt(id, head),
  });
  const times = { opened: now, checkStarted: now, checkFinished: now };
  return {
    phase: { kind: "done", since: now, head, last: now },
    ready: now,
    firstDispatch: now,
    attempt: a,
    history: ["running", "checks", "repair", "checks"].map((kind, i) => ({
      kind,
      since: atMinute(i),
      end: atMinute(i + 1),
    })),
    events: { [fixed]: times, [head]: times },
    finished: receipt(id, head),
  };
}

test("IS11.1: claim and release comments name logins without an @-mention", () => {
  const { c, hub } = setup();
  runPass(c, true);
  const spec = hub.tickets[0].number;
  releaseClaim(
    hub,
    slug,
    { specIssue: spec, task: "design" },
    { generation: 1, login: "bob" },
    "reassigned",
  );
  const text = hub.comments
    .filter((n) => /<!-- avoozl:(claim|release) /.test(n.body))
    .map((n) => n.body.slice(0, n.body.indexOf("<!--")));
  assert.ok(text.some((t) => t.startsWith("Claimed `design` by `driver`")));
  assert.ok(text.some((t) => t.includes("from `bob`, who left")));
  for (const t of text) assert.doesNotMatch(t, /@/);
});

test("IS11.2-IS11.4: a 27-task spec stored in the full form reads back, then fits one shorter state comment", () => {
  const { c, hub } = setup();
  runPass(c, true);
  const spec = hub.tickets[0].number,
    base = c.ledger.read().state.tasks.design,
    ids = Array.from(
      { length: 27 },
      (_, i) => `task-${String(i).padStart(2, "0")}`,
    ),
    tasks = Object.fromEntries(ids.map((id, i) => [id, landed(base, id, i)])),
    full = (some: string[]) =>
      fromBot(
        stateBlock({
          version: 1,
          epic: "mapping",
          spec: "mapping",
          tasks: Object.fromEntries(
            some.map((id) => [id, storable(tasks[id], taskShape, slug)]),
          ),
        }),
      );
  // The full form took two comments, as on a live spec issue.
  assert.ok(full(ids).length > stateLimit);
  hub.comments = hub.comments.filter(
    (n) => !packed(hub, spec).some((p) => p.n === n),
  );
  hub.post(spec, full(ids.slice(0, 20)));
  hub.post(spec, full(ids.slice(20)));
  const snap = c.ledger.read();
  for (const id of ids)
    assert.deepEqual(
      snap.state.tasks[id],
      storable(tasks[id], taskShape, slug),
    );
  c.ledger.save(snap, snap.state, "base");
  const [one, ...rest] = packed(hub, spec);
  assert.deepEqual(rest, []);
  assert.deepEqual(Object.keys(one.r.tasks), ids);
  assert.ok(one.n.body.length < full(ids).length);
  assert.ok(one.n.body.length <= stateLimit);
  assert.match(one.n.body, /- `task-00`: phase `done`, landed [\da-f]{9}\n/);
  const back = c.ledger.read().state;
  for (const id of ids) {
    const t = back.tasks[id];
    assert.deepEqual(t, storable(tasks[id], landedShape, slug));
    assert.equal(t.attempt?.claim, tasks[id].attempt?.claim);
    assert.equal(t.attempt?.assignment.attempt, undefined);
    assert.equal(t.attempt?.session, undefined);
    assert.deepEqual(t.finished?.checks, tasks[id].finished?.checks);
    assert.equal(t.finished?.commit, tasks[id].finished?.commit);
    assert.equal(t.finished?.head, tasks[id].finished?.head);
  }
  // The short form is stable: the next save writes nothing.
  const writes = hub.writes;
  c.ledger.save(c.ledger.read(), back, "base");
  assert.equal(hub.writes, writes);
});
