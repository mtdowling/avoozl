import { test } from "node:test";
import assert from "node:assert/strict";
import { GitHub } from "../src/github.ts";
import { checkPolicy } from "../src/policy-check.ts";
import { policy } from "../src/policy.ts";

const repo = "example/widget";
// SK1.1: gh stack is installed on the machine that runs setup.
const installed = () => true;

/** A repository's merge settings, writers and required checks on `main`. */
class Repo extends GitHub {
  settings: Record<string, boolean> = {
    allow_merge_commit: true,
    allow_squash_merge: true,
    allow_rebase_merge: true,
  };
  logins: string[] | null = ["owner", "reviewer"];
  rules: string[] = ["test"];
  classic: string[] | null = null;
  /** Whether `main`'s rules hold a `merge_queue` rule. */
  queue = false;
  /** SK1.1: whether `main`'s rules block force pushes. */
  fastForward = true;
  /** Workflow files on `main` by path, and the paths turned off. */
  workflows: Record<string, string> = {};
  disabled = new Set<string>();
  /** Paths GitHub lists as workflows that `main` doesn't hold. */
  absent: string[] = [];
  reads: string[] = [];
  override api<T>(endpoint: string): T {
    if (endpoint === `repos/${repo}`) return this.settings as T;
    throw Error(`Unexpected ${endpoint}`);
  }
  override file(r: string, path: string, ref: string) {
    this.reads.push(`${r}:${path}@${ref}`);
    return this.workflows[path] ?? null;
  }
  override optional<T>(endpoint: string): T | null {
    if (endpoint === `repos/${repo}/rules/branches/main`)
      return [
        {
          type: "required_status_checks",
          parameters: {
            required_status_checks: this.rules.map((context) => ({ context })),
          },
        },
        ...(this.fastForward ? [{ type: "non_fast_forward" }] : []),
        ...(this.queue
          ? [{ type: "merge_queue", parameters: { merge_method: "SQUASH" } }]
          : []),
      ] as T;
    if (endpoint.endsWith("/protection/required_status_checks"))
      return (this.classic ? { contexts: this.classic } : null) as T;
    throw Error(`Unexpected ${endpoint}`);
  }
  override list<T>(endpoint: string, key?: string): T[] {
    if (endpoint === `repos/${repo}/actions/workflows` && key === "workflows")
      return [...Object.keys(this.workflows), ...this.absent].map((path) => ({
        path,
        state: this.disabled.has(path) ? "disabled_manually" : "active",
      })) as T[];
    if (!endpoint.startsWith(`repos/${repo}/collaborators?`))
      throw Error(`Unexpected ${endpoint}`);
    if (this.logins === null) throw Error("HTTP 403");
    return this.logins.map((login) => ({ login })) as T[];
  }
}

const tracker = (over: Record<string, unknown> = {}, extra = {}) =>
  policy({
    specsPath: "specs",
    specsBranch: "main",
    repositories: {
      self: {
        repository: repo,
        base: "main",
        checks: ["test"],
        landing: "auto",
        ...over,
      },
    },
    ...extra,
  });

test("a policy the repository can land and verify has no findings", () => {
  assert.deepEqual(
    checkPolicy(new Repo(), tracker({ method: "squash" }), "owner", installed),
    { problems: [], warnings: [], notes: [] },
  );
});

test("SK1.1: setup notes a squash base without non_fast_forward once, and a missing gh stack once", () => {
  const hub = new Repo();
  hub.fastForward = false;
  // Two policy entries name the same base.
  const p = policy({
    specsPath: "specs",
    specsBranch: "main",
    repositories: Object.fromEntries(
      ["self", "again"].map((k) => [
        k,
        {
          repository: repo,
          base: "main",
          checks: ["test"],
          landing: "auto",
          method: "squash",
        },
      ]),
    ),
  });
  let asked = 0;
  const missing = () => (asked++, false);
  assert.deepEqual(checkPolicy(hub, p, "owner", missing).notes, [
    `${repo}:main has no non_fast_forward rule, so its task PRs don't stack. Block force pushes to main in a ruleset to stack them.`,
    "gh stack isn't installed on this machine, so its passes stack no task PRs. Install it with: gh extension install github/gh-stack",
  ]);
  assert.equal(asked, 1);
  hub.fastForward = true;
  assert.deepEqual(checkPolicy(hub, p, "owner", installed).notes, []);
  // A destination that can't stack gets neither note.
  hub.fastForward = false;
  for (const over of [{ method: "merge" }, { landing: "human" }])
    assert.deepEqual(
      checkPolicy(hub, tracker({ method: "squash", ...over }), "owner", missing)
        .notes,
      [],
    );
});

test("SK10.1: setup gives no early-start note for a destination that doesn't squash", () => {
  for (const method of ["merge", "rebase"])
    assert.deepEqual(
      checkPolicy(new Repo(), tracker({ method }), "owner").notes,
      [],
      method,
    );
});

test("a merge method the repository disallows is a problem naming the allowed ones", () => {
  const hub = new Repo();
  hub.settings.allow_merge_commit = false;
  assert.deepEqual(checkPolicy(hub, tracker(), "owner").problems, [
    `${repo} doesn't allow merge merges, which the policy's method names for ${repo}:main. Set method to squash or rebase.`,
  ]);
  assert.deepEqual(
    checkPolicy(hub, tracker({ method: "rebase" }), "owner").problems,
    [],
  );
});

test("a task override's review count is checked against the writers too", () => {
  const hub = new Repo();
  hub.logins = ["owner", "reviewer"];
  const p = tracker({ reviews: 0 }, { tasks: { design: { reviews: 2 } } });
  assert.match(
    checkPolicy(hub, p, "owner", installed).problems.join("\n"),
    /requires 2 approvals from a writer other than owner, .* only reviewer can approve\. Set reviews to 1/,
  );
});

test("a review only the task PRs' author could give is a problem", () => {
  const hub = new Repo();
  hub.logins = ["owner"];
  assert.deepEqual(checkPolicy(hub, tracker(), "owner").problems, [
    `${repo}:main requires 1 approval from a writer other than owner, who opens its task PRs, and no one else can. Set reviews to 0, or give another reviewer write access.`,
  ]);
  assert.deepEqual(
    checkPolicy(hub, tracker({ reviews: 0 }), "owner").problems,
    [],
  );
});

test("the runner, not the driver, authors task PRs when the policy names one", () => {
  const hub = new Repo();
  hub.logins = ["owner", "bot"];
  const p = tracker({}, { runner: "bot", unattended: true });
  assert.deepEqual(checkPolicy(hub, p, "owner", installed).problems, []);
});

test("named reviewers count only when they can write and aren't the author", () => {
  const hub = new Repo();
  hub.logins = ["owner", "reviewer"];
  assert.match(
    checkPolicy(hub, tracker({ reviewers: ["owner", "visitor"] }), "owner")
      .problems[0],
    /no one else can/,
  );
  assert.deepEqual(
    checkPolicy(hub, tracker({ reviewers: ["reviewer"] }), "owner").problems,
    [],
  );
});

test("an unreadable writer list leaves the review count unchecked", () => {
  const hub = new Repo();
  hub.logins = null;
  assert.deepEqual(checkPolicy(hub, tracker(), "owner").problems, []);
});

test("a check the base doesn't require is a warning, met by a ruleset or classic protection", () => {
  const hub = new Repo();
  hub.rules = [];
  assert.deepEqual(checkPolicy(hub, tracker(), "owner").warnings, [
    `${repo}:main doesn't require \`test\`, so a PR can merge before it passes. Avoozl then verifies the landing from the landed commit's checks. Require it in a ruleset on main.`,
  ]);
  hub.classic = ["test"];
  assert.deepEqual(checkPolicy(hub, tracker(), "owner").warnings, []);
});

test("a required avoozl/gate covers the lens checks, and a missing lens check warns without it", () => {
  const hub = new Repo(),
    lensed = () =>
      checkPolicy(
        hub,
        tracker(
          { lenses: ["adversarial"] },
          { lenses: { adversarial: "review/adversarial.md" } },
        ),
        "owner",
      ).warnings;
  assert.deepEqual(lensed(), [
    `${repo}:main doesn't require \`avoozl/lens/adversarial\`, so a PR can merge before it passes. Avoozl then verifies the landing from the landed commit's checks. Require it in a ruleset on main.`,
  ]);
  hub.rules = ["test", "avoozl/gate"];
  assert.deepEqual(lensed(), []);
  hub.rules = ["avoozl/gate"];
  assert.deepEqual(lensed(), [
    `${repo}:main doesn't require \`test\`, so a PR can merge before it passes. Avoozl then verifies the landing from the landed commit's checks. Require it in a ruleset on main.`,
  ]);
});

test("on a human-landing destination a person's merge accepts, so method and reviews only warn", () => {
  const hub = new Repo();
  hub.settings.allow_merge_commit = false;
  hub.logins = ["owner"];
  hub.rules = [];
  // nupp's tracker before its fix: merge method off, a lone writer, no rules.
  const found = checkPolicy(
    hub,
    tracker({ reviews: 1, landing: "human" }),
    "owner",
  );
  assert.deepEqual(found.problems, []);
  assert.equal(found.warnings.length, 3);
  const auto = checkPolicy(hub, tracker({ reviews: 1 }), "owner");
  assert.equal(auto.problems.length, 2);
});

test("a task that lands automatically holds a human destination to the full rules", () => {
  const hub = new Repo();
  hub.logins = ["owner"];
  const p = tracker(
    { landing: "human" },
    { tasks: { build: { landing: "auto" } } },
  );
  assert.match(
    checkPolicy(hub, p, "owner", installed).problems[0],
    /no one else can/,
  );
});

// Nupp's compiler.yml names its required job with an expression.
const nuppStyle = (on: string) => `name: Compiler matrix

on:
  push:
    branches:
      - "**"
${on}
jobs:
  classify:
    name: Classify the change
    steps:
      - name: required-ci step names don't count
  required-ci:
    name: \${{ needs.classify.result == 'success' && 'Trunk run covers this commit' || 'required-ci' }}
    steps:
      - uses: actions/upload-artifact@v4
        with:
          name: required-ci-record
`;
const matrix = `on:
  pull_request:
  merge_group:
    types: [checks_requested]
jobs:
  test:
    strategy:
      matrix:
        os: [ubuntu-latest]
`;
const unqueued = (path: string, checks: string) =>
  `${repo}'s ${path} reports ${checks}, required on main's merge queue, and has no merge_group trigger. Add merge_group with types [checks_requested] so the queue gets ${checks.includes(",") ? "them" : "it"}.`;

test("MQ1.4: setup names each workflow that reports a required check of a queue base without merge_group, once", () => {
  const hub = new Repo();
  hub.queue = true;
  hub.rules = ["required-ci", "lint"];
  hub.workflows = {
    ".github/workflows/compiler.yml": nuppStyle(""),
    ".github/workflows/ci.yml": matrix,
    ".github/workflows/lint.yml":
      "on: [push]\njobs:\n  lint:\n    runs-on: x\n  test:\n    name: test (ubuntu-latest)\n",
    ".github/workflows/docs.yml":
      "on:\n  push:\njobs:\n  docs:\n    name: Docs\n",
    ".github/workflows/old.yml": "on:\n  push:\njobs:\n  lint:\n",
    // Both have the trigger, in a flow list and under 4-space indent.
    ".github/workflows/flow.yml":
      "on: [push, merge_group]\njobs:\n  required-ci:\n    runs-on: x\n",
    ".github/workflows/deep.yml":
      "on:\n    pull_request:\n    merge_group:\njobs:\n    required-ci:\n        runs-on: x\n",
  };
  hub.disabled.add(".github/workflows/old.yml");
  // GitHub lists workflows from every branch; this one isn't on main.
  hub.absent = [".github/workflows/elsewhere.yml"];
  const p = tracker({
    method: "squash",
    checks: ["required-ci", "test (ubuntu-latest)"],
  });
  const found = checkPolicy(hub, p, "owner", installed);
  // ci.yml has the trigger; docs.yml reports nothing required; old.yml is off.
  assert.deepEqual(found.notes, [
    unqueued(".github/workflows/compiler.yml", "`required-ci`"),
    unqueued(".github/workflows/lint.yml", "`lint`, `test (ubuntu-latest)`"),
  ]);
  assert.ok(!hub.reads.some((r) => r.includes("old.yml")));
  assert.ok(hub.reads.includes(`${repo}:.github/workflows/elsewhere.yml@main`));
  // The fix clears the note.
  hub.workflows[".github/workflows/compiler.yml"] = nuppStyle(
    "  merge_group:\n    types: [checks_requested]\n",
  );
  delete hub.workflows[".github/workflows/lint.yml"];
  assert.deepEqual(checkPolicy(hub, p, "owner", installed).notes, []);
});

test("MQ1.4: a base without a merge_queue rule reads no workflows", () => {
  const hub = new Repo();
  hub.workflows = { ".github/workflows/compiler.yml": nuppStyle("") };
  hub.rules = ["required-ci"];
  const found = checkPolicy(
    hub,
    tracker({ method: "squash", checks: ["required-ci"] }),
    "owner",
    installed,
  );
  assert.deepEqual(found.notes, []);
  assert.deepEqual(hub.reads, []);
});
