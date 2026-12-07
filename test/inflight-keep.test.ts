import assert from "node:assert/strict";
import test from "node:test";
import { compile, revision } from "../src/plan.ts";
import { runPass, type Context } from "../src/pass.ts";
import {
  atMinute,
  branch,
  pull,
  settings,
  setup,
  slug,
} from "./epic-fixtures.ts";

// IF5: `docs` runs beside `build`, whose serial `generate` is claimed and
// `fixtures` waits on it. The revision adds the `cache` inclusion between
// them, so `generate` sits above it, `docs` beside it and `fixtures` below.
const lines = [
  "---",
  "repo: sdk",
  "---",
  "# Mapping",
  "## Tasks",
  "- [ ] `work` Build the mapping (**PARALLEL**)",
  "  - [ ] `docs` Document the mapping",
  "    - The guide shows both variants.",
  "  - [ ] `build` Build and test the mapping",
  "    - [ ] `generate` Generate unions",
  "      - The generator emits a union.",
  "    - [ ] `fixtures` Generate fixtures",
  "      - Each fixture decodes.",
];
const spec = (text: string[]) => ({
  name: "mapping",
  exists: true,
  flat: true,
  files: { "mapping.md": text.join("\n") },
});
const before = spec(lines),
  after = spec([
    ...lines.slice(0, 11),
    "    - [ ] `cache` Include the [cache design](cache.md)",
    ...lines.slice(11),
  ]),
  cache = {
    name: "cache",
    exists: true,
    flat: true,
    files: {
      "cache.md":
        "# Cache\n## Tasks\n- [ ] `cache-build` Build the cache\n  - It caches.\n",
    },
  };

function revised() {
  const calls: string[] = [];
  let run = 0;
  const { c, hub } = setup(before);
  // MT2.2: each task runs as its own PR; sets follow revisions under MT8.
  c.policy = {
    ...settings,
    tasks: {},
    repositories: { sdk: { ...settings.repositories.sdk, tasksPerPull: 1 } },
  };
  delete c.session;
  c.worker = {
    call(operation, a, r) {
      calls.push(`${operation} ${a.task}`);
      return {
        state: "accepted",
        id: operation === "dispatch" ? `run-${++run}` : r!,
      };
    },
  };
  runPass(c, true);
  const pr = (id: string, number: number) =>
    pull(id, {
      number,
      url: `https://github.com/${slug}/pull/${number}`,
      missing: ["test"],
    });
  const docs = pr("docs", 12),
    generate = pr("generate", 13);
  hub.pulls.set(branch("docs"), docs);
  hub.pulls.set(branch("generate"), generate);
  runPass(c, true);
  const claims = () => {
    const tasks = c.ledger.read().state.tasks;
    return Object.fromEntries(
      ["docs", "generate", "fixtures"].map((id) => {
        const a = tasks[id]?.attempt;
        return [
          id,
          a && {
            claim: a.claimSha,
            generation: a.assignment.generation,
            run: a.run,
          },
        ];
      }),
    );
  };
  const held = claims();
  assert.ok(held.docs && held.generate);
  assert.equal(held.fixtures, undefined);
  // The owner merges the revision and the child spec.
  const next: Context = {
    ...c,
    plan: compile("mapping", [after, cache]),
    approvals: {
      mapping: {
        ...c.approvals.mapping!,
        sha: "revised",
        revision: revision(after),
        at: atMinute(5),
      },
      cache: { ...c.approvals.mapping!, revision: revision(cache) },
    },
  };
  assert.deepEqual(next.plan.diagnostics, []);
  const row = (r: ReturnType<typeof runPass>, task: string) =>
    r.rows.find((x) => x.task === task)!;
  return { c: next, hub, calls, docs, generate, claims, held, row };
}

const stops = (calls: string[]) => calls.filter((x) => x.startsWith("stop"));

test("IF5.1: a revision keeps the claims of tasks above and beside its inclusion, and they land", () => {
  const { c, hub, calls, docs, generate, claims, held, row } = revised();
  for (const write of [false, true]) {
    const report = runPass(c, write);
    for (const task of ["docs", "generate"])
      assert.notEqual(row(report, task).phase.kind, "prerequisites", task);
    assert.ok(!report.actions.some((a) => a.startsWith("Released")));
  }
  assert.deepEqual(stops(calls), []);
  assert.deepEqual(claims(), held);
  assert.ok(!hub.comments.some((n) => n.body.startsWith("Released")));
  // Both PRs go green and land under their first claims.
  generate.missing = docs.missing = [];
  runPass(c, true);
  assert.ok(generate.merged);
  assert.ok(docs.merged);
  const landed = runPass(c, true);
  for (const task of ["docs", "generate"])
    assert.equal(row(landed, task).phase.kind, "done", task);
  assert.deepEqual(stops(calls), []);
});

test("IF5.1, IF5.2: an unclaimed task below the inclusion waits with no request, and the spec runs on", () => {
  const { c, calls, generate, row } = revised();
  const report = runPass(c, true);
  const fixtures = row(report, "fixtures");
  assert.equal(fixtures.phase.kind, "prerequisites");
  assert.equal(fixtures.phase.next, "Verify cache-build.");
  assert.equal(row(report, "cache-build").phase.kind, "prerequisites");
  assert.ok(!report.assignments.some((a) => a.task === "fixtures"));
  assert.ok(!report.rows.some((r) => r.phase.kind === "paused"));
  assert.ok(!c.ledger.read().state.paused);
  // Once `generate` lands, the child's task starts and `fixtures` waits on it.
  generate.missing = [];
  runPass(c, true);
  const later = runPass(c, true);
  assert.notEqual(row(later, "cache-build").phase.kind, "prerequisites");
  assert.ok(calls.includes("dispatch cache-build"));
  assert.equal(row(later, "fixtures").phase.kind, "prerequisites");
  assert.equal(row(later, "fixtures").phase.next, "Verify cache-build.");
  assert.equal(c.ledger.read().state.tasks.fixtures?.attempt, undefined);
  assert.deepEqual(stops(calls), []);
});
