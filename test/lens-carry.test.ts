import { test } from "node:test";
import assert from "node:assert/strict";
import { GitHub } from "../src/github.ts";
import { fromRow } from "../src/gate.ts";
import { runPass } from "../src/pass.ts";
import { reviewText } from "../src/review.ts";
import { verifyLanding } from "../src/integration.ts";
import { policy } from "../src/policy.ts";
import {
  slug,
  now,
  settings,
  setup,
  pull,
  branch,
  designRow,
  Forge,
} from "./epic-fixtures.ts";

// BU10: an approval carries to a head that only merged the base cleanly.
const lensCheck = "avoozl/lens/correctness",
  review = `https://github.com/${slug}/pull/11#r300`;
const file = (patch: string) => ({
  filename: "test/x.test.ts",
  status: "modified",
  changes: 9,
  patch,
});
const own = "@@ -1,2 +1,11 @@ x\n a\n+b";
/** A compare of a head against the base: its PR commits and files. */
const compare = (
  commits: [sha: string, parents: number][],
  patch = own,
  total = commits.length,
) => ({
  total_commits: total,
  commits: commits.map(([sha, n]) => ({
    sha,
    parents: Array.from({ length: n }, (_, i) => ({ sha: `${sha}^${i}` })),
  })),
  files: [file(patch)],
});

function changeCheck(answers: Record<string, unknown>) {
  const hub = new GitHub();
  hub.api = <T>(endpoint: string) => {
    const key = endpoint.split("/compare/")[1];
    assert.ok(key in answers, endpoint);
    return structuredClone(answers[key]) as T;
  };
  return hub;
}

test("a head that only merged the base keeps the same change, and any other move doesn't", () => {
  const before = compare([["c1", 1]]),
    same = (after: unknown, resolved: string[] = []) =>
      changeCheck({ "b2...h1": before, "b2...h2": after }).sameChange(
        slug,
        "b2",
        "h1",
        "h2",
        new Set(resolved),
      );
  // Line numbers move when the base grows above the change.
  const merged = compare(
    [
      ["c1", 1],
      ["m1", 2],
    ],
    "@@ -7,2 +7,11 @@ x\n a\n+b",
  );
  assert.equal(same(merged), true);
  // The PR's own diff changed.
  assert.equal(
    same(
      compare(
        [
          ["c1", 1],
          ["m1", 2],
        ],
        "@@ -1,2 +1,11 @@ x\n a\n+c",
      ),
    ),
    false,
  );
  // A new commit of the PR's own.
  assert.equal(
    same(
      compare([
        ["c1", 1],
        ["c2", 1],
      ]),
    ),
    false,
  );
  // A force-moved head drops the reviewed commit.
  assert.equal(
    same(
      compare([
        ["c1b", 1],
        ["m1", 2],
      ]),
    ),
    false,
  );
  // A merge that resolved a conflict round's head.
  assert.equal(same(merged, ["h1"]), false);
  assert.equal(same(merged, ["m1"]), false);
  // A compare cut short can't show the whole change.
  assert.equal(
    same(
      compare(
        [
          ["c1", 1],
          ["m1", 2],
        ],
        own,
        300,
      ),
    ),
    false,
  );
  assert.equal(
    same({ ...merged, files: [{ ...file(own), patch: undefined }] }),
    false,
  );
});

/** A design PR at `head`, with an approval on h1 and clean merges since. */
function carrying() {
  const { c, hub } = setup();
  c.policy = {
    ...settings,
    lenses: { correctness: "review/correctness.md" },
    repositories: {
      sdk: { ...settings.repositories.sdk, lenses: ["correctness"] },
    },
  };
  hub.files.set("review/correctness.md", "Check the mapping is correct.\n");
  runPass(c, true);
  hub.statuses.set("h1", [
    {
      context: lensCheck,
      state: "success",
      created_at: "2026-01-01T11:00:00.000Z",
      target_url: review,
    },
  ]);
  const heads = ["h1"];
  /** The base moves and GitHub merges it into the PR as `head`. */
  const move = (
    head: string,
    patch = own,
    over: Parameters<typeof pull>[1] = {},
  ) => {
    const base = `b-${head}`,
      prior = heads.at(-1)!;
    heads.push(head);
    hub.pullCommits.set(11, [...heads]);
    hub.compares.set(
      `${base}...${prior}`,
      compare(heads.slice(0, -1).map((h, i) => [h, i ? 2 : 1])),
    );
    hub.compares.set(
      `${base}...${head}`,
      compare(
        heads.map((h, i) => [h, i ? 2 : 1]),
        patch,
      ),
    );
    hub.pulls.set(
      branch("design"),
      pull("design", { head, baseHead: base, missing: [lensCheck], ...over }),
    );
    return runPass(c, true);
  };
  const lens = (head: string) =>
    hub.statuses.get(head)?.find((s) => s.context === lensCheck);
  return { c, hub, move, lens };
}

test("a clean merge of the base carries the approval as a status naming the reviewed head, with no review", () => {
  const { move, lens } = carrying();
  const report = move("h2");
  assert.deepEqual(lens("h2"), {
    context: lensCheck,
    state: "success",
    target_url: review,
    description: "Carried from h1: only clean base merges since.",
    created_at: lens("h2")!.created_at,
  });
  assert.deepEqual(report.reviews, []);
  assert.ok(
    report.actions.includes("Carried correctness approval for design from h1"),
  );
});

test("the approval carries across three base moves, and history shows it as carried", () => {
  const { move, lens } = carrying();
  for (const head of ["h2", "h3", "h4"]) {
    assert.deepEqual(move(head).reviews, []);
    assert.equal(
      lens(head)?.description,
      "Carried from h1: only clean base merges since.",
    );
    assert.equal(lens(head)?.target_url, review);
  }
  // A change of the PR's own diff gets a fresh review, which lists the
  // carried verdict as carried.
  const fresh = move("h5", "@@ -1,2 +1,11 @@ x\n a\n+c");
  assert.equal(lens("h5"), undefined);
  const [entry] = fresh.reviews;
  assert.equal(entry.head, "h5");
  assert.deepEqual(
    entry.previous.slice(0, 2).map((v) => [v.head, v.carried]),
    [
      ["h4", "h1"],
      ["h3", "h1"],
    ],
  );
  assert.match(
    reviewText(entry),
    /Earlier success at h4 \(carried from h1\): .*#r300/,
  );
});

test("a merge from a conflict round, a changes verdict and a read-only pass carry nothing", () => {
  const conflict = carrying(),
    snap = conflict.c.ledger.read(),
    state = structuredClone(snap.state),
    at = state.tasks.design.attempt!;
  at.repairs = {
    k: {
      key: "k",
      finding: "",
      head: "h1",
      at: conflict.c.now,
      attempt: at.assignment.attempt,
      sources: [
        {
          kind: "conflict",
          name: "main",
          head: "h1",
          url: `https://github.com/${slug}/pull/11`,
          base: "b",
        },
      ],
    },
  };
  conflict.c.ledger.save(snap, state, "base");
  assert.equal(conflict.move("h2").reviews.length, 1);
  assert.equal(conflict.lens("h2"), undefined);

  const changes = carrying();
  changes.hub.statuses.get("h1")![0].state = "failure";
  assert.equal(changes.move("h2").reviews.length, 1);
  assert.equal(changes.lens("h2"), undefined);

  const quiet = carrying();
  quiet.move("h2");
  quiet.hub.statuses.delete("h2");
  assert.deepEqual(runPass(quiet.c, false).reviews, []);
  assert.equal(quiet.lens("h2"), undefined);
});

test("a stacked PR's approval carries over a clean merge of its prerequisite's branch, compared with that branch's head", () => {
  const { c, hub } = setup();
  c.policy = policy({
    ...settings,
    tasks: {},
    lenses: { correctness: "review/correctness.md" },
    repositories: {
      sdk: {
        ...settings.repositories.sdk,
        method: "squash",
        lenses: ["correctness"],
      },
    },
  });
  hub.files.set("review/correctness.md", "Check the mapping is correct.\n");
  // design's PR #11 waits only on CI, so generate starts early on it.
  runPass(c, true);
  hub.pulls.set(branch("design"), pull("design", { missing: ["test"] }));
  runPass(c, true);
  assert.equal(
    c.ledger.read().state.tasks.generate!.attempt!.assignment.early?.branch,
    branch("design"),
  );
  // As GitHub.observe: a PR's base head is the head of the branch it is
  // read into.
  const observe = hub.observe.bind(hub);
  hub.observe = ((...args: Parameters<typeof observe>) => {
    const p = observe(...args);
    return p && { ...p, baseHead: hub.ref(slug, args[0].base)! };
  }) as typeof hub.observe;
  // design's branch moved to d2, and GitHub merged it into generate's g1
  // as g2, which only moved the reviewed patch's line numbers.
  hub.branches.set(branch("design"), "d2");
  hub.pulls.set(
    branch("design"),
    pull("design", { head: "d2", missing: ["test"] }),
  );
  hub.statuses.set("g1", [
    {
      context: lensCheck,
      state: "success",
      created_at: "2026-01-01T11:00:00.000Z",
      target_url: review,
    },
  ]);
  hub.pullCommits.set(12, ["g1", "g2"]);
  hub.compares.set("d2...g1", compare([["g1", 1]]));
  hub.compares.set(
    "d2...g2",
    compare(
      [
        ["g1", 1],
        ["g2", 2],
      ],
      "@@ -7,2 +7,11 @@ x\n a\n+b",
    ),
  );
  hub.pulls.set(
    branch("generate"),
    pull("generate", {
      number: 12,
      url: `https://github.com/${slug}/pull/12`,
      head: "g2",
      missing: [lensCheck],
    }),
  );
  const report = runPass(c, true);
  assert.deepEqual(
    report.reviews.filter((r) => r.task === "generate"),
    [],
  );
  assert.equal(
    hub.statuses.get("g2")?.find((s) => s.context === lensCheck)?.description,
    "Carried from g1: only clean base merges since.",
  );
});

test("a carried lens leaves the new head's required checks to run, and the gate holds", () => {
  const { c, hub, move } = carrying();
  // While CI runs on the new head, nothing carries and no review starts.
  const running = move("h2", own, { missing: ["test", lensCheck] });
  assert.deepEqual(running.reviews, []);
  assert.equal(designRow(running).phase.kind, "checks");
  // The lens carried, and CI still runs on the head.
  move("h3");
  hub.pulls.set(
    branch("design"),
    pull("design", { head: "h3", baseHead: "b-h3", missing: ["test"] }),
  );
  const row = designRow(runPass(c, true));
  assert.equal(row.phase.kind, "checks");
  assert.match(row.phase.next, /Waiting for test/);
  assert.equal(fromRow(row)[0], "pending");
});

// BU10.6: an approved head behind its base, squash-merged, verifies by its
// lens verdict when the squash holds the same change.
function squashed(landed: unknown) {
  const hub = new Forge();
  hub.pushed.set("landed", { failed: [], missing: [lensCheck] });
  const answers: Record<string, unknown> = {
    "b2...head-design": compare([
      ["c1", 1],
      ["c2", 1],
    ]),
    "b2...landed": landed,
  };
  hub.api = <T>(endpoint: string) => {
    const key = endpoint.split("/compare/")[1];
    assert.ok(key in answers, endpoint);
    return structuredClone(answers[key]) as T;
  };
  return verifyLanding(
    hub,
    {
      ...settings.repositories.sdk,
      method: "squash",
      checks: [],
      lenses: ["correctness"],
    },
    "start",
    pull("design", {
      merged: now,
      commit: "landed",
      contained: true,
      open: false,
      incorporated: false,
      baseHead: "b2",
      checkEvidence: [{ name: lensCheck, head: "head-design", at: now }],
    }),
  );
}

test("a lens approval on a head behind its base counts for its squash commit, naming the reviewed head", () => {
  const v = squashed(compare([["landed", 1]], "@@ -7,2 +7,11 @@ x\n a\n+b"));
  assert.ok(v.proof, v.reason);
  assert.deepEqual(
    v.proof.checkEvidence?.map((e) => [e.name, e.head]),
    [[lensCheck, "head-design"]],
  );
});

test("a squash commit with a different change, or a landing of several commits, carries no lens approval", () => {
  const ask = /Run `avoozl\/lens\/correctness` on the landed commit landed/;
  assert.match(
    squashed(compare([["landed", 1]], "@@ -1,2 +1,11 @@ x\n a\n+c")).reason!,
    ask,
  );
  assert.match(
    squashed(
      compare([
        ["r1", 1],
        ["landed", 1],
      ]),
    ).reason!,
    ask,
  );
});
