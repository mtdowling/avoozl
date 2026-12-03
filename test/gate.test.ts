import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type { ApiRequest } from "../src/github-api.ts";
import { GitHub, type RepairSource } from "../src/github.ts";
import type { UpdateCandidate } from "../src/branch-updates.ts";
import { Ledger } from "../src/state.ts";
import {
  Evaluation,
  GATE,
  description,
  fromRow,
  pilotReport,
  type Gate,
} from "../src/gate.ts";
import { runPass, type Context, type Row } from "../src/pass.ts";
import { policy, type Destination } from "../src/policy.ts";
import type { Journal } from "../src/state.ts";
import { isMain, manifest, page } from "../scripts/gate-app-setup.ts";
import { Forge, branch, pull, settings, setup, slug } from "./epic-fixtures.ts";

interface Pull {
  number: number;
  state: string;
  draft: boolean;
  html_url: string;
  head: { ref: string; sha: string };
  base: { ref: string };
  user: { login: string };
}
const other = (number: number, sha: string, ref = `topic-${number}`): Pull => ({
  number,
  state: "open",
  draft: false,
  html_url: `https://github.com/${slug}/pull/${number}`,
  head: { ref, sha },
  base: { ref: "main" },
  user: { login: "bob" },
});

// The fixture forge, plus the PR list, statuses and status writes the gate
// reads and makes.
class GateForge extends Forge {
  others: Pull[] = [];
  statuses = new Map<
    string,
    {
      context: string;
      state: string;
      description: string;
      created_at: string;
    }[]
  >();
  posts: string[] = [];
  private asPull(): Pull[] {
    return [...this.pulls].map(([ref, p]) => ({
      number: p.number,
      state: p.open ? "open" : "closed",
      draft: p.draft,
      html_url: p.url,
      head: { ref, sha: p.head },
      base: { ref: "main" },
      user: { login: "driver" },
    }));
  }
  private all() {
    return [...this.asPull(), ...this.others];
  }
  override api<T>(endpoint: string, method = "GET", input?: unknown): T {
    const one = /\/pulls\/(\d+)$/.exec(endpoint);
    if (one && method === "GET")
      return structuredClone(this.all().find((p) => p.number === +one[1])) as T;
    const status = /\/statuses\/([^/]+)$/.exec(endpoint);
    if (status && method === "POST") {
      const s = input as {
        state: string;
        context: string;
        description: string;
      };
      this.posts.push(`${status[1]} ${s.state} ${s.description}`);
      this.statuses.set(status[1], [
        { ...s, created_at: `2026-01-01T13:0${this.posts.length}:00Z` },
        ...(this.statuses.get(status[1]) ?? []),
      ]);
      return null as T;
    }
    return super.api<T>(endpoint, method, input);
  }
  override list<T>(endpoint: string): T[] {
    if (endpoint.endsWith("/pulls?state=open"))
      return structuredClone(
        this.all().filter((p) => p.state === "open"),
      ) as T[];
    const status = /\/commits\/([^/]+)\/statuses$/.exec(endpoint);
    if (status)
      return structuredClone(this.statuses.get(status[1]) ?? []) as T[];
    return super.list<T>(endpoint);
  }
}

// CS5: design is claimed by a remote worker whose PR #11 passes `test`.
// `ended` makes a lookup say the worker ended its turn.
function green(p = { ...settings, tasks: {} }) {
  const { c } = setup(),
    hub = new GateForge();
  Object.assign(c, { hub, ledger: new Ledger(hub, slug, c.plan.name) });
  c.policy = p;
  delete c.session;
  const lookup = { ended: false };
  c.worker = {
    call: (operation) => ({
      state: "accepted",
      id: "run",
      ...(operation === "lookup" && lookup.ended
        ? { wait: "human" as const }
        : {}),
    }),
  };
  runPass(c, true);
  hub.pulls.set(branch("design"), pull("design"));
  return { c, hub, lookup };
}
// GP2.1: a read-only pass with no worker, session or --land.
function gate(c: Context, hub: GitHub = c.hub): Gate {
  return {
    hub,
    repo: slug,
    policy: c.policy,
    epics: () => {
      const updates: UpdateCandidate[] = [];
      const read = {
        ...c,
        worker: undefined,
        session: undefined,
        land: undefined,
        onUpdateCandidate: (u: UpdateCandidate) => updates.push(u),
      };
      return [
        { report: runPass(read, false), state: c.ledger.read().state, updates },
      ];
    },
  };
}
const verdict = (c: Context, n = 11) => new Evaluation(gate(c)).verdict(n)!;

test("an event shares the gate's snapshot and plans a branch update only for the claimed PR", () => {
  const { c, hub } = green(
    policy({
      ...settings,
      tasks: {},
      workflowBranchUpdates: ["sdk"],
      repositories: { sdk: { ...settings.repositories.sdk, method: "squash" } },
    }),
  );
  Object.assign(hub.pulls.get(branch("design"))!, {
    incorporated: false,
    behind: true,
    baseHead: "advanced",
    mergeable: true,
  });
  hub.others.push(other(12, "ordinary"));
  const source = gate(c);
  let reads = 0;
  const evaluation = new Evaluation({
    ...source,
    epics: (wanted) => {
      reads++;
      return source.epics(wanted);
    },
  });
  assert.equal(evaluation.runAll().length, 2);
  assert.deepEqual(
    evaluation.branchUpdates().map((u) => u.number),
    [11],
  );
  assert.equal(reads, 1);
});

test("a green task PR that gets a steer stays held until the pass records the round closed, on the same head", () => {
  const { c, hub, lookup } = green();
  assert.equal(verdict(c).state, "success");
  assert.equal(verdict(c).pass, "unseen");
  hub.post(11, "/avoozl steer design\nKeep one decoder.", "alice");
  assert.equal(verdict(c).state, "pending");
  assert.match(verdict(c).reason, /Steer not yet accepted/);
  // The pass accepts the steer and sends the round.
  runPass(c, true);
  for (let i = 0; i < 2; i++) {
    const v = verdict(c);
    assert.equal(v.state, "pending");
    assert.match(v.reason, /Steering round open/);
    assert.equal(v.pass, "repair");
  }
  // The worker ends its turn, and a pass records the round closed. With a
  // base that isn't strict the pass doesn't merge, so the PR stays open.
  lookup.ended = true;
  hub.strictBase = () => false;
  runPass(c, true);
  const v = verdict(c);
  assert.equal(v.head, "head-design");
  assert.equal(v.state, "success");
  assert.equal(v.pass, "configuration");
});

test("a task stop fails the gate until a later resume", () => {
  const { c, hub } = green();
  hub.post(11, "/avoozl stop design", "alice");
  assert.equal(verdict(c).state, "failure");
  assert.match(verdict(c).reason, /Task stopped/);
  hub.post(11, "/avoozl resume design", "alice");
  assert.equal(verdict(c).state, "success");
});

test("a draft, a failed check and a PR on a task branch the claim doesn't hold are not green", () => {
  const { c, hub } = green();
  const pr = hub.pulls.get(branch("design"))!;
  pr.draft = true;
  assert.equal(verdict(c).state, "pending");
  pr.draft = false;
  pr.failed = ["test"];
  assert.equal(verdict(c).state, "failure");
  hub.others.push({
    ...other(30, "rival"),
    head: { ref: branch("design"), sha: "rival" },
  });
  const v = verdict(c, 30);
  assert.deepEqual([v.kind, v.state], ["ambiguous", "pending"]);
  assert.match(v.reason, /design's branch, but its claim holds another PR/);
});

test("a PR on the branch of a task with no claim stays pending and says so", () => {
  const { c, hub } = green();
  hub.others.push({
    ...other(31, "early"),
    head: { ref: branch("generate"), sha: "early" },
  });
  hub.pushed.set("early", { failed: [], missing: [] });
  const v = verdict(c, 31);
  assert.deepEqual(
    [v.kind, v.state, v.task, v.reason],
    [
      "ambiguous",
      "pending",
      "generate",
      "generate has no claim, so its branch can't land yet.",
    ],
  );
});

test("a shared head holds both PRs, and closing one makes the other green, for a task PR and an ordinary PR", () => {
  const { c, hub } = green();
  hub.pushed.set("shared", { failed: [], missing: [] });
  hub.others.push(
    other(20, "shared"),
    other(21, "shared"),
    other(22, "head-design"),
  );
  const run = () =>
    new Evaluation(gate(c))
      .runAll()
      .map((v) => [v.pr, v.kind, v.state])
      .sort((x, y) => +x[0] - +y[0]);
  assert.deepEqual(run(), [
    [11, "task", "pending"],
    [20, "other", "pending"],
    [21, "other", "pending"],
    [22, "other", "pending"],
  ]);
  // #20 is an ordinary PR no pass row holds.
  hub.others[1].state = "closed";
  hub.others[2].state = "closed";
  assert.deepEqual(run(), [
    [11, "task", "success"],
    [20, "other", "success"],
  ]);
  assert.equal(hub.statuses.get("shared")![0].state, "success");
});

test("every run evaluates every open PR, and a repeated verdict posts nothing", () => {
  const { c, hub } = green();
  hub.pushed.set("a", { failed: [], missing: [] });
  hub.others.push(other(20, "a"), other(21, "b"));
  const e = new Evaluation(gate(c));
  assert.deepEqual(
    e
      .runAll()
      .map((v) => v.pr)
      .sort(),
    [11, 20, 21],
  );
  const posts = hub.posts.length;
  new Evaluation(gate(c)).runAll();
  assert.equal(hub.posts.length, posts);
  assert.ok(hub.posts.includes("a success Checks passed. [pass: none]"));
});

test("the gate loads only the epics an open PR's branch names", () => {
  const { c, hub } = green();
  const seen: string[][] = [];
  const g = gate(c),
    load = (wanted: (name: string, specs: string[]) => boolean) => {
      seen.push(["mapping", "other"].filter((n) => wanted(n, [n])));
      return g.epics(() => true);
    };
  new Evaluation({ ...g, epics: load }).runAll();
  assert.deepEqual(seen, [["mapping"]]);
  hub.others.push(other(30, "p", "avoozl-progress/other/0123"));
  seen.length = 0;
  new Evaluation({ ...g, epics: load }).runAll();
  assert.deepEqual(seen, [["mapping", "other"]]);
});

test("an unreadable epic holds every PR", () => {
  const { c, hub } = green();
  hub.others.push(other(20, "a"));
  const g = {
    ...gate(c),
    epics: () => {
      throw Error("rate limited");
    },
  };
  const v = new Evaluation(g).verdict(20)!;
  assert.equal(v.state, "pending");
  assert.match(v.reason, /^Avoozl state unreadable: rate limited/);
});

test("the description fits GitHub's 140 characters and ends with the pass tag", () => {
  const d = description({ reason: "x".repeat(300), pass: "human-review" });
  assert.equal(d.length, 140);
  assert.ok(d.endsWith(" [pass: human-review]"));
});

test("GP1.4: green rereads the PR and posts nothing once its head moved, it closed or it became a draft", () => {
  const { c, hub } = green();
  const pr = hub.pulls.get(branch("design"))!,
    e = new Evaluation(gate(c)),
    v = e.verdict(11)!;
  assert.equal(v.state, "success");
  pr.head = "moved";
  assert.equal(e.post(v), false);
  pr.head = v.head;
  pr.draft = true;
  assert.equal(e.post(v), false);
  pr.draft = false;
  pr.open = false;
  assert.equal(e.post(v), false);
  assert.deepEqual(hub.posts, []);
  pr.open = true;
  assert.equal(e.post(v), true);
  assert.deepEqual(hub.posts, [`${v.head} success ${description(v)}`]);
});

test("GP2.2: landing and human-merge rows are green, waits and steer-only repairs pending, the rest failure", () => {
  const row = (kind: string, feedback?: RepairSource["kind"][]) =>
    ({
      phase: { kind, next: "next" },
      feedback: feedback?.map((k) => ({
        kind: k,
        name: "a",
        head: "h",
        url: "u",
      })),
    }) as unknown as Row;
  const state = (r: Row) => fromRow(r)[0];
  assert.equal(state(row("landing")), "success");
  assert.equal(state(row("human-merge")), "success");
  for (const kind of [
    "checks",
    "human-review",
    "base-update",
    "queued",
    "running",
    "prerequisites",
  ])
    assert.equal(state(row(kind)), "pending", kind);
  assert.equal(state(row("repair", ["comment", "comment"])), "pending");
  assert.equal(state(row("repair", ["comment", "review"])), "failure");
  assert.equal(state(row("repair")), "failure");
  assert.equal(state(row("blocked")), "failure");
  assert.deepEqual(fromRow(row("checks")), ["pending", "checks: next"]);
});

// GP4: GitHub.checks against one head's check runs and statuses.
class Checks extends GitHub {
  override list<T>(endpoint: string): T[] {
    if (endpoint.includes("/check-runs"))
      return [
        {
          name: "test",
          head_sha: "h",
          status: "completed",
          conclusion: "success",
          started_at: null,
          completed_at: "t",
          id: 1,
          app: { id: this.app },
        },
      ] as T[];
    return [
      {
        context: "ci/x",
        state: "success",
        created_at: "t",
        creator: { login: this.creator },
      },
    ] as T[];
  }
  app = 999;
  creator = "mallory";
}
const sourced = (checkSources: Destination["checkSources"]) =>
  policy({
    specsBranch: "main",
    repositories: {
      sdk: {
        repository: slug,
        base: "main",
        checks: ["test", "ci/x"],
        checkSources,
      },
    },
  }).repositories.sdk;
test("GP4.1: a check counts only from the App or creator the policy names", () => {
  const d = sourced({ test: { app: 15368 }, "ci/x": { creator: "Ci-Bot" } });
  const hub = new Checks();
  assert.deepEqual(hub.checks(d, "h", "", null).missing, ["test", "ci/x"]);
  hub.app = 15368;
  hub.creator = "ci-bot";
  assert.deepEqual(hub.checks(d, "h", "", null).missing, []);
  // A creator entry doesn't admit a check run, and an App entry doesn't
  // admit a commit status, even from the named producer.
  const swapped = sourced({
    test: { creator: "ci-bot" },
    "ci/x": { app: 15368 },
  });
  assert.deepEqual(hub.checks(swapped, "h", "", null).missing, [
    "test",
    "ci/x",
  ]);
  assert.throws(
    () =>
      policy({
        specsBranch: "main",
        repositories: {
          sdk: {
            repository: slug,
            base: "main",
            checks: ["test"],
            checkSources: { lint: { app: 1 } },
          },
        },
      }),
    /isn't a required check/,
  );
});

test("GP4.2: a check with no entry counts from any producer", () => {
  const hub = new Checks();
  assert.deepEqual(hub.checks(sourced(undefined), "h", "", null).missing, []);
  // An entry for one check leaves the other open to any producer.
  assert.deepEqual(
    hub.checks(sourced({ test: { app: 15368 } }), "h", "", null).missing,
    ["test"],
  );
});

test("GP4.3: this repo's sources name the GitHub Actions App its ruleset requires", () => {
  const toolkit = JSON.parse(
    readFileSync(
      fileURLToPath(new URL("../.github/avoozl-toolkit.json", import.meta.url)),
      "utf8",
    ),
  );
  const d = policy({ specsBranch: "main", ...toolkit }).repositories.self;
  assert.ok(d.checkSources);
  for (const name of d.checks)
    assert.deepEqual(d.checkSources[name], { app: 15368 }, name);
});

test("GP4.2: adding check sources keeps an open claim", () => {
  const { c, hub } = green();
  hub.strictBase = () => false;
  runPass(c, true);
  c.policy = policy({
    ...settings,
    tasks: {},
    repositories: {
      sdk: {
        ...settings.repositories.sdk,
        checkSources: { test: { app: 15368 } },
      },
    },
  });
  hub.strictBase = () => false;
  assert.equal(runPass(c, true).rows[0].phase.kind, "configuration");
});

// GP5: statuses on PR commits and the pass's recorded decisions.
class Pilot extends GitHub {
  statuses: Record<
    string,
    {
      context: string;
      state: string;
      description: string;
      created_at: string;
    }[]
  >;
  commits: string[];
  constructor(statuses: Pilot["statuses"], commits = ["A", "C", "D"]) {
    super();
    this.statuses = statuses;
    this.commits = commits;
  }
  override *paginate<T>(): Generator<T> {
    yield {
      number: 5,
      html_url: "pr5",
      updated_at: "2026-01-02T00:00:00Z",
      base: { ref: "main" },
    } as T;
    yield {
      number: 4,
      html_url: "pr4",
      updated_at: "2025-12-01T00:00:00Z",
      base: { ref: "main" },
    } as T;
  }
  override list<T>(endpoint: string): T[] {
    if (endpoint.endsWith("/pulls/5/commits"))
      return this.commits.map((sha) => ({ sha })) as T[];
    const sha = /commits\/(\w+)\/statuses$/.exec(endpoint)![1];
    return (this.statuses[sha] ?? []) as T[];
  }
}
const s = (state: string, pass: string) => ({
  context: GATE,
  state,
  description: `r [pass: ${pass}]`,
  created_at: "2026-01-02T00:00:00Z",
});
test("the pilot report lists differences in both directions, but no manual proof", () => {
  const hub = new Pilot({
    A: [s("success", "repair")],
    C: [s("pending", "landing")],
    D: [s("success", "landing")],
  });
  const state = {
    tasks: {
      x: {
        phase: {
          kind: "repair",
          head: "A",
          since: "",
          last: "2026-01-02T00:00:00Z",
        },
      },
      y: {
        finished: { head: "B", commit: "B2", at: "2026-01-02T00:00:00Z" },
      },
      // A manual task's proof is a spec merge commit, never a PR head.
      m: {
        phase: {
          kind: "done",
          head: "M",
          since: "",
          last: "2026-01-02T00:00:00Z",
        },
        finished: { head: "M", commit: "M", at: "2026-01-02T00:00:00Z" },
      },
      // A landed task's done row names its PR head, which still counts.
      z: {
        phase: {
          kind: "done",
          head: "Z",
          since: "",
          last: "2026-01-02T00:00:00Z",
        },
        finished: { head: "Z", commit: "Z2", at: "2026-01-02T00:00:00Z" },
      },
    },
  } as unknown as Journal;
  const r = pilotReport(hub, slug, "main", [state], "2026-01-01T00:00:00Z");
  assert.deepEqual(
    r.approvedWhileHeld.map((d) => [d.head, d.pass]),
    [["A", "repair"]],
  );
  assert.deepEqual(
    r.eligibleNotGreen.map((d) => [d.head, d.gate, d.pass]),
    [
      ["C", "pending", "landing"],
      ["B", "missing", "done"],
      ["Z", "missing", "done"],
    ],
  );
});

test("GP5.2-GP5.3: an unseen tag takes the pass's later decision, and a failed landing head is listed", () => {
  const hub = new Pilot(
    {
      E: [s("success", "unseen")],
      G: [s("success", "unseen")],
      F: [s("failure", "landing")],
      I: [s("success", "none")],
    },
    ["E", "G", "F", "I"],
  );
  const phase = (kind: string, head: string) => ({
    phase: { kind, head, since: "", last: "2026-01-02T00:00:00Z" },
  });
  const state = {
    tasks: { e: phase("checks", "E"), g: phase("landing", "G") },
  } as unknown as Journal;
  const r = pilotReport(hub, slug, "main", [state], "2026-01-01T00:00:00Z");
  // GP5.2: E went green before the pass saw it, and the pass then held it.
  // G's later decision would land it, and I is no task's PR.
  assert.deepEqual(
    r.approvedWhileHeld.map((d) => [d.head, d.task, d.pass]),
    [["E", "e", "checks"]],
  );
  // GP5.3: the gate failed F, a head the pass would land.
  assert.deepEqual(
    r.eligibleNotGreen.map((d) => [d.head, d.gate, d.pass]),
    [["F", "failure", "landing"]],
  );
  assert.equal(r.heads, 4);
  assert.equal(r.statuses, 4);
});

// GP3.3, GP3.4, GP6.3-GP6.5: the workflows read as the spec says.
const workflow = (name: string) =>
  readFileSync(
    new URL(`../.github/workflows/${name}`, import.meta.url),
    "utf8",
  );
const caller = workflow("avoozl.yml"),
  reusable = workflow("avoozl-gate.yml"),
  hop = workflow("avoozl-hop.yml");
// The activity types listed under one trigger, in either YAML list form.
const types = (file: string, event: string): string[] =>
  (file.split(`\n  ${event}:\n`)[1] ?? "")
    .split(/\n {2}[a-z_]+:|\npermissions:/)[0]
    .replace(/^ {4}types:/m, "")
    .match(/[a-z_]+/g) ?? [];

test("GP3.3: every event that can change the answer reaches the gate", () => {
  for (const type of [
    "opened",
    "reopened",
    "synchronize",
    "closed",
    "ready_for_review",
    "converted_to_draft",
    "labeled",
    "unlabeled",
  ])
    assert.ok(types(hop, "pull_request").includes(type), type);
  assert.deepEqual(types(hop, "pull_request_review"), [
    "submitted",
    "edited",
    "dismissed",
  ]);
  assert.match(caller, /workflows: \[Test Avoozl, Avoozl hop]/);
  assert.match(workflow("test.yml"), /^name: Test Avoozl$/m);
  assert.deepEqual(types(caller, "issue_comment"), [
    "created",
    "edited",
    "deleted",
  ]);
  assert.ok(types(caller, "issues").includes("labeled"));
  assert.ok(types(caller, "issues").includes("unlabeled"));
});

test("GP3.4: runs go one at a time, a run with one waiting ends green, and events that can't change a gate start none", () => {
  // Waiting runs queue, since GitHub marks a replaced run cancelled.
  assert.match(
    reusable,
    /concurrency:\n {6}group: avoozl-gate-\$\{\{ github\.repository \}\}\n {6}queue: max\n {4}[a-z]/,
  );
  assert.doesNotMatch(reusable + caller, /cancel-in-progress/);
  assert.match(caller, /permissions:\n {6}actions: read\n/);
  // After the branch check, every step waits on the defer step.
  const steps = reusable.split("\n      - ").slice(1);
  assert.match(
    steps[1],
    /^name: Leave the work to a waiting run\n {8}id: defer\n/,
  );
  for (const step of steps
    .slice(2)
    .filter((s) => !/\n {8}if: .*updates/.test(s)))
    assert.match(
      step,
      /\n {8}if: .*steps\.defer\.outputs\.superseded != 'true'/,
    );
  assert.match(caller, /github\.event\.workflow_run\.event != 'push'/);
  assert.match(caller, /github\.event\.context != 'avoozl\/gate'/);
  assert.match(caller, /github\.event\.state != 'pending'/);
  assert.match(
    caller,
    /startsWith\(github\.event\.context, 'avoozl\/lens\/'\)/,
  );
  assert.match(caller, /vars\.AVOOZL_STATUS_CHECKS/);
  assert.match(
    caller,
    /contains\(github\.event\.issue\.body, '<!-- avoozl-'\)/,
  );
  assert.match(
    caller,
    /contains\(github\.event\.comment\.body, '<!-- avoozl:'\)/,
  );
  assert.match(
    caller,
    /contains\(github\.event\.changes\.body\.from, '\/avoozl'\)/,
  );
});

test("GP6.3: the caller runs only from the default branch, and PR events hop", () => {
  const triggers = [
    ...caller.split("\njobs:")[0].matchAll(/^ {2}([a-z_]+):/gm),
  ].map((m) => m[1]);
  assert.deepEqual(triggers.sort(), [
    "issue_comment",
    "issues",
    "push",
    "repository_dispatch",
    "status",
    "workflow_dispatch",
    "workflow_run",
  ]);
  assert.match(caller, /push:\n {4}branches: \[main\]\n/);
  assert.match(caller, /^permissions: \{\}$/m);
  assert.match(caller, /uses: \.\/\.github\/workflows\/avoozl-gate\.yml/);
  assert.match(
    caller,
    /^ {4}secrets:\n {6}AVOOZL_APP_KEY: \$\{\{ secrets\.AVOOZL_APP_KEY \}\}$/m,
  );
  assert.match(caller, /vars\.AVOOZL_APP_ID != ''/);
  assert.match(hop, /^name: Avoozl hop$/m);
  // The hop's completion is the signal, so its job starts no runner.
  assert.match(hop, /^ {4}if: false$/m);
  assert.match(hop, /^permissions: \{\}$/m);
  assert.doesNotMatch(
    hop,
    /secrets|environment|uses:|^ {2}pull_request_target:/m,
  );
});

test("GP6.4: the privileged job checks out reviewed code, never the PR", () => {
  assert.match(reusable, /environment: avoozl-gate/);
  assert.match(reusable, /run: test "\$REF" = "refs\/heads\/\$DEFAULT"/);
  assert.match(reusable, /ref: \$\{\{ job\.workflow_sha \}\}/);
  // The tracker checkout names no ref, so it takes the default branch.
  assert.match(
    reusable,
    /repository: \$\{\{ inputs\.tracker \|\| github\.repository \}\}\n(?! {10}ref:)/,
  );
  assert.equal(reusable.match(/persist-credentials: false/g)?.length, 2);
  assert.doesNotMatch(
    reusable + caller,
    /head\.sha|head_ref|pull_request\.head|refs\/pull/,
  );
  assert.doesNotMatch(reusable, /run: [^\n]*\$\{\{/);
});

test("GP6.5: each App token asks only for the permissions its step uses", () => {
  // One entry per create-github-app-token step, in file order.
  const tokens = reusable
    .split(/\n {6}- /)
    .filter((step) => step.includes("uses: actions/create-github-app-token@"))
    .map((step) => ({
      // A step's id is its first line, or an indented line under its name.
      id: step.match(/^(?: {8})?id: ([a-z-]+)$/m)?.[1],
      step,
      permissions: [
        ...step.matchAll(/^ {10}permission-([a-z-]+): ([a-z]+)$/gm),
      ].map((m) => `${m[1]}:${m[2]}`),
    }));
  const [gate, dispatcher, updater] = tokens;
  assert.equal(tokens.length, 3);
  // The gate's token names its owner and repositories, and reads plus posts statuses.
  assert.equal(gate.id, "app");
  assert.match(gate.step, /owner: \$\{\{ github\.repository_owner \}\}/);
  assert.match(
    gate.step,
    /^ {10}repositories: \$\{\{ github\.event\.repository\.name \}\}/m,
  );
  assert.deepEqual(gate.permissions, [
    "statuses:write",
    "contents:read",
    "pull-requests:read",
    "issues:read",
    "checks:read",
    "actions:read",
    "metadata:read",
  ]);
  // GP8.3: the dispatch token names only the destinations.
  assert.equal(dispatcher.id, "dispatcher");
  assert.deepEqual(dispatcher.permissions, ["contents:write"]);
  // The branch update token only writes the branches it updates.
  assert.equal(updater.id, "updater");
  assert.deepEqual(updater.permissions, [
    "contents:write",
    "pull-requests:write",
  ]);
});

test("the setup script runs when started through a symlinked path", () => {
  const dir = mkdtempSync(join(tmpdir(), "avoozl-main-")),
    script = new URL("../scripts/gate-app-setup.ts", import.meta.url),
    link = join(dir, "gate-app-setup.ts");
  try {
    symlinkSync(fileURLToPath(script), link);
    assert.ok(isMain(link, script.href));
    assert.ok(isMain(fileURLToPath(script), script.href));
    assert.ok(!isMain(join(dir, "missing.ts"), script.href));
    assert.ok(!isMain(undefined, script.href));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("the App manifest asks for status writes and reads only, with no webhook", () => {
  const m = manifest("example/widget", "http://127.0.0.1:1/created");
  assert.equal(m.public, false);
  assert.equal(m.hook_attributes.active, false);
  assert.deepEqual(m.default_permissions, {
    statuses: "write",
    contents: "read",
    pull_requests: "read",
    issues: "read",
    checks: "read",
    actions: "read",
    metadata: "read",
  });
  assert.match(
    page(m, "s"),
    /action="https:\/\/github\.com\/settings\/apps\/new\?state=s"/,
  );
  const source = readFileSync(
    new URL("../scripts/gate-app-setup.ts", import.meta.url),
    "utf8",
  );
  assert.doesNotMatch(source, /console\.\w+\([^)]*(pem|app\)|conversion)/);
});

test("a snapshot answers each read once and still writes, and a full clone answers compare", () => {
  const sent: string[] = [];
  class Count extends GitHub {
    override login() {
      return "me";
    }
    override exchange(requests: ApiRequest[]) {
      return requests.map((r) => {
        sent.push(`${r.method} ${r.endpoint}`);
        return { status: 200, headers: new Map(), text: '{"status":"ahead"}' };
      });
    }
  }
  const hub = new Count(),
    snap = hub.snapshot();
  snap.api("repos/o/r/pulls/1");
  snap.api("repos/o/r/pulls/1");
  snap.api("repos/o/r/statuses/a", "POST", { state: "success" });
  hub.api("repos/o/r/pulls/1");
  assert.deepEqual(sent, [
    "GET repos/o/r/pulls/1",
    "POST repos/o/r/statuses/a",
    "GET repos/o/r/pulls/1",
  ]);
  const dir = mkdtempSync(join(tmpdir(), "avoozl-clone-"));
  try {
    const run = (...a: string[]) =>
      execFileSync("git", ["-C", dir, ...a], { encoding: "utf8" }).trim();
    run("init", "--quiet");
    const commit = (m: string) => {
      run(
        "-c",
        "user.name=t",
        "-c",
        "user.email=t@t",
        "commit",
        "--quiet",
        "--allow-empty",
        "-m",
        m,
      );
      return run("rev-parse", "HEAD");
    };
    const one = commit("one"),
      two = commit("two");
    snap.clone = { repo: "o/r", root: dir };
    sent.length = 0;
    assert.equal(snap.compare("o/r", one, two), true);
    assert.equal(snap.compare("o/r", two, one), false);
    assert.deepEqual(sent, []);
    // A commit the clone lacks, or another repository, asks GitHub.
    assert.equal(snap.compare("o/r", one, "f".repeat(40)), true);
    assert.equal(snap.compare("o/other", one, two), true);
    assert.equal(sent.length, 2);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
