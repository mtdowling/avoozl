import { test } from "node:test";
import assert from "node:assert/strict";
import { runPass, type Context } from "../src/pass.ts";
import { ClaimRefs } from "../src/claims.ts";
import { parseState, stateBlock, type Journal } from "../src/state.ts";
import {
  slug,
  mergeDesign,
  settings,
  setup,
  type Forge,
} from "./epic-fixtures.ts";

const secret = "SECRET free text";

/** Design landed, and generate and fixtures are claimed at generation 1. */
function started() {
  const { c, hub } = setup();
  c.policy = { ...settings, tasks: { design: { landing: "auto" } } };
  mergeDesign(c, hub);
  assert.deepEqual(
    runPass(c, true).assignments.map((a) => a.task),
    ["generate", "fixtures"],
  );
  return { c, hub, spec: hub.tickets[0].number };
}
/** A lease ref's commit, as a pass before IS5 wrote it. */
function lease(hub: Forge, task: string, generation: number, released = false) {
  const ref = `avoozl-lease/mapping/${task}/${generation}`,
    sha = `lease-${task}-${generation}`;
  hub.commits.set(sha, {
    sha,
    tree: { sha: "tree" },
    parents: [{ sha: "base" }],
    message: [
      `Lease mapping/${task} generation ${generation}`,
      "",
      "Start: base",
      `Task: ${secret} title`,
      `Done: ${secret} acceptance`,
      `Feedback: ${secret} feedback`,
    ].join("\n"),
  });
  hub.branches.set(ref, sha);
  if (released) {
    hub.commits.set(`${sha}-released`, {
      sha: `${sha}-released`,
      tree: { sha: "tree" },
      parents: [{ sha }],
      message: `Release mapping/${task} generation ${generation}`,
    });
    hub.branches.set(ref, `${sha}-released`);
  }
  return ref;
}
/** Every GitHub read of a ref, matching refs or an issue's comments. */
function watch(hub: Forge) {
  const reads: string[] = [];
  const { ref, api, list } = hub;
  hub.ref = (repo, name) => {
    reads.push(`ref ${name}`);
    return ref.call(hub, repo, name);
  };
  hub.api = <T>(endpoint: string, method?: string, input?: unknown) => {
    if (endpoint.includes("/matching-refs/")) reads.push(endpoint);
    return api.call(hub, endpoint, method, input) as T;
  };
  hub.list = <T>(endpoint: string) => {
    reads.push(endpoint);
    return list.call(hub, endpoint) as T[];
  };
  return reads;
}
const leaks = (hub: Forge) =>
  hub.comments.filter((m) => m.body.includes("SECRET"));
const row = (c: Context, write = true) =>
  Object.fromEntries(runPass(c, write).rows.map((r) => [r.task, r]));

test("IS9.1, IS9.2: an epic on avoozl-run and lease refs continues from comments with the same claims, generations and landings", () => {
  const { c, hub, spec } = started();
  const before = structuredClone(c.ledger.read().state);
  const generate = before.tasks.generate.attempt!;
  // Rewrite the epic into its form before IS1 and IS5: its state is JSON in
  // the commit on avoozl-run/mapping, generate holds lease 2 and fixtures'
  // lease 3 was released. No state or claim comment exists.
  const legacy = structuredClone(before) as Journal & Record<string, unknown>;
  delete legacy.migrated;
  delete legacy.tasks.fixtures.attempt;
  const a = legacy.tasks.generate.attempt!;
  delete a.claimSha;
  delete a.text;
  delete a.assignment.generation;
  a.assignment.lease = lease(hub, "generate", 2);
  a.leaseSha = hub.ref(slug, a.assignment.lease)!;
  a.assignment.title = `${secret} title`;
  Object.assign(a, { detail: `${secret} detail` });
  legacy.tasks.generate.phase!.last = `${secret} phase`;
  legacy.notes = `${secret} notes`;
  lease(hub, "fixtures", 3, true);
  hub.comments = hub.comments.filter(
    (m) => !/avoozl:(state|claim|release) /.test(m.body),
  );
  hub.claimRefs.clear();
  hub.commits.set("journal", {
    sha: "journal",
    tree: { sha: "tree" },
    parents: [{ sha: "base" }],
    message: `Avoozl epic state v1\n\nrun-1\n${JSON.stringify(legacy)}`,
  });
  hub.branches.set("avoozl-run/mapping", "journal");

  const rows = row({ ...c, session: "one" });
  const after = c.ledger.read().state;
  // The landing and generate's claim, attempt and session carry over.
  assert.equal(rows.design.phase.kind, "done");
  assert.deepEqual(after.tasks.design.finished, before.tasks.design.finished);
  const held = hub.liveClaim("generate")!;
  assert.equal(held.generation, 2);
  assert.equal(held.attempt, generate.assignment.attempt);
  assert.equal(held.session, "one");
  assert.equal(after.tasks.generate.attempt?.claimSha, held.sha);
  assert.equal(after.tasks.generate.attempt?.assignment.generation, 2);
  assert.equal(after.tasks.generate.attempt?.leaseSha, undefined);
  assert.equal(rows.generate.claim?.generation, 2);
  // Fixtures' released lease 3 means its next claim takes generation 4.
  assert.equal(hub.liveClaim("fixtures")?.generation, 4);
  assert.equal(after.tasks.fixtures.attempt?.assignment.generation, 4);
  assert.ok(after.migrated);
  assert.ok(hub.stateComments(spec).length >= 2);
  // No free text from the journal or the lease commits reaches GitHub,
  // and no claim or release comment is posted (IS5.10).
  assert.deepEqual(leaks(hub), []);
  assert.ok(
    !hub.claimRecords().some((r) => JSON.stringify(r).includes("SECRET")),
  );
  assert.deepEqual(hub.claimComments(), []);
});

test("IS9.3: a spec with task issues continues from its spec issue with the same claims and generations, and its task issues close as not planned", () => {
  const { c, hub, spec } = started();
  const state = structuredClone(c.ledger.read().state);
  // Rewrite generate into its form before IS1 and IS5: its state and its
  // claim, at generation 2, are on its own task issue.
  const issue = hub.openIssue(slug, "Old task issue", "", []).number,
    generate = state.tasks.generate,
    a = generate.attempt!;
  a.assignment.generation = 2;
  a.assignment.issue = issue;
  const record = hub.liveClaim("generate")!;
  hub.dropClaim("generate");
  delete a.claimSha;
  a.claim = hub.post(
    issue,
    stateBlock(
      {
        generation: 2,
        session: record.session,
        attempt: record.attempt,
        start: record.start,
        text: record.text,
        branch: record.branch,
      },
      "claim",
    ),
  ).id;
  hub.comments = hub.comments.filter((m) => !m.body.includes("avoozl:state "));
  const { tasks: _, ...epic } = { ...state, migrated: undefined };
  const tasks = Object.fromEntries(
    Object.entries(state.tasks).filter(([id]) => id !== "generate"),
  );
  hub.post(
    spec,
    stateBlock({ ...epic, tasks: { ...tasks, generate: { issue } } }),
  );
  const planted = hub.post(
    issue,
    stateBlock({
      version: 1,
      epic: "mapping",
      task: "generate",
      state: { ...generate, issue, detail: `${secret} detail` },
    }),
  );

  const rows = row(c);
  const after = c.ledger.read().state;
  const held = hub.liveClaim("generate")!;
  assert.equal(held.generation, 2);
  assert.equal(held.attempt, a.assignment.attempt);
  assert.equal(after.tasks.generate.attempt?.claimSha, held.sha);
  assert.equal(after.tasks.generate.attempt?.claim, undefined);
  assert.equal(rows.generate.claim?.generation, 2);
  assert.equal(after.tasks.generate.issue, undefined);
  assert.equal(after.tasks.generate.attempt?.assignment.issue, undefined);
  // The task issue is closed as not planned with a link to the spec issue.
  const ticket = hub.tickets[issue - 1] as unknown as Record<string, unknown>;
  assert.equal(ticket.state, "closed");
  assert.equal(ticket.state_reason, "not_planned");
  assert.ok(
    hub.comments.some((m) => m.issue === issue && m.body.includes(`#${spec}`)),
  );
  // No free text from the task issue reaches a comment Avoozl writes.
  assert.deepEqual(
    leaks(hub).filter((m) => m !== planted),
    [],
  );
  // A later release and claim take the next generation.
  assert.equal(
    new ClaimRefs(hub, slug).current(
      "mapping",
      "generate",
      after.tasks.generate,
    ).next,
    3,
  );
});

test("IS9.4: later passes read neither the refs nor the task issues, and status lists the refs to delete", () => {
  const { c, hub, spec } = started();
  const snap = c.ledger.read(),
    state = structuredClone(snap.state);
  delete state.migrated;
  const issue = hub.openIssue(slug, "Old task issue", "", []).number;
  state.tasks.generate.issue = issue;
  c.ledger.save(snap, state, "base");
  lease(hub, "generate", 1);
  hub.branches.set("avoozl-run/mapping", "base");
  const first = runPass(c, true);
  const expected = [
    `${slug}:avoozl-lease/mapping/generate/1`,
    `${slug}:avoozl-run/mapping`,
  ];
  assert.deepEqual(first.retired, expected);
  // Later passes, writing or not, never read them again.
  const reads = watch(hub);
  runPass(c, true);
  const status = runPass(c, false);
  assert.deepEqual(
    reads.filter(
      (r) =>
        r.includes("avoozl-run") ||
        r.includes("avoozl-lease") ||
        r.includes(`/issues/${issue}/`),
    ),
    [],
  );
  assert.deepEqual(status.retired, expected);
  assert.ok(parseState<Journal>(hub.stateComments(spec)[0].body));
});
