import { externalWorker, type HostResult } from "../src/host.ts";
import { integrate } from "../src/integration.ts";
import { checkboxEdits } from "../src/progress.ts";
import type { Assignment, Evidence } from "../src/state.ts";
import { handoff } from "../src/handoff.ts";
import { claimTask, claimedText, taskText } from "../src/claims.ts";
import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import {
  mkdtempSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
  rmSync,
} from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { tmpdir } from "node:os";
import { GitHub, GitHubHttpError, type PullFact } from "../src/github.ts";
import { git, loadApproved, mergedEpics } from "../src/source.ts";
import { compile, epicRoots, revision, validate } from "../src/plan.ts";
import {
  expectedPlace,
  readFolders,
  type SpecFolder,
} from "../src/spec/folders.ts";
import { parseSpec } from "../src/spec/parse.ts";
import { linkedReader } from "../src/spec/order.ts";
import { policy, requiredChecks, target } from "../src/policy.ts";
import { runPass, type Context } from "../src/pass.ts";
import { reportLens } from "../src/review.ts";
import {
  Contention,
  Ledger,
  parseState,
  stateBlock,
  stateLimit,
} from "../src/state.ts";
import { heartbeat, performance, performanceNotices } from "../src/health.ts";
import type { Destination } from "../src/policy.ts";
import { StoredField } from "../src/stored.ts";

const slug = "test/sdk",
  now = "2026-01-01T12:00:00.000Z";
const atMinute = (n: number) =>
  new Date(Date.parse(now) + n * 60000).toISOString();
const markdown = [
  "---",
  "repo: sdk",
  "---",
  "# Mapping",
  "## Tasks",
  "- [ ] `design` Define union mapping",
  "  - Review the mapping.",
  "- [ ] `build` Build the mapping (**PARALLEL**)",
  "  - [ ] `generate` Generate unions",
  "    - The generator emits a union.",
  "  - [ ] `fixtures` Write fixtures",
  "    - Fixtures compile.",
  "- [ ] `release` Authorize release (**MANUAL**)",
  "  - The owner signs the release.",
].join("\n");
const folder = {
  name: "mapping",
  exists: true,
  flat: true,
  files: { "mapping.md": markdown },
};
const settings = policy({
  specsPath: "specs",
  specsBranch: "main",
  runner: "driver",
  repositories: {
    sdk: {
      repository: slug,
      base: "main",
      checks: ["test"],
      reviews: 0,
      landing: "auto",
    },
  },
  tasks: { design: { landing: "human", reviews: 1 } },
  unattended: true,
});
type Ticket = NonNullable<ReturnType<GitHub["trackingIssue"]>>;
class Forge extends GitHub {
  branches = new Map([["main", "base"]]);
  commits = new Map([
    [
      "base",
      {
        sha: "base",
        tree: { sha: "tree" },
        parents: [] as { sha: string }[],
        message: "",
      },
    ],
  ]);
  tickets: Ticket[] = [];
  pulls = new Map<string, PullFact>();
  comments: {
    body: string;
    id: number;
    issue: number;
    user: { login: string };
  }[] = [];
  writes = 0;
  get notices() {
    return this.comments.filter((c) => c.body.includes("avoozl-attention"));
  }
  stateComments(issue?: number) {
    return this.comments.filter(
      (c) =>
        c.body.includes("<!-- avoozl:state ") &&
        (issue === undefined || c.issue === issue),
    );
  }
  serial = 0;
  commentSerial = 0;
  poster = "driver";
  /** Runs just before a comment is posted, to interleave another writer. */
  beforeComment?: (body: string) => void;
  /** Posts a comment as another writer. */
  post(issue: number, body: string, login = this.poster) {
    const made = { id: ++this.commentSerial, issue, user: { login }, body };
    this.comments.push(made);
    return made;
  }
  claimComments(issue?: number) {
    return this.comments.filter(
      (c) =>
        c.body.includes("<!-- avoozl:claim ") &&
        (issue === undefined || c.issue === issue),
    );
  }
  lostIssue = false;
  race?: () => void;
  override ref(_repo: string, name: string) {
    return this.branches.get(name) ?? null;
  }
  override commit(_repo: string, sha: string) {
    return this.commits.get(sha)!;
  }
  override newCommit(
    _repo: string,
    tree: string,
    parents: string[],
    message: string,
  ) {
    const sha = String(++this.serial);
    this.commits.set(sha, {
      sha,
      tree: { sha: tree },
      parents: parents.map((sha) => ({ sha })),
      message,
    });
    return sha;
  }
  override createRef(_repo: string, name: string, sha: string) {
    if (this.branches.has(name)) throw Error("HTTP 422");
    this.branches.set(name, sha);
  }
  override api<T>(endpoint: string, method = "GET", input?: unknown): T {
    const prefix = endpoint.split("/git/matching-refs/heads/")[1];
    if (prefix)
      return [...this.branches.entries()]
        .filter(([branch]) => branch.startsWith(prefix))
        .map(([branch, sha]) => ({
          ref: "refs/heads/" + branch,
          object: { sha },
        })) as T;
    if (method === "GET" && /\/issues\/\d+$/.test(endpoint))
      return structuredClone(
        this.tickets[Number(endpoint.split("/").at(-1)) - 1],
      ) as T;
    const body = input as { sha: string; body: string };
    if (endpoint.includes("/git/refs/heads/")) {
      this.race?.();
      const branch = endpoint.split("/git/refs/heads/")[1];
      if (this.commit("", body.sha).parents[0].sha !== this.ref("", branch))
        throw Error("HTTP 422");
      this.branches.set(branch, body.sha);
      return null as T;
    }
    const issue = /\/issues\/(\d+)\/comments$/.exec(endpoint),
      comment = /\/issues\/comments\/(\d+)$/.exec(endpoint),
      found = comment && this.comments.find((c) => c.id === +comment[1]);
    if (issue && method === "POST") {
      this.writes++;
      this.beforeComment?.(body.body);
      return structuredClone(this.post(+issue[1], body.body)) as T;
    }
    const assignees = /\/issues\/(\d+)\/assignees$/.exec(endpoint);
    if (assignees && method === "POST") {
      const t = this.tickets[+assignees[1] - 1];
      for (const login of (input as { assignees: string[] }).assignees)
        if (!t.assignees.some((a) => a.login === login))
          t.assignees.push({ login });
      return structuredClone(t) as T;
    }
    if (found && method === "DELETE") {
      this.comments = this.comments.filter((c) => c !== found);
      return null as T;
    }
    if (found && method === "PATCH") {
      this.writes++;
      found.body = body.body;
      return structuredClone(found) as T;
    }
    if (found) return structuredClone(found) as T;
    throw Error(endpoint);
  }
  reviews: {
    id: number;
    user: { login: string; type: string };
    state: string;
    commit_id: string;
    submitted_at: string;
  }[] = [];
  override list<T>(endpoint: string): T[] {
    if (endpoint.endsWith("/events")) return [];
    if (endpoint.endsWith("/reviews"))
      return structuredClone(this.reviews) as T[];
    const issue = /\/issues\/(\d+)\/comments$/.exec(endpoint);
    if (issue)
      return structuredClone(
        this.comments.filter((c) => c.issue === +issue[1]),
      ) as T[];
    throw Error(endpoint);
  }
  override writer() {
    return true;
  }
  files = new Map<string, string>();
  override file(_repo: string, path: string) {
    return this.files.get(path) ?? null;
  }
  override trackingIssue(_repo: string, marker: string, known?: number) {
    return structuredClone(
      known
        ? this.tickets[known - 1]
        : this.tickets.find((t) => t.body?.split("\n").includes(marker)),
    );
  }
  override openIssue(
    _repo: string,
    title: string,
    body: string,
    assignees: string[],
  ) {
    const t = {
      number: this.tickets.length + 1,
      state: "open",
      body,
      user: { login: "driver" },
      assignees: assignees.map((login) => ({ login })),
      labels: [],
      html_url: title,
    };
    this.tickets.push(t);
    if (this.lostIssue) {
      this.lostIssue = false;
      throw Error("lost issue response");
    }
    return t;
  }
  issueWrites: string[] = [];
  override openSubIssue(
    repo: string,
    parent: Ticket,
    title: string,
    body: string,
  ) {
    const t = this.openIssue(repo, title, body, []);
    Object.assign(t, {
      id: t.number + 1000,
      parent_issue_url: `issues/${parent.number}`,
    });
    this.issueWrites.push(`create #${t.number} parent #${parent.number}`);
    return { number: t.number, id: t.number + 1000, html_url: t.html_url };
  }
  override linkSubIssue(_repo: string, parent: number, child: number) {
    this.tickets[child - 1001].parent_issue_url = `issues/${parent}`;
    this.issueWrites.push(`link #${child - 1000} parent #${parent}`);
  }
  override updateIssue(
    _repo: string,
    id: number,
    fields: Record<string, unknown>,
  ) {
    this.issueWrites.push(`${"body" in fields ? "body" : "edit"} #${id}`);
    return Object.assign(this.tickets[id - 1], fields);
  }
  unrelated = new Set<string>();
  override compare(_repo: string, _ancestor: string, tip: string) {
    return !this.unrelated.has(tip);
  }
  pushed = new Map<string, { failed: string[]; missing: string[] }>();
  override checks(d: Destination, head: string) {
    const r = this.pushed.get(head) ?? { failed: [], missing: d.checks };
    return {
      runs: [],
      statuses: [],
      sources: [],
      missing: r.missing,
      failed: r.failed,
      checkEvidence: d.checks
        .filter((name) => !r.failed.includes(name) && !r.missing.includes(name))
        .map((name) => ({ name, head, at: now, runs: [] })),
    };
  }
  override strictBase() {
    return true;
  }
  override observe(
    _d: Destination,
    b: string,
    start: string,
    binding?: Parameters<GitHub["observe"]>[3],
    _from?: string,
    claimed = true,
  ) {
    const p = this.pulls.get(b) ?? null;
    // As GitHub.observe: an unbound PR that does not extend the claim's
    // start belongs to an earlier claim.
    return p && claimed && !binding && !this.compare("", start, p.head)
      ? null
      : p;
  }
  specs: ReturnType<GitHub["specPulls"]> = [];
  override specPulls() {
    return structuredClone(this.specs);
  }
  override merge(_d: Destination, p: PullFact) {
    p.merged = now;
    p.contained = true;
    p.commit = "landed-" + p.head;
    p.open = false;
    p.merger = { login: "driver", type: "User" };
  }
}
function setup(spec: SpecFolder = folder) {
  const hub = new Forge(),
    plan = compile(spec.name, [spec]),
    approval = {
      sha: "approved",
      actor: "owner",
      via: "merged PR",
      revision: revision(spec),
      pull: 11,
      at: now,
    };
  assert.deepEqual(plan.diagnostics, []);
  const c: Context = {
    repo: slug,
    hub,
    ledger: new Ledger(hub, slug, spec.name),
    policy: settings,
    plan,
    approvals: { [spec.name]: approval },
    tip: "base",
    login: "driver",
    now,
    session: "one",
    land: "*",
    manual: {},
  };
  return { c, hub };
}
function pull(id: string, over: Partial<PullFact> = {}): PullFact {
  return {
    number: 11,
    url: `https://github.com/${slug}/pull/11`,
    head: "head-" + id,
    created: now,
    merged: null,
    commit: null,
    incorporated: true,
    contained: false,
    open: true,
    draft: false,
    missing: [],
    failed: [],
    sources: [],
    reviewed: true,
    reviewers: [],
    changes: false,
    queueAt: null,
    startAt: null,
    finishAt: null,
    reviewAt: null,
    ...over,
  };
}
const branch = (id: string) => `avoozl/mapping/${id}`;
test("a build improvement waits for spec approval and independent review, then lands with its run evidence", () => {
  const task = "cache-c-objects";
  const { c, hub } = setup({
    ...folder,
    name: "compiler-build",
    files: {
      "compiler-build.md":
        `---\nrepo: sdk\n---\n# Compiler builds\n## Tasks\n- [ ] \`${task}\` Reuse unchanged C objects\n` +
        "  - Frontend-only builds avoid repeated C compilations and finish sooner.\n" +
        "  - A change to a C header or compiler flags rebuilds affected objects.\n",
    },
  });
  c.land = task;
  c.policy = {
    ...settings,
    tasks: { [task]: { checks: ["build", "test"], reviews: 1 } },
  };
  const proposed = runPass({ ...c, approvals: {} }, true);
  assert.equal(proposed.rows[0].phase.kind, "approval");
  assert.equal(proposed.assignments.length, 0);
  const active = runPass(c, true);
  const [assignment] = active.assignments;
  assert.ok(
    active.trackingIssues.some(
      (i) => i.spec === assignment.spec && i.number === assignment.specIssue,
    ),
  );
  assert.ok(
    active.trackingIssues.some(
      (i) => i.task === task && i.number === assignment.issue,
    ),
  );
  const invalid = {
    ...c,
    plan: {
      ...c.plan,
      diagnostics: [
        {
          spec: assignment.spec,
          file: "compiler-build.md",
          line: 1,
          code: "test.invalid",
          message: "Plan needs correction",
        },
      ],
    },
  };
  assert.deepEqual(
    runPass(invalid, false).trackingIssues,
    active.trackingIssues,
  );
  assert.equal(assignment.task, task);
  const pr = pull(task, { missing: ["test"], reviewed: false });
  const build = {
    name: "build",
    head: pr.head,
    at: now,
    runs: [
      {
        url: `https://github.com/${slug}/runs/18`,
        startedAt: atMinute(-6),
        completedAt: now,
      },
    ],
  };
  pr.checkEvidence = [build];
  hub.pulls.set(assignment.branch, pr);
  const open = runPass(c, false).rows[0];
  assert.equal(open.phase.kind, "checks");
  assert.deepEqual(open.checks, [build]);
  pr.missing = [];
  const statusOnly = { name: "test", head: pr.head, at: now, runs: [] };
  pr.checkEvidence.push(statusOnly);
  assert.equal(runPass(c, true).rows[0].phase.kind, "human-review");
  assert.equal(pr.merged, null);
  pr.reviewed = true;
  assert.equal(runPass(c, true).rows[0].phase.kind, "landing");
  runPass(c, true);
  const resumed = runPass({ ...c, session: "resumed" }, false);
  assert.equal(resumed.done, true);
  assert.equal(resumed.rows[0].artifact?.commit, "landed-" + pr.head);
  assert.deepEqual(resumed.rows[0].artifact?.checks, [build, statusOnly]);
});
test("a second harness recovers an issue, respects the active claim and releases parallel tasks after a missed merge", () => {
  const { c, hub } = setup();
  c.policy = {
    ...settings,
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
  hub.lostIssue = true;
  assert.throws(() => runPass(c, true), /lost issue/);
  const first = runPass(c, true);
  assert.deepEqual(
    first.assignments.map((a) => a.task),
    ["design"],
  );
  assert.equal(hub.tickets.length, 2);
  assert.equal(first.publication?.authorized, false);
  const other = { ...c, session: "two" };
  assert.deepEqual(runPass(other, true).assignments, []);
  hub.tickets[1].state = "closed";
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

  // A landed task stays done even when the revision rewrites its own text,
  // and the in-flight claims of unchanged tasks are kept.
  {
    const { c, hub } = setup();
    c.policy = { ...settings, tasks: { design: { landing: "auto" } } };
    runPass(c, true);
    hub.pulls.set(branch("design"), landedPull());
    assertLanded(c);
    const claimed = c.ledger.read().state.tasks.generate.attempt!;
    const later = revise(c, "Review the mapping.", "Review it twice.");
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
  // An in-flight claim whose own text changed is reconciled first.
  {
    const { c } = setup();
    runPass(c, true);
    const later = revise(c, "Review the mapping.", "Review it twice.");
    assert.equal(row(runPass(later, true), "design").phase.next, reconcile);
    assert.ok(c.ledger.read().state.tasks.design.attempt);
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
});
test("concurrent journal compare-and-swap rejects the stale writer", () => {
  const { c } = setup();
  runPass(c, true);
  const both = c.ledger.read();
  c.ledger.save(both, { ...both.state, paused: true }, "base");
  assert.throws(
    () => c.ledger.save(both, { ...both.state, heartbeat: now }, "base"),
    Contention,
  );
  assert.equal(c.ledger.read().state.paused, true);
});
test("a fresh epic keeps its state in one comment per tracking issue and no branch", () => {
  const { c, hub } = setup();
  runPass(c, true);
  hub.pulls.set(
    branch("design"),
    pull("design", { merged: now, contained: true, commit: "landed" }),
  );
  runPass(c, true);
  runPass(c, true);
  const tasks = hub.tickets.filter((t) => t.body?.includes("avoozl-task:")),
    spec = hub.tickets.find((t) => t.body?.includes("avoozl-spec:"))!;
  assert.ok(tasks.length >= 3);
  for (const t of [spec, ...tasks])
    assert.equal(hub.stateComments(t.number).length, 1);
  assert.equal(hub.stateComments().length, tasks.length + 1);
  assert.deepEqual(
    [...hub.branches.keys()].filter((b) => b.startsWith("avoozl-run")),
    [],
  );
  const [epic] = hub.stateComments(spec.number);
  assert.match(
    epic.body,
    /^\(from Avoozl bot\)\n\n\*\*Avoozl state\*\* for epic `mapping`: 4 tasks, 1 landed, 2 claimed\./,
  );
  const design = hub.stateComments(tasks[0].number)[0].body;
  assert.match(
    design,
    /^\(from Avoozl bot\)\n\n\*\*Avoozl state\*\* for task `design`: phase `done`/,
  );
  const state = c.ledger.read().state;
  assert.deepEqual(new Ledger(hub, slug, "mapping").read().state, state);
  assert.equal(state.tasks.design.issue, tasks[0].number);
  assert.deepEqual(parseState(design), {
    version: 1,
    epic: "mapping",
    task: "design",
    state: state.tasks.design,
  });
});
test("a task issue is created as a sub-issue of its spec issue, and an orphan is linked once", () => {
  const { c, hub } = setup();
  runPass(c, true);
  const [spec, task] = hub.tickets;
  assert.match(task.body ?? "", new RegExp(`Part of #${spec.number}\\.`));
  assert.deepEqual(hub.issueWrites, [
    `create #${task.number} parent #${spec.number}`,
    `body #${spec.number}`,
  ]);
  hub.issueWrites = [];
  task.parent_issue_url = null;
  runPass(c, true);
  assert.deepEqual(hub.issueWrites, [
    `link #${task.number} parent #${spec.number}`,
  ]);
  hub.issueWrites = [];
  runPass(c, true);
  assert.deepEqual(hub.issueWrites, []);
});
test("the spec issue lists its tasks and ticks only verified landings", () => {
  const { c, hub } = setup();
  runPass(c, true);
  const spec = hub.tickets[0],
    lines = () =>
      (spec.body ?? "").split("\n").filter((l) => l.startsWith("- ["));
  assert.ok(spec.body?.split("\n").includes("<!-- avoozl-spec:mapping -->"));
  assert.deepEqual(lines(), [
    "- [ ] `design` Define union mapping, claimed by @driver",
    "- [ ] `generate` Generate unions",
    "- [ ] `fixtures` Write fixtures",
    "- [ ] `release` Authorize release (**MANUAL**)",
  ]);
  hub.pulls.set(branch("design"), pull("design", { missing: ["test"] }));
  runPass(c, true);
  assert.equal(
    lines()[0],
    "- [ ] `design` Define union mapping, claimed by @driver (#11)",
  );
  // A person's notes survive, and a tick on unlanded work is reverted.
  spec.body = `${spec.body!.replace("- [ ] `generate`", "- [x] `generate`")}\r\n\r\nNotes from a person.`;
  runPass(c, true);
  assert.equal(lines()[1], "- [ ] `generate` Generate unions");
  assert.match(spec.body!, /\r\n\r\nNotes from a person\.$/);
  // A merge without its required checks is not a verified landing.
  Object.assign(hub.pulls.get(branch("design"))!, {
    merged: now,
    contained: true,
    commit: "merged-design",
    open: false,
  });
  runPass(c, true);
  assert.match(lines()[0], /^- \[ \] `design`/);
  hub.pulls.get(branch("design"))!.missing = [];
  runPass(c, true);
  assert.equal(lines()[0], "- [x] `design` Define union mapping (#11)");
  // Unticking a landed task is reverted on the next pass.
  spec.body = spec.body!.replace("- [x] `design`", "- [ ] `design`");
  runPass(c, true);
  assert.equal(lines()[0], "- [x] `design` Define union mapping (#11)");
  hub.issueWrites = [];
  runPass(c, true);
  assert.ok(!hub.issueWrites.includes(`body #${spec.number}`));
});
test("two passes with no GitHub changes in between edit no comment", () => {
  const { c, hub } = setup();
  c.scheduled = true;
  const [assignment] = runPass(c, true).assignments;
  hub.pulls.set(assignment.branch, pull("design", { missing: ["test"] }));
  c.now = atMinute(5);
  runPass(c, true);
  const writes = hub.writes,
    bodies = hub.comments.map((n) => n.body);
  for (const minute of [10, 15]) {
    c.now = atMinute(minute);
    assert.ok(runPass(c, true).rows.every((r) => r.phase.until > c.now));
  }
  assert.equal(hub.writes, writes);
  assert.deepEqual(
    hub.comments.map((n) => n.body),
    bodies,
  );
  for (const { body } of hub.stateComments())
    assert.doesNotMatch(body, /"until"/);
});
test("an unattended epic edits its heartbeat at most once an hour", () => {
  const { c, hub } = setup();
  c.scheduled = true;
  const [assignment] = runPass(c, true).assignments;
  hub.pulls.set(assignment.branch, pull("design", { missing: ["test"] }));
  const beats: string[] = [];
  for (let minute = 0; minute <= 125; minute += 5) {
    c.now = atMinute(minute);
    runPass(c, true);
    const spec = hub.tickets.find((t) => t.body?.includes("avoozl-spec:"))!,
      [epic] = hub.stateComments(spec.number),
      beat = parseState<{ heartbeat?: string }>(epic.body)?.heartbeat;
    if (beat && beat !== beats.at(-1)) beats.push(beat);
  }
  assert.deepEqual(beats, [atMinute(0), atMinute(60), atMinute(120)]);
  const last = c.ledger.read().state.heartbeat;
  assert.equal(last, atMinute(120));
  assert.equal(heartbeat(last, atMinute(239), settings).overdue, false);
  assert.equal(heartbeat(last, atMinute(240), settings).overdue, true);
  assert.equal(heartbeat(undefined, now, settings).overdue, true);
  assert.equal(
    heartbeat(last, atMinute(240), { unattended: false }).overdue,
    false,
  );
});
test("a state containing -- stays inside its HTML comment", () => {
  const { c, hub } = setup();
  runPass(c, true);
  const snap = c.ledger.read(),
    state = structuredClone(snap.state),
    tricky = "a--b --> <!-- c-";
  state.tasks.design.attempt!.session = tricky;
  state.freeze = { [tricky]: tricky };
  c.ledger.save(snap, state, "base");
  for (const { body } of hub.stateComments()) {
    const block = body.slice(body.indexOf("<!--"));
    assert.equal(block.indexOf("-->"), block.length - 3);
    assert.equal(block.lastIndexOf("<!--"), 0);
  }
  const back = c.ledger.read().state;
  assert.equal(back.tasks.design.attempt?.session, tricky);
  assert.deepEqual(back.freeze, { [tricky]: tricky });
  assert.deepEqual(parseState(stateBlock({ n: -1, s: tricky })), {
    n: -1,
    s: tricky,
  });
});
test("an oversized task state drops old wait history and keeps claims, attempts and landings", () => {
  const { c, hub } = setup();
  runPass(c, true);
  const snap = c.ledger.read(),
    state = structuredClone(snap.state),
    design = state.tasks.design;
  design.history = Array.from({ length: 2000 }, (_, i) => ({
    kind: "checks",
    since: atMinute(i),
    end: atMinute(i + 1),
  }));
  design.finished = {
    task: "design",
    repository: slug,
    head: "head-design",
    commit: "landed",
    url: `https://github.com/${slug}/pull/12`,
    at: now,
  };
  c.ledger.save(snap, state, "base");
  const body = hub.stateComments(design.issue)[0].body;
  assert.ok(body.length <= stateLimit);
  const kept = c.ledger.read().state.tasks.design;
  assert.ok(kept.history!.length > 0 && kept.history!.length < 2000);
  assert.deepEqual(kept.history!.at(-1), design.history.at(-1));
  assert.notDeepEqual(kept.history![0], design.history[0]);
  assert.deepEqual(kept.attempt, design.attempt);
  assert.deepEqual(kept.finished, design.finished);
  assert.deepEqual(kept.incidents, design.incidents);
});
test("a runner detail, an error message and a task title never reach a state comment, and status still shows the detail", () => {
  const { c, hub } = setup();
  delete c.session;
  const detail = "Waiting on the mapping review in the private channel.",
    lookups: string[] = [];
  c.worker = {
    call(operation, assignment, run) {
      if (operation === "lookup") lookups.push(run!);
      return { state: "accepted", id: `run-${assignment.task}`, detail };
    },
  };
  const first = runPass(c, true);
  assert.equal(first.rows[0].phase.next, detail);
  const observe = hub.observe;
  hub.observe = () => {
    throw Error("Token leak in a GitHub error");
  };
  const failed = runPass(c, true);
  assert.equal(failed.rows[0].phase.kind, "configuration");
  assert.equal(failed.rows[0].phase.next, "Token leak in a GitHub error");
  hub.observe = observe;
  const title = c.plan.tasks.find((t) => t.id === "design")!.title;
  assert.ok(hub.stateComments().length);
  for (const { body } of hub.stateComments()) {
    assert.doesNotMatch(body, /private channel|Token leak|Review the mapping/);
    assert.ok(!body.includes(title));
  }
  lookups.length = 0;
  const status = runPass(c, false);
  assert.equal(status.rows[0].phase.next, detail);
  assert.deepEqual(lookups, ["run-design"]);
  assert.equal(status.assignments.length, 0);
});
test("a write with a disallowed field fails before any GitHub call and the pass names the field", () => {
  const { c, hub } = setup();
  delete c.session;
  c.worker = {
    call: () => ({ state: "accepted", id: "run-1\nThe runner wrote prose." }),
  };
  const writes = hub.writes,
    report = runPass(c, true),
    refused = report.waits.find((w) => w.phase.kind === "configuration");
  assert.equal(refused?.task, "tasks.design.attempt.run");
  assert.match(refused!.phase.next, /tasks\.design\.attempt\.run/);
  assert.equal(refused!.notice, "configuration");
  assert.equal(report.done, false);
  assert.equal(c.ledger.read().state.tasks.design.attempt?.run, undefined);
  assert.ok(hub.writes > writes);
  const snap = c.ledger.read(),
    after = hub.comments.map((n) => n.body);
  const offline = () => {
    throw Error("GitHub was called");
  };
  hub.api = offline;
  hub.list = offline;
  hub.trackingIssue = offline;
  assert.throws(
    () =>
      c.ledger.save(
        snap,
        { ...snap.state, note: "free text" } as typeof snap.state,
        "base",
      ),
    (e: unknown) => e instanceof StoredField && e.field === "note",
  );
  assert.deepEqual(
    hub.comments.map((n) => n.body),
    after,
  );
});
test("one failed repair opens one incident and read-only passes leave Git untouched", () => {
  const { c, hub } = setup();
  const untouched = hub.writes;
  runPass(c, false);
  assert.equal(hub.writes, untouched);
  runPass(c, true);
  const pr = pull("design", { failed: ["test"] });
  hub.pulls.set(branch("design"), pr);
  runPass(c, true);
  pr.head = "repair-head";
  const row = runPass(c, true).rows[0];
  assert.equal(row.phase.kind, "repair-failed");
  assert.match(row.phase.next, /head-design and repair-head/);
  runPass(c, true);
  assert.equal(hub.notices.length, 1);
});
test("cycling CI and base updates alert on one PR and clear on recovery", () => {
  const { c, hub } = setup();
  const [assignment] = runPass(c, true).assignments;
  const pr = pull("design", { missing: ["test"] });
  hub.pulls.set(assignment.branch, pr);
  const observe = (minute: number, write = true) => {
    c.now = atMinute(minute);
    return runPass(c, write).rows[0];
  };
  assert.equal(observe(0).phase.kind, "checks");
  pr.incorporated = false;
  assert.equal(observe(16).phase.kind, "base-update");
  Object.assign(pr, { head: "new-base", incorporated: true });
  assert.equal(observe(25).phase.kind, "checks");
  assert.equal(observe(34).notice, null);
  const sha = c.ledger.read().sha;
  const slow = observe(35, false);
  assert.equal(
    slow.notice,
    `PR stalled across phase or head changes since ${atMinute(0)}`,
  );
  assert.equal(slow.pullUrl, pr.url);
  assert.equal(slow.claim?.attempt, assignment.attempt);
  assert.equal(c.ledger.read().sha, sha);
  assert.equal(hub.notices.length, 0);
  observe(40);
  observe(41);
  assert.equal(hub.notices.length, 1);
  assert.ok(hub.notices[0].body.includes(slow.notice));
  Object.assign(pr, { missing: [], failed: ["test"] });
  const repair = observe(42);
  assert.equal(repair.phase.kind, "repair");
  assert.equal(repair.claim?.attempt, assignment.attempt);
  Object.assign(pr, { head: "fixed", failed: [], reviewed: false });
  assert.equal(observe(43).phase.kind, "human-review");
  assert.match(hub.notices[0].body, /cleared/);
  Object.assign(pr, { missing: ["test"], head: "after-review" });
  assert.equal(observe(120).notice, null);
  handoff(c, "pause");
  c.now = atMinute(240);
  handoff(c, "resume");
  pr.head = "after-pause";
  assert.equal(observe(241).notice, null);
  Object.assign(pr, {
    missing: [],
    reviewed: true,
    open: false,
    merged: atMinute(242),
    contained: true,
    commit: "landed",
  });
  assert.equal(observe(243).artifact?.commit, "landed");
  assert.equal(hub.notices.length, 1);
});
// A Git repository for spec history, removed after the test.
function specRepo(t: TestContext, prefix: string) {
  const root = mkdtempSync(join(tmpdir(), `avoozl-${prefix}-`));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  git(root, ["init", "-b", "main"]);
  git(root, ["config", "user.name", "Tester"]);
  git(root, ["config", "user.email", "tester@example.invalid"]);
  return root;
}
test("approval reads real Git history; progress cannot approve a material edit", (t) => {
  const root = specRepo(t, "authority");
  mkdirSync(join(root, "specs"));
  function commit(text: string) {
    writeFileSync(join(root, "specs/mapping.md"), text);
    git(root, ["add", "."]);
    git(root, ["commit", "-qm", "Update spec"]);
    return git(root, ["rev-parse", "HEAD"]).trim();
  }
  const allowed = new Set<string>(),
    first = commit(markdown);
  allowed.add(first);
  const hub = new Forge();
  const merged = (sha: string) => ({
    sha,
    at: now,
    number: 93,
    merger: { login: "repo-maintainer", type: "User" },
    head: sha,
    commits: 1,
  });
  hub.mergedPull = (_r, sha) => (allowed.has(sha) ? merged(sha) : null);
  const read = () => {
    hub.branches.set("main", git(root, ["rev-parse", "HEAD"]).trim());
    return loadApproved(root, slug, settings, "mapping", hub);
  };
  const facts = read();
  const discover = () => mergedEpics(root, slug, settings, hub);
  assert.deepEqual(discover(), ["mapping"]);
  assert.equal(facts.approvals.mapping?.sha, first);
  hub.commits.set(first, { ...hub.commits.get("base")!, sha: first });
  assert.deepEqual(
    runPass(
      { ...setup().c, ...facts, hub, ledger: new Ledger(hub, slug, "mapping") },
      true,
    ).assignments.map((a) => a.task),
    ["design"],
  );
  assert.deepEqual(hub.tickets[0].assignees, []);
  const edited = markdown.replace(
    "Review the mapping.",
    "Review the altered mapping.",
  );
  commit(edited);
  allowed.add(commit(edited.replace("[ ] `design`", "[x] `design`")));
  assert.equal(read().approvals.mapping, null);
  assert.deepEqual(discover(), ["mapping"]); // Keep reporting a previously started epic.
  hub.comments = hub.comments.filter((n) => !hub.stateComments().includes(n));
  assert.deepEqual(discover(), []);
  commit(markdown);
  assert.equal(read().approvals.mapping?.sha, first);
  const signed = commit(markdown.replace("[ ] `release`", "[x] `release`"));
  allowed.add(signed);
  assert.equal(read().manual.release.commit, signed);
  const bumped = commit(edited),
    end = commit(edited.replace("[ ] `design`", "[x] `design`"));
  const rebased = {
    ...merged(end),
    commits: 2,
    merger: { login: "merge-queue[bot]", type: "Bot" },
  };
  hub.mergedPull = (_r, sha) =>
    sha === bumped || sha === end ? rebased : null;
  assert.equal(read().approvals.mapping?.sha, end);
  assert.deepEqual(discover(), ["mapping"]);
  git(root, ["switch", "-c", "spec/progress"]);
  commit(edited.replace("[ ] `release`", "[x] `release`"));
  git(root, ["switch", "main"]);
  git(root, [
    "merge",
    "--no-ff",
    "-m",
    "Merge the progress PR",
    "spec/progress",
  ]);
  assert.equal(read().approvals.mapping?.sha, end);
  assert.deepEqual(discover(), ["mapping"]);
});

test("a move keeps approval, landed tasks, claims and completion; an edited move is a revision", (t) => {
  const root = specRepo(t, "move");
  mkdirSync(join(root, "specs/todo/delivery"), { recursive: true });
  mkdirSync(join(root, "specs/done/delivery"), { recursive: true });
  let at = "specs/mapping.md";
  const head = () => git(root, ["rev-parse", "HEAD"]).trim();
  const commit = (text?: string, to?: string) => {
    if (to) git(root, ["mv", at, to]);
    at = to ?? at;
    if (text !== undefined) writeFileSync(join(root, at), text);
    git(root, ["add", "specs"]);
    git(root, ["commit", "-qm", "Update spec"]);
    return head();
  };
  const hub = new Forge(),
    allowed = new Set<string>();
  hub.mergedPull = (_r, sha) =>
    allowed.has(sha)
      ? {
          sha,
          at: now,
          number: 94,
          merger: { login: "repo-maintainer", type: "User" },
          head: sha,
          commits: 1,
        }
      : null;
  const read = () => {
    const tip = head();
    hub.branches.set("main", tip);
    hub.commits.set(tip, { ...hub.commits.get("base")!, sha: tip });
    return loadApproved(root, slug, settings, "mapping", hub);
  };
  const discover = () => {
    hub.branches.set("main", head());
    return mergedEpics(root, slug, settings, hub);
  };
  const pass = () => {
    const facts = read();
    return runPass(
      { ...setup().c, ...facts, hub, ledger: new Ledger(hub, slug, "mapping") },
      true,
    );
  };
  const approved = commit(markdown);
  allowed.add(approved);
  const landed = markdown.replace("[ ] `generate`", "[x] `generate`");
  allowed.add(commit(landed));
  const before = read();
  assert.equal(before.approvals.mapping?.sha, approved);
  assert.deepEqual(
    pass().assignments.map((a) => a.task),
    ["design"],
  );
  const claims = hub.claimComments().map((c) => c.body);
  assert.equal(claims.length, 1);

  // A move that keeps every byte is no revision (SF3.1).
  commit(undefined, "specs/todo/delivery/mapping.md");
  const moved = read();
  assert.deepEqual(moved.approvals, before.approvals);
  assert.deepEqual(
    moved.plan.tasks.filter((t) => t.checked).map((t) => t.id),
    ["generate"],
  );
  const rows = pass().rows;
  assert.deepEqual(
    hub.claimComments().map((c) => c.body),
    claims,
  );
  assert.ok(rows.some((r) => r.task === "design" && r.claim));

  // A completed epic stays completed across a pure move (SF3.2).
  const ledger = new Ledger(hub, slug, "mapping"),
    snap = ledger.read();
  ledger.save(snap, { ...snap.state, completed: true, completedTip: head() });
  assert.deepEqual(discover(), []);
  commit(undefined, "specs/done/delivery/mapping.md");
  assert.deepEqual(discover(), []);
  assert.deepEqual(read().approvals, before.approvals);

  // A move that also edits a byte is a revision.
  commit(
    landed.replace("Review the mapping.", "Review the mapping!"),
    "specs/todo/delivery/mapping.md",
  );
  assert.equal(read().approvals.mapping, null);
  assert.deepEqual(discover(), ["mapping"]);
});

test("moving this repository's specs into todo and done keeps every epic", (t) => {
  const root = specRepo(t, "own-move");
  const own = readFolders(fileURLToPath(new URL("..", import.meta.url)));
  assert.ok(own.length > 0);
  mkdirSync(join(root, "specs"));
  writeFileSync(
    join(root, ".avoozl.json"),
    JSON.stringify({ specs: { path: "specs" } }),
  );
  for (const f of own)
    for (const [file, text] of Object.entries(f.files))
      writeFileSync(
        join(root, "specs", f.flat ? file : `${f.name}/${file}`),
        text,
      );
  git(root, ["add", "specs"]);
  git(root, ["commit", "-qm", "Approve specs"]);
  const approved = git(root, ["rev-parse", "HEAD"]).trim(),
    hub = new Forge(),
    self = policy({
      ...settings,
      tasks: {},
      repositories: { self: settings.repositories.sdk },
    });
  hub.mergedPull = (_r, sha) =>
    sha === approved
      ? {
          sha,
          at: now,
          number: 95,
          merger: { login: "repo-maintainer", type: "User" },
          head: sha,
          commits: 1,
        }
      : null;
  const facts = () => {
    hub.branches.set("main", git(root, ["rev-parse", "HEAD"]).trim());
    const epics = mergedEpics(root, slug, self, hub);
    return {
      epics,
      plans: epics.map((name) => {
        const { approvals, plan } = loadApproved(root, slug, self, name, hub);
        return [
          name,
          approvals,
          plan.tasks.filter((t) => t.checked).map((t) => t.id),
        ];
      }),
    };
  };
  hub.branches.set("main", approved);
  for (const f of own) {
    const { items } = parseSpec({ ...f, linked: linkedReader(own) });
    if (!items.every((i) => i.mark === "x")) continue;
    hub.openIssue(slug, f.name, `<!-- avoozl-spec:${f.name} -->`, []);
    const ledger = new Ledger(hub, slug, f.name),
      snap = ledger.read();
    ledger.save(snap, {
      ...snap.state,
      completed: true,
      completedTip: approved,
    });
  }
  const before = facts();
  assert.ok(before.epics.length > 0);
  assert.ok(before.epics.length < own.length);
  for (const f of own) {
    const { items, category } = parseSpec({ ...f, linked: linkedReader(own) }),
      to = expectedPlace(
        f,
        category!,
        items.every((i) => i.mark === "x"),
      );
    mkdirSync(join(root, "specs", to, ".."), {
      recursive: true,
    });
    git(root, [
      "mv",
      join("specs", f.flat ? `${f.name}.md` : f.name),
      join("specs", to),
    ]);
  }
  git(root, ["commit", "-qm", "Move specs into todo and done"]);
  const moved = readFolders(root);
  assert.deepEqual(
    moved
      .map((f) =>
        validate(root, f.name).diagnostics.filter(
          (d) => d.code === "spec.misplaced",
        ),
      )
      .flat(),
    [],
  );
  assert.deepEqual(facts(), before);
});

test("the real GitHub reader binds each required role and check to the same head and verifies the pre-merge base", () => {
  const hub = new GitHub(),
    head = "candidate",
    dest = policy({
      ...settings,
      tasks: {},
      repositories: {
        sdk: {
          ...settings.repositories.sdk,
          reviews: 2,
          reviewRoles: { language: ["lang"], correctness: ["perf"] },
        },
      },
    }).repositories.sdk;
  const pr = {
    number: 17,
    head: { ref: "work", sha: head, repo: { full_name: slug } },
    base: { ref: "main", repo: { full_name: slug } },
    state: "closed",
    merged: true,
    merged_at: now,
    merge_commit_sha: "merge",
    created_at: now,
    html_url: "pr",
    draft: false,
    user: { login: "author" },
    requested_reviewers: [],
  };
  let checkSha = head,
    reviewSha = head,
    reviewState = "APPROVED",
    conclusion = "success",
    statusOnly = false,
    previous = "before";
  hub.api = <T>(path: string) => {
    assert.ok(path.endsWith("/pulls/17"));
    return pr as T;
  };
  hub.list = <T>(endpoint: string) => {
    const rows = endpoint.includes("/pulls?")
      ? [pr]
      : endpoint.includes("check-runs") && !statusOnly
        ? [
            {
              name: "test",
              head_sha: checkSha,
              id: 137,
              status: "completed",
              conclusion,
              started_at: atMinute(-6),
              completed_at: now,
            },
          ]
        : endpoint.endsWith("/statuses") && statusOnly
          ? [{ context: "test", state: "success", created_at: now }]
          : endpoint.endsWith("/reviews/2/comments")
            ? [{ id: 42 }]
            : endpoint.endsWith("/reviews")
              ? ["lang", "perf"].map((login, i) => ({
                  id: i + 1,
                  user: { login },
                  commit_id: login === "perf" ? reviewSha : head,
                  state: login === "perf" ? reviewState : "APPROVED",
                  submitted_at: now,
                }))
              : [];
    return rows as T[];
  };
  hub.ref = () => "current";
  hub.writer = () => true;
  hub.compare = (_repo, a) => a !== "unseen-base";
  hub.commit = () => ({
    sha: "merge",
    message: "",
    tree: { sha: "tree" },
    parents: [{ sha: previous }],
  });
  const read = () => hub.observe(dest, "work", "start")!;
  assert.equal(read().reviewed, true);
  assert.equal(read().reviewEvidence?.length, 2);
  assert.equal(read().contained, true);
  const check = { name: "test", head, at: now };
  assert.deepEqual(read().checkEvidence, [
    {
      ...check,
      runs: [
        {
          url: `https://github.com/${slug}/runs/137`,
          startedAt: atMinute(-6),
          completedAt: now,
        },
      ],
    },
  ]);
  statusOnly = true;
  assert.deepEqual(read().checkEvidence, [{ ...check, runs: [] }]);
  statusOnly = false;
  checkSha = "old";
  assert.deepEqual(read().missing, ["test"]);
  assert.deepEqual(read().checkEvidence, []);
  reviewSha = "old";
  assert.equal(read().reviewed, false);
  checkSha = head;
  conclusion = "failure";
  reviewState = "CHANGES_REQUESTED";
  assert.deepEqual(read().checkEvidence, []);
  assert.deepEqual(read().sources, [
    {
      kind: "check",
      name: "test",
      head,
      url: `https://github.com/${slug}/runs/137`,
    },
    {
      kind: "review",
      name: "perf",
      head: "old",
      url: "pr#pullrequestreview-2",
      comments: ["pr#discussion_r42"],
    },
  ]);
  previous = "unseen-base";
  assert.equal(read().incorporated, false);
});
test("lens policy maps briefs, lets a task list replace its destination's, and rejects unknown lenses", () => {
  const config = {
    ...settings,
    lenses: {
      conventions: "review/conventions.md",
      correctness: "review/correctness.md",
    },
    repositories: {
      sdk: {
        ...settings.repositories.sdk,
        lenses: ["conventions", "correctness"],
      },
    },
    tasks: { solo: { lenses: ["correctness"] }, none: { lenses: [] } },
  };
  const p = policy(config);
  assert.deepEqual(p.lenses, config.lenses);
  assert.deepEqual(requiredChecks(target(p, "design")), [
    "test",
    "avoozl/lens/conventions",
    "avoozl/lens/correctness",
  ]);
  assert.deepEqual(requiredChecks(target(p, "solo")), [
    "test",
    "avoozl/lens/correctness",
  ]);
  assert.deepEqual(requiredChecks(target(p, "none")), ["test"]);
  assert.equal("lenses" in target(p, "none"), false);
  assert.equal("lenses" in settings.repositories.sdk, false);
  assert.throws(
    () => policy({ ...config, tasks: { solo: { lenses: ["style"] } } }),
    /Unknown lens style/,
  );
  assert.throws(
    () => policy({ ...config, lenses: { conventions: "../x.md" } }),
    /tracker path/,
  );
  assert.throws(
    () => policy({ ...config, lenses: { "bad id": "x.md" } }),
    /Invalid lens ID/,
  );
});
test("a head verifies only when its checks and every lens status succeed, and a failed lens links its review", () => {
  const hub = new GitHub(),
    head = "candidate",
    review = "pr#pullrequestreview-9",
    dest = target(
      policy({
        ...settings,
        lenses: { conventions: "c.md", correctness: "k.md" },
        repositories: {
          sdk: {
            ...settings.repositories.sdk,
            lenses: ["conventions", "correctness"],
          },
        },
      }),
      "design",
    );
  const pr = {
    number: 17,
    head: { ref: "work", sha: head, repo: { full_name: slug } },
    base: { ref: "main", repo: { full_name: slug } },
    state: "open",
    merged: false,
    merged_at: null,
    merge_commit_sha: null,
    created_at: now,
    html_url: "pr",
    draft: false,
    user: { login: "author" },
    requested_reviewers: [],
  };
  const lens: Record<string, string> = { conventions: "success" };
  hub.api = <T>() => pr as T;
  hub.list = <T>(endpoint: string) =>
    (endpoint.includes("/pulls?")
      ? [pr]
      : endpoint.endsWith("/statuses")
        ? [
            { context: "test", state: "success", created_at: now },
            ...Object.entries(lens).map(([id, state]) => ({
              context: `avoozl/lens/${id}`,
              state,
              created_at: now,
              target_url: review,
            })),
          ]
        : []) as T[];
  hub.ref = () => "current";
  hub.writer = () => true;
  hub.compare = () => true;
  const read = () => hub.observe(dest, "work", "start")!;
  assert.deepEqual(read().missing, ["avoozl/lens/correctness"]);
  assert.deepEqual(read().pendingSince, {});
  lens.correctness = "pending";
  assert.deepEqual(read().missing, ["avoozl/lens/correctness"]);
  assert.deepEqual(read().pendingSince, { "avoozl/lens/correctness": now });
  lens.correctness = "success";
  assert.deepEqual(read().missing, []);
  assert.deepEqual(
    read().checkEvidence?.map((e) => e.name),
    ["test", "avoozl/lens/conventions", "avoozl/lens/correctness"],
  );
  lens.correctness = "failure";
  assert.deepEqual(read().failed, ["avoozl/lens/correctness"]);
  assert.deepEqual(read().sources, [
    { kind: "check", name: "avoozl/lens/correctness", head, url: review },
  ]);
});
test("a failed lens sends the task to repair with the review link", () => {
  const { c, hub } = setup();
  const received: unknown[] = [];
  delete c.session;
  c.worker = {
    call(operation, _assignment, _run, feedback) {
      if (operation === "repair") received.push(feedback?.sources);
      return { state: "accepted", id: "original" };
    },
  };
  c.policy = {
    ...settings,
    lenses: { correctness: "k.md" },
    repositories: {
      sdk: { ...settings.repositories.sdk, lenses: ["correctness"] },
    },
  };
  runPass(c, true);
  const source = {
    kind: "check" as const,
    name: "avoozl/lens/correctness",
    head: "head-design",
    url: `https://github.com/${slug}/pull/11#pullrequestreview-9`,
  };
  hub.pulls.set(
    branch("design"),
    pull("design", { failed: [source.name], sources: [source] }),
  );
  const row = runPass(c, true).rows[0];
  assert.equal(row.phase.kind, "repair");
  assert.match(row.phase.next, /avoozl\/lens\/correctness/);
  assert.deepEqual(received, [[source]]);
});
function lensSetup() {
  const { c, hub } = setup();
  c.policy = {
    ...settings,
    lenses: { correctness: "review/correctness.md" },
    repositories: {
      sdk: { ...settings.repositories.sdk, lenses: ["correctness"] },
    },
  };
  hub.files.set("review/correctness.md", "Check the mapping is correct.\n");
  return { c, hub };
}
const lensCheck = "avoozl/lens/correctness";
test("advance requests a lens review once the other checks pass, never for a draft, and holds a pending lens for 30 minutes", () => {
  const { c, hub } = lensSetup();
  runPass(c, true);
  const reviews = () =>
    runPass(c, true).reviews.filter((r) => r.task === "design");
  hub.pulls.set(
    branch("design"),
    pull("design", { missing: ["test", lensCheck] }),
  );
  assert.deepEqual(reviews(), []);
  hub.pulls.set(
    branch("design"),
    pull("design", { missing: [lensCheck], draft: true }),
  );
  assert.deepEqual(reviews(), []);
  hub.pulls.set(branch("design"), pull("design", { missing: [lensCheck] }));
  const entry = {
    id: "design/correctness/head-design",
    task: "design",
    lens: "correctness",
    brief: "Check the mapping is correct.\n",
    pullUrl: `https://github.com/${slug}/pull/11`,
    head: "head-design",
    writer: { login: "driver", session: "one" },
  };
  assert.deepEqual(reviews(), [entry]);
  hub.pulls.set(
    branch("design"),
    pull("design", {
      missing: [lensCheck],
      pendingSince: { [lensCheck]: atMinute(-29) },
    }),
  );
  assert.deepEqual(reviews(), []);
  hub.pulls.set(
    branch("design"),
    pull("design", {
      missing: [lensCheck],
      pendingSince: { [lensCheck]: atMinute(-30) },
    }),
  );
  assert.deepEqual(reviews(), [entry]);
  hub.files.clear();
  const row = runPass(c, true).rows.find((r) => r.task === "design")!;
  assert.equal(row.phase.kind, "configuration");
  assert.match(row.phase.next, /review\/correctness\.md/);
});
function lensForge() {
  const hub = new GitHub(),
    head = "a".repeat(40),
    p = policy({
      ...settings,
      lenses: { correctness: "review/correctness.md" },
      repositories: {
        sdk: { ...settings.repositories.sdk, lenses: ["correctness"] },
      },
    }),
    pr = {
      number: 11,
      draft: false,
      html_url: "https://example.invalid/pull/11",
      head: {
        ref: "avoozl/mapping/design",
        sha: head,
        repo: { full_name: slug },
      },
      base: { ref: "main", repo: { full_name: slug } },
    },
    writes: { endpoint: string; input: unknown }[] = [];
  hub.list = <T>(endpoint: string) =>
    (endpoint.startsWith(`repos/${slug}/pulls?state=open`) ? [pr] : []) as T[];
  hub.api = <T>(endpoint: string, method = "GET", input?: unknown) => {
    assert.equal(method, "POST");
    writes.push({ endpoint, input });
    return (
      endpoint.endsWith("/reviews")
        ? { html_url: `${pr.html_url}#pullrequestreview-5` }
        : {}
    ) as T;
  };
  return { hub, head, p, pr, writes };
}
test("review --start sets the lens status to pending on the task PR head", () => {
  const { hub, head, p, pr, writes } = lensForge();
  const result = reportLens(hub, p, "design", "correctness", head, {
    start: true,
  });
  assert.equal(result.state, "pending");
  assert.deepEqual(writes, [
    {
      endpoint: `repos/${slug}/statuses/${head}`,
      input: {
        state: "pending",
        context: "avoozl/lens/correctness",
        target_url: pr.html_url,
        description: "Reviewing with lens correctness.",
      },
    },
  ]);
});
test("review --verdict posts a comment review and a status linked to it", () => {
  for (const [verdict, state] of [
    ["approve", "success"],
    ["changes", "failure"],
  ] as const) {
    const { hub, head, p, pr, writes } = lensForge();
    const link = `${pr.html_url}#pullrequestreview-5`;
    const result = reportLens(hub, p, "design", "correctness", head, {
      verdict,
      body: "Looks right.\n",
    });
    assert.equal(result.state, state);
    assert.equal(result.reviewUrl, link);
    assert.deepEqual(writes[0], {
      endpoint: `repos/${slug}/pulls/11/reviews`,
      input: { commit_id: head, body: "Looks right.\n", event: "COMMENT" },
    });
    assert.equal(writes[1].endpoint, `repos/${slug}/statuses/${head}`);
    assert.deepEqual(
      [
        (writes[1].input as { state: string }).state,
        (writes[1].input as { context: string }).context,
        (writes[1].input as { target_url: string }).target_url,
      ],
      [state, "avoozl/lens/correctness", link],
    );
  }
});
test("review refuses an unknown or unconfigured lens, a stale head, another task's PR and an empty body", () => {
  const { hub, head, p, pr, writes } = lensForge();
  const run = (task: string, lens: string, sha: string, body = "x") =>
    reportLens(hub, p, task, lens, sha, { verdict: "approve", body });
  assert.throws(() => run("design", "style", head), /Unknown lens style/);
  assert.throws(
    () =>
      reportLens(
        hub,
        { ...p, lenses: { ...p.lenses, style: "s.md" } },
        "design",
        "style",
        head,
        { start: true },
      ),
    /does not apply to task design/,
  );
  assert.throws(
    () => run("design", "correctness", "b".repeat(40)),
    /No open PR/,
  );
  assert.throws(() => run("build", "correctness", head), /No open PR/);
  assert.throws(() => run("design", "correctness", "short"), /40-character/);
  assert.throws(() => run("design", "correctness", head, " \n"), /--body/);
  pr.head.ref = "avoozl/other/design";
  assert.doesNotThrow(() => run("design", "correctness", head));
  pr.head.ref = "avoozl/mapping/1";
  assert.doesNotThrow(() => run("mapping.1", "correctness", head));
  pr.head.repo.full_name = "fork/sdk";
  assert.throws(() => run("mapping.1", "correctness", head), /No open PR/);
  assert.equal(writes.length, 4);
});
test("an external runner receives each lens review once per 30 minutes", () => {
  const { c, hub } = lensSetup();
  const received: { operation: string; review?: unknown }[] = [];
  delete c.session;
  c.worker = {
    call(operation, _assignment, _run, _feedback, review) {
      received.push({ operation, review });
      return { state: "accepted", id: "original" };
    },
  };
  runPass(c, true);
  hub.pulls.set(branch("design"), pull("design", { missing: [lensCheck] }));
  const first = runPass(c, true);
  const sent = received.filter((r) => r.operation === "review");
  assert.equal(sent.length, 1);
  assert.deepEqual(sent[0].review, first.reviews[0]);
  assert.deepEqual(first.reviews[0].writer, {
    login: "driver",
    session: "original",
  });
  assert.equal(runPass(c, true).reviews.length, 1);
  assert.equal(received.filter((r) => r.operation === "review").length, 1);
  c.now = atMinute(30);
  runPass(c, true);
  assert.equal(received.filter((r) => r.operation === "review").length, 2);
});
test("the external runner passes a lens review in its request", {
  skip: process.platform === "win32",
}, () => {
  const dir = mkdtempSync(join(tmpdir(), "avoozl-runner-")),
    input = join(dir, "input.json"),
    script = join(dir, "runner");
  try {
    writeFileSync(
      script,
      `#!/bin/sh\ncat > '${input}'\necho '{"state":"accepted","id":"r1"}'\n`,
      { mode: 0o755 },
    );
    const review = {
      id: "t/l/h",
      task: "t",
      lens: "l",
      brief: "b",
      pullUrl: "u",
      head: "h",
      writer: {},
    };
    const reply = externalWorker(script).call(
      "review",
      { task: "t" } as Assignment,
      "run",
      undefined,
      review,
    );
    assert.equal(reply.state, "accepted");
    const sent = JSON.parse(readFileSync(input, "utf8"));
    assert.equal(sent.operation, "review");
    assert.deepEqual(sent.review, review);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
test("a planned spec may be written by an earlier task, and executing a linked child alone cannot bypass the parent", () => {
  const parent = {
    ...folder,
    files: {
      "mapping.md":
        "# Mapping\n## Tasks\n- [ ] `write` Write component design\n  - A reviewer can read it.\n- [ ] `execute` Execute [child](child.md)\n",
    },
  };
  const initial = compile("mapping", [parent]);
  assert.deepEqual(initial.diagnostics, []);
  assert.equal(initial.tasks.find((t) => t.id === "execute")?.linked, "child");
  const child = {
    ...folder,
    name: "child",
    files: {
      "child.md":
        "# Child\n## Tasks\n- [ ] `implement` Implement it\n  - It passes.\n",
    },
  };
  assert.deepEqual(
    compile("mapping", [parent, child]).tasks.find((t) => t.id === "implement")
      ?.requires,
    ["write"],
  );
  assert.ok(
    compile("child", [parent, child]).diagnostics.some(
      (d) => d.code === "epic.parent",
    ),
  );
});

test("a leaf with acceptance bullets reports the specs its title links as authors", () => {
  const author = {
    ...folder,
    files: {
      "mapping.md":
        "# Mapping\n## Tasks\n- [ ] `write` Write the [runtime](runtime.md) spec\n  - A reviewer can read it.\n",
    },
  };
  const plan = compile("mapping", [author]);
  assert.deepEqual(plan.diagnostics, []);
  assert.deepEqual(plan.tasks[0].authors, ["runtime"]);
  const { c } = setup(author);
  assert.deepEqual(runPass(c, true).assignments[0].authors, ["runtime"]);
  const runtime = {
    ...folder,
    name: "runtime",
    files: {
      "runtime.md": "# Runtime\n## Tasks\n- [ ] `run` Run it\n  - It runs.\n",
    },
  };
  const group = compile("mapping", [
    {
      ...folder,
      files: {
        "mapping.md":
          "# Mapping\n## Tasks\n- [ ] `execute` Execute [runtime](runtime.md)\n",
      },
    },
    runtime,
  ]);
  assert.deepEqual(group.diagnostics, []);
  assert.ok(group.tasks.every((t) => !t.authors));
  const nested = compile("mapping", [
    {
      ...folder,
      files: {
        "mapping.md":
          "# Mapping\n## Tasks\n- [ ] `build` Build [runtime](runtime.md)\n  - [ ] `step` Take a step\n    - It is taken.\n",
      },
    },
  ]);
  assert.ok(nested.tasks.every((t) => !t.authors));
  const checks = {
    name: "runtime",
    exists: true,
    files: {
      "checks.md": "# Checks\n## Tasks\n- [ ] `run` Run it\n  - It runs.\n",
      "notes.md": "# Notes\n",
    },
  };
  const prose = compile("mapping", [
    {
      ...folder,
      files: {
        "mapping.md":
          "# Mapping\n## Tasks\n- [ ] `write` Write [notes](runtime/notes.md)\n  - A reviewer can read it.\n",
      },
    },
    checks,
  ]);
  assert.deepEqual(prose.diagnostics, []);
  assert.equal(prose.tasks.find((t) => t.id === "write")?.authors, undefined);
  const tasks = compile("mapping", [
    {
      ...folder,
      files: {
        "mapping.md":
          "# Mapping\n## Tasks\n- [ ] `write` Write [checks](runtime/checks.md)\n  - A reviewer can read it.\n",
      },
    },
    checks,
  ]);
  assert.deepEqual(tasks.tasks[0].authors, ["runtime"]);
});
function authoring() {
  const spec = {
      ...folder,
      files: {
        "mapping.md":
          "# Mapping\n## Tasks\n- [ ] `write` Write the [runtime](runtime.md) spec\n  - A reviewer can read it.\n- [ ] `execute` Execute [runtime](runtime.md)\n",
      },
    },
    runtime = {
      ...folder,
      name: "runtime",
      files: {
        "runtime.md": "# Runtime\n## Tasks\n- [ ] `run` Run it\n  - It runs.\n",
      },
    };
  const { c, hub } = setup(spec);
  c.plan = compile("mapping", [spec, runtime]);
  assert.deepEqual(c.plan.diagnostics, []);
  c.approvals.runtime = {
    ...c.approvals.mapping!,
    revision: revision(runtime),
  };
  const [a] = runPass(c, true).assignments;
  assert.equal(a.task, "write");
  const pr = pull("write", { author: "alice", reviewers: ["owner"] });
  hub.pulls.set(a.branch, pr);
  const rows = () => {
    const report = runPass(c, true);
    return {
      write: report.rows.find((r) => r.task === "write")!,
      run: report.rows.find((r) => r.task === "run")!,
    };
  };
  return { hub, pr, rows };
}
const approve = (login: string, commit_id: string, type = "User") => ({
  id: 1,
  user: { login, type },
  state: "APPROVED",
  commit_id,
  submitted_at: now,
});
test("an authoring PR waits for a human approval of its head before automatic landing", () => {
  const { hub, pr, rows } = authoring();
  const waiting = rows().write;
  assert.equal(waiting.phase.kind, "human-review");
  assert.equal(waiting.phase.owner, "owner");
  assert.match(waiting.phase.next, /runtime/);
  assert.ok(waiting.phase.next.includes(pr.url));
  for (const review of [
    approve("helper[bot]", pr.head, "Bot"),
    approve("driver", pr.head),
    approve("alice", pr.head),
    approve("owner", "earlier-head"),
  ]) {
    hub.reviews = [review];
    const { write, run } = rows();
    assert.equal(write.phase.kind, "human-review", review.user.login);
    assert.equal(run.phase.kind, "prerequisites");
    assert.equal(pr.merged, null);
  }
  hub.reviews = [approve("owner", pr.head)];
  assert.equal(rows().write.phase.kind, "landing");
  assert.equal(pr.merged, now);
  const { write, run } = rows();
  assert.equal(write.phase.kind, "done");
  assert.notEqual(run.phase.kind, "prerequisites");
});
test("an authoring PR merged by a person verifies, and one merged by the runner without approval is a conflict", () => {
  const merge = (pr: PullFact, login: string) =>
    Object.assign(pr, {
      merged: now,
      contained: true,
      commit: "landed-" + pr.head,
      open: false,
      merger: { login, type: "User" },
    });
  const human = authoring();
  merge(human.pr, "alice");
  assert.equal(human.rows().write.phase.kind, "done");
  const runner = authoring();
  merge(runner.pr, "driver");
  const { write, run } = runner.rows();
  assert.equal(write.phase.kind, "conflict");
  assert.match(write.phase.next, /without a human sign-off of runtime/);
  assert.equal(run.phase.kind, "prerequisites");
  runner.hub.reviews = [approve("owner", runner.pr.head)];
  assert.equal(runner.rows().write.phase.kind, "done");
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
  assert.equal(hub.claimComments(next.issue).length, 0);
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
      },
      {
        task: "design",
        generation: 2,
        session: "other",
        attempt: next.attempt,
        start: a.start,
        text: taskText(a),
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
  assert.equal(hub.claimComments(mine.issue).length, 0);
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
  // Rewrite the claim into its pre-IS5 form: on the task issue, no task.
  const claim = hub.claimComments(work.specIssue)[0];
  claim.issue = work.issue;
  claim.body = claim.body.replace(/"task":"[^"]*",/, "");
  const pr = pull(work.task);
  hub.pulls.set(work.branch, pr);
  const land = { ...c, land: work.task };
  const rival = hub.post(
    work.issue,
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

test("progress PR edits preserve approved prose and leave human sign-off to the owner", () => {
  const folders = new Map([[folder.name, folder]]),
    plan = compile("mapping", [folder]);
  const edits = checkboxEdits(
    folders,
    plan,
    new Set(["design", "generate", "fixtures", "release"]),
    "specs",
    (path) => [{ path, mode: "100644", sha: "blob" }],
  );
  assert.equal(edits[0].path, "specs/mapping.md");
  assert.match(edits[0].content!, /\[x\] `build`/);
  assert.match(edits[0].content!, /\[ \] `release`/);
  assert.equal(
    revision(folder),
    revision({ ...folder, files: { "mapping.md": edits[0].content! } }),
  );
});
test("final integration retains the first merge during a partial multi-repository landing", () => {
  const { c, hub } = setup();
  const [assignment] = runPass(c, true).assignments;
  const state = c.ledger.read().state;
  const repos = ["one", "two"];
  const p = policy({
    ...settings,
    repositories: Object.fromEntries(
      repos.map((k) => [
        k,
        { repository: `team/${k}`, base: "develop", checks: ["ci"] },
      ]),
    ),
    integrations: Object.fromEntries(
      repos.map((k) => [
        k,
        { base: "main", checks: ["final-ci"], landing: "human" },
      ]),
    ),
  });
  const done = new Map<string, Evidence>();
  state.tasks = {};
  for (const key of repos) {
    const dest = p.repositories[key];
    const proof = {
      task: key,
      head: "task-" + key,
      repository: dest.repository,
      commit: "merged-" + key,
      url: `https://github.com/${slug}/pull/12`,
      at: now,
    };
    done.set(key, proof);
    state.tasks[key] = {
      finished: proof,
      attempt: {
        assignment: { ...assignment, task: key, destination: dest },
        session: "one",
        host: "local",
      },
    };
  }
  hub.ref = (repo, base) => (base === "develop" ? "frozen-" + repo : "main");
  hub.observe = (d) => {
    const key = d.repository.split("/")[1];
    return pull(key, {
      head: "frozen-" + d.repository,
      merged: key === "one" || second ? now : null,
      commit: "final-" + key,
      contained: true,
    });
  };
  let second = false;
  const first = integrate(hub, p, state, done, true, () => {});
  assert.deepEqual(
    first.map((e) => e.state),
    ["merged", "ready"],
  );
  second = true;
  const all = integrate(hub, p, state, done, true, () => {});
  assert.deepEqual(
    all.map((e) => e.state),
    ["merged", "merged"],
  );
  assert.equal(state.integrated?.one.commit, "final-one");
});

test("an integration names its final repository, whose checks and reviews govern the final PR", () => {
  const shadow = (integration: Record<string, unknown>) =>
    policy({
      ...settings,
      repositories: {
        sdk: { repository: "team/sdk-next", base: "main", checks: ["test"] },
      },
      integrations: { sdk: { base: "main", checks: ["ci"], ...integration } },
    });
  assert.throws(() => shadow({}), /branches must differ/);
  assert.throws(
    () => shadow({ repository: "TEAM/sdk-next" }),
    /branches must differ/,
  );
  assert.equal(
    shadow({ base: "stable" }).integrations.sdk.repository,
    "team/sdk-next",
  );
  assert.throws(() => shadow({ repository: "bad" }), /owner\/repository/);
  const p = shadow({
    repository: "team/sdk",
    reviews: 1,
    reviewers: ["maintainer"],
    landing: "human",
    shareTaskText: true,
  });
  const final = p.integrations.sdk;
  assert.deepEqual(
    [final.repository, final.base, final.checks, final.reviews],
    ["team/sdk", "main", ["ci"], 1],
  );
  assert.equal(final.shareTaskText, true);
  assert.equal(p.repositories.sdk.repository, "team/sdk-next");

  const { c, hub } = setup();
  const [assignment] = runPass(c, true).assignments;
  const state = c.ledger.read().state;
  const proof = {
    task: "design",
    head: "task-design",
    repository: "team/sdk-next",
    commit: "merged-design",
    url: `https://github.com/${slug}/pull/12`,
    at: now,
  };
  state.tasks = {
    design: {
      finished: proof,
      attempt: {
        assignment: { ...assignment, destination: p.repositories.sdk },
        session: "one",
        host: "local",
      },
    },
  };
  const done = new Map([["design", proof]]);
  hub.ref = (repo) => (repo === "team/sdk-next" ? "shadow-head" : "final-base");
  hub.forkOf = () => true;
  hub.compare = () => true;
  const facts = pull("integrate", { head: "shadow-head", missing: ["ci"] });
  const seen: Destination[] = [];
  hub.observe = (d) => (seen.push(d), facts);
  const run = () => integrate(hub, p, state, done, true, () => {})[0];
  let row = run();
  assert.equal(seen[0], final);
  assert.deepEqual(
    [row.repository, row.wait, row.owner],
    ["team/sdk", "checks", "CI"],
  );
  facts.missing = [];
  facts.reviewed = false;
  row = run();
  assert.deepEqual([row.wait, row.owner], ["human-review", "maintainer"]);
  facts.reviewed = true;
  row = run();
  assert.deepEqual([row.state, row.wait], ["ready", "human-merge"]);
  const r = remotes("team/sdk-next");
  try {
    r.land(r.squash);
    proof.commit = r.task;
    Object.assign(facts, {
      merged: now,
      head: r.head,
      contained: true,
      commit: r.squash,
    });
    row = run();
  } finally {
    r.close();
  }
  assert.equal(row.state, "merged");
  assert.equal(row.artifact?.repository, "team/sdk");
  assert.equal(state.integrated?.sdk.commit, r.squash);
});

/**
 * Local bare repositories that stand in for github.com: a shadow whose base
 * holds a task commit, and the commits a final PR can land as.
 */
function remotes(shadow = "fork/sdk-next", final = "team/sdk") {
  const root = mkdtempSync(join(tmpdir(), "avoozl-remotes-")),
    work = join(root, "work"),
    saved = { ...process.env };
  git(root, ["init", "--quiet", work]);
  const tree = (text: string) => {
    writeFileSync(join(work, "a.txt"), text);
    git(work, ["add", "a.txt"]);
    return git(work, ["write-tree"]).trim();
  };
  const commit = (t: string, ...parents: string[]) =>
    git(work, [
      "-c",
      "user.name=Test",
      "-c",
      "user.email=test@example.invalid",
      "commit-tree",
      t,
      ...parents.flatMap((p) => ["-p", p]),
      "-m",
      "c",
    ]).trim();
  const [baseTree, taskTree, nextTree] = ["base", "task", "next"].map(tree);
  const base = commit(baseTree),
    task = commit(taskTree, base),
    next = commit(nextTree, task),
    moved = commit(baseTree, base),
    rebased = commit(taskTree, base);
  for (const repo of [shadow, final])
    git(root, ["init", "--quiet", "--bare", join(root, `${repo}.git`)]);
  Object.assign(process.env, {
    GIT_CONFIG_COUNT: "1",
    GIT_CONFIG_KEY_0: `url.file://${root}/.insteadOf`,
    GIT_CONFIG_VALUE_0: "https://github.com/",
  });
  const push = (repo: string, ...refs: string[]) =>
    git(work, ["push", "--quiet", join(root, `${repo}.git`), ...refs]);
  return {
    task,
    head: task,
    other: commit(nextTree, base),
    merge: commit(taskTree, base, task),
    squash: commit(taskTree, base),
    stale: commit(taskTree, moved),
    rebaseHead: next,
    rebased: commit(nextTree, rebased),
    /** Put head on the shadow's base and the PR, and landed on the final base. */
    land(landed: string, head = task) {
      push(shadow, `+${head}:refs/heads/main`);
      push(final, `+${landed}:refs/heads/main`, `+${head}:refs/pull/11/head`);
    },
    close() {
      for (const key of [
        "GIT_CONFIG_COUNT",
        "GIT_CONFIG_KEY_0",
        "GIT_CONFIG_VALUE_0",
      ])
        if (saved[key] === undefined) delete process.env[key];
        else process.env[key] = saved[key];
      rmSync(root, { recursive: true, force: true });
    },
  };
}
function shadowSetup(integration: Record<string, unknown> = {}) {
  const p = policy({
    ...settings,
    repositories: {
      sdk: { repository: "fork/sdk-next", base: "main", checks: ["test"] },
    },
    integrations: {
      sdk: {
        repository: "team/sdk",
        base: "main",
        checks: ["ci"],
        landing: "human",
        ...integration,
      },
    },
  });
  const { c, hub } = setup();
  const [assignment] = runPass(c, true).assignments;
  const state = c.ledger.read().state;
  const proof = {
    task: "design",
    head: "task-design",
    repository: "fork/sdk-next",
    commit: "merged-design",
    url: "https://github.com/fork/sdk-next/pull/3",
    at: now,
  };
  state.tasks = {
    design: {
      finished: proof,
      attempt: {
        assignment: { ...assignment, destination: p.repositories.sdk },
        session: "one",
        host: "local",
      },
    },
  };
  const refs: Record<string, string> = { "fork/sdk-next:main": "shadow-1" };
  hub.ref = (repo, base) => refs[`${repo}:${base}`] ?? null;
  hub.compare = () => true;
  const opened: { head: string; body: string }[] = [],
    pushes: string[][] = [],
    seen: string[] = [];
  let open: PullFact | null = null;
  hub.api = <T>(endpoint: string, method = "GET", body?: unknown) => {
    assert.deepEqual([endpoint, method], ["repos/team/sdk/pulls", "POST"]);
    opened.push(body as { head: string; body: string });
    open = pull("integrate", { head: refs["fork/sdk-next:main"] });
    return null as T;
  };
  hub.push = (...args) => {
    pushes.push(args);
    refs[`${args[3]}:${args[4]}`] = args[2];
  };
  hub.observe = (_d, branch, _start, _binding, from) => {
    seen.push(`${from}:${branch}`);
    if (open) open.head = refs["fork/sdk-next:main"];
    return open;
  };
  const run = () =>
    integrate(hub, p, state, new Map([["design", proof]]), true, () => {})[0];
  const current = () => open;
  return { hub, state, refs, opened, pushes, seen, run, current };
}
test("a shadow fork opens a cross-repository final PR that follows the shadow's base", () => {
  const t = shadowSetup();
  t.hub.forkOf = (repo, upstream) =>
    repo === "fork/sdk-next" && upstream === "team/sdk";
  let row = t.run();
  assert.deepEqual(t.pushes, []);
  assert.equal(t.opened[0].head, "fork:main");
  assert.match(t.opened[0].body, /fork\/sdk-next:main/);
  assert.doesNotMatch(t.opened[0].body, /pull\/3/);
  assert.deepEqual(t.seen.at(-1), "fork/sdk-next:main");
  assert.deepEqual(
    [row.state, row.head, row.source],
    ["ready", "shadow-1", "fork/sdk-next:main"],
  );
  assert.deepEqual(t.state.freeze, {});
  t.refs["fork/sdk-next:main"] = "shadow-2";
  row = t.run();
  assert.equal(t.opened.length, 1);
  assert.deepEqual([row.state, row.head], ["ready", "shadow-2"]);
});
test("a non-fork shadow pushes its base head to a final branch and moves the PR with it", () => {
  const t = shadowSetup({ shareTaskText: true });
  t.hub.forkOf = () => false;
  const branch = "avoozl-final/mapping/sdk";
  let row = t.run();
  assert.deepEqual(t.pushes, [
    ["fork/sdk-next", "main", "shadow-1", "team/sdk", branch],
  ]);
  assert.equal(t.opened[0].head, branch);
  assert.match(t.opened[0].body, /fork\/sdk-next:main/);
  assert.match(
    t.opened[0].body,
    /https:\/\/github\.com\/fork\/sdk-next\/pull\/3/,
  );
  assert.equal(t.seen.at(-1), `team/sdk:${branch}`);
  assert.deepEqual([row.state, row.head], ["ready", "shadow-1"]);
  t.run();
  assert.equal(t.pushes.length, 1);
  t.refs["fork/sdk-next:main"] = "shadow-2";
  row = t.run();
  assert.deepEqual(t.pushes[1], [
    "fork/sdk-next",
    "main",
    "shadow-2",
    "team/sdk",
    branch,
  ]);
  assert.deepEqual([row.state, row.head], ["ready", "shadow-2"]);
  assert.equal(t.opened.length, 1);
  const r = remotes();
  try {
    r.land(r.merge);
    t.state.tasks.design.finished!.commit = r.task;
    t.refs["fork/sdk-next:main"] = r.head;
    Object.assign(t.current()!, {
      merged: now,
      contained: true,
      commit: r.merge,
    });
    row = t.run();
  } finally {
    r.close();
  }
  assert.equal(row.state, "merged");
  assert.deepEqual(
    [row.artifact?.repository, row.artifact?.source],
    ["team/sdk", "fork/sdk-next:main"],
  );
});
test("a shadow's final PR verifies a merge, an up-to-date squash or rebase, and nothing else", () => {
  const r = remotes();
  try {
    const verdict = (landed: string, head = r.head, task = r.task) => {
      const t = shadowSetup();
      t.hub.forkOf = () => true;
      t.state.tasks.design.finished!.commit = task;
      t.refs["fork/sdk-next:main"] = head;
      r.land(landed, head);
      t.run();
      Object.assign(t.current()!, { merged: now, commit: landed });
      const row = t.run();
      return [row.state, row.wait, row.state === "merged" ? "" : row.next];
    };
    const merged = ["merged", "ready", ""];
    assert.deepEqual(verdict(r.merge), merged);
    assert.deepEqual(verdict(r.squash), merged);
    assert.deepEqual(verdict(r.rebased, r.rebaseHead), merged);
    assert.deepEqual(verdict(r.merge, r.head, r.other), [
      "waiting",
      "conflict",
      `The final PR head ${r.head} is missing task commit ${r.other}.`,
    ]);
    const mismatch = (landed: string) => [
      "waiting",
      "conflict",
      `The final PR head ${r.head} doesn't match its landing ${landed}.`,
    ];
    assert.deepEqual(verdict(r.other), mismatch(r.other));
    assert.deepEqual(verdict(r.stale), mismatch(r.stale));
  } finally {
    r.close();
  }
});
test("a refused push or final PR shows configuration with GitHub's message", () => {
  const t = shadowSetup();
  t.hub.forkOf = () => false;
  t.hub.push = () => {
    throw Error("remote: Permission to team/sdk.git denied to driver.");
  };
  let row = t.run();
  assert.deepEqual(
    [row.wait, row.next],
    [
      "configuration",
      "GitHub refused the final PR: remote: Permission to team/sdk.git denied to driver.",
    ],
  );
  assert.equal(t.opened.length, 0);
  const u = shadowSetup();
  u.hub.forkOf = () => true;
  u.hub.api = () => {
    throw new GitHubHttpError(422, "Validation Failed (HTTP 422)");
  };
  row = u.run();
  assert.deepEqual(
    [row.wait, row.next],
    [
      "configuration",
      "GitHub refused the final PR: Validation Failed (HTTP 422)",
    ],
  );
  assert.equal(u.state.integrationRequests?.sdk, undefined);
  assert.equal(u.run().wait, "configuration");
});
test("a shadow integration's wait row names the shadow as its source", () => {
  const { c, hub } = setup();
  c.policy = {
    ...settings,
    publicationTask: "release",
    integrations: {
      sdk: {
        ...settings.repositories.sdk,
        repository: "upstream/sdk",
        checks: ["ci"],
        landing: "human",
      },
    },
  };
  hub.forkOf = () => true;
  for (let i = 0; i < 4; i++)
    for (const a of runPass(c, true).assignments)
      hub.pulls.set(
        a.branch,
        pull(a.task, {
          merged: now,
          contained: true,
          commit: "merged-" + a.task,
        }),
      );
  hub.pulls.set("main", pull("integrate", { head: "base", missing: ["ci"] }));
  const wait = runPass(c, true).waits[0];
  assert.deepEqual(
    [wait.task, wait.phase.kind, wait.source],
    ["integrate upstream/sdk:main", "checks", "test/sdk:main"],
  );
});
test("discovery enrolls root task specs and leaves linked children under their parent", () => {
  const parent = {
    name: "parent",
    flat: true,
    exists: true,
    files: {
      "parent.md": "## Tasks\n- [ ] `phase` Deliver [mapping](mapping.md)",
    },
  };
  const prose = {
    name: "notes",
    flat: true,
    exists: true,
    files: { "notes.md": "# Proposal" },
  };
  assert.deepEqual(epicRoots([folder, prose, parent]), ["parent"]);
});

test("GitHub requires a merged PR on the intended branch; human sign-off survives a queue merge", () => {
  const hub = new GitHub();
  hub.list = <T>(path: string) =>
    (path.endsWith("/reviews")
      ? [
          {
            user: { login: "reviewer", type: "User" },
            commit_id: "proposal",
            submitted_at: now,
            state: "APPROVED",
          },
        ]
      : [{ number: 4 }]) as T[];
  const pr = {
    merged: false,
    merged_at: now,
    merge_commit_sha: "landed",
    base: { ref: "main", repo: { full_name: slug } },
    head: { sha: "proposal" },
    commits: 2,
    merged_by: { login: "queue[bot]", type: "Bot" },
  };
  hub.api = <T>() => pr as T;
  assert.equal(hub.mergedPull(slug, "landed", "main"), null);
  pr.merged = true;
  assert.equal(hub.mergedPull(slug, "landed", "other"), null);
  const landed = hub.mergedPull(slug, "landed", "main")!;
  hub.writer = () => false;
  assert.equal(hub.manualSigner(slug, landed, [], "driver"), false);
  hub.writer = () => true;
  assert.equal(hub.manualSigner(slug, landed, [], "driver"), true);
  assert.equal(
    hub.manualSigner(slug, landed, ["release-owner"], "driver"),
    false,
  );
});

test("an unindexed merge hint needs the exact landed SHA and destination", () => {
  const hub = new GitHub();
  const pr = {
    number: 7,
    merged: true,
    merged_at: now,
    merge_commit_sha: "landed",
    base: { ref: "main", repo: { full_name: slug } },
    head: { sha: "reviewed" },
  };
  hub.list = <T>(path: string) =>
    (path.includes("state=closed") ? [pr] : []) as T[];
  hub.api = <T>() => pr as T;
  assert.equal(hub.mergedPull(slug, "landed", "main", 7)?.number, 7);
  assert.equal(
    hub.mergedPull(slug, "landed", "main", undefined, true)?.number,
    7,
  );
  assert.equal(hub.mergedPull(slug, "forged", "main", 7), null);
  assert.equal(hub.mergedPull(slug, "landed", "other", 7), null);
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

test("a local landing instruction applies to its own ready PR after required checks", () => {
  const { c, hub } = setup();
  c.policy = { ...settings, tasks: {} };
  delete c.land;
  const [work] = runPass(c, true).assignments;
  const pr = pull(work.task);
  hub.pulls.set(work.branch, pr);
  const waiting = runPass(c, true).rows[0];
  assert.equal(waiting.phase.kind, "human-merge");
  assert.equal(waiting.pullUrl, pr.url);
  assert.equal(pr.merged, null);
  const land = { ...c, land: work.task };
  runPass({ ...land, login: "other" }, true);
  assert.equal(pr.merged, null);
  pr.reviewed = false;
  assert.equal(runPass(land, true).rows[0].phase.kind, "human-review");
  pr.reviewed = true;
  pr.missing = ["test"];
  assert.equal(runPass(land, true).rows[0].phase.kind, "checks");
  pr.missing = [];
  runPass(land, true);
  assert.ok(pr.merged);
  assert.equal(runPass(land, true).assignments.length, 2);
});

test("an external runner can request a human decision and report the destination PR", () => {
  const { c, hub } = setup();
  delete c.session;
  let status: HostResult = {
    state: "accepted",
    id: "run-1",
    wait: "human",
    detail: "Review the proposed mapping.",
  };
  const dispatches: string[] = [];
  c.worker = {
    call(operation, assignment, run) {
      if (operation === "dispatch") {
        dispatches.push(assignment.task);
        return {
          state: "accepted",
          id: assignment.task === "design" ? "run-1" : assignment.attempt,
        };
      }
      assert.equal(operation, "lookup");
      assert.equal(run, "run-1");
      return status;
    },
  };
  runPass(c, true);
  const blocked = runPass(c, true);
  assert.equal(blocked.rows[0].phase.kind, "human-host");
  assert.equal(blocked.rows[0].phase.next, status.detail);
  assert.equal(blocked.rows[1].phase.kind, "prerequisites");
  status = { state: "failed", detail: "Inspect the existing run." };
  assert.equal(runPass(c, true).rows[0].phase.kind, "configuration");
  const pullUrl = `https://github.com/${slug}/pull/11`;
  status = { state: "accepted", id: "run-1", pullUrl };
  const pr = pull("design", { url: pullUrl });
  hub.published = (_dest, url) => {
    assert.equal(url, pullUrl);
    return { number: 11, repo: slug, branch: "work/design", head: pr.head };
  };
  hub.observe = (_dest, b, _start?, binding?) =>
    b === branch("design") && binding ? pr : null;
  hub.commit = (_repo, sha) =>
    hub.commits.get(sha) ?? {
      sha,
      tree: { sha: "tree" },
      parents: [{ sha: "base" }],
      message: "",
    };
  hub.commits.set(pr.head, {
    sha: pr.head,
    tree: { sha: "tree" },
    parents: [{ sha: "base" }],
    message: "work",
  });
  assert.equal(runPass(c, true).rows[0].phase.kind, "human-merge");
  Object.assign(pr, { merged: now, contained: true, commit: "landed" });
  const next = runPass(c, true);
  assert.equal(next.rows[0].phase.kind, "done");
  assert.deepEqual(dispatches.sort(), ["design", "fixtures", "generate"]);
});

test("a resumed worker receives each new review once on the same PR", () => {
  const { c, hub } = setup();
  const received: unknown[] = [];
  delete c.session;
  c.worker = {
    call(operation, _assignment, run, feedback) {
      if (operation === "repair") {
        assert.equal(run, "original");
        received.push(feedback?.sources);
      }
      return { state: "accepted", id: "original" };
    },
  };
  runPass(c, true);
  const pr = pull("design", { changes: true, reviewed: false });
  const review = {
    kind: "review" as const,
    name: "reviewer",
    head: "older",
    url: pr.url + "#pullrequestreview-1",
  };
  pr.sources = [review];
  hub.pulls.set(branch("design"), pr);
  const inspect = () => runPass(c, true).rows[0];
  assert.deepEqual(inspect().feedback, [review]);
  assert.equal(inspect().phase.kind, "repair");
  assert.deepEqual(received, [[review]]);
  pr.head = "updated";
  pr.incorporated = false;
  assert.equal(inspect().phase.kind, "base-update");
  pr.incorporated = true;
  pr.missing = ["test"];
  assert.equal(inspect().phase.kind, "checks");
  pr.missing = [];
  assert.equal(inspect().phase.owner, "reviewer");
  assert.equal(inspect().phase.kind, "human-review");
  const again = {
    ...review,
    head: pr.head,
    url: pr.url + "#pullrequestreview-2",
  };
  pr.sources = [again];
  assert.equal(inspect().phase.kind, "repair");
  assert.deepEqual(received, [[review], [again]]);
  assert.equal(inspect().pullUrl, pr.url);
});

function comparableLandings() {
  const { c } = setup();
  runPass(c, true);
  const journal = c.ledger.read().state;
  const template = journal.tasks.design;
  journal.tasks = {};
  for (let i = 0; i < 20; i++) {
    const id = String(i),
      start = i * 50,
      wait = i < 10 ? 12 : 4;
    journal.tasks[id] = {
      ...template,
      ready: atMinute(start),
      firstDispatch: atMinute(start + wait),
      finished: {
        task: id,
        repository: slug,
        head: id,
        commit: id,
        url: `https://github.com/${slug}/pull/12`,
        at: atMinute(start + 40),
      },
      history:
        i === 19
          ? []
          : [
              {
                kind: "checks",
                since: atMinute(start + wait),
                end: atMinute(start + wait * 2),
              },
            ],
    };
  }
  return journal;
}
test("ten-landing windows report observed waits and exclude missing samples", () => {
  const journal = comparableLandings();
  const { recent, previous } = performance(journal, settings)[0].waitWindows;
  assert.deepEqual(recent.readyToDispatch, { samples: 10, medianMinutes: 4 });
  assert.deepEqual(previous.checks, { samples: 10, medianMinutes: 12 });
  assert.deepEqual(recent.checks, { samples: 9, medianMinutes: 4 });
  assert.deepEqual(recent.review, { samples: 0, medianMinutes: null });
});
test("pace uses comparable machine time by default and respects explicit targets", () => {
  const journal = comparableLandings();
  const pace = (baselineMinutes?: number) =>
    performance(journal, { ...settings, baselineMinutes })[0];
  assert.equal(pace().investigate, false);
  // Both windows averaged 40 elapsed minutes. In the earlier window each
  // task spent 28 of those waiting for people.
  for (let i = 0; i < 10; i++) journal.tasks[String(i)].humanMs = 28 * 60000;
  assert.deepEqual(pace().baseline, { source: "previous window", minutes: 12 });
  assert.equal(pace().investigate, true);
  assert.match(
    performanceNotices([pace()])[0],
    /40 minutes over 10 tasks, compared with 12 minutes/,
  );
  assert.equal(pace(20).investigate, false);
  assert.equal(pace(19).investigate, true);
  for (let i = 0; i < 20; i++)
    journal.tasks[String(i)].humanMs = (i < 10 ? 38 : 35) * 60000;
  assert.equal(pace().investigate, false); // From 2 to 5 minutes is below one sweep.
  delete journal.tasks["0"];
  assert.equal(pace().baseline, null);
  assert.equal(pace().investigate, false);
});

// BU1: Avoozl merges the base into a clean task branch through GitHub.
function updating() {
  const { c, hub } = setup();
  c.policy = { ...settings, tasks: {} };
  const calls: { method: string; endpoint: string; input: unknown }[] = [],
    updates: { number: number; head: string }[] = [],
    api = hub.api.bind(hub);
  hub.api = <T>(endpoint: string, method = "GET", input?: unknown): T => {
    calls.push({ method, endpoint, input });
    return api<T>(endpoint, method, input);
  };
  hub.updateBranch = (repo, number, head) => {
    assert.equal(repo, slug);
    updates.push({ number, head });
  };
  hub.conflictPaths = () => ["docs/guide.md"];
  const [assignment] = runPass(c, true).assignments;
  const pr = pull("design", {
    incorporated: false,
    behind: true,
    baseHead: "moved-base",
    mergeable: true,
    pending: [],
  });
  hub.pulls.set(assignment.branch, pr);
  return { c, hub, pr, calls, updates, assignment };
}
test("a task PR behind its base gets one update with its head as the expected head and lands only after checks pass on the new head", () => {
  const { c, pr, calls, updates } = updating();
  const first = runPass(c, true);
  assert.deepEqual(updates, [{ number: 11, head: "head-design" }]);
  assert.equal(first.rows[0].phase.kind, "base-update");
  assert.equal(first.rows[0].phase.owner, "driver");
  assert.ok(first.actions.includes("Requested a base update for design"));
  assert.equal(pr.merged, null);
  // A pass on the same PR head and base head makes no second call.
  assert.equal(runPass(c, true).rows[0].phase.kind, "base-update");
  assert.equal(updates.length, 1);
  // A read-only pass never calls GitHub's update.
  pr.baseHead = "newer-base";
  assert.match(runPass(c, false).rows[0].phase.next, /on a writing pass/);
  assert.equal(updates.length, 1);
  // GitHub merged the base: the new head waits for its own checks.
  Object.assign(pr, {
    head: "merged-head",
    incorporated: true,
    behind: false,
    missing: ["test"],
  });
  assert.equal(runPass(c, true).rows[0].phase.kind, "checks");
  assert.equal(pr.merged, null);
  pr.missing = [];
  assert.equal(runPass(c, true).rows[0].phase.kind, "landing");
  assert.equal(pr.commit, "landed-merged-head");
  assert.equal(runPass(c, true).rows[0].phase.kind, "done");
  assert.equal(updates.length, 1);
  // No pass rebases or force pushes a task branch.
  assert.ok(
    calls.every(
      (call) =>
        !/update-branch|\/git\/refs\//.test(call.endpoint) ||
        (call.input as { force?: boolean } | undefined)?.force !== true,
    ),
  );
  const stored = JSON.stringify(c.ledger.read().state);
  assert.match(stored, /"head-design\.\.moved-base":/);
});
test("a pending required check holds the base update unless GitHub reports a conflict", () => {
  const { c, pr, updates } = updating();
  Object.assign(pr, { pending: ["test"], missing: ["test"] });
  const held = runPass(c, true).rows[0];
  assert.equal(held.phase.kind, "base-update");
  assert.match(held.phase.next, /Waiting for test/);
  assert.equal(updates.length, 0);
  pr.pending = [];
  runPass(c, true);
  assert.deepEqual(updates, [{ number: 11, head: "head-design" }]);
  // A conflicting head can't land, so its round goes out at once instead.
  Object.assign(pr, {
    head: "pushed",
    pending: ["test"],
    mergeable: false,
  });
  assert.equal(runPass(c, true).rows[0].phase.kind, "repair");
  assert.equal(updates.length, 1);
});
test("a refused update is not retried for the same heads", () => {
  const { c, hub, pr } = updating();
  let tries = 0;
  hub.updateBranch = () => {
    tries++;
    throw new GitHubHttpError(422, "expected head sha didn't match");
  };
  assert.match(
    runPass(c, true).rows[0].phase.next,
    /GitHub refused to update .* expected head sha/,
  );
  runPass(c, true);
  assert.equal(tries, 1);
  pr.head = "moved";
  runPass(c, true);
  assert.equal(tries, 2);
  // Only the current head's pairs stay in the stored state.
  assert.deepEqual(
    Object.keys(c.ledger.read().state.tasks.design.attempt?.updates ?? {}),
    ["moved..moved-base"],
  );
});
test("a pass that doesn't hold the attempt makes no update and names its holder", () => {
  const { c, updates } = updating();
  const other = runPass({ ...c, session: "other" }, true).rows[0];
  assert.equal(other.phase.kind, "base-update");
  assert.equal(other.phase.owner, "driver (one)");
  assert.equal(updates.length, 0);
});
test("GitHub's update merges the base with the read head as the expected head", () => {
  const hub = new GitHub(),
    sent: unknown[] = [];
  hub.api = <T>(endpoint: string, method = "GET", input?: unknown): T => {
    sent.push({ endpoint, method, input });
    return { message: "Updating pull request branch." } as T;
  };
  hub.updateBranch(slug, 34, "abc");
  assert.deepEqual(sent, [
    {
      endpoint: `repos/${slug}/pulls/34/update-branch`,
      method: "PUT",
      input: { expected_head_sha: "abc" },
    },
  ]);
});
test("the real GitHub reader reports a head behind its base, its mergeability and pending checks", () => {
  const hub = new GitHub(),
    dest = policy({ ...settings, tasks: {} }).repositories.sdk;
  const pr = {
    number: 34,
    head: { ref: "work", sha: "head", repo: { full_name: slug } },
    base: { ref: "main", repo: { full_name: slug } },
    state: "open",
    merged: false,
    merged_at: null,
    merge_commit_sha: null,
    created_at: now,
    html_url: "pr",
    draft: false,
    user: { login: "author" },
    requested_reviewers: [],
    mergeable: false,
  };
  let running = true;
  hub.api = <T>() => pr as T;
  hub.list = <T>(endpoint: string) =>
    (endpoint.includes("/pulls?")
      ? [pr]
      : endpoint.includes("check-runs")
        ? [
            {
              name: "test",
              head_sha: "head",
              id: 1,
              status: running ? "in_progress" : "completed",
              conclusion: running ? null : "success",
              started_at: now,
              completed_at: running ? null : now,
            },
          ]
        : []) as T[];
  hub.ref = () => "moved-base";
  hub.writer = () => true;
  hub.compare = (_repo, a) => a !== "moved-base";
  const read = () => hub.observe(dest, "work", "start")!;
  assert.equal(read().behind, true);
  assert.equal(read().incorporated, false);
  assert.equal(read().mergeable, false);
  assert.deepEqual(read().pending, ["test"]);
  running = false;
  hub.compare = () => true;
  assert.equal(read().behind, false);
  assert.equal(read().incorporated, true);
  assert.deepEqual(read().pending, []);
});

// BU2: a conflicting base goes to the task's worker as one repair round.
function conflicting() {
  const { c, hub, pr, updates } = updating();
  const reads: { base: string; head: string }[] = [];
  hub.conflictPaths = (repo, base, head) => {
    assert.equal(repo, slug);
    reads.push({ base, head });
    return ["docs/guide.md", "src/default.ts"];
  };
  Object.assign(pr, { mergeable: false, pending: ["test"], missing: ["test"] });
  return { c, pr, updates, reads };
}
const conflictSource = (head = "head-design", base = "moved-base") => ({
  kind: "conflict",
  name: "main",
  head,
  base,
  paths: ["docs/guide.md", "src/default.ts"],
  url: `https://github.com/${slug}/pull/11`,
});
// A remote claim whose PR doesn't merge its moved base cleanly.
function remoteConflict(worker: NonNullable<Context["worker"]>) {
  const { c, hub } = setup();
  c.policy = { ...settings, tasks: {} };
  delete c.session;
  c.worker = worker;
  hub.conflictPaths = () => ["docs/guide.md", "src/default.ts"];
  runPass(c, true);
  const pr = pull("design", {
    incorporated: false,
    behind: true,
    baseHead: "moved-base",
    mergeable: false,
    pending: [],
  });
  return { c, hub, pr };
}
test("a conflicting PR sends one repair with a conflict source naming the PR head, the base head and each path", () => {
  const { c, pr, updates, reads } = conflicting();
  const first = runPass(c, true);
  const [row] = first.rows;
  assert.equal(row.phase.kind, "repair");
  assert.equal(row.phase.owner, "driver (one)");
  assert.deepEqual(row.feedback, [conflictSource()]);
  assert.ok(first.actions.includes("Requested a conflict round for design"));
  assert.equal(first.assignments.length, 1);
  assert.deepEqual(reads, [{ base: "moved-base", head: "head-design" }]);
  // GitHub can't merge a conflict, so no update-branch call is made.
  assert.equal(updates.length, 0);
  // The stored round holds only paths and SHAs, not the brief.
  const repairs = () =>
    Object.values(c.ledger.read().state.tasks.design.attempt!.repairs ?? {});
  assert.deepEqual(repairs()[0].sources, [conflictSource()]);
  assert.equal(repairs()[0].finding, undefined);
  assert.equal(repairs()[0].head, "head-design");
  // A second pass on the same heads sends no second round.
  const again = runPass(c, true);
  assert.equal(again.rows[0].phase.kind, "repair");
  assert.ok(!again.actions.some((a) => a.includes("conflict round")));
  assert.equal(reads.length, 1);
  assert.equal(repairs().length, 1);
  // A read-only pass sends nothing for a new pair.
  pr.baseHead = "newer-base";
  assert.match(runPass(c, false).rows[0].phase.next, /on a writing pass/);
  assert.equal(reads.length, 1);
  // A new base head is a new pair, which gets its own round.
  assert.equal(runPass(c, true).rows[0].phase.kind, "repair");
  assert.deepEqual(reads.at(-1), { base: "newer-base", head: "head-design" });
  assert.equal(repairs().length, 2);
});
test("the conflict brief says which resolutions are clear-cut, to report blocked otherwise, and to comment how each path was resolved", () => {
  const { c } = conflicting();
  const next = runPass(c, true).rows[0].phase.next;
  for (const part of [
    /main at moved-base doesn't merge cleanly into avoozl\/mapping\/design at head-design/,
    /docs\/guide\.md, src\/default\.ts/,
    /Merge main into the existing branch/,
    /keep both changes/,
    /reapply one side's change to code the other side moved or renamed/,
    /a change the other side already made in another way/,
    /push without force/,
    /one PR comment that names each resolved path .* any base line you dropped and why/,
    /choice between outcomes .* push nothing and report blocked, naming those paths/,
  ])
    assert.match(next, part);
  // The brief is rebuilt the same after the stored state drops it.
  assert.equal(runPass(c, true).rows[0].phase.next, next);
});
test("a remote worker gets the conflict round once on its run", () => {
  const calls: { operation: string; run?: string; sources?: unknown }[] = [];
  const { c, hub, pr } = remoteConflict({
    call(operation, _a, run, feedback) {
      calls.push({ operation, run, sources: feedback?.sources });
      return { state: "accepted", id: "original" };
    },
  });
  hub.pulls.set(branch("design"), pr);
  const row = runPass(c, true).rows[0];
  assert.equal(row.phase.kind, "repair");
  assert.equal(row.phase.owner, "original");
  runPass(c, true);
  assert.deepEqual(
    calls.filter((x) => x.operation === "repair"),
    [{ operation: "repair", run: "original", sources: [conflictSource()] }],
  );
});
test("a task whose run is gone gets the conflict round as a new assignment on the same branch", () => {
  const dispatched: {
    attempt: string;
    branch: string;
    run?: string;
    existingHead?: string;
    sources?: unknown;
  }[] = [];
  let gone = false;
  const { c, hub, pr } = remoteConflict({
    call(operation, a, run, feedback) {
      if (operation === "repair" && gone) return { state: "not-started" };
      if (operation === "dispatch")
        dispatched.push({
          attempt: a.attempt,
          branch: a.branch,
          run,
          existingHead: a.existingHead,
          sources: feedback?.sources,
        });
      return {
        state: "accepted",
        id: dispatched.length > 1 ? "replacement" : "original",
      };
    },
  });
  const first = c.ledger.read().state.tasks.design.attempt!;
  assert.equal(first.run, "original");
  gone = true;
  hub.pulls.set(branch("design"), pr);
  const row = runPass(c, true).rows[0];
  assert.equal(row.phase.kind, "repair");
  assert.equal(row.phase.owner, "replacement");
  assert.equal(dispatched.length, 2);
  const round = dispatched[1];
  assert.equal(round.branch, branch("design"));
  assert.notEqual(round.attempt, first.assignment.attempt);
  assert.equal(round.run, undefined);
  assert.equal(round.existingHead, "head-design");
  assert.deepEqual(round.sources, [conflictSource()]);
  const after = c.ledger.read().state.tasks.design.attempt!;
  assert.equal(after.run, "replacement");
  // The claim and its assignment stay; only the run is new.
  assert.equal(after.assignment.attempt, first.assignment.attempt);
  assert.equal(after.claim, first.claim);
  // A second pass on the same heads sends nothing more.
  runPass(c, true);
  assert.equal(dispatched.length, 2);
});
test("an unacknowledged conflict round shows repair-failed and isn't resent", () => {
  let repairs = 0;
  const { c, hub, pr } = remoteConflict({
    call(operation) {
      if (operation !== "repair") return { state: "accepted", id: "original" };
      repairs++;
      return { state: "failed", detail: "Run closed." };
    },
  });
  hub.pulls.set(branch("design"), pr);
  const row = runPass(c, true).rows[0];
  assert.equal(row.phase.kind, "repair-failed");
  assert.match(row.phase.next, /Run closed/);
  assert.equal(runPass(c, true).rows[0].phase.kind, "repair-failed");
  assert.equal(repairs, 1);
});
test("GitHub's conflict paths are the paths both sides changed since their merge base", () => {
  const hub = new GitHub(),
    asked: string[] = [];
  hub.api = <T>(endpoint: string): T => {
    asked.push(endpoint);
    const files = endpoint.endsWith("/compare/base...head")
      ? [
          { filename: "src/b.ts" },
          { filename: "docs/new.md", previous_filename: "docs/old.md" },
          { filename: "only-head.ts" },
        ]
      : [
          { filename: "docs/old.md" },
          { filename: "src/b.ts" },
          { filename: "only-base.ts" },
        ];
    return { files } as T;
  };
  assert.deepEqual(hub.conflictPaths(slug, "base", "head"), [
    "docs/old.md",
    "src/b.ts",
  ]);
  assert.deepEqual(asked.sort(), [
    `repos/${slug}/compare/base...head`,
    `repos/${slug}/compare/head...base`,
  ]);
});

// BU3: a head after a conflict round lands only with its base and comment.
function resolving() {
  const { c, pr } = conflicting();
  const hub = c.hub as Forge,
    asked: unknown[][] = [];
  let commented = true;
  hub.resolution = (...args) => {
    asked.push(args);
    return commented;
  };
  assert.equal(runPass(c, true).rows[0].phase.kind, "repair");
  // The worker merges the base, pushes and checks pass on the new head.
  Object.assign(pr, {
    head: "resolved",
    incorporated: true,
    behind: false,
    mergeable: true,
    pending: [],
    missing: [],
  });
  return { c, hub, pr, asked, comment: (v: boolean) => (commented = v) };
}
test("a resolved head with passing checks and a resolution comment lands", () => {
  const { c, pr, asked } = resolving();
  assert.equal(runPass(c, true).rows[0].phase.kind, "landing");
  assert.equal(pr.commit, "landed-resolved");
  assert.deepEqual(asked[0], [slug, 11, "head-design", "resolved", "driver"]);
});
test("a resolved head missing the round's base head or its resolution comment doesn't land and shows conflict", () => {
  const { c, hub, pr, comment } = resolving();
  hub.compare = (_repo, ancestor) => ancestor !== "moved-base";
  let row = runPass(c, true).rows[0];
  assert.equal(row.phase.kind, "conflict");
  assert.match(
    row.phase.next,
    /pull\/11 at resolved doesn't contain main at moved-base/,
  );
  assert.match(
    row.phase.next,
    /head-design: docs\/guide\.md, src\/default\.ts/,
  );
  assert.equal(pr.merged, null);
  hub.compare = () => true;
  comment(false);
  row = runPass(c, true).rows[0];
  assert.equal(row.phase.kind, "conflict");
  assert.match(
    row.phase.next,
    /no resolution comment from @driver after the push/,
  );
  assert.equal(pr.merged, null);
  comment(true);
  assert.equal(runPass(c, true).rows[0].phase.kind, "landing");
  assert.equal(pr.commit, "landed-resolved");
});
test("the stored conflict round holds only paths, SHAs and counts", () => {
  const { c, comment } = resolving();
  comment(false);
  const next = runPass(c, true).rows[0].phase.next;
  const stored = c.ledger.read().state.tasks.design.attempt!;
  const rounds = Object.values(stored.repairs ?? {});
  assert.equal(rounds.length, 1);
  assert.deepEqual(Object.keys(rounds[0]).sort(), [
    "at",
    "attempt",
    "head",
    "key",
    "sources",
  ]);
  assert.deepEqual(rounds[0].sources, [conflictSource()]);
  const text = JSON.stringify(c.ledger.read().state);
  assert.ok(!text.includes(next));
  assert.ok(!text.includes("resolution comment"));
});
test("the real GitHub reader finds the worker's resolution comment after the push", () => {
  const hub = new GitHub(),
    asked: string[] = [];
  let comments: { user: { login: string } | null; created_at: string }[] = [];
  hub.api = <T>(endpoint: string): T => {
    asked.push(endpoint.replace(/\?.*/, ""));
    if (endpoint.includes("/compare/"))
      return {
        commits: [
          // A base commit merged in, older than the push.
          {
            parents: [{ sha: "base-parent" }],
            commit: { committer: { date: "2026-01-01T00:00:00Z" } },
          },
          {
            parents: [{ sha: "round" }, { sha: "base" }],
            commit: { committer: { date: "2026-01-02T00:00:00Z" } },
          },
        ],
      } as T;
    return comments as T;
  };
  const read = () => hub.resolution(slug, 11, "round", "head", "Worker");
  comments = [
    { user: { login: "worker" }, created_at: "2026-01-01T12:00:00Z" },
    { user: { login: "other" }, created_at: "2026-01-03T00:00:00Z" },
    { user: null, created_at: "2026-01-03T00:00:00Z" },
  ];
  assert.equal(read(), false);
  comments.push({
    user: { login: "worker" },
    created_at: "2026-01-02T00:05:00Z",
  });
  assert.equal(read(), true);
  assert.deepEqual(
    [...new Set(asked)],
    [`repos/${slug}/compare/round...head`, `repos/${slug}/issues/11/comments`],
  );
  // A head with nothing built on the round's head has no push.
  hub.api = <T>(): T => ({ commits: [] }) as T;
  assert.equal(read(), false);
});

// BU5: an open spec PR is kept current, and its conflict goes to the driver.
function specPull(over: Partial<PullFact> = {}) {
  const { c, hub } = setup();
  c.policy = { ...settings, tasks: {} };
  const updates: { number: number; head: string }[] = [],
    merged: number[] = [];
  hub.updateBranch = (repo, number, head) => {
    assert.equal(repo, slug);
    updates.push({ number, head });
  };
  const merge = hub.merge.bind(hub);
  hub.merge = (d, p) => {
    merged.push(p.number);
    merge(d, p);
  };
  hub.conflictPaths = () => ["specs/mapping.md"];
  hub.specs = [
    {
      number: 36,
      branch: "spec/mapping-limits",
      head: "spec-head",
      paths: ["specs/mapping.md"],
      added: false,
    },
  ];
  const pr = pull("spec", {
    number: 36,
    url: `https://github.com/${slug}/pull/36`,
    head: "spec-head",
    incorporated: false,
    behind: true,
    baseHead: "moved-base",
    mergeable: true,
    pending: [],
    ...over,
  });
  hub.pulls.set("spec/mapping-limits", pr);
  const wait = (r: ReturnType<typeof runPass>) =>
    r.waits.find((w) => w.task === "spec PR #36");
  return { c, hub, pr, updates, merged, wait };
}
test("a spec PR behind its base gets one update-branch call and a second pass makes none", () => {
  const { c, pr, updates, wait } = specPull({ pending: ["test"] });
  assert.match(wait(runPass(c, true))!.phase.next, /Waiting for test/);
  assert.equal(updates.length, 0);
  pr.pending = [];
  assert.match(
    wait(runPass(c, false))!.phase.next,
    /Merge main at moved-base into .*pull\/36 on a writing pass/,
  );
  const first = runPass(c, true);
  assert.deepEqual(updates, [{ number: 36, head: "spec-head" }]);
  assert.equal(wait(first)!.phase.kind, "base-update");
  assert.ok(first.actions.includes("Requested a base update for spec PR #36"));
  runPass(c, true);
  assert.equal(updates.length, 1);
  assert.deepEqual(c.ledger.read().state.specPulls, {
    36: { updates: { "spec-head..moved-base": now } },
  });
  // A head that holds the base needs nothing, and a closed PR's pairs go.
  Object.assign(pr, { head: "merged", behind: false });
  assert.equal(wait(runPass(c, true)), undefined);
  c.hub.specPulls = () => [];
  runPass(c, true);
  assert.deepEqual(c.ledger.read().state.specPulls, {});
});
test("a conflicting spec PR shows a conflict row and notice for the driver and gets no write", () => {
  const { c, hub, updates, merged, wait } = specPull({ mergeable: false });
  const report = runPass(c, true),
    row = wait(report)!;
  assert.equal(row.phase.kind, "conflict");
  assert.equal(row.phase.owner, "driver");
  assert.equal(row.notice, "conflict");
  assert.match(
    row.phase.next,
    /main at moved-base doesn't merge cleanly into .*pull\/36 at spec-head\. Both sides changed: specs\/mapping\.md\./,
  );
  assert.deepEqual(report.specPulls, [
    {
      number: 36,
      url: `https://github.com/${slug}/pull/36`,
      branch: "spec/mapping-limits",
      head: "spec-head",
      base: "moved-base",
      paths: ["specs/mapping.md"],
    },
  ]);
  assert.match(
    hub.notices[0].body,
    /spec PR #36: conflict\..*specs\/mapping\.md/,
  );
  assert.equal(updates.length, 0);
  assert.equal(merged.length, 0);
});
test("a pass never merges a spec PR, even with --land '*'", () => {
  const { c, pr, merged, wait } = specPull({
    behind: false,
    incorporated: true,
  });
  assert.equal(c.land, "*");
  for (let i = 0; i < 3; i++) assert.equal(wait(runPass(c, true)), undefined);
  assert.equal(merged.length, 0);
  assert.equal(pr.merged, null);
});
test("a pass reads only the spec PRs that change its epic's specs or add new ones", () => {
  const { c, hub, pr, updates } = specPull();
  hub.specs = [
    { ...hub.specs[0], paths: ["specs/other.md"] },
    {
      number: 37,
      branch: "spec/new",
      head: "spec-head",
      paths: ["specs/new.md"],
      added: true,
    },
  ];
  hub.pulls.set("spec/new", { ...pr, number: 37 });
  const report = runPass(c, true);
  assert.deepEqual(
    report.waits.map((w) => w.task),
    ["spec PR #37"],
  );
  assert.deepEqual(updates, [{ number: 37, head: "spec-head" }]);
});
test("GitHub's spec PR reader keeps open spec branches that change only specs", () => {
  const hub = new GitHub(),
    head = (ref: string, repo = slug) => ({
      ref,
      sha: ref + "-sha",
      repo: { full_name: repo },
    });
  const pulls = [
    { number: 1, head: head("spec/a") },
    { number: 2, head: head("task/b") },
    { number: 3, head: head("spec/c", "fork/sdk") },
    { number: 4, head: head("spec/d") },
    { number: 5, head: head("spec/e") },
  ];
  const files: Record<number, unknown[]> = {
    1: [{ filename: "specs/a.md", status: "modified" }],
    4: [
      { filename: "specs/d.md", status: "added" },
      { filename: "src/d.ts", status: "added" },
    ],
    5: [
      {
        filename: "specs/e.md",
        status: "renamed",
        previous_filename: "docs/e.md",
      },
    ],
  };
  const asked: string[] = [];
  hub.list = <T>(endpoint: string) => {
    asked.push(endpoint);
    const n = /pulls\/(\d+)\/files$/.exec(endpoint);
    return (n ? files[+n[1]] : pulls) as T[];
  };
  assert.deepEqual(hub.specPulls(slug, "main", "specs"), [
    {
      number: 1,
      branch: "spec/a",
      head: "spec/a-sha",
      paths: ["specs/a.md"],
      added: false,
    },
  ]);
  assert.equal(asked[0], `repos/${slug}/pulls?state=open&base=main`);
});
