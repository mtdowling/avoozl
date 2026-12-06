// Install the actual release in an empty prefix, as an unattended runner does.
import assert from "node:assert/strict";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import {
  existsSync,
  cpSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";

const temp = mkdtempSync(join(tmpdir(), "avoozl-package-"));
let stopApi = () => {};
try {
  execFileSync(
    "npm",
    ["pack", "--cache", join(temp, "pack-cache"), "--pack-destination", temp],
    { stdio: "pipe" },
  );
  const [archive] = readdirSync(temp).filter((f) => f.endsWith(".tgz"));
  execFileSync(
    "npm",
    [
      "install",
      "--cache",
      join(temp, "install-cache"),
      "--offline",
      "--ignore-scripts",
      "--no-audit",
      "--no-fund",
      "--prefix",
      join(temp, "install"),
      join(temp, archive),
    ],
    { stdio: "pipe" },
  );
  const modules = join(temp, "install", "node_modules"),
    bins = join(modules, ".bin"),
    pkg = join(modules, "avoozl"),
    pilot = join(pkg, "pilot");
  assert.deepEqual(
    readdirSync(modules).filter((n) => !n.startsWith(".")),
    ["avoozl"],
  );
  for (const file of [
    "skill/avoozl-epic/SKILL.md",
    "skill/avoozl-epic/references/setup.md",
    "skill/avoozl-epic/references/build-savings.md",
    "pilot/.github/avoozl-toolkit.json",
    "pilot/.github/workflows/pilot-checks.yml",
  ])
    assert.ok(existsSync(join(pkg, file)), file);
  const { version } = JSON.parse(
    readFileSync(join(pkg, "package.json"), "utf8"),
  );
  const asset = `https://github.com/mtdowling/avoozl/releases/download/v${version}/${archive}`;
  const readme = readFileSync(join(pkg, "README.md"), "utf8");
  const setupGuide = readFileSync(
    join(pkg, "skill/avoozl-epic/references/setup.md"),
    "utf8",
  );
  for (const guide of [readme, setupGuide])
    assert.ok(guide.includes(asset), asset);
  assert.ok(
    readme.includes(
      `gh release download v${version} --repo mtdowling/avoozl --pattern ${archive}`,
    ),
  );
  const plan = JSON.parse(
    execFileSync(
      join(bins, "avoozl"),
      ["validate", "union-mapping", "--root", pilot, "--json"],
      { cwd: temp, encoding: "utf8" },
    ),
  );
  assert.deepEqual(plan.diagnostics, []);
  assert.equal(plan.tasks.length, 5);
  assert.deepEqual(plan.tasks.at(-2).requires, [
    "mapping-generator",
    "mapping-fixtures",
  ]);
  assert.equal(plan.tasks.at(-1).manual, true);
  const runner = join(temp, "team-runner");
  writeFileSync(
    runner,
    `#!/usr/bin/env node
const { version, operation, assignment, run, feedback } = JSON.parse(require("node:fs").readFileSync(0, "utf8"));
if (version !== 1 || assignment.attempt !== "attempt-1") process.exit(1);
if (operation === "dispatch") console.log(JSON.stringify({ state: "accepted", id: "run-42" }));
else if (operation === "lookup" && run === "run-42") console.log(JSON.stringify({ state: "accepted", id: run, wait: "human", detail: "Review the task." }));
else if (operation === "repair" && feedback?.head === "abc") console.log(JSON.stringify({ state: "accepted", id: run }));
else process.exit(1);
`,
    { mode: 0o755 },
  );
  execFileSync(
    process.execPath,
    [
      "--input-type=module",
      "-e",
      `
    import assert from "node:assert/strict";
    import { compile, runPass, externalWorker } from "avoozl";
    assert.equal(typeof compile, "function");
    assert.equal(typeof runPass, "function");
    const worker = externalWorker(process.argv[1]);
    const assignment = { attempt: "attempt-1" };
    const run = worker.call("dispatch", assignment).id;
    assert.equal(run, "run-42");
    assert.equal(worker.call("lookup", assignment, run).wait, "human");
    assert.equal(worker.call("repair", assignment, run, { head: "abc" }).id, run);
    assert.throws(() => worker.call("lookup", assignment, "missing"), /^Error: External runner did not acknowledge/);
  `,
      runner,
    ],
    { cwd: join(temp, "install") },
  );
  // Exercise the installed discovery CLI against a real temporary Git history.
  const tracker = join(temp, "tracker");
  execFileSync("git", ["init", "--quiet", "--initial-branch=main", tracker]);
  const git = (...args: string[]) =>
    execFileSync("git", ["-C", tracker, ...args], { encoding: "utf8" }).trim();
  git("config", "user.name", "Pilot maintainer");
  git("config", "user.email", "maintainer@example.invalid");
  git("remote", "add", "origin", "https://github.com/example/sdk-pilot.git");
  cpSync(join(pilot, "specs"), join(tracker, "specs"), { recursive: true });
  git("add", "specs");
  git("commit", "-qm", "Land the mapping spec");
  const sha = git("rev-parse", "HEAD");
  const policy = {
    runner: "pilot-worker",
    unattended: true,
    specsPath: "specs",
    repositories: {
      sdk: {
        repository: "example/sdk-pilot",
        base: "main",
        checks: ["SDK pilot"],
      },
    },
  };
  const endpoints = {
    graphql: { data: { viewer: { login: "maintainer" } } },
    "repos/example/sdk-pilot/collaborators/maintainer/permission": {
      permission: "write",
    },
    [`repos/example/sdk-pilot/git/commits/${sha}`]: {
      sha,
      tree: { sha: "tree" },
    },
    "repos/example/sdk-pilot/git/commits": { sha: "journal" },
    "repos/example/sdk-pilot/git/refs": {},
    // IS5.10: a pass reads the tracker's claim refs once.
    "repos/example/sdk-pilot/git/matching-refs/avoozl/claims/": [],
    "repos/example/sdk-pilot": { default_branch: "main" },
    "repos/example/sdk-pilot/contents/.github/avoozl-toolkit.json?ref=main": {
      encoding: "base64",
      content: Buffer.from(JSON.stringify(policy)).toString("base64"),
    },
    "repos/example/sdk-pilot/git/ref/heads/main": { object: { sha } },
    // Setup checks the policy against the repository's rules and writers.
    "repos/example/sdk-pilot/rules/branches/main": [
      {
        type: "required_status_checks",
        parameters: { required_status_checks: [{ context: "SDK pilot" }] },
      },
    ],
    "repos/example/sdk-pilot/branches/main/protection/required_status_checks":
      null,
    "repos/example/sdk-pilot/collaborators?permission=push&affiliation=all&per_page=100&page=1":
      [{ login: "maintainer" }, { login: "pilot-worker" }],
    "repos/example/sdk-pilot/labels/spec%3Adeliver": { name: "spec:deliver" },
    "repos/example/sdk-pilot/labels/spec%3Apaused": { name: "spec:paused" },
    // Setup's clash check finds only Avoozl's own issues.
    "repos/example/sdk-pilot/issues?labels=spec%3Adeliver&state=all&per_page=100":
      [],
    "repos/example/sdk-pilot/issues?labels=spec%3Apaused&state=all&per_page=100":
      [],
    "repos/example/sdk-pilot/issues?labels=spec%3Adeliver&state=all&sort=created&direction=asc&per_page=100&page=1":
      [],
    [`repos/example/sdk-pilot/commits/${sha}/pulls?per_page=100&page=1`]: [
      { number: 3 },
    ],
    "repos/example/sdk-pilot/pulls?state=open&base=main&per_page=100&page=1":
      [],
    "repos/example/sdk-pilot/pulls/3": {
      merged: true,
      merged_at: "2026-01-01T12:00:00Z",
      merge_commit_sha: sha,
      base: { ref: "main", repo: { full_name: "example/sdk-pilot" } },
      head: { sha },
      commits: 1,
      merged_by: { login: "maintainer", type: "User" },
    },
  };
  const fixturePath = join(temp, "api.json");
  // A fake GitHub API in its own process, since each CLI run blocks this one.
  // A reply with `httpStatus` answers that status with its message.
  writeFileSync(
    join(temp, "api.cjs"),
    `const fs = require("node:fs");
const server = require("node:http").createServer((req, res) => {
  req.resume().on("end", () => {
    const replies = JSON.parse(fs.readFileSync(process.env.PILOT_API, "utf8"));
    const path = req.url.slice(1), reply = replies[path];
    const answer = (status, body) => {
      res.statusCode = status;
      res.end(JSON.stringify(body));
    };
    if (!(path in replies)) answer(500, { message: "Unexpected " + path });
    else if (reply === null) answer(404, { message: "Not Found" });
    else if (reply.httpStatus) answer(reply.httpStatus, { message: reply.message });
    else answer(200, reply);
  });
});
server.listen(0, "127.0.0.1", () => console.log(server.address().port));
`,
  );
  const api = spawn(process.execPath, [join(temp, "api.cjs")], {
    env: { ...process.env, PILOT_API: fixturePath },
    stdio: ["ignore", "pipe", "inherit"],
  });
  stopApi = () => api.kill();
  const port = await new Promise<string>((resolve) =>
    api.stdout.once("data", (d) => resolve(String(d).trim())),
  );
  // Keep the runner's own gh login out of the laptop.
  writeFileSync(join(temp, "gh"), "#!/bin/sh\nexit 1\n", { mode: 0o755 });
  const overrides: Record<string, unknown> = {};
  const home = join(temp, "laptop");
  const env = {
    ...process.env,
    HOME: home,
    XDG_CACHE_HOME: join(home, "cache"),
    PATH: temp + delimiter + process.env.PATH,
    PILOT_API: fixturePath,
    GH_TOKEN: "pilot-token",
    GITHUB_API_URL: `http://127.0.0.1:${port}`,
    GITHUB_GRAPHQL_URL: `http://127.0.0.1:${port}/graphql`,
    npm_config_cache: join(temp, "exec-cache"),
    npm_config_offline: "true",
  };
  const run = (...args: string[]) => {
    writeFileSync(fixturePath, JSON.stringify({ ...endpoints, ...overrides }));
    return spawnSync(join(bins, "avoozl"), args, {
      cwd: tracker,
      encoding: "utf8",
      env,
    });
  };
  const invoke = (...args: string[]) => {
    const result = run(...args, "--json");
    if (result.status !== 0) throw Error(result.stderr);
    return JSON.parse(result.stdout);
  };
  const failure = (...args: string[]) => {
    const result = run(...args, "--json");
    assert.equal(result.status, 1);
    assert.equal(result.stdout, "");
    return JSON.parse(result.stderr);
  };
  assert.deepEqual(invoke("status", "--list"), ["union-mapping"]);
  endpoints["repos/example/sdk-pilot/pulls/3"].merged = false;
  assert.deepEqual(invoke("status", "--list"), []);
  assert.deepEqual(invoke("advance", "--runner", runner), []);
  const waiting = invoke("advance", "union-mapping", "--session", "sdk-laptop");
  assert.deepEqual(waiting.assignments, []);
  assert.equal(waiting.rows[0].phase.kind, "approval");
  endpoints["repos/example/sdk-pilot/pulls/3"].merged = true;
  assert.throws(
    () => invoke("advance", "union-mapping", "--runner", runner),
    /configured runner identity/,
  );
  const repo = "repos/example/sdk-pilot",
    config = `${repo}/contents/.github/avoozl-toolkit.json?ref=main`,
    ref = `${repo}/git/ref/heads/main`,
    skill = realpathSync(join(pkg, "skill/avoozl-epic/SKILL.md"));
  const threads = `${repo}/issues/7/comments?per_page=100&page=1`;
  const openings = `${repo}/issues?state=all&sort=created&direction=desc&per_page=100&page=1`;
  overrides[threads] = [];
  overrides[openings] = [];
  const watch = ["activity", "--issue", "7"];
  const baseline = invoke(...watch, "--quiet");
  overrides[threads] = [
    {
      html_url: "https://github.com/example/sdk-pilot/issues/7#issuecomment-10",
      user: { login: "owner" },
      body: "Does this need sign-off?",
    },
  ];
  overrides[openings] = [
    {
      number: 8,
      title: "Follow up on #7",
      created_at: "2026-01-02T10:00:00Z",
      html_url: "https://github.com/example/sdk-pilot/issues/8",
      labels: [],
      body: "Discuss the release with the SDK owner.",
    },
  ];
  const update = invoke(...watch, "--cursor", baseline.cursor, "--quiet");
  assert.equal(update.changes[0].number, 7);
  assert.equal(update.openedIssues[0].number, 8);
  assert.deepEqual(invoke(...watch, "--cursor", update.cursor), {
    ...update,
    changes: [],
    openedIssues: [],
  });
  const idle = run(...watch, "--cursor", update.cursor, "--quiet", "--json");
  assert.equal(idle.status, 0);
  assert.equal(idle.stdout, "");
  assert.equal(idle.stderr, "");
  assert.match(
    failure(...watch, "--cursor", "invalid", "--quiet").error,
    /cursor/,
  );
  overrides[threads] = [];
  const checkpoint = invoke(...watch, "--cursor", update.cursor, "--quiet");
  assert.notEqual(checkpoint.cursor, update.cursor);
  assert.deepEqual(checkpoint.changes, []);
  assert.deepEqual(checkpoint.openedIssues, []);
  const pullUrl = "https://github.com/example/sdk-pilot/pull/9";
  overrides[openings] = [
    {
      number: 9,
      title: "Review the mapping spec",
      body: "Related to #7",
      created_at: "2026-01-03T10:00:00Z",
      state: "open",
      labels: [],
      html_url: pullUrl,
      pull_request: { html_url: pullUrl },
    },
  ];
  const opened = invoke(...watch, "--cursor", checkpoint.cursor, "--quiet");
  assert.deepEqual(opened.changes, []);
  assert.deepEqual(opened.openedIssues, []);
  assert.equal(opened.openedPulls[0].url, pullUrl);
  const configured = run();
  assert.equal(configured.status, 0);
  assert.equal(configured.stderr, "");
  assert.match(
    configured.stdout,
    /^Merge a spec PR.*\nStart with avoozl setup/,
  );
  // Use the coworker's exact entry point in a checkout with no installed CLI.
  const first = execFileSync(
    "npm",
    [
      "exec",
      "--yes",
      `--package=${join(temp, archive)}`,
      "--",
      "avoozl",
      "setup",
      "--harness",
      "codex",
      "--json",
    ],
    { cwd: tracker, env, encoding: "utf8" },
  );
  const ready = JSON.parse(first);
  assert.equal(ready.state, "ready");
  assert.equal(ready.repo, "example/sdk-pilot");
  assert.equal(ready.login, "maintainer");
  const codex = join(home, ".agents/skills/avoozl-epic");
  const claude = join(home, ".claude/skills/avoozl-epic");
  assert.equal(
    realpathSync(join(codex, "SKILL.md")),
    realpathSync(ready.skill),
  );
  assert.equal(existsSync(claude), false);
  rmSync(env.npm_config_cache, { recursive: true, force: true });
  const cli = join(home, ".local/share/avoozl-epic/node_modules/.bin/avoozl");
  assert.deepEqual(
    JSON.parse(
      execFileSync(cli, ["setup", "--harness", "codex", "--json"], {
        cwd: tracker,
        env,
        encoding: "utf8",
      }),
    ),
    ready,
  );
  assert.ok(
    invoke("setup").registrations.every(
      (r: { registered: boolean }) => r.registered,
    ),
  );
  assert.equal(
    realpathSync(join(claude, "SKILL.md")),
    realpathSync(ready.skill),
  );
  const buildGuide = join(codex, "references/build-savings.md");
  rmSync(buildGuide);
  const fromCheckout = JSON.parse(
    execFileSync(
      process.execPath,
      ["dist/cli.js", "setup", "--root", tracker, "--json"],
      { env, encoding: "utf8" },
    ),
  );
  assert.equal(fromCheckout.state, "ready");
  assert.equal(fromCheckout.repo, ready.repo);
  assert.equal(
    readFileSync(buildGuide, "utf8"),
    readFileSync("skill/avoozl-epic/references/build-savings.md", "utf8"),
  );
  const welcome = run("setup").stdout;
  assert.match(welcome, /Driver available in Codex and Claude Code\./);
  assert.match(welcome, /Signed in to GitHub as maintainer/);
  assert.ok(welcome.trimEnd().endsWith(ready.prompt));
  assert.match(ready.prompt, /ask what I want to ship/);
  assert.ok(!welcome.includes(home));
  for (const [endpoint, reply] of Object.entries(endpoints)) {
    if (endpoint.startsWith(`${repo}/`) || endpoint === repo)
      overrides[endpoint.replace(repo, "repos/example/plans")] = reply;
  }
  const permission = `${repo}/collaborators/maintainer/permission`;
  overrides[permission] = { permission: "read" };
  const denied = JSON.parse(
    run("setup", "--repo", "example/plans", "--json").stdout,
  );
  assert.equal(denied.state, "access");
  assert.equal(denied.repo, "example/plans");
  assert.ok(denied.detail.includes("example/sdk-pilot"));
  delete overrides[permission];
  rmSync(claude);
  mkdirSync(claude);
  writeFileSync(join(claude, "SKILL.md"), "user's own skill");
  overrides[config] = null;
  const pending = run("setup", "--json");
  assert.equal(pending.status, 0);
  const missing = JSON.parse(pending.stdout);
  assert.equal(missing.state, "tracker-policy");
  assert.ok(missing.prompt.includes(ready.skill));
  assert.ok(missing.prompt.includes("example/sdk-pilot"));
  const firstTeam = run("setup").stdout;
  assert.match(firstTeam, /one-time setup PR on main/);
  assert.match(firstTeam, /Kept the existing claude skill/);
  assert.match(firstTeam, /give me the link, and ask what I want to ship/);
  assert.ok(!firstTeam.includes(".github/avoozl-toolkit.json"));
  assert.equal(
    readFileSync(join(claude, "SKILL.md"), "utf8"),
    "user's own skill",
  );
  for (const args of [
    ["status", "--list"],
    ["advance", "union-mapping", "--session", "laptop"],
    ["monitor", "union-mapping"],
    ["handoff", "union-mapping"],
  ]) {
    const problem = failure(...args);
    assert.deepEqual(problem.setup, { kind: "tracker-policy", skill });
    assert.match(problem.error, /example\/sdk-pilot.*main/);
  }
  assert.ok(run().stderr.includes(skill));
  overrides[ref] = null;
  assert.equal(failure("status", "--list").setup, undefined);
  overrides[repo] = { httpStatus: 401, message: "Bad credentials" };
  assert.deepEqual(failure("status", "--list").setup, {
    kind: "github-login",
    skill,
  });
  overrides[repo] = { httpStatus: 403, message: "Forbidden" };
  assert.deepEqual(failure("status", "--list"), {
    error: "Forbidden (HTTP 403)",
  });
  assert.equal(JSON.parse(run("setup", "--json").stdout).state, "error");
  overrides[repo] = null;
  assert.deepEqual(failure("status", "--list"), {
    error: "Not Found (HTTP 404)",
  });
  assert.equal(run("--help").status, 0);
  assert.equal(
    invoke("validate", "union-mapping", "--root", pilot).diagnostics.length,
    0,
  );
  git("remote", "set-url", "origin", "https://git.example.org/example/sdk.git");
  assert.equal(run().status, 0);
  assert.equal(JSON.parse(run("setup", "--json").stdout).state, "checkout");
  overrides.graphql = { httpStatus: 401, message: "Bad credentials" };
  assert.equal(
    JSON.parse(run("setup", "--repo", "example/sdk-pilot", "--json").stdout)
      .state,
    "github-login",
  );
  // GitHub answers a GraphQL error with HTTP 200.
  overrides.graphql = {
    errors: [{ message: "You have exceeded a secondary rate limit" }],
  };
  const limited = run("setup", "--repo", "example/sdk-pilot", "--json");
  assert.equal(limited.status, 1);
  const { retryAt } = JSON.parse(limited.stdout);
  assert.ok(Date.parse(retryAt) > Date.now());
  assert.equal(
    failure("activity", "--repo", "example/sdk-pilot", "--quiet").retryAt,
    retryAt,
  );
  console.log("Installed CLI, external runner and SDK pilot passed offline.");
} finally {
  stopApi();
  rmSync(temp, { recursive: true, force: true });
}
