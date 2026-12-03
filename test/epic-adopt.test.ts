import { test } from "node:test";
import assert from "node:assert/strict";
import { GitHub } from "../src/github.ts";
import { target } from "../src/policy.ts";
import { runPass } from "../src/pass.ts";
import { parseState } from "../src/state.ts";
import { closedIssues, taskBranch } from "../src/adopt.ts";
import { slug, settings, setup, pull, branch } from "./epic-fixtures.ts";

// IS6: a PR from the task's branch becomes its work.
function adopting(template?: string) {
  const { c, hub } = setup();
  c.policy = {
    ...settings,
    tasks: {},
    repositories: {
      sdk: {
        ...settings.repositories.sdk,
        ...(template ? { branch: template } : {}),
      },
    },
  };
  const open = (number: number, ref: string, author: string, repo = slug) => ({
    number,
    url: `https://github.com/${slug}/pull/${number}`,
    repo,
    branch: ref,
    head: `head-${number}`,
    author,
  });
  return { c, hub, open };
}

test("a PR from bob/design under {login}/{task} becomes the task's work and lands after normal verification", () => {
  const { c, hub, open } = adopting("{login}/{task}");
  hub.open = [open(34, "bob/design", "bob"), open(35, "bob/notes", "bob")];
  const pr = pull("design", {
    number: 34,
    url: hub.open[0].url,
    head: "head-34",
    author: "bob",
    missing: ["test"],
  });
  hub.pulls.set("bob/design", pr);
  const first = runPass(c, true);
  const row = first.rows.find((r) => r.task === "design")!;
  assert.equal(row.phase.kind, "checks");
  assert.equal(row.claim?.branch, "bob/design");
  assert.equal(row.claim?.actor, "bob");
  assert.ok(first.actions.includes("Adopted PR #34 for design"));
  assert.deepEqual(first.assignments, []);
  // IS6.2: the claim names the author and no session.
  const specIssue = c.ledger.read().state.specIssues.mapping.number!;
  const claims = hub
    .claimComments(specIssue)
    .map((m) => parseState<Record<string, unknown>>(m.body, "claim")!);
  assert.equal(claims.length, 1);
  assert.equal(claims[0].login, "bob");
  assert.equal(claims[0].session, undefined);
  assert.equal(claims[0].generation, 1);
  // IS6.5: the start is the PR's merge base with the destination base.
  const attempt = c.ledger.read().state.tasks.design.attempt!;
  assert.equal(attempt.host, "adopted");
  assert.equal(attempt.assignment.start, "base");
  assert.deepEqual(attempt.published, {
    number: 34,
    repo: slug,
    branch: "bob/design",
    head: "head-34",
  });
  // Bob pushes and checks pass: the same verification lands the new head,
  // and the next pass verifies it.
  Object.assign(pr, { head: "head-34b", missing: [] });
  runPass(c, true);
  assert.ok(pr.merged);
  assert.equal(
    c.ledger.read().state.tasks.design.attempt!.published!.head,
    "head-34b",
  );
  assert.equal(
    runPass(c, true).rows.find((r) => r.task === "design")!.phase.kind,
    "done",
  );
  assert.equal(
    hub
      .claimComments(specIssue)
      .filter(
        (m) => parseState<{ task: string }>(m.body, "claim")?.task === "design",
      ).length,
    1,
  );
});

test("a PR for a task claimed by another login, and two PRs for one task, each show conflict", () => {
  const claimed = adopting();
  const [work] = runPass(claimed.c, true).assignments;
  const own = pull("design");
  claimed.hub.pulls.set(work.branch, own);
  claimed.hub.open = [
    claimed.open(11, work.branch, "driver"),
    claimed.open(34, branch("design"), "bob", "bob/sdk"),
  ];
  const row = runPass(claimed.c, true).rows.find((r) => r.task === "design")!;
  assert.equal(row.phase.kind, "conflict");
  assert.match(row.phase.next, /pull\/34 by @bob/);
  assert.match(row.phase.next, /@driver holds the task with .*pull\/11/);
  assert.equal(own.merged, null);

  const { c, hub, open } = adopting("{login}/{task}");
  hub.open = [open(34, "bob/design", "bob"), open(35, "carol/design", "carol")];
  const twice = runPass(c, true).rows.find((r) => r.task === "design")!;
  assert.equal(twice.phase.kind, "conflict");
  assert.match(twice.phase.next, /pull\/34, .*pull\/35/);
  assert.equal(c.ledger.read().state.tasks.design.attempt, undefined);
  assert.equal(hub.claimComments().length, 0);
});

test("a task the PR author already claimed keeps its claim and adopts the PR", () => {
  const { c, hub, open } = adopting("{login}/{task}");
  // A pass that may claim nothing opens the spec issue.
  runPass({ ...c, policy: { ...c.policy, maxClaims: 0 } }, true);
  const specIssue = c.ledger.read().state.specIssues.mapping.number!;
  const claim = hub.post(
    specIssue,
    `<!-- avoozl:claim ${JSON.stringify({ task: "design", generation: 1, session: "laptop", attempt: "bobs" })} -->`,
    "bob",
  );
  hub.open = [open(34, "bob/design", "bob")];
  hub.pulls.set("bob/design", pull("design", { number: 34, missing: ["x"] }));
  const report = runPass(c, true);
  assert.ok(report.actions.includes(`Adopted ${hub.open[0].url} for design`));
  const attempt = c.ledger.read().state.tasks.design.attempt!;
  assert.equal(attempt.claim, claim.id);
  assert.equal(attempt.session, "laptop");
  assert.equal(attempt.actor, "bob");
  assert.equal(
    hub
      .claimComments(specIssue)
      .filter(
        (m) => parseState<{ task: string }>(m.body, "claim")?.task === "design",
      ).length,
    1,
  );
});

test("a fork PR counts only from a publishedHeads repository", () => {
  const pr = (number: number, repo: string | null, ref = "main") => ({
    number,
    html_url: `https://github.com/${slug}/pull/${number}`,
    head: {
      ref: `bob/design`,
      sha: `head-${number}`,
      repo: repo ? { full_name: repo } : null,
    },
    base: { ref, repo: { full_name: slug } },
    user: { login: "bob" },
  });
  class Api extends GitHub {
    override list<T>(endpoint: string): T[] {
      assert.equal(endpoint, `repos/${slug}/pulls?state=open&base=main`);
      return [
        pr(1, slug),
        pr(2, "bob/sdk"),
        pr(3, "Carol/SDK"),
        pr(4, null),
        pr(5, slug, "other"),
      ] as T[];
    }
  }
  const dest = {
    ...target(settings, "generate", "sdk"),
    publishedHeads: ["carol/sdk"],
  };
  assert.deepEqual(
    new Api().taskPulls(dest).map((p) => p.number),
    [1, 3],
  );
});

test("the PR author owns repairs and base updates on an adopted PR with no session", () => {
  const { c, hub, open } = adopting("{login}/{task}");
  const updates: number[] = [];
  hub.updateBranch = (_repo, number) => updates.push(number);
  hub.open = [open(34, "bob/design", "bob")];
  const pr = pull("design", { number: 34, author: "bob", failed: ["test"] });
  hub.pulls.set("bob/design", pr);
  const failed = runPass(c, true).rows.find((r) => r.task === "design")!;
  assert.equal(failed.phase.kind, "repair");
  assert.equal(failed.phase.owner, "bob");
  assert.equal(c.ledger.read().state.tasks.design.attempt?.repairs, undefined);
  // The runner sends no repair either: it has no session to send it to.
  const runner = { ...c, session: undefined, worker: undefined };
  assert.equal(
    runPass(runner, true).rows.find((r) => r.task === "design")!.phase.owner,
    "bob",
  );
  Object.assign(pr, {
    failed: [],
    incorporated: false,
    behind: true,
    baseHead: "moved-base",
    mergeable: true,
    pending: [],
  });
  const behind = runPass(c, true).rows.find((r) => r.task === "design")!;
  assert.equal(behind.phase.kind, "base-update");
  assert.equal(behind.phase.owner, "bob");
  assert.deepEqual(updates, []);
});

test("merging a task PR leaves the spec issue open", () => {
  const { c, hub } = adopting();
  const [work] = runPass(c, true).assignments;
  const pr = pull("design", { body: `Fixes #${work.specIssue}` });
  hub.pulls.set(work.branch, pr);
  const held = runPass(c, true).rows.find((r) => r.task === "design")!;
  assert.equal(held.phase.kind, "repair");
  assert.match(held.phase.next, new RegExp(`Part of #${work.specIssue}`));
  assert.equal(pr.merged, null);
  // A task issue may still close; the spec issue only gets `Part of`.
  pr.body = `Part of #${work.specIssue}\n\nCloses #${work.issue}`;
  runPass(c, true);
  assert.ok(pr.merged);
  assert.equal(hub.tickets[work.specIssue - 1].state, "open");
});

test("task branch templates and closing keywords match as GitHub reads them", () => {
  const plain = "avoozl/{spec}/{task}";
  assert.ok(taskBranch(plain, "mapping", "design", "avoozl/mapping/design"));
  assert.ok(!taskBranch(plain, "mapping", "design", "avoozl/mapping/designs"));
  assert.ok(!taskBranch(plain, "a.b", "design", "avoozl/aXb/design"));
  const login = "{login}/{task}";
  assert.ok(taskBranch(login, "mapping", "design", "bob/design"));
  assert.ok(!taskBranch(login, "mapping", "design", "bob/x/design"));
  assert.ok(!taskBranch(login, "mapping", "design", "-bob/design"));
  const body = [
    "Resolves: #12",
    "closes other/repo#13",
    `fixed ${slug}#14`,
    `Closes https://github.com/${slug}/issues/15`,
    "Part of #16",
  ].join("\n");
  assert.deepEqual(
    closedIssues(body, slug, slug, [12, 13, 14, 15, 16]),
    [12, 14, 15],
  );
  // In another destination, a bare #12 names the destination's issue.
  assert.deepEqual(
    closedIssues(body, "other/repo", slug, [12, 13, 14, 15]),
    [14, 15],
  );
});
