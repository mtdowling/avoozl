import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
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

// A spec of `count` landed tasks stored in the full form, `per` to a
// state comment, as a pass stored them before IS11.2.
function fullForm(count: number, per: number) {
  const { c, hub } = setup();
  runPass(c, true);
  const spec = hub.tickets[0].number,
    base = c.ledger.read().state.tasks.design,
    ids = Array.from(
      { length: count },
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
  hub.comments = hub.comments.filter(
    (n) => !packed(hub, spec).some((p) => p.n === n),
  );
  const posted = [];
  for (let i = 0; i < count; i += per)
    posted.push(hub.post(spec, full(ids.slice(i, i + per))));
  for (const p of posted) assert.ok(p.body.length <= stateLimit);
  return { c, hub, spec, ids, tasks, full, posted };
}

test("IS11.3: a 27-task spec stored in the full form reads back unchanged", () => {
  const { c, ids, tasks, full } = fullForm(27, 11);
  // The full form took three comments; a live spec issue took two.
  assert.ok(full(ids).length > stateLimit);
  const snap = c.ledger.read();
  assert.deepEqual(Object.keys(snap.state.tasks).sort(), ids);
  for (const id of ids)
    assert.deepEqual(
      snap.state.tasks[id],
      storable(tasks[id], taskShape, slug),
    );
});

test("IS11.2-IS11.4: the next save writes one state comment shorter than the full form", () => {
  const { c, hub, spec, ids, full, posted } = fullForm(27, 11);
  const snap = c.ledger.read();
  c.ledger.save(snap, snap.state, "base");
  const [one, ...rest] = packed(hub, spec);
  assert.deepEqual(rest, []);
  assert.deepEqual(Object.keys(one.r.tasks), ids);
  assert.ok(one.n.body.length < full(ids).length);
  assert.ok(one.n.body.length <= stateLimit);
  // IS11.4: the first comment took every task back, and the emptied
  // later ones are deleted.
  assert.equal(one.n.id, posted[0].id);
  for (const p of posted.slice(1))
    assert.ok(!hub.comments.some((n) => n.id === p.id));
  assert.match(one.n.body, /- `task-00`: phase `done`, landed [\da-f]{9}\n/);
});

const at = (o: unknown, path: string) =>
  path
    .split(".")
    .reduce<unknown>(
      (v, k) => (v as Record<string, unknown> | undefined)?.[k],
      o,
    );

test("IS11.2: a landed task keeps its claim, landing commit, PR head and check receipts, and a second save writes nothing", () => {
  const { c, hub, ids, tasks } = fullForm(27, 11);
  const snap = c.ledger.read();
  c.ledger.save(snap, snap.state, "base");
  const back = c.ledger.read().state;
  const kept = [
      "phase",
      "history",
      "finished.commit",
      "finished.head",
      "finished.url",
      "finished.checks",
      "attempt.claim",
      "attempt.assignment.branch",
      "attempt.assignment.generation",
      "attempt.assignment.authorities.mapping.revision",
      "attempt.assignment.destination.repository",
      "attempt.assignment.destination.base",
      "attempt.assignment.destination.checks",
      "attempt.assignment.destination.reviewers",
      "attempt.assignment.destination.reviews",
      "attempt.assignment.destination.reviewRoles",
      "attempt.assignment.destination.landing",
      "attempt.repair.key",
    ],
    dropped = [
      "events",
      "finished.base",
      "attempt.session",
      "attempt.repairs",
      "attempt.merged",
      "attempt.repair.sources",
      "attempt.repair.head",
      "attempt.repair.at",
      "attempt.repair.attempt",
      "attempt.assignment.attempt",
      "attempt.assignment.start",
      "attempt.assignment.prerequisites",
      "attempt.assignment.authorities.mapping.sha",
    ];
  for (const id of ids) {
    const t = back.tasks[id],
      before = storable(tasks[id], taskShape, slug);
    assert.deepEqual(t, storable(tasks[id], landedShape, slug));
    for (const p of kept) {
      assert.notEqual(at(before, p), undefined, `${id} fixture has ${p}`);
      assert.deepEqual(at(t, p), at(before, p), `${id} keeps ${p}`);
    }
    for (const p of dropped) {
      assert.notEqual(at(before, p), undefined, `${id} fixture has ${p}`);
      assert.equal(at(t, p), undefined, `${id} drops ${p}`);
    }
  }
  // The short form is stable: the next save writes nothing.
  const writes = hub.writes,
    comments = structuredClone(hub.comments);
  c.ledger.save(c.ledger.read(), back, "base");
  assert.equal(hub.writes, writes);
  assert.deepEqual(hub.comments, comments);
});

test("IS11.4: a state comment takes the next one's first tasks only while they fit", () => {
  const { c, hub, spec, ids, posted } = fullForm(40, 11);
  assert.equal(posted.length, 4);
  const snap = c.ledger.read();
  c.ledger.save(snap, snap.state, "base");
  const now = packed(hub, spec);
  // Short, 40 tasks still need two comments, kept in ID order.
  assert.equal(now.length, 2);
  assert.deepEqual(
    now.flatMap((p) => Object.keys(p.r.tasks)),
    ids,
  );
  assert.deepEqual(
    now.map((p) => p.n.id),
    [posted[0].id, posted[1].id],
  );
  for (const p of posted.slice(2))
    assert.ok(!hub.comments.some((n) => n.id === p.id));
  // The first comment stopped only because the next task didn't fit: its
  // stored JSON alone, a lower bound on what it adds, passes the limit.
  const [first, second] = now,
    next = Object.keys(second.r.tasks)[0],
    tasks = second.r.tasks as Record<string, unknown>,
    adds = JSON.stringify({ [next]: tasks[next] }).length - 1;
  assert.ok(first.n.body.length <= stateLimit);
  assert.ok(first.n.body.length + adds > stateLimit);
});

test("IS11.4: a state comment never takes a task past one it can't take", () => {
  const { c, hub, spec, ids, posted } = fullForm(30, 10);
  assert.equal(posted.length, 3);
  // task-10 opens the second comment and stays too large in the short form
  // (its check receipts are kept), so the first comment can't take it.
  const snap = c.ledger.read(),
    checks = snap.state.tasks["task-10"].finished!.checks![0],
    run = checks.runs![0];
  checks.runs = Array.from({ length: 200 }, (_, i) => ({
    ...run,
    url: `${run.url}/${"x".repeat(100)}${i}`,
  }));
  c.ledger.save(snap, snap.state, "base");
  const now = packed(hub, spec);
  assert.ok(now.length > 1);
  assert.deepEqual(
    now.flatMap((p) => Object.keys(p.r.tasks)),
    ids,
  );
  for (const p of now) assert.ok(p.n.body.length <= stateLimit);
});

test("IS11.1, IS11.2: docs/github-workflow.md shows the claim text and the landed short form", () => {
  const doc = readFileSync(
    fileURLToPath(new URL("../docs/github-workflow.md", import.meta.url)),
    "utf8",
  );
  assert.ok(doc.includes("Claimed `union-fixtures` by `alice`, generation 3."));
  assert.doesNotMatch(doc, /Claimed `[^`]+` by @/);
  assert.match(doc, /^- `union-design`: phase `done`, landed [\da-f]{9}$/m);
  assert.match(doc, /A landed task keeps a short state/);
});
