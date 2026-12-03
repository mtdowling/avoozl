import { integrate } from "../src/integration.ts";
import { handoff } from "../src/handoff.ts";
import {
  claimTask,
  claimedText,
  claims as claimsOf,
  taskText,
} from "../src/claims.ts";
import { test } from "node:test";
import assert from "node:assert/strict";
import { GitHub, type PullFact } from "../src/github.ts";
import { compile, revision } from "../src/plan.ts";
import { policy, target } from "../src/policy.ts";
import { runPass, type Context } from "../src/pass.ts";
import { parseState } from "../src/state.ts";
import type { Destination } from "../src/policy.ts";
import {
  slug,
  now,
  markdown,
  folder,
  settings,
  Forge,
  setup,
  pull,
  branch,
} from "./epic-fixtures.ts";

test("a second harness recovers an issue, respects the active claim and releases parallel tasks after a missed merge", () => {
  const { c, hub } = setup();
  c.policy = {
    ...settings,
    progress: "pull",
    publicationTask: "release",
    integrations: {
      sdk: {
        ...settings.repositories.sdk,
        base: "stable",
        checks: ["ci"],
        landing: "human",
      },
    },
  };
  let recorded = false;
  c.edits = (completed) => {
    assert.deepEqual([...completed].sort(), [
      "design",
      "fixtures",
      "generate",
      "release",
    ]);
    assert.equal(c.manual.release.at, now);
    return recorded
      ? []
      : [{ path: "specs/mapping.md", mode: "100644", content: "final" }];
  };
  hub.lostIssue = true;
  assert.throws(() => runPass(c, true), /lost issue/);
  const first = runPass(c, true);
  assert.deepEqual(
    first.assignments.map((a) => a.task),
    ["design"],
  );
  // IS1.1: the spec issue is the epic's only issue.
  assert.equal(hub.tickets.length, 1);
  assert.equal(first.publication?.authorized, false);
  const other = { ...c, session: "two" };
  assert.deepEqual(runPass(other, true).assignments, []);
  assert.equal(runPass(other, false).rows[1].phase.kind, "prerequisites");
  hub.pulls.set(
    branch("design"),
    pull("design", {
      merged: now,
      contained: true,
      commit: "merged-design",
      missing: ["test"],
    }),
  );
  assert.equal(runPass(other, true).rows[0].phase.kind, "conflict");
  hub.pulls.get(branch("design"))!.missing = [];
  const next = runPass(other, true);
  assert.match(hub.tickets[0].body!, /- \[x\] `design`/);
  assert.equal(next.progress, undefined);
  assert.deepEqual(
    next.assignments.map((a) => a.task),
    ["generate", "fixtures"],
  );
  assert.equal(next.assignments[0].prerequisites[0].commit, "merged-design");
  for (const a of next.assignments) hub.pulls.set(a.branch, pull(a.task));
  hub.branches.set("stable", "stable-base");
  const finalPull = pull("integrate", { head: "base", missing: ["ci"] });
  hub.pulls.set("main", finalPull);
  runPass(other, true);
  assert.equal(runPass(other, true).waits[0].phase.kind, "checks");
  const overdue = runPass({ ...other, now: "2026-01-01T13:00:00.000Z" }, true);
  assert.equal(overdue.waits[0].notice, "checks stalled");
  assert.match(hub.notices[0].body, /integrate test\/sdk:stable/);
  Object.assign(finalPull, {
    missing: [],
    contained: true,
    merged: now,
    commit: "integrated",
  });
  assert.equal(runPass(other, true).rows.at(-1)?.phase.kind, "manual");
  c.plan.tasks.at(-1)!.checked = true;
  c.manual.release = {
    task: "release",
    repository: slug,
    url: `https://github.com/${slug}/pull/12`,
    head: "sign",
    commit: "sign",
    at: "2025-12-31T12:00:00Z",
  };
  const premature = runPass(c, true);
  assert.equal(premature.publication?.authorized, false);
  assert.equal(premature.rows.at(-1)?.phase.kind, "manual");
  c.manual.release.at = now;
  const url = `https://github.com/${slug}/pull/13`,
    list = hub.list.bind(hub),
    api = hub.api.bind(hub);
  let progressBranch: string | undefined;
  hub.list = <T>(path: string) => {
    if (path.includes("/pulls?state=open&base=")) return [];
    if (path.includes("/pulls?state=all&head=") && recorded)
      return [
        {
          head: { ref: progressBranch, repo: { full_name: slug } },
          base: { ref: "main" },
          state: "closed",
          merged_at: now,
          merge_commit_sha: c.tip,
          html_url: url,
        },
      ] as T[];
    return list<T>(path);
  };
  hub.api = <T>(path: string, method?: string, body?: unknown) => {
    if (method === "POST" && path.endsWith("/git/trees"))
      return { sha: "final-tree" } as T;
    if (method === "POST" && path.endsWith("/pulls")) {
      assert.equal(progressBranch, undefined);
      progressBranch = (body as { head: string }).head;
      return { html_url: url } as T;
    }
    return api<T>(path, method, body);
  };
  const final = runPass(c, false);
  assert.equal(final.progress?.state, "pending");
  assert.equal(final.done, false);
  assert.deepEqual(runPass(c, true).progress, { state: "review", url });
  assert.ok(progressBranch);
  assert.equal(hub.tickets[0].state, "open");
  recorded = true;
  assert.equal(runPass(c, true).done, true);
  assert.ok(hub.tickets.every((t) => t.state === "closed"));
  assert.equal(runPass(c, false).done, true);
});

test("lost dispatch is looked up and bound once; a lease timeout cannot replace the run", () => {
  const { c } = setup();
  let count = 0;
  delete c.session;
  c.worker = {
    call(op) {
      if (op === "dispatch") {
        count++;
        throw Error("lost dispatch reply");
      }
      return { state: "accepted", id: "original" };
    },
  };
  assert.equal(runPass(c, true).rows[0].phase.kind, "dispatch-unknown");
  c.now = "2026-01-03T12:00:00.000Z";
  assert.equal(runPass(c, true).rows[0].phase.kind, "running");
  assert.equal(count, 1);
  assert.equal(c.ledger.read().state.tasks.design.attempt?.run, "original");
});

test("handoff recovers a checked legacy task after its claim branch was cleaned up", () => {
  const { c, hub } = setup();
  c.plan.tasks[0].checked = true;
  hub.pulls.set(
    branch("design"),
    pull("design", { merged: now, contained: true, commit: "landed" }),
  );
  const pass = runPass(c, true);
  assert.equal(pass.rows[0].artifact?.commit, "landed");
  assert.ok(
    pass.assignments.every((a) => a.prerequisites[0].commit === "landed"),
  );
  assert.equal(hub.ref(slug, branch("design")), null);
});

test("a claim whose PR merged before a policy change is verified under the current policy", () => {
  const claimed = () => {
    const { c, hub } = setup();
    assert.deepEqual(
      runPass(c, true).assignments.map((a) => a.task),
      ["design"],
    );
    // The fixture PR has no approving review, so only reviews: 0 verifies it.
    const observe = hub.observe.bind(hub);
    hub.observe = (d, b, start, binding) => {
      const p = observe(d, b, start, binding);
      return p && { ...p, reviewed: d.reviews === 0 };
    };
    const changed = (design: Partial<Destination>) => ({
      ...c,
      policy: { ...settings, tasks: { design } },
    });
    return { c, hub, changed };
  };
  const landed = (over: Partial<PullFact> = {}) =>
    pull("design", {
      merged: now,
      contained: true,
      commit: "merged-design",
      open: false,
      ...over,
    });
  const reconcile = "Reconcile the changed assignment with its existing claim.";

  // Merged PR, then the policy dropped the review: recorded as landed, dependents released.
  {
    const { c, hub, changed } = claimed();
    hub.pulls.set(branch("design"), landed());
    assert.equal(runPass(c, false).rows[0].phase.kind, "conflict");
    assertLanded(c, changed({ landing: "auto", method: "squash" }));
  }
  // Deleted claim branch: the merged PR is still found by its head name.
  {
    const { c, hub, changed } = claimed();
    hub.branches.delete(branch("design"));
    hub.pulls.set(branch("design"), landed());
    const pass = runPass(changed({ landing: "auto" }), true);
    assert.equal(pass.rows[0].phase.kind, "done");
    assert.equal(pass.rows[0].artifact?.commit, "merged-design");
    assert.equal(
      c.ledger.read().state.tasks.design.finished?.commit,
      "merged-design",
    );
  }
  // Merged PR that fails the current checks is not recorded as landed.
  {
    const { c, hub, changed } = claimed();
    hub.pulls.set(branch("design"), landed({ failed: ["test"] }));
    const pass = runPass(changed({ landing: "auto" }), true);
    assert.equal(pass.rows[0].phase.kind, "conflict");
    assert.equal(pass.rows[0].artifact, undefined);
    assert.equal(c.ledger.read().state.tasks.design.finished, undefined);
  }
  // No PR, an open PR, or a merged PR on another repository still waits for reconciliation.
  {
    const { hub, changed } = claimed();
    const current = changed({ landing: "auto" });
    assert.equal(runPass(current, true).rows[0].phase.next, reconcile);
    hub.pulls.set(branch("design"), pull("design"));
    assert.equal(runPass(current, true).rows[0].phase.next, reconcile);
    hub.pulls.set(branch("design"), landed());
    const moved = changed({
      landing: "auto",
      repository: "test/other",
      shareTaskText: true,
    });
    assert.equal(runPass(moved, true).rows[0].phase.next, reconcile);
  }
});

test("a claim whose branch was deleted after its PR merged is recovered from its lease", () => {
  const release =
    "Inspect the existing claim and obtain an explicit release from its owner.";
  // The journal lost the claim; only its lease remains and its branch is gone.
  const orphan = (over: { title?: string; squash?: boolean } = {}) => {
    const { c, hub } = setup();
    const design = c.plan.tasks[0];
    hub.commits.set("lease-1", {
      sha: "lease-1",
      tree: { sha: "tree" },
      parents: [{ sha: "base" }],
      message: [
        "Lease mapping/design generation 1",
        "",
        "Start: base",
        `Task: ${over.title ?? design.title}`,
        ...design.acceptance.map((v) => `Done: ${v}`),
      ].join("\n"),
    });
    hub.branches.set("avoozl-lease/mapping/design/1", "lease-1");
    if (over.squash)
      c.policy = { ...settings, tasks: { design: { method: "squash" } } };
    return { c, hub };
  };
  const landed = landedPull;
  const kind = (c: Context) => runPass(c, true).rows[0].phase;

  // A verified merged PR lands the task and releases its dependents.
  {
    const { c, hub } = orphan();
    hub.pulls.set(branch("design"), landed());
    assertLanded(c);
  }
  // A squash merge whose head missed the base verifies by its merge commit's checks.
  {
    const { c, hub } = orphan({ squash: true });
    hub.pulls.set(branch("design"), landed({ incorporated: false }));
    hub.pushed.set("merged-design", { failed: [], missing: [] });
    const pass = runPass(c, true);
    assert.equal(pass.rows[0].phase.kind, "done");
    assert.deepEqual(
      pass.rows[0].artifact?.checks?.map((x) => x.head),
      ["merged-design"],
    );
  }
  // The same squash merge with a failed or missing check on its merge commit does not.
  for (const result of [
    { failed: ["test"], missing: [] },
    { failed: [], missing: ["test"] },
  ]) {
    const { c, hub } = orphan({ squash: true });
    hub.pulls.set(branch("design"), landed({ incorporated: false }));
    hub.pushed.set("merged-design", result);
    assert.equal(kind(c).next, release);
    assert.equal(c.ledger.read().state.tasks.design.finished, undefined);
  }
  // A merge-method destination keeps requiring the base update.
  {
    const { c, hub } = orphan();
    hub.pulls.set(branch("design"), landed({ incorporated: false }));
    hub.pushed.set("merged-design", { failed: [], missing: [] });
    assert.equal(kind(c).next, release);
  }
  // A merged head that does not extend the lease start, or adds nothing to it.
  for (const head of ["unrelated", "base"]) {
    const { c, hub } = orphan({ squash: true });
    hub.unrelated.add("unrelated");
    hub.pulls.set(branch("design"), landed({ head, incorporated: false }));
    hub.pushed.set("merged-design", { failed: [], missing: [] });
    assert.equal(kind(c).next, release);
  }
  // A failed PR check, a lease for other task text, no PR, or a closed unmerged PR still needs a release.
  {
    const { c, hub } = orphan();
    hub.pulls.set(branch("design"), landed({ failed: ["test"] }));
    assert.equal(kind(c).next, release);
  }
  {
    const { c, hub } = orphan({ title: "Another task" });
    hub.pulls.set(branch("design"), landed());
    assert.equal(kind(c).next, release);
  }
  {
    const { c, hub } = orphan();
    assert.equal(kind(c).next, release);
    hub.pulls.set(branch("design"), pull("design", { open: false }));
    assert.equal(kind(c).next, release);
    assert.equal(c.ledger.read().state.tasks.design.finished, undefined);
  }
});

test("a bound claim's squash merge that missed the base verifies by its merge commit's checks", () => {
  const { c, hub } = setup();
  c.policy = {
    ...settings,
    tasks: { design: { method: "squash", landing: "auto" } },
  };
  runPass(c, true);
  const pr = landedPull({ incorporated: false });
  hub.pulls.set(branch("design"), pr);
  assert.equal(runPass(c, true).rows[0].phase.kind, "conflict");
  hub.pushed.set("merged-design", { failed: [], missing: [] });
  assert.equal(runPass(c, true).rows[0].phase.kind, "done");
});

/** The design task landed as merged-design and released its dependents. */
function assertLanded(c: Context, current = c) {
  const pass = runPass(current, true);
  assert.equal(pass.rows[0].phase.kind, "done");
  assert.equal(pass.rows[0].artifact?.commit, "merged-design");
  assert.deepEqual(
    pass.assignments.map((a) => a.task),
    ["generate", "fixtures"],
  );
  assert.equal(
    c.ledger.read().state.tasks.design.finished?.commit,
    "merged-design",
  );
  assert.equal(runPass(current, false).rows[0].phase.kind, "done");
}

function landedPull(over: Partial<PullFact> = {}) {
  return pull("design", {
    merged: now,
    contained: true,
    commit: "merged-design",
    open: false,
    ...over,
  });
}

test("resume ignores a landed task's leftover lease but not a live foreign one", () => {
  const leftover = (hub: Forge) => {
    hub.commits.set("lease-1", {
      sha: "lease-1",
      tree: { sha: "tree" },
      parents: [{ sha: "base" }],
      message: "Lease mapping/design generation 1\n\nStart: base",
    });
    hub.branches.set("avoozl-lease/mapping/design/1", "lease-1");
  };
  // The landed task's unreleased lease from another holder does not block.
  {
    const { c, hub } = setup();
    c.policy = { ...settings, tasks: { design: { landing: "auto" } } };
    runPass(c, true);
    hub.pulls.set(branch("design"), landedPull());
    assertLanded(c);
    // A pre-IS4 claim: only the lease records it, and the journal holds none.
    const design = c.ledger.read().state.tasks.design;
    hub.comments = hub.comments.filter(
      (m) => !(m.issue === design.issue && m.body.includes("avoozl:claim")),
    );
    const snap = c.ledger.read(),
      state = structuredClone(snap.state);
    delete state.tasks.design.attempt;
    c.ledger.save(snap, state);
    leftover(hub);
    handoff(c, "pause");
    const row = handoff(c, "resume").tasks[0];
    assert.equal(row.lease?.released, false);
    assert.equal(row.foreign, false);
    assert.equal(c.ledger.read().state.paused, false);
  }
  // The same lease on a task that has not landed still blocks.
  {
    const { c, hub } = setup();
    runPass({ ...c, session: undefined }, true);
    leftover(hub);
    handoff(c, "pause");
    assert.throws(() => handoff(c, "resume"), /foreign leases/);
    assert.equal(c.ledger.read().state.paused, true);
  }
});

test("a spec revision keeps landed tasks done and claims whose own task text is unchanged", () => {
  const reconcile = "Reconcile the changed assignment with its existing claim.";
  // The owner merges a new spec revision that rewrites one task line.
  const revise = (c: Context, from: string, to: string) => {
    const next = {
      ...folder,
      files: { "mapping.md": markdown.replace(from, to) },
    };
    assert.notEqual(revision(next), revision(folder));
    return {
      ...c,
      plan: compile(next.name, [next]),
      approvals: {
        mapping: {
          ...c.approvals.mapping!,
          sha: "revised",
          revision: revision(next),
        },
      },
    };
  };
  const row = (p: ReturnType<typeof runPass>, id: string) =>
    p.rows.find((r) => r.task === id)!;

  // A landed task whose own text is unchanged stays done when the revision
  // rewrites another task, and the in-flight claims of unchanged tasks are
  // kept. test/revision-reopen.test.ts covers a landed task's changed text.
  {
    const { c, hub } = setup();
    c.policy = { ...settings, tasks: { design: { landing: "auto" } } };
    runPass(c, true);
    hub.pulls.set(branch("design"), landedPull());
    assertLanded(c);
    const claimed = c.ledger.read().state.tasks.generate.attempt!;
    const later = revise(c, "Fixtures compile.", "Fixtures compile on CI.");
    for (const write of [true, false]) {
      const pass = runPass(later, write);
      assert.equal(row(pass, "design").phase.kind, "done");
      assert.equal(row(pass, "design").artifact?.commit, "merged-design");
      assert.notEqual(row(pass, "generate").phase.next, reconcile);
      assert.equal(
        row(pass, "generate").claim?.attempt,
        claimed.assignment.attempt,
      );
    }
    assert.equal(
      c.ledger.read().state.tasks.design.finished?.commit,
      "merged-design",
    );
  }
  // An in-flight claim whose own text is unchanged keeps its claim.
  {
    const { c } = setup();
    runPass(c, true);
    const claimed = c.ledger.read().state.tasks.design.attempt!;
    const later = revise(c, "Fixtures compile.", "Fixtures compile on CI.");
    const pass = runPass(later, true);
    assert.notEqual(row(pass, "design").phase.kind, "approval");
    assert.equal(
      row(pass, "design").claim?.attempt,
      claimed.assignment.attempt,
    );
    assert.equal(
      c.ledger.read().state.tasks.design.attempt?.assignment.attempt,
      claimed.assignment.attempt,
    );
    // The same claim moved to another repository is still reconciled.
    const moved = {
      ...later,
      policy: {
        ...settings,
        tasks: { design: { repository: "test/other", shareTaskText: true } },
      },
    };
    assert.equal(row(runPass(moved, true), "design").phase.next, reconcile);
  }
  // An in-flight claim whose own text changed after it pushed work, on its
  // branch or in an open PR, is reconciled first.
  for (const pushed of ["branch", "pull"] as const) {
    const { c, hub } = setup();
    runPass(c, true);
    hub.ahead.add("work");
    if (pushed === "branch") hub.branches.set(branch("design"), "work");
    else hub.pulls.set(branch("design"), pull("design", { head: "work" }));
    const later = revise(c, "Review the mapping.", "Review it twice.");
    assert.equal(row(runPass(later, true), "design").phase.next, reconcile);
    assert.ok(c.ledger.read().state.tasks.design.attempt);
  }
  // One with no pushed work takes the new text with no person step: a
  // writing pass releases its claim and claims the task again on its branch.
  {
    const { c, hub } = setup();
    runPass(c, true);
    const old = c.ledger.read().state.tasks.design.attempt!;
    hub.branches.set(branch("design"), old.assignment.start);
    hub.commits.set("moved", {
      sha: "moved",
      tree: { sha: "tree" },
      parents: [{ sha: "base" }],
      message: "Move main",
    });
    hub.branches.set("main", "moved");
    const later = {
      ...revise(c, "Review the mapping.", "Review it twice."),
      tip: "moved",
    };
    const read = row(runPass(later, false), "design").phase;
    assert.equal(read.kind, "ready");
    assert.equal(c.ledger.read().state.tasks.design.attempt?.claim, old.claim);
    const pass = runPass(later, true);
    assert.notEqual(row(pass, "design").phase.kind, "approval");
    assert.ok(
      pass.actions.includes("Released design for its changed task text"),
    );
    const now = c.ledger.read().state.tasks.design.attempt!;
    assert.notEqual(now.assignment.attempt, old.assignment.attempt);
    assert.equal(now.assignment.branch, old.assignment.branch);
    assert.equal(now.assignment.start, "moved");
    assert.equal(now.assignment.generation, 2);
    assert.equal(hub.ref("", branch("design")), "moved");
    assert.equal(claimedText(hub, "", now), taskText(later.plan.tasks[0]));
    const site = { specIssue: now.assignment.specIssue, task: "design" };
    assert.equal(claimsOf(hub, "", site).current?.id, now.claim);
    assert.equal(
      hub.comments.filter((m) => m.body.includes("for its changed task text"))
        .length,
      1,
    );
    assert.notEqual(row(runPass(later, true), "design").phase.next, reconcile);
  }
  // A claim made under a lease ref compares the task text its lease records.
  for (const [from, to, kept] of [
    ["Fixtures compile.", "Fixtures compile on CI.", true],
    ["Review the mapping.", "Review it twice.", false],
  ] as const) {
    const { c, hub } = setup();
    const design = c.plan.tasks[0];
    runPass(c, true);
    const lease = "avoozl-lease/mapping/design/1";
    hub.commits.set("lease-1", {
      sha: "lease-1",
      tree: { sha: "tree" },
      parents: [{ sha: "base" }],
      message: [
        "Lease mapping/design generation 1",
        "",
        "Start: base",
        `Task: ${design.title}`,
        ...design.acceptance.map((v) => `Done: ${v}`),
      ].join("\n"),
    });
    hub.branches.set(lease, "lease-1");
    hub.comments = hub.comments.filter((m) => !m.body.includes("avoozl:claim"));
    const snap = c.ledger.read(),
      legacy = structuredClone(snap.state),
      attempt = legacy.tasks.design.attempt!;
    delete attempt.claim;
    delete attempt.assignment.generation;
    attempt.assignment.lease = lease;
    attempt.leaseSha = "lease-1";
    c.ledger.save(snap, legacy);
    const next = row(runPass(revise(c, from, to), true), "design").phase;
    assert.equal(next.next === reconcile, !kept);
    if (kept) assert.notEqual(next.kind, "conflict");
    if (kept) continue;
    // Its owner releases the lease with no task branch, once, and the
    // changed task is claimed again for its new text.
    const later = revise(c, from, to);
    hub.branches.delete(branch("design"));
    handoff(later, "pause");
    const freed = handoff(later, "release").tasks[0];
    assert.equal(freed.lease?.released, true);
    const released = hub.ref("", lease);
    assert.notEqual(released, "lease-1");
    assert.equal(handoff(later, "release").tasks[0].lease?.released, true);
    assert.equal(hub.ref("", lease), released);
    handoff(later, "resume");
    const again = row(runPass(later, true), "design");
    assert.notEqual(again.phase.kind, "approval");
    assert.notEqual(again.claim?.attempt, attempt.assignment.attempt);
    assert.equal(
      claimedText(hub, "", c.ledger.read().state.tasks.design.attempt!),
      taskText(later.plan.tasks[0]),
    );
  }
  // Its owner released a claim whose branch is kept, then the revision
  // rewrote the task. The claim is never read as foreign: an empty branch is
  // resumed, and a branch with work is left alone for a new one.
  for (const work of [false, true]) {
    const { c, hub } = setup();
    const a = runPass(c, true).assignments[0];
    // The revision lands on main after the kept branch's start.
    hub.commits.set("base-2", {
      sha: "base-2",
      tree: { sha: "tree" },
      parents: [{ sha: "base" }],
      message: "",
    });
    hub.branches.set("main", "base-2");
    if (work) {
      hub.branches.set(a.branch, "old-work");
      hub.unrelated.add("base-2");
    }
    handoff(c, "pause");
    assert.equal(handoff(c, "release").tasks[0].claim?.released, true);
    const later = {
      ...revise(c, "Review the mapping.", "Review it twice."),
      tip: "base-2",
    };
    handoff(later, "resume");
    const pass = runPass(later, true);
    assert.notEqual(row(pass, "design").phase.kind, "conflict");
    const next = c.ledger.read().state.tasks.design.attempt!.assignment;
    assert.equal(next.generation, 2);
    assert.equal(
      claimedText(hub, "", c.ledger.read().state.tasks.design.attempt!),
      taskText(later.plan.tasks[0]),
    );
    assert.equal(next.start, "base-2");
    assert.equal(next.existingHead, undefined);
    assert.equal(hub.ref(slug, next.branch), "base-2");
    if (work) {
      assert.equal(next.branch, `${a.branch}-2`);
      assert.equal(hub.ref(slug, a.branch), "old-work");
    } else assert.equal(next.branch, a.branch);
    // The claim names its branch, so a later claim finds it.
    assert.equal(claimsOf(hub, slug, next).current?.branch, next.branch);
    // The next pass keeps the new claim.
    assert.notEqual(row(runPass(later, true), "design").phase.kind, "conflict");
  }
  // A kept branch whose claim was never released still conflicts.
  {
    const { c, hub } = setup();
    const a = runPass(c, true).assignments[0];
    hub.branches.set(a.branch, "base");
    handoff(c, "pause");
    const snap = c.ledger.read(),
      lost = structuredClone(snap.state);
    delete lost.tasks.design.attempt;
    lost.paused = false;
    c.ledger.save(snap, lost);
    const later = revise(c, "Review the mapping.", "Review it twice.");
    assert.equal(row(runPass(later, true), "design").phase.kind, "conflict");
  }
});

test("explicit non-start allows one retry after ten minutes and never restarts on unknown", () => {
  const { c } = setup();
  delete c.session;
  let sends = 0;
  let lookup: "unknown" | "not-started" = "unknown";
  c.worker = {
    call(op) {
      if (op === "dispatch") {
        sends++;
        return { state: "unknown" };
      }
      return { state: lookup };
    },
  };
  runPass(c, true);
  c.now = "2026-01-01T12:10:00Z";
  runPass(c, true);
  assert.equal(sends, 1);
  lookup = "not-started";
  runPass(c, true);
  assert.equal(sends, 2);
  c.now = "2026-01-01T14:10:00Z";
  runPass(c, true);
  assert.equal(sends, 2);
});

test("a paused local session releases the recorded lease and the next owner resumes the same branch", () => {
  const { c, hub } = setup();
  const a = runPass(c, true).assignments[0];
  hub.branches.set(a.branch, "base");
  handoff(c, "pause");
  assert.deepEqual(runPass({ ...c, session: "other" }, true).assignments, []);
  assert.equal(handoff(c, "release").tasks[0].claim?.released, true);
  hub.tickets[0].assignees = [{ login: "other" }];
  hub.tickets[0].labels = [{ name: "avoozl:stopped" }];
  assert.throws(() => handoff(c, "resume"), /stop labels/);
  hub.tickets[0].labels = [];
  handoff(c, "resume");
  const next = runPass({ ...c, login: "other", session: "other" }, true)
    .assignments[0];
  assert.equal(next.branch, a.branch);
  assert.equal(next.start, a.start);
  assert.notEqual(next.attempt, a.attempt);
  // IS5.3: the release names generation 1 and the next claim takes 2, both
  // on the spec issue.
  assert.equal(next.generation, 2);
  assert.equal(next.lease, undefined);
  assert.equal(next.issue, undefined);
  assert.equal(
    hub.claimComments().length,
    hub.claimComments(next.specIssue).length,
  );
  assert.deepEqual(
    hub
      .claimComments(next.specIssue)
      .map((m) => parseState<{ generation: number }>(m.body, "claim")),
    [
      {
        task: "design",
        generation: 1,
        session: "one",
        attempt: a.attempt,
        start: a.start,
        text: taskText(a),
        branch: a.branch,
      },
      {
        task: "design",
        generation: 2,
        session: "other",
        attempt: next.attempt,
        start: a.start,
        text: taskText(a),
        branch: a.branch,
      },
    ],
  );
  assert.equal(
    hub.comments.filter((m) => m.body.includes("<!-- avoozl:release ")).length,
    1,
  );
});

test("a re-claimed task ignores the earlier claim's merged PR on the same branch", () => {
  const { c, hub } = setup();
  const a = runPass(c, true).assignments[0];
  // Generation 1 merged its PR, then its branch was deleted and released.
  hub.unrelated.add("old-head");
  hub.pulls.set(a.branch, landedPull({ head: "old-head" }));
  hub.branches.delete(a.branch);
  handoff(c, "pause");
  assert.equal(handoff(c, "release").tasks[0].claim?.released, true);
  handoff(c, "resume");
  const report = runPass(c, true);
  const row = report.rows.find((r) => r.task === "design")!;
  assert.notEqual(row.phase.kind, "conflict");
  assert.equal(c.ledger.read().state.tasks.design.finished, undefined);
  const [next] = report.assignments;
  assert.equal(next.task, "design");
  assert.equal(next.branch, a.branch);
  assert.equal(next.start, "base");
  assert.equal(hub.ref(slug, a.branch), "base");
  assert.equal(next.generation, 2);
  // The new claim's own PR is still found.
  hub.pulls.set(a.branch, pull("design", { head: "new-head" }));
  const found = runPass(c, true).rows.find((r) => r.task === "design")!;
  assert.equal(found.phase.head, "new-head");
  assert.equal(found.pullUrl, `https://github.com/${slug}/pull/11`);
});

test("a closed task PR follows its rebuild on a -n branch from the same claim", () => {
  const closed = pull("design", { open: false, head: "closed-head" }),
    numbered = (n: number, over: Partial<PullFact> = {}) =>
      pull("design", {
        number: n,
        url: `https://github.com/${slug}/pull/${n}`,
        head: `rebuilt-${n}`,
        ...over,
      });
  // With no rebuild the closed PR stays a conflict.
  {
    const { c, hub } = setup();
    const a = runPass(c, true).assignments[0];
    hub.pulls.set(a.branch, closed);
    hub.pulls.set(`${a.branch}-2`, numbered(12, { open: false }));
    const row = runPass(c, true).rows[0];
    assert.equal(row.phase.kind, "conflict");
    assert.equal(row.phase.next, "Inspect the closed, unmerged PR.");
  }
  // One open rebuild is the task's PR; a second leaves the task in conflict.
  {
    const { c, hub } = setup();
    const a = runPass(c, true).assignments[0];
    hub.pulls.set(a.branch, closed);
    hub.pulls.set(`${a.branch}-2`, numbered(12, { open: false }));
    hub.pulls.set(`${a.branch}-3`, numbered(13));
    const row = runPass(c, true).rows[0];
    assert.notEqual(row.phase.kind, "conflict");
    assert.equal(row.phase.head, "rebuilt-13");
    assert.equal(row.pullUrl, `https://github.com/${slug}/pull/13`);
    hub.pulls.set(`${a.branch}-4`, numbered(14));
    const two = runPass(c, true).rows[0];
    assert.equal(two.phase.kind, "conflict");
    assert.match(two.phase.next, /pull\/13 and .*pull\/14 each rebuild/);
  }
  // A rebuild that doesn't extend the claim's start is an earlier claim's.
  {
    const { c, hub } = setup();
    const a = runPass(c, true).assignments[0];
    hub.pulls.set(a.branch, closed);
    hub.pulls.set(`${a.branch}-2`, numbered(12));
    hub.unrelated.add("rebuilt-12");
    const row = runPass(c, true).rows[0];
    assert.equal(row.phase.kind, "conflict");
    assert.equal(row.phase.next, "Inspect the closed, unmerged PR.");
  }
  // A merged rebuild lands the task, even beside an open one.
  {
    const { c, hub } = setup();
    c.policy = { ...settings, tasks: { design: { landing: "auto" } } };
    runPass(c, true);
    hub.pulls.set(branch("design"), closed);
    hub.pulls.set(`${branch("design")}-2`, numbered(12));
    hub.pulls.set(`${branch("design")}-3`, landedPull({ number: 13 }));
    assertLanded(c);
  }
});

test("GitHub.rebuilds probes -n branches up to the first without a PR", () => {
  const dest = target(settings, "design", "sdk");
  const pr = (ref: string, state: string, merged: boolean) => ({
    number: 1,
    state,
    merged_at: merged ? now : null,
    head: { ref, sha: "h", repo: { full_name: slug } },
    base: { ref: "main", repo: { full_name: slug } },
  });
  const seen: string[] = [];
  class Api extends GitHub {
    override list<T>(endpoint: string): T[] {
      const ref = decodeURIComponent(endpoint.split("head=")[1]).split(
        /[:&]/,
      )[1];
      seen.push(ref);
      const rows: Record<string, ReturnType<typeof pr>[]> = {
        "task-2": [pr("task-2", "closed", false)],
        "task-3": [pr("task-3", "closed", true)],
        "task-4": [pr("task-4", "open", false)],
        "task-6": [pr("task-6", "open", false)],
      };
      return (rows[ref] ?? []) as T[];
    }
  }
  assert.deepEqual(new Api().rebuilds(dest, "task"), ["task-3", "task-4"]);
  assert.deepEqual(seen, ["task-2", "task-3", "task-4", "task-5"]);
});

test("GitHub.observe skips a PR on the branch whose head does not extend the claim start", () => {
  const dest = target(settings, "design", "sdk");
  const pr = (number: number, sha: string, merged: boolean) => ({
    number,
    state: merged ? "closed" : "open",
    draft: false,
    merged,
    merged_at: merged ? now : null,
    merge_commit_sha: merged ? `merge-${number}` : null,
    head: { ref: "task", sha, repo: { full_name: slug } },
    base: { ref: "main", repo: { full_name: slug } },
    created_at: now,
    user: { login: "worker" },
    merged_by: null,
    html_url: `https://github.com/${slug}/pull/${number}`,
    requested_reviewers: [],
  });
  class Api extends GitHub {
    pulls = [pr(1, "old-head", true), pr(2, "new-head", false)];
    override list<T>(endpoint: string): T[] {
      return (endpoint.includes("/pulls?") ? this.pulls : []) as T[];
    }
    override api<T>(endpoint: string): T {
      const n = Number(endpoint.match(/pulls\/(\d+)$/)?.[1]);
      if (n) return this.pulls.find((p) => p.number === n) as T;
      if (endpoint.includes("/compare/"))
        return {
          status: endpoint.endsWith("...new-head") ? "ahead" : "diverged",
        } as T;
      throw Error(`Unexpected ${endpoint}`);
    }
    override ref() {
      return "start";
    }
    override commit(_repo: string, sha: string) {
      return { sha, tree: { sha: "tree" }, parents: [], message: "" };
    }
    override checks() {
      return {
        runs: [],
        statuses: [],
        sources: [],
        checkEvidence: [],
        missing: [],
        failed: [],
      };
    }
  }
  const hub = new Api();
  assert.equal(hub.observe(dest, "task", "start")?.number, 2);
  hub.pulls = [hub.pulls[0]];
  assert.equal(hub.observe(dest, "task", "start"), null);
  // A lookup that is not for a claim still finds it.
  assert.equal(
    hub.observe(dest, "task", "start", undefined, slug, false)?.number,
    1,
  );
});

test("two sessions claiming one task at once leave one claim comment on the spec issue", () => {
  const { c, hub } = setup();
  const [mine] = runPass(c, true).assignments;
  assert.equal(mine.task, "design");
  assert.equal(mine.generation, 1);
  // Another session read the issue before this claim and posted its own
  // claim for generation 1 just after it, so it stands down.
  const rival = { ...mine, attempt: "rival" };
  hub.post(
    mine.specIssue,
    `<!-- avoozl:claim ${JSON.stringify({ task: "design", generation: 1, session: "two", attempt: "rival" })} -->`,
  );
  const lost = claimTask(hub, slug, rival, "driver", "two");
  assert.ok("holder" in lost && lost.holder.attempt === mine.attempt);
  assert.equal(
    hub.claimComments().length,
    hub.claimComments(mine.specIssue).length,
  );
  assert.deepEqual(
    hub.claimComments(mine.specIssue).map((m) => parseState(m.body, "claim")),
    [
      {
        task: "design",
        generation: 1,
        session: "one",
        attempt: mine.attempt,
        start: mine.start,
        text: taskText(mine),
        branch: mine.branch,
      },
    ],
  );
  assert.equal(runPass(c, true).rows[0].claim?.generation, 1);
});

test("two sessions claiming different tasks of one spec each hold a claim", () => {
  const { c, hub } = setup();
  const [mine] = runPass(c, true).assignments;
  // IS5.2: generations count per task, so another task's generation 1 on
  // the same spec issue is its own claim.
  const other = { ...mine, task: "generate", attempt: "other-task" };
  const won = claimTask(hub, slug, other, "bob", "two");
  assert.ok("claim" in won && won.claim.generation === 1);
  assert.deepEqual(
    hub
      .claimComments(mine.specIssue)
      .map((m) => parseState<{ task: string }>(m.body, "claim")?.task),
    ["design", "generate"],
  );
  assert.equal(runPass(c, true).rows[0].claim?.generation, 1);
  assert.equal(
    runPass(c, true).rows.find((r) => r.task === "design")!.phase.kind,
    "running",
  );
});

test("a session whose claim lands second deletes it and gets no assignment", () => {
  const { c, hub } = setup();
  // Another session posts its claim for generation 1 just before this one.
  hub.beforeComment = (body) => {
    if (!body.includes("<!-- avoozl:claim ")) return;
    hub.beforeComment = undefined;
    hub.post(
      c.ledger.read().state.specIssues.mapping.number!,
      `<!-- avoozl:claim ${JSON.stringify({ task: "design", generation: 1, session: "two", attempt: "rival" })} -->`,
      "bob",
    );
  };
  const report = runPass(c, true);
  assert.deepEqual(report.assignments, []);
  const design = report.rows.find((r) => r.task === "design")!;
  assert.equal(design.phase.kind, "conflict");
  assert.equal(design.claim, undefined);
  const state = c.ledger.read().state;
  assert.equal(state.tasks.design.attempt, undefined);
  assert.deepEqual(
    hub
      .claimComments(state.specIssues.mapping.number)
      .map((m) => parseState<{ attempt: string }>(m.body, "claim")?.attempt),
    ["rival"],
  );
  assert.deepEqual(runPass(c, true).assignments, []);
});

test("a PR on a superseded claim generation doesn't land and no pass creates a lease ref", () => {
  const { c, hub } = setup();
  c.policy = { ...settings, tasks: {} };
  const [work] = runPass(c, true).assignments;
  const pr = pull(work.task);
  hub.pulls.set(work.branch, pr);
  // The holder released generation 1 and another session took generation 2.
  hub.post(
    work.specIssue,
    `<!-- avoozl:release ${JSON.stringify({ task: work.task, generation: 1 })} -->`,
  );
  hub.post(
    work.specIssue,
    `<!-- avoozl:claim ${JSON.stringify({ task: work.task, generation: 2, session: "two", attempt: "next" })} -->`,
  );
  const row = runPass(c, true).rows.find((r) => r.task === work.task)!;
  assert.equal(row.phase.kind, "conflict");
  assert.equal(pr.merged, null);
  assert.deepEqual(
    [...hub.branches.keys()].filter((b) => b.startsWith("avoozl-lease/")),
    [],
  );
});

test("a claim posted on the task issue before IS5 still holds and lands", () => {
  const { c, hub } = setup();
  c.policy = { ...settings, tasks: {} };
  const [work] = runPass(c, true).assignments;
  // Rewrite the claim into its pre-IS5 form: on a task issue saved before
  // IS1, with no task.
  const legacy = hub.openIssue(slug, "Old task issue", "", []).number,
    snap = c.ledger.read(),
    saved = structuredClone(snap.state);
  saved.tasks[work.task].issue = legacy;
  saved.tasks[work.task].attempt!.assignment.issue = legacy;
  c.ledger.save(snap, saved, "base");
  const claim = hub.claimComments(work.specIssue)[0];
  claim.issue = legacy;
  claim.body = claim.body.replace(/"task":"[^"]*",/, "");
  const pr = pull(work.task);
  hub.pulls.set(work.branch, pr);
  const land = { ...c, land: work.task };
  const rival = hub.post(
    legacy,
    `<!-- avoozl:claim ${JSON.stringify({ generation: 1, session: "two", attempt: "rival" })} -->`,
  );
  // A spec issue claim for another task never counts for this one.
  hub.post(
    work.specIssue,
    `<!-- avoozl:release ${JSON.stringify({ task: "generate", generation: 1 })} -->`,
  );
  assert.equal(
    runPass(land, true).rows.find((r) => r.task === work.task)!.claim
      ?.generation,
    1,
  );
  assert.ok(pr.merged);
  assert.ok(hub.comments.includes(rival));
});

test("a claim made under a lease ref still verifies and lands, and a newer lease stops it", () => {
  const { c, hub } = setup();
  c.policy = { ...settings, tasks: {} };
  const [work] = runPass(c, true).assignments;
  // Rewrite the claim into its pre-IS4 form: a lease ref and no comment.
  const lease = `avoozl-lease/mapping/${work.task}/1`;
  hub.commits.set("lease-1", {
    sha: "lease-1",
    tree: { sha: "tree" },
    parents: [{ sha: "base" }],
    message: `Lease mapping/${work.task} generation 1`,
  });
  hub.branches.set(lease, "lease-1");
  hub.comments = hub.comments.filter((m) => !m.body.includes("avoozl:claim"));
  const snap = c.ledger.read(),
    legacy = structuredClone(snap.state),
    attempt = legacy.tasks[work.task].attempt!;
  delete attempt.claim;
  delete attempt.assignment.generation;
  attempt.assignment.lease = lease;
  attempt.leaseSha = "lease-1";
  c.ledger.save(snap, legacy);
  const pr = pull(work.task);
  hub.pulls.set(work.branch, pr);
  const land = { ...c, land: work.task };
  hub.branches.set(`avoozl-lease/mapping/${work.task}/2`, "lease-1");
  assert.equal(
    runPass(land, true).rows.find((r) => r.task === work.task)!.phase.kind,
    "conflict",
  );
  assert.equal(pr.merged, null);
  hub.branches.delete(`avoozl-lease/mapping/${work.task}/2`);
  assert.equal(
    runPass(land, true).rows.find((r) => r.task === work.task)!.claim
      ?.generation,
    1,
  );
  assert.ok(pr.merged);
  assert.equal(hub.claimComments().length, 0);
});

test("personal GitHub writers pick up scoped work and equal session names stay separate", () => {
  const { c, hub } = setup();
  c.policy = { ...settings, runner: "", unattended: false };
  c.login = "alice";
  c.mine = true;
  // IS5.5: `--mine` skips a spec whose issue isn't assigned to the login.
  assert.deepEqual(runPass(c, true).assignments, []);
  hub.tickets[0].assignees = [{ login: "Bob" }];
  const bob = { ...c, login: "bob" };
  assert.deepEqual(
    runPass({ ...bob, destination: "team/other" }, true).assignments,
    [],
  );
  assert.deepEqual(runPass({ ...c, mine: false }, true).assignments, []);
  const [work] = runPass(bob, true).assignments;
  assert.equal(work.task, "design");
  assert.equal(runPass(c, false).rows[0].claim?.actor, "bob");
  assert.deepEqual(runPass(c, true).assignments, []);
  handoff(bob, "pause");
  assert.equal(handoff(c, "release").tasks[0].claim?.released, false);
  assert.equal(handoff(bob, "release").tasks[0].claim?.released, true);
});

test("local pickup checks repository access and managed mode checks its service identity", () => {
  const { c, hub } = setup();
  hub.writer = () => false;
  assert.throws(() => runPass({ ...c, login: "reader" }, true), /write access/);
  assert.throws(
    () =>
      runPass(
        {
          ...c,
          login: "writer",
          session: undefined,
          worker: {
            call: () => {
              throw Error("unexpected");
            },
          },
        },
        true,
      ),
    /managed operations/i,
  );
  assert.equal(c.ledger.read().sha, null);
});
