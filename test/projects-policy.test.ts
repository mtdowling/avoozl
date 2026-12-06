import test, { type TestContext } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { GitHub } from "../src/github.ts";
import type { ApiRequest, ApiResponse } from "../src/github-api.ts";
import { PollCache } from "../src/poll-cache.ts";
import { policy } from "../src/policy.ts";
import { runPass } from "../src/pass.ts";
import { inspectTracker } from "../src/setup.ts";
import { git, loadApproved } from "../src/source.ts";
import { boardVisibility } from "../src/tracker.ts";
import { Ledger } from "../src/state.ts";
import { Forge, markdown, now, setup, slug } from "./epic-fixtures.ts";

const shared = "https://github.com/users/alice/projects/4",
  union = "https://github.com/orgs/acme-labs/projects/12";

/** A tracker policy as `.github/avoozl-toolkit.json` holds it. */
const raw = (extra: Record<string, unknown> = {}) => ({
  specsPath: "specs",
  specsBranch: "main",
  repositories: {
    sdk: {
      repository: slug,
      base: "main",
      checks: ["test"],
      reviews: 0,
      landing: "auto",
    },
  },
  ...extra,
});

/** Whether a request reads or writes GitHub Projects. */
const projectsCall = (endpoint: string, body?: unknown) =>
  /project/i.test(endpoint + JSON.stringify(body ?? ""));

test("a projects policy loads its board, epic boards and epicBoards", () => {
  const p = policy(
    raw({
      projects: {
        board: shared,
        epics: { "union-mapping": union },
        epicBoards: false,
      },
    }),
  );
  assert.deepEqual(p.projects, {
    board: shared,
    epics: { "union-mapping": union },
    epicBoards: false,
  });
  // PJ1.1: epicBoards defaults to true and epics to none.
  assert.deepEqual(policy(raw({ projects: { board: shared } })).projects, {
    board: shared,
    epics: {},
    epicBoards: true,
  });
  assert.equal(policy(raw()).projects, undefined);
});

test("two trackers can name the same board", () => {
  const one = policy(raw({ projects: { board: shared } })),
    two = policy({
      ...raw({ projects: { board: shared } }),
      repositories: {
        other: {
          repository: "test/other",
          base: "main",
          checks: ["test"],
        },
      },
    });
  assert.equal(one.projects?.board, two.projects?.board);
});

test("a projects policy refuses unknown keys, bad URLs and bad epic names", () => {
  const refused = (projects: unknown, message: RegExp) =>
    assert.throws(() => policy(raw({ projects })), message);
  // PJ1.4: visibility comes from the tracker, never the policy.
  refused({ board: shared, visibility: "public" }, /projects\.visibility/);
  refused({ board: shared, owner: "alice" }, /projects\.owner/);
  refused({}, /projects\.board a project URL/);
  refused("yes", /policy object/);
  for (const url of [
    "https://github.com/alice/sdk",
    "https://github.com/alice/sdk/projects/4",
    "https://github.com/users/alice/projects/4/views/1",
    "https://github.com/users/alice/projects/0",
    "https://github.com/teams/alice/projects/4",
    "http://github.com/users/alice/projects/4",
    "https://example.com/users/alice/projects/4",
    "https://github.com/users/-alice/projects/4",
    4,
  ]) {
    refused({ board: url }, /projects\.board a project URL/);
    refused(
      { board: shared, epics: { mapping: url } },
      /projects\.epics\.mapping a project URL/,
    );
  }
  refused({ board: shared, epicBoards: "no" }, /epicBoards must be a boolean/);
  refused(
    { board: shared, epics: { "Union Mapping": union } },
    /isn't an epic name/,
  );
});

// A Git repository holding `specs/mapping.md`, removed after the test.
function specRepo(t: TestContext) {
  const root = mkdtempSync(join(tmpdir(), "avoozl-projects-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  git(root, ["init", "-qb", "main"]);
  git(root, ["config", "user.name", "Tester"]);
  git(root, ["config", "user.email", "tester@example.invalid"]);
  mkdirSync(join(root, "specs"));
  writeFileSync(join(root, "specs/mapping.md"), markdown);
  git(root, ["add", "."]);
  git(root, ["commit", "-qm", "Add spec"]);
  return root;
}

test("an epics key that isn't a root epic fails to load", (t) => {
  const root = specRepo(t),
    hub = new Forge(),
    tip = git(root, ["rev-parse", "HEAD"]).trim();
  hub.branches.set("main", tip);
  hub.mergedPull = (_r, sha) => ({
    sha,
    at: now,
    number: 93,
    merger: { login: "repo-maintainer", type: "User" },
    head: sha,
    commits: 1,
  });
  const load = (epics: Record<string, string>) =>
    loadApproved(
      root,
      slug,
      policy(raw({ projects: { board: shared, epics } })),
      "mapping",
      hub,
    );
  assert.equal(load({ mapping: union }).approvals.mapping?.sha, tip);
  assert.throws(
    () => load({ "union-mapping": union }),
    /projects\.epics names union-mapping, which isn't a root epic/,
  );
});

/** A fake GitHub that records every request it sends. */
class Recorder extends GitHub {
  sent: ApiRequest[] = [];
  answer: (r: ApiRequest) => [number, unknown];
  constructor(cache: string, answer: Recorder["answer"]) {
    super(new PollCache(cache));
    this.answer = answer;
  }
  override exchange(requests: ApiRequest[]): ApiResponse[] {
    this.sent.push(...requests);
    return requests.map((r) => {
      const [status, value] = this.answer(r);
      return { status, headers: new Map(), text: JSON.stringify(value) };
    });
  }
}

function cacheDir(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), "avoozl-projects-cache-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test("a tracker without projects makes no Projects call in a pass, status or setup", (t) => {
  for (const write of [true, false]) {
    // Records each GitHub method the pass calls, with its arguments.
    const calls: [string, unknown[]][] = [],
      hub = new Proxy(new Forge(), {
        get(target, key, receiver) {
          const value = Reflect.get(target, key, receiver);
          return typeof value === "function" && typeof key === "string"
            ? (...args: unknown[]) => {
                calls.push([key, args]);
                return value.apply(receiver, args);
              }
            : value;
        },
      }),
      c = { ...setup().c, hub, ledger: new Ledger(hub, slug, "mapping") };
    const report = runPass(c, write);
    assert.equal(report.diagnostics.length, 0);
    assert.ok(calls.length, "the pass reads GitHub");
    assert.deepEqual(
      calls.filter(([name, args]) => projectsCall(name, args)),
      [],
    );
  }
  const toolkit = Buffer.from(JSON.stringify(raw())).toString("base64");
  const hub = new Recorder(cacheDir(t), ({ method, endpoint }) => {
    if (endpoint === "graphql")
      return [200, { data: { viewer: { login: "driver" } } }];
    if (endpoint.endsWith("/collaborators/driver/permission"))
      return [200, { permission: "admin" }];
    if (endpoint === `repos/${slug}`)
      return [200, { default_branch: "main", private: false }];
    if (endpoint.includes("/contents/.github/avoozl-toolkit.json"))
      return [200, { content: toolkit, encoding: "base64" }];
    if (endpoint.endsWith("/rules/branches/main")) return [200, []];
    if (endpoint.startsWith("search/issues")) return [200, { items: [] }];
    return method === "GET" ? [404, { message: "Not Found" }] : [201, {}];
  });
  const report = inspectTracker(cacheDir(t), slug, hub);
  assert.equal(report.state, "ready", report.detail);
  assert.ok(hub.sent.length, "setup reads GitHub");
  assert.deepEqual(
    hub.sent.filter((r) => projectsCall(r.endpoint, r.body)),
    [],
  );
});

test("the board visibility is the tracker repository's visibility", (t) => {
  const visibility = (secret: boolean) => {
    const hub = new Recorder(cacheDir(t), ({ endpoint }) =>
      endpoint === "graphql"
        ? [200, { data: { viewer: { login: "driver" } } }]
        : endpoint === `repos/${slug}`
          ? [200, { default_branch: "main", private: secret }]
          : [404, { message: "Not Found" }],
    );
    return boardVisibility(hub, slug);
  };
  assert.equal(visibility(true), "private");
  assert.equal(visibility(false), "public");
});
