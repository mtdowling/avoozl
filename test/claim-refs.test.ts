import { test } from "node:test";
import assert from "node:assert/strict";
import { ClaimRefs, EMPTY_TREE } from "../src/claims.ts";
import { GitHubHttpError } from "../src/github.ts";
import { handoff } from "../src/handoff.ts";
import { runPass, type Context } from "../src/pass.ts";
import { parseState } from "../src/state.ts";
import { StoredField } from "../src/stored.ts";
import {
  branch,
  designRow,
  Forge,
  mergeDesign,
  now,
  pull,
  settings,
  setup,
  slug,
} from "./epic-fixtures.ts";

// issue-state §D3: claims are refs under refs/avoozl/claims/ in the
// tracker. Every case uses the fake tracker's refs, never a live one.
const ref = (task: string, generation: number) =>
  `refs/avoozl/claims/mapping/${task}/${generation}`;
const record = (attempt: string, session: string) => ({
  task: "design",
  generation: 1,
  session,
  attempt,
  start: "base",
  text: "digest",
  login: "driver",
  branch: branch("design"),
  at: now,
});
const creates = (hub: Forge) =>
  hub.refCalls.filter((x) => x.startsWith("create "));
const state = (c: Context) => c.ledger.read().state.tasks.design;
/** design's generation 1, released, then its ref put back as a failed delete leaves it. */
function leftover() {
  const { c, hub } = setup();
  runPass(c, true);
  const sha = hub.claimRefs.get(ref("design", 1))!;
  handoff(c, "pause");
  handoff(c, "release");
  handoff(c, "resume");
  hub.claimRefs.set(ref("design", 1), sha);
  return { c, hub };
}
/** Runs `then` right after each read of the claim refs. */
function afterList(hub: Forge, then: () => void) {
  const api = hub.api.bind(hub);
  hub.api = <T>(endpoint: string, method?: string, input?: unknown) => {
    const out = api<T>(endpoint, method, input);
    if (endpoint.includes("/git/matching-refs/avoozl/")) then();
    return out;
  };
}
/** design claimed with auto landing, its PR open and ready to land. */
function ready() {
  const { c, hub } = setup();
  c.policy = { ...settings, tasks: {} };
  const [a] = runPass(c, true).assignments;
  const pr = pull("design");
  hub.branches.set(a.branch, pr.head);
  hub.pulls.set(a.branch, pr);
  return { c, hub, a, pr };
}

test("IS5.1, IS5.2, IS3.1: two sessions claiming one task at once leave one claim ref, and the other treats it as taken", () => {
  const hub = new Forge(),
    one = new ClaimRefs(hub, slug),
    two = new ClaimRefs(hub, slug);
  // Both sessions read the tracker's claim refs before either claims.
  assert.deepEqual([one.all(), two.all()], [[], []]);
  const won = one.claim("mapping", record("first", "one")),
    lost = two.claim("mapping", record("second", "two"));
  assert.ok("claim" in won && "holder" in lost);
  assert.equal(lost.holder.attempt, "first");
  assert.equal(lost.holder.session, "one");
  assert.deepEqual(hub.liveClaims, ["design/1"]);
  assert.equal(hub.claimRefs.get(ref("design", 1)), won.claim.sha);
  // The claim commit has no parent, Git's empty tree and only the record.
  const commit = hub.commits.get(won.claim.sha!)!;
  assert.deepEqual(commit.parents, []);
  assert.equal(commit.tree.sha, EMPTY_TREE);
  assert.deepEqual(parseState(commit.message, "claim"), record("first", "one"));
});

test("IS5.2: a pass whose create loses the race stands down and leaves the winner's ref", () => {
  const { c, hub } = setup();
  let rival = "";
  hub.beforeClaimRef = (name) => {
    hub.beforeClaimRef = undefined;
    rival = hub.claimElsewhere("design", Number(name.split("/").at(-1)));
  };
  const r = runPass(c, true);
  assert.deepEqual(r.assignments, []);
  assert.equal(designRow(r).phase.kind, "conflict");
  assert.equal(
    designRow(r).phase.next,
    "Claimed by @carol in another session.",
  );
  assert.equal(state(c).attempt, undefined);
  assert.deepEqual(hub.liveClaims, ["design/1"]);
  assert.equal(hub.claimRefs.get(ref("design", 1)), rival);
  // Later passes leave the winner's claim alone.
  assert.deepEqual(runPass(c, true).assignments, []);
  assert.equal(hub.claimRefs.get(ref("design", 1)), rival);
  // IS3.1: no task text reaches the claim commit.
  const title = c.plan.tasks[0].title;
  assert.ok(![...hub.commits.values()].some((x) => x.message.includes(title)));
});

test("IS5.2: a retry after a lost response finds its own commit and holds the claim", () => {
  // The response to the create is lost after GitHub made the ref.
  {
    const { c, hub } = setup();
    hub.lostRef = Error("socket hang up");
    const [a] = runPass(c, true).assignments;
    assert.equal(a.task, "design");
    assert.deepEqual(hub.liveClaims, ["design/1"]);
    assert.equal(
      state(c).attempt?.claimSha,
      hub.claimRefs.get(ref("design", 1)),
    );
    assert.deepEqual(hub.refCalls.slice(-2), [
      `create ${ref("design", 1)}`,
      `read ${ref("design", 1)}`,
    ]);
  }
  // The pass failed after GitHub made the ref, before it saved the claim.
  // The next pass's create meets that ref, whose commit records its attempt.
  {
    const { c, hub } = setup();
    hub.lostRef = new GitHubHttpError(502, "Bad Gateway (HTTP 502)");
    assert.equal(designRow(runPass(c, true)).phase.kind, "configuration");
    hub.lostRef = undefined;
    const made = hub.claimRefs.get(ref("design", 1))!,
      stored = state(c).attempt!;
    assert.equal(stored.claimSha, undefined);
    const r = runPass(c, true);
    assert.deepEqual(
      r.assignments.map((x) => [x.task, x.attempt, x.generation]),
      [["design", stored.assignment.attempt, 1]],
    );
    assert.deepEqual(hub.liveClaims, ["design/1"]);
    assert.equal(state(c).attempt?.claimSha, made);
  }
});

test("IS5.2, §D3: a 422 with no ref behind it retries, and other refusals don't", () => {
  const refused = () =>
    new GitHubHttpError(422, "Validation Failed (HTTP 422)");
  {
    const { c, hub } = setup();
    hub.refusals = [refused()];
    assert.equal(runPass(c, true).assignments.length, 1);
    assert.deepEqual(creates(hub).length, 2);
    assert.deepEqual(hub.liveClaims, ["design/1"]);
  }
  // Three refusals in a row fail the claim, and no ref is left.
  {
    const { c, hub } = setup();
    hub.refusals = [refused(), refused(), refused(), refused()];
    const row = designRow(runPass(c, true));
    assert.equal(row.phase.kind, "configuration");
    assert.match(row.phase.next, /Validation Failed/);
    assert.equal(creates(hub).length, 3);
    assert.deepEqual(hub.liveClaims, []);
  }
  // A refusal that isn't a 422 fails at once.
  {
    const { c, hub } = setup();
    hub.refusals = [new GitHubHttpError(403, "Forbidden (HTTP 403)")];
    assert.match(designRow(runPass(c, true)).phase.next, /Forbidden/);
    assert.equal(creates(hub).length, 1);
  }
});

test("IS5.3: a release deletes the ref, and the next claim takes the next generation with no ref left", () => {
  const { c, hub } = setup();
  const [a] = runPass(c, true).assignments;
  handoff(c, "pause");
  assert.equal(handoff(c, "release").tasks[0].claim?.released, true);
  assert.deepEqual(hub.liveClaims, []);
  const gone = state(c).released!;
  assert.deepEqual([gone.generation, gone.attempt], [1, a.attempt]);
  // A paused epic shows the released claim as paused, not vanished.
  assert.equal(designRow(runPass(c, false)).phase.kind, "paused");
  handoff(c, "resume");
  const [next] = runPass(c, true).assignments;
  assert.equal(next.generation, 2);
  assert.deepEqual(hub.liveClaims, ["design/2"]);
  assert.deepEqual(hub.claimComments(), []);
});

test("IS5.9: a claim ref deleted during a pause counts past its generation on resume", () => {
  const { c, hub } = setup();
  runPass(c, true);
  handoff(c, "pause");
  hub.dropClaim("design");
  handoff(c, "resume");
  assert.equal(state(c).released?.reason, "vanished");
  assert.equal(runPass(c, true).assignments[0].generation, 2);
});

test("IS5.8: a landed task's ref, and a leftover ref of a released generation, are gone after the next pass", () => {
  // The landing deletes the claim ref once the state records it.
  {
    const { c, hub } = setup();
    c.policy = { ...settings, tasks: {} };
    mergeDesign(c, hub);
    const sha = hub.claimRefs.get(ref("design", 1))!;
    assert.ok(sha);
    assert.equal(designRow(runPass(c, true)).phase.kind, "done");
    assert.ok(!hub.liveClaims.includes("design/1"));
    assert.equal(state(c).attempt?.claimSha, sha);
    // A ref a failed delete left goes on the next pass, and the task stays
    // done rather than vanished.
    hub.claimRefs.set(ref("design", 1), sha);
    const r = runPass(c, true);
    assert.equal(designRow(r).phase.kind, "done");
    assert.ok(!r.actions.some((x) => x.includes("vanished")));
    assert.ok(!hub.liveClaims.includes("design/1"));
    // With no ref left, the landed claim doesn't count as vanished.
    const later = runPass(c, true);
    assert.equal(designRow(later).phase.kind, "done");
    assert.ok(!later.actions.some((x) => x.includes("vanished")));
  }
  // A released generation's leftover ref is neither a holder nor kept.
  {
    const { c, hub } = leftover();
    const [next] = runPass(c, true).assignments;
    assert.equal(next.generation, 2);
    assert.deepEqual(hub.liveClaims, ["design/2"]);
  }
  // A leftover ref another writer deletes first is gone all the same.
  {
    const { c, hub } = leftover();
    afterList(hub, () => hub.claimRefs.delete(ref("design", 1)));
    assert.equal(runPass(c, true).assignments[0].generation, 2);
    assert.ok(hub.refCalls.includes(`delete ${ref("design", 1)}`));
  }
});

test("IS5.4, IS5.9: a PR whose claim ref was deleted doesn't land, its holder hears it, and the next claim keeps the branch and PR", () => {
  const { c, hub, a, pr } = ready();
  hub.dropClaim("design");
  const r = runPass(c, true);
  assert.equal(pr.merged, null);
  assert.equal(designRow(r).phase.kind, "paused");
  assert.match(
    designRow(r).phase.next,
    /^Released because its claim ref vanished\. Stop working on this task/,
  );
  assert.ok(r.actions.includes("Released design, whose claim ref vanished"));
  const gone = state(c).released!;
  assert.deepEqual([gone.generation, gone.reason], [1, "vanished"]);
  assert.equal(state(c).attempt, undefined);
  // The next claim keeps the branch, resumes its head and lands the PR.
  const next = runPass(c, true),
    b = state(c).attempt!.assignment;
  assert.equal(b.generation, 2);
  assert.equal(b.branch, a.branch);
  assert.equal(b.existingHead, pr.head);
  assert.equal(designRow(next).pullUrl, pr.url);
  assert.deepEqual(hub.liveClaims, ["design/2"]);
  assert.ok(pr.merged);
});

test("IS5.4, IS5.9: a PR whose claim ref moved to another commit doesn't land", () => {
  const { c, hub, pr } = ready();
  hub.claimElsewhere("design", 1);
  const r = runPass(c, true);
  assert.equal(pr.merged, null);
  assert.ok(r.actions.includes("Released design, whose claim ref vanished"));
  assert.equal(state(c).released?.reason, "vanished");
  // IS5.8: the state records generation 1 as released, so its ref goes.
  assert.deepEqual(hub.liveClaims, []);
  runPass(c, true);
  assert.equal(state(c).attempt?.assignment.generation, 2);
});

test("IS5.4, §D3: the landing check reads the claim ref again, and a ref gone since the pass read it stops the merge", () => {
  const { c, hub, pr } = ready();
  afterList(hub, () => hub.dropClaim("design"));
  const r = runPass(c, true);
  assert.equal(pr.merged, null);
  assert.equal(designRow(r).phase.kind, "landing");
  assert.ok(hub.refCalls.includes(`read ${ref("design", 1)}`));
  // With the ref in place, the same check lets the merge through.
  const ok = ready();
  runPass(ok.c, true);
  assert.ok(ok.pr.merged);
  assert.ok(ok.hub.refCalls.includes(`read ${ref("design", 1)}`));
});

test("IS5.9: another session's pass releases a vanished claim, and the holder's session hears it once", () => {
  const { c, hub } = setup();
  runPass(c, true);
  hub.dropClaim("design");
  const two = { ...c, session: "two" };
  const seen = runPass(two, true);
  assert.ok(seen.actions.includes("Released design, whose claim ref vanished"));
  assert.notEqual(designRow(seen).phase.kind, "paused");
  const heard = designRow(runPass(c, true));
  assert.equal(heard.phase.kind, "paused");
  assert.match(heard.phase.next, /^Released because its claim ref vanished/);
  assert.equal(state(c).reassigned, undefined);
  assert.notEqual(designRow(runPass(c, true)).phase.kind, "paused");
});

test("IS5.9: a vanished claim's remote worker gets a stop and its PR loses auto-merge", () => {
  const { c, hub, pr } = ready();
  const stops: string[] = [];
  delete c.session;
  c.worker = {
    call(operation, a, run) {
      if (operation === "stop") stops.push(`${a.task} ${run}`);
      return { state: "accepted", id: run ?? "run-1" };
    },
  };
  const snap = c.ledger.read(),
    next = structuredClone(snap.state),
    at = next.tasks.design.attempt!;
  Object.assign(at, {
    host: "remote",
    run: "run-1",
    armed: { head: pr.head, id: pr.id, at: now },
  });
  c.ledger.save(snap, next);
  pr.autoMerge = true;
  hub.dropClaim("design");
  runPass(c, true);
  assert.deepEqual(stops, ["design run-1"]);
  assert.ok(hub.autoMerges.includes(`disarm ${pr.id}`));
  assert.equal(pr.merged, null);
});

test("IS5.10: a pass reads claims with one matching-refs call per tracker and posts, reads and deletes no claim comment", () => {
  const { c, hub } = setup();
  c.policy = { ...settings, tasks: {} };
  const lists = () => hub.refCalls.filter((x) => x.startsWith("list "));
  const listed: number[] = [],
    deleted: string[] = [],
    api = hub.api.bind(hub);
  hub.api = <T>(endpoint: string, method?: string, input?: unknown) => {
    if (method === "DELETE" && endpoint.includes("/issues/comments/"))
      deleted.push(endpoint);
    return api<T>(endpoint, method, input);
  };
  const pass = () => {
    const before = lists().length;
    const r = runPass(c, true);
    listed.push(lists().length - before);
    return r;
  };
  // Claim, open the PR, land it and verify the landing.
  pass();
  const a = state(c).attempt!.assignment;
  hub.pulls.set(a.branch, pull("design"));
  pass();
  pass();
  assert.equal(designRow(pass()).phase.kind, "done");
  assert.deepEqual(listed, [1, 1, 1, 1]);
  assert.deepEqual(
    lists(),
    Array(lists().length).fill("list refs/avoozl/claims/"),
  );
  assert.deepEqual(hub.claimComments(), []);
  assert.ok(!hub.comments.some((m) => m.body.includes("<!-- avoozl:release ")));
  assert.deepEqual(deleted, []);
});

test("IS3.1: a claim record with a field off the allowlist makes no claim commit or ref", () => {
  const hub = new Forge(),
    refs = new ClaimRefs(hub, slug),
    title = "Claim, release and land by claim ref",
    // The task's title is not a claim field, so it must not reach the tracker.
    extra = { ...record("first", "one"), title };
  assert.throws(() => refs.claim("mapping", extra), StoredField);
  assert.deepEqual(hub.liveClaims, []);
  assert.ok(![...hub.commits.values()].some((x) => x.message.includes(title)));
});

test("IS5.4, IS5.9: a claim commit under another generation's ref doesn't hold the claim", () => {
  const { c, hub, pr } = ready();
  const sha = hub.claimRefs.get(ref("design", 1))!;
  hub.claimRefs.delete(ref("design", 1));
  hub.claimRefs.set(ref("design", 2), sha);
  const r = runPass(c, true);
  assert.equal(pr.merged, null);
  assert.ok(r.actions.includes("Released design, whose claim ref vanished"));
  assert.equal(state(c).released?.generation, 1);
});

test("IS5.3, IS5.10: a deleted ref leaves the pass's list of claim refs without another read", () => {
  const hub = new Forge(),
    refs = new ClaimRefs(hub, slug);
  refs.claim("mapping", record("first", "one"));
  const [l] = refs.of("mapping", "design");
  refs.remove(l);
  assert.deepEqual(refs.of("mapping", "design"), []);
  assert.deepEqual(hub.liveClaims, []);
  assert.equal(hub.refCalls.filter((x) => x.startsWith("list ")).length, 1);
});

test("IS5.4: a stored claim whose ref another session's commit took shows that holder", () => {
  const { c, hub } = setup();
  runPass(c, true);
  hub.claimElsewhere("design", 1);
  const [t] = handoff(c, "inspect").tasks;
  assert.deepEqual(t.claim, { generation: 1, login: "carol", released: false });
  assert.equal(t.next, "Wait for the other holder to release.");
  assert.equal(t.foreign, true);
});

test("IS5.3: a release leaves a claim ref another session's commit took", () => {
  const { c, hub } = setup();
  runPass(c, true);
  const rival = hub.claimElsewhere("design", 1);
  handoff(c, "pause");
  handoff(c, "release");
  assert.equal(state(c).released, undefined);
  assert.equal(hub.claimRefs.get(ref("design", 1)), rival);
});

test("IS5.3, IS5.9: a stored claim past the last release counts as vanished, and the next claim follows it", () => {
  const { c, hub } = setup();
  runPass(c, true);
  handoff(c, "pause");
  handoff(c, "release");
  handoff(c, "resume");
  assert.equal(runPass(c, true).assignments[0].generation, 2);
  hub.dropClaim("design");
  const { current, next } = new ClaimRefs(hub, slug).current(
    "mapping",
    "design",
    state(c),
  );
  assert.deepEqual(
    [current?.generation, current?.released, current?.reason, next],
    [2, true, "vanished", 3],
  );
});

test("IS5.8, IS5.9: a landed claim whose ref went at the landing doesn't count as vanished", () => {
  const { c, hub } = setup();
  c.policy = { ...settings, tasks: {} };
  mergeDesign(c, hub);
  assert.equal(designRow(runPass(c, true)).phase.kind, "done");
  assert.ok(!hub.liveClaims.some((x) => x.startsWith("design/")));
  const { current, next } = new ClaimRefs(hub, slug).current(
    "mapping",
    "design",
    state(c),
  );
  assert.deepEqual(
    [current?.generation, current?.released, current?.reason, next],
    [1, true, undefined, 2],
  );
});

test("IS5.9: a read-only pass reports a vanished claim and keeps it for a writing pass", () => {
  const { c, hub } = setup();
  runPass(c, true);
  hub.dropClaim("design");
  const row = designRow(runPass(c, false));
  assert.deepEqual(
    [row.phase.kind, row.phase.next],
    ["claim", "Release the vanished claim on a writing pass."],
  );
  assert.ok(state(c).attempt);
  assert.equal(state(c).released, undefined);
});

test("IS5.1, IS5.2: a reserved claim stands down when another session holds a newer generation", () => {
  const { c, hub } = setup();
  hub.refusals = [new GitHubHttpError(403, "Forbidden (HTTP 403)")];
  runPass(c, true);
  assert.equal(state(c).attempt?.claimSha, undefined);
  hub.claimElsewhere("design", 2);
  const r = runPass(c, true);
  assert.deepEqual(r.assignments, []);
  assert.equal(
    designRow(r).phase.next,
    "Claimed by @carol in another session.",
  );
  assert.deepEqual(hub.liveClaims, ["design/2"]);
});

test("IS7.1: checking a holder with no unassignment reads no claim commit", () => {
  const { c, hub } = setup();
  runPass(c, true);
  const sha = state(c).attempt!.claimSha!,
    reads: string[] = [],
    commit = hub.commit.bind(hub);
  hub.commit = (repo: string, s: string) => (reads.push(s), commit(repo, s));
  runPass(c, true);
  assert.ok(!reads.includes(sha));
});
