import { test } from "node:test";
import assert from "node:assert/strict";
import { handoff } from "../src/handoff.ts";
import { runPass, type Context } from "../src/pass.ts";
import { stateBlock } from "../src/state.ts";
import {
  branch,
  designRow,
  Forge,
  atMinute,
  mergeDesign,
  now,
  settings,
  setup,
  started,
} from "./epic-fixtures.ts";

// issue-state IS9.5: claims stored as claim comments before IS5.1 move to
// claim refs once. Every case uses the fake tracker, never a live one.

/** When the claim comments were posted, before the passes in each case. */
const posted = atMinute(-30);
/**
 * Turns each task's live claim ref back into the claim comment a pass made
 * before IS5.1: the comment holds the record, the state names its ID, and
 * the ref is gone. As then, the record holds no time, and names a holder
 * only for an adopted PR's claim (`holders`), so the comment's author holds
 * the rest. `generation` moves the claim to another generation. Returns
 * the record each claim ref should hold once moved.
 */
function toComments(
  c: Context,
  hub: Forge,
  spec: number,
  tasks: string[],
  {
    generation,
    holders = {},
  }: {
    generation?: number;
    holders?: Record<string, string>;
  } = {},
) {
  const snap = c.ledger.read(),
    next = structuredClone(snap.state),
    before: Record<string, Record<string, unknown>> = {},
    ids: Record<string, number> = {};
  hub.clock = posted;
  for (const task of tasks) {
    const { sha: _, login: __, at: ___, ...live } = hub.liveClaim(task)!,
      record = {
        ...live,
        generation: generation ?? live.generation,
        ...(holders[task] ? { login: holders[task] } : {}),
      },
      made = hub.post(
        spec,
        [
          `Claimed \`${task}\` generation ${record.generation}.`,
          stateBlock(record, "claim"),
        ].join("\n"),
      ),
      at = next.tasks[task].attempt!;
    at.claim = made.id;
    delete at.claimSha;
    at.assignment.generation = record.generation;
    hub.dropClaim(task);
    before[task] = {
      ...record,
      login: holders[task] ?? hub.poster,
      at: posted,
    };
    ids[task] = made.id;
  }
  hub.clock = now;
  c.ledger.save(snap, next);
  return { before, ids };
}
/** Records each read by ID of a comment that holds a claim, or none now. */
function commentReads(hub: Forge) {
  const reads: string[] = [],
    api = hub.api.bind(hub);
  hub.api = <T>(endpoint: string, method = "GET", input?: unknown) => {
    const id = /\/issues\/comments\/(\d+)$/.exec(endpoint),
      found = id && hub.comments.find((m) => m.id === +id[1]);
    if (id && method === "GET" && !found?.body.includes("avoozl:state"))
      reads.push(id[1]);
    return api<T>(endpoint, method, input);
  };
  return reads;
}
const ref = (id: string) => `refs/avoozl/claims/mapping/${id}/1`;
const task = (c: Context, id: string) => c.ledger.read().state.tasks[id];
const vanished = (r: ReturnType<typeof runPass>, id: string) =>
  r.actions.includes(`Released ${id}, whose claim ref vanished`);

test("IS9.5: live claim comments keep their holders and generations as claim refs after one writing pass", () => {
  const { c, hub, spec } = started();
  const { before } = toComments(c, hub, spec, ["generate", "fixtures"], {
    generation: 3,
    holders: { fixtures: "bob" },
  });
  const r = runPass(c, true);
  for (const id of ["generate", "fixtures"]) {
    assert.ok(r.actions.includes(`Moved the claim on ${id} to a claim ref`));
    assert.ok(!vanished(r, id));
    const { sha, ...live } = hub.liveClaim(id)!,
      at = task(c, id).attempt!;
    assert.deepEqual(live, before[id]);
    assert.equal(at.claimSha, sha);
    assert.equal(at.claim, undefined);
    assert.equal(at.assignment.generation, 3);
    assert.equal(task(c, id).released, undefined);
  }
  assert.deepEqual(hub.liveClaims, ["fixtures/3", "generate/3"]);
  // A second pass keeps both moved claims as they are.
  assert.deepEqual(
    runPass(c, true).assignments.map((a) => a.generation),
    [3, 3],
  );
  assert.deepEqual(hub.liveClaims, ["fixtures/3", "generate/3"]);
});

test("IS9.5: each moved claim reads its comment once by ID, and later passes read no claim comment", () => {
  const { c, hub, spec } = started();
  const reads = commentReads(hub),
    { ids } = toComments(c, hub, spec, ["generate", "fixtures"]);
  runPass(c, true);
  assert.deepEqual(
    reads.sort(),
    [ids.generate, ids.fixtures].map(String).sort(),
  );
  runPass(c, true);
  runPass(c, true);
  assert.equal(reads.length, 2);
});

test("IS9.5: a read-only pass reads no claim comment and asks for a writing pass", () => {
  const { c, hub, spec } = started();
  const reads = commentReads(hub);
  toComments(c, hub, spec, ["generate"]);
  const r = runPass(c, false),
    row = r.rows.find((x) => x.task === "generate")!;
  assert.deepEqual(reads, []);
  assert.equal(row.phase.kind, "claim");
  assert.equal(
    row.phase.next,
    "Move the claim comment to a claim ref on a writing pass.",
  );
  assert.equal(task(c, "generate").released, undefined);
  // The writing pass that follows moves it.
  runPass(c, true);
  assert.equal(reads.length, 1);
  assert.ok(task(c, "generate").attempt?.claimSha);
});

test("IS9.5, IS5.9: a claim whose comment was deleted counts as vanished, and the next claim keeps its branch", () => {
  const { c, hub, spec } = started();
  const reads = commentReads(hub),
    { ids } = toComments(c, hub, spec, ["generate"]);
  hub.comments = hub.comments.filter((m) => m.id !== ids.generate);
  const r = runPass(c, true);
  assert.ok(vanished(r, "generate"));
  assert.ok(!r.actions.includes("Moved the claim on generate to a claim ref"));
  const gone = task(c, "generate").released!;
  assert.deepEqual([gone.generation, gone.reason], [1, "vanished"]);
  assert.deepEqual(hub.liveClaims, ["fixtures/1"]);
  // The next claim takes generation 2 on the same branch, with no reread.
  runPass(c, true);
  const next = task(c, "generate").attempt!.assignment;
  assert.deepEqual([next.generation, next.branch], [2, branch("generate")]);
  assert.deepEqual(reads, [String(ids.generate)]);
});

test("IS9.5: a comment holding another task's or generation's claim counts as vanished", () => {
  for (const over of [{ task: "fixtures" }, { generation: 2 }]) {
    const { c, hub, spec } = started(),
      { ids } = toComments(c, hub, spec, ["generate"]),
      made = hub.comments.find((m) => m.id === ids.generate)!,
      record = { ...hub.claimRecords()[0], task: "generate", generation: 1 };
    made.body = stateBlock({ ...record, ...over }, "claim");
    const r = runPass(c, true);
    assert.ok(vanished(r, "generate"), JSON.stringify(over));
    assert.equal(task(c, "generate").released?.generation, 1);
    assert.ok(!hub.liveClaims.some((l) => l.startsWith("generate/")));
  }
});

test("IS9.5, IS5.2: a claim whose ref another session already made counts as vanished", () => {
  const { c, hub, spec } = started();
  toComments(c, hub, spec, ["generate"]);
  const rival = hub.claimElsewhere("generate", 1);
  const r = runPass(c, true);
  assert.ok(vanished(r, "generate"));
  assert.equal(task(c, "generate").released?.reason, "vanished");
  assert.notEqual(task(c, "generate").attempt?.claimSha, rival);
});

test("IS9.5: a claim comment on a merged PR lands at its own generation", () => {
  const { c, hub } = setup();
  c.policy = { ...settings, tasks: {} };
  mergeDesign(c, hub);
  toComments(c, hub, hub.tickets[0].number, ["design"]);
  const r = runPass(c, true);
  assert.ok(!vanished(r, "design"));
  assert.equal(designRow(r).phase.kind, "done");
  const rec = task(c, "design");
  assert.equal(rec.released, undefined);
  assert.equal(rec.attempt?.assignment.generation, 1);
  assert.ok(rec.finished);
  // IS5.8: the landing deletes the moved ref, and design gets no new claim.
  assert.ok(!hub.liveClaims.some((l) => l.startsWith("design/")));
  runPass(c, true);
  assert.ok(!hub.liveClaims.some((l) => l.startsWith("design/")));
  assert.equal(task(c, "design").attempt?.assignment.generation, 1);
});

test("IS9.5: claim and release comments stay on the issue", () => {
  const { c, hub, spec } = started();
  const { ids } = toComments(c, hub, spec, ["generate", "fixtures"]);
  const release = hub.post(
    spec,
    stateBlock({ task: "design", generation: 1 }, "release"),
  );
  const deleted: string[] = [],
    api = hub.api.bind(hub);
  hub.api = <T>(endpoint: string, method = "GET", input?: unknown) => {
    if (method === "DELETE" && endpoint.includes("/issues/comments/"))
      deleted.push(endpoint);
    return api<T>(endpoint, method, input);
  };
  runPass(c, true);
  runPass(c, true);
  assert.deepEqual(deleted, []);
  for (const id of [ids.generate, ids.fixtures, release.id])
    assert.ok(hub.comments.some((m) => m.id === id));
  assert.equal(hub.claimComments(spec).length, 2);
});

test("IS9.5: a resume moves a paused spec's live claim comments to claim refs, keeping their generations", () => {
  const { c, hub, spec } = started();
  handoff(c, "pause");
  const reads = commentReads(hub),
    { before, ids } = toComments(c, hub, spec, ["generate"]);
  handoff(c, "resume");
  const rec = task(c, "generate"),
    { sha, ...live } = hub.liveClaim("generate")!;
  assert.equal(rec.released, undefined);
  assert.equal(rec.attempt?.claimSha, sha);
  assert.equal(rec.attempt?.claim, undefined);
  assert.deepEqual(live, before.generate);
  // The next pass keeps generation 1 and reads the comment no more.
  const r = runPass(c, true);
  assert.ok(!vanished(r, "generate"));
  assert.equal(task(c, "generate").attempt?.assignment.generation, 1);
  assert.deepEqual(hub.liveClaims, ["fixtures/1", "generate/1"]);
  assert.deepEqual(reads, [String(ids.generate)]);
});

test("IS9.5, IS5.9: a resume releases a claim whose comment was deleted as vanished", () => {
  const { c, hub, spec } = started();
  handoff(c, "pause");
  const { ids } = toComments(c, hub, spec, ["generate"]);
  hub.comments = hub.comments.filter((m) => m.id !== ids.generate);
  handoff(c, "resume");
  const rec = task(c, "generate");
  assert.equal(rec.released?.reason, "vanished");
  assert.equal(rec.attempt, undefined);
  assert.equal(runPass(c, true).assignments[0].generation, 2);
});

test("IS9.5: a landed or released claim's comment is never read", () => {
  // Landed: design's verified landing still names its claim comment.
  {
    const { c, hub } = setup();
    c.policy = { ...settings, tasks: {} };
    mergeDesign(c, hub);
    assert.equal(designRow(runPass(c, true)).phase.kind, "done");
    const made = hub.post(
        hub.tickets[0].number,
        stateBlock({ task: "design", generation: 1 }, "claim"),
      ),
      snap = c.ledger.read(),
      next = structuredClone(snap.state);
    next.tasks.design.attempt!.claim = made.id;
    delete next.tasks.design.attempt!.claimSha;
    c.ledger.save(snap, next);
    const reads = commentReads(hub);
    hub.refCalls.length = 0;
    assert.equal(designRow(runPass(c, true)).phase.kind, "done");
    assert.deepEqual(reads, []);
    assert.ok(!hub.refCalls.includes(`create ${ref("design")}`));
  }
  // Released: the state records the comment's generation as released.
  {
    const { c, hub, spec } = started();
    toComments(c, hub, spec, ["generate"]);
    const snap = c.ledger.read(),
      next = structuredClone(snap.state),
      rec = next.tasks.generate;
    rec.released = { task: "generate", generation: 1, login: "driver" };
    c.ledger.save(snap, next);
    const reads = commentReads(hub);
    hub.refCalls.length = 0;
    runPass(c, true);
    assert.deepEqual(reads, []);
    assert.ok(!hub.refCalls.includes(`create ${ref("generate")}`));
  }
});

test("IS9.5: a release by another session moves the claim comments it reads and saves them", () => {
  const { c, hub, spec } = started();
  handoff(c, "pause");
  const reads = commentReads(hub);
  toComments(c, hub, spec, ["generate"]);
  handoff({ ...c, session: "two" }, "release");
  const at = task(c, "generate").attempt!;
  assert.equal(at.claim, undefined);
  assert.equal(at.claimSha, hub.liveClaim("generate")!.sha);
  assert.equal(task(c, "generate").released, undefined);
  handoff(c, "resume");
  runPass(c, true);
  assert.equal(reads.length, 1);
});
