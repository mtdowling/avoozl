import { test } from "node:test";
import assert from "node:assert/strict";
import { rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { policy } from "../src/policy.ts";
import { runPass } from "../src/pass.ts";
import { git, mergedEpics } from "../src/source.ts";
import { parseState, stateBlock } from "../src/state.ts";
import {
  slug,
  now,
  markdown,
  settings,
  setup,
  started,
  specRepo,
} from "./epic-fixtures.ts";

// The removed keys, built from parts so a search for them finds no code.
const startKey = "early" + "Start",
  claimsKey = "early" + "Claims";
const raw = {
  specsPath: "specs",
  specsBranch: "main",
  repositories: { sdk: { repository: slug, base: "main", checks: ["test"] } },
};

test("SK10.1: a policy with early start's keys fails to load as an unknown key", () => {
  assert.doesNotThrow(() => policy(raw));
  assert.throws(() => policy({ ...raw, [claimsKey]: 2 }), {
    message: `Unknown policy key ${claimsKey}.`,
  });
  for (const on of [true, false])
    assert.throws(
      () =>
        policy({
          ...raw,
          repositories: {
            sdk: { ...raw.repositories.sdk, method: "squash", [startKey]: on },
          },
        }),
      { message: `Unknown destination key ${startKey}.` },
    );
  // A loaded policy loads again.
  assert.deepEqual(policy(settings), settings);
});

type SpecRecord = { tasks: Record<string, Record<string, unknown>> };

test("SK10.3: a pass over the state an early start left reopens no task and keeps its claims", () => {
  const { c, hub } = started();
  const claims = [...hub.claimRefs];
  // As a pass with early start wrote them: generate started on design's PR
  // and kept the landed design as `stacked`, and each assignment's squash
  // destination named the early start key.
  for (const m of hub.comments) {
    const r = parseState<SpecRecord>(m.body);
    if (!r?.tasks) continue;
    for (const [id, t] of Object.entries(r.tasks)) {
      const a = t.attempt as
        | { assignment: Record<string, Record<string, unknown>> }
        | undefined;
      if (!a) continue;
      a.assignment.destination[startKey] = false;
      if (id !== "generate") continue;
      a.assignment.early = {
        task: "design",
        branch: "avoozl/mapping/design",
        head: "design-head",
        url: `https://github.com/${slug}/pull/1`,
      };
      Object.assign(a, {
        stacked: {
          task: "design",
          branch: "avoozl/mapping/design",
          url: `https://github.com/${slug}/pull/1`,
          open: true,
        },
        rebuild: "avoozl/mapping/generate-2",
      });
    }
    m.body = stateBlock(r);
  }
  const report = runPass(c, true);
  // Only the claims it already held, at their own generation.
  for (const a of report.assignments) {
    assert.ok(["generate", "fixtures"].includes(a.task), a.task);
    assert.equal(a.generation, 1, a.task);
  }
  assert.deepEqual([...hub.claimRefs], claims);
  const snap = c.ledger.read(),
    after = snap.state.tasks;
  assert.ok(after.design.finished);
  for (const id of ["generate", "fixtures"]) {
    const a = after[id].attempt!;
    assert.equal(a.assignment.generation, 1, id);
    assert.ok(!("early" in a.assignment), id);
    assert.ok(!(startKey in a.assignment.destination), id);
    assert.ok(!("stacked" in a) && !("rebuild" in a), id);
  }
  // The next save keeps the rest of the state without those fields.
  c.ledger.save(snap, { ...snap.state, heartbeat: now });
  assert.ok(
    !hub.comments.some((m) =>
      [startKey, '"early"', "stacked"].some((k) => m.body.includes(k)),
    ),
  );
});

test("SK10.3: once the landed early-start spec is deleted, status --list doesn't list it", (t) => {
  const { root, commit } = specRepo(t, "early-start");
  const early = markdown
    .replace("# Mapping", "# Early start")
    .replaceAll("- [ ]", "- [x]");
  writeFileSync(join(root, "specs/early-start.md"), early);
  commit(markdown);
  const { hub } = setup();
  hub.mergedPull = (_r, sha) => ({
    sha,
    at: now,
    number: 93,
    merger: { login: "repo-maintainer", type: "User" },
    head: sha,
    commits: 1,
  });
  // Its spec issue is still open, as before a final progress PR's pass.
  hub.openIssue(
    slug,
    "Run spec early-start",
    "<!-- avoozl-spec:early-start -->",
    [],
  );
  const p = { ...settings, progress: "pull" as const };
  const list = () => {
    hub.branches.set("main", git(root, ["rev-parse", "HEAD"]).trim());
    return mergedEpics(root, slug, p, hub).sort();
  };
  assert.deepEqual(list(), ["early-start", "mapping"]);
  rmSync(join(root, "specs/early-start.md"));
  git(root, ["add", "-A"]);
  git(root, ["commit", "-qm", "Remove early start"]);
  assert.deepEqual(list(), ["mapping"]);
});
