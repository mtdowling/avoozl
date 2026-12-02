// A made-up sample workspace for page tests: the Recipe Box specs, a fake
// GitHub, and a gate that turns every change into a sentence saying what
// would happen. Built once in a temporary folder; it never opens the
// person's own workspaces or machine settings. Test only.
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Store } from "../store/store.ts";
import { span } from "../telemetry/record.ts";
import { renderMarker } from "../github/github-marker.ts";
import { Operations } from "../api/operations.ts";
import { workspaceConfig } from "../settings/config.ts";
import { classifyOperation } from "../api/operation-table.ts";
import { recordActivity } from "../store/activity-log.ts";
import { emptySnapshot } from "../workspace/workspace.ts";
import { sampleSpecs } from "./sample-specs.ts";
import { specsDirectory } from "../specs/specs-path.ts";
import { found } from "./view-shapes.ts";
import { type FeedbackRow, NOT_COUNTED } from "../delivery/feedback-routing.ts";

// One fake issue or pull request check, as the demo's GitHub holds them.
interface DemoIssue {
  number: number;
  title: string;
  state: string;
  html_url: string;
  url: string;
  body: string;
  labels: { name: string }[];
  assignees: { login: string }[];
  user: { login: string };
  updated_at: string;
  created_at: string;
  parent?: number;
}
interface DemoCheck {
  name: string;
  status: string;
  conclusion: string | null;
}
// A read the fake answers: the repository, then a number or ref.
type Read = (repository?: string, arg?: string | number) => unknown;

// The page's workspace ID for the sample. A catalog ID must start with a
// letter (host-config.mjs), so no real workspace can have this one.
export const DEMO_WORKSPACE_ID = "@demo";
export const DEMO_RECEIPT = "demo:sample";
const DEMO_VERSION = 1;
const DEMO_NAME = "Demo: Recipe Box";
const DEMO_REPOSITORY = "example/recipe-box";
const OWNER = "Demo owner";

// The default sample folder: one per user, under the system temp folder.
export function defaultDemoRoot(tmp = os.tmpdir()) {
  let user = "user";
  try {
    user = os.userInfo().username.replace(/[^A-Za-z0-9_-]/g, "") || user;
  } catch {
    // No user record (some containers): one shared name is fine.
  }
  return path.join(tmp, `avoozl-demo-${user}`);
}

// The sample's own paths. Machine settings (plugins, driver, prompts) live
// inside it too, so nothing reaches the person's settings folder.
function demoPaths(root: string) {
  return {
    root,
    settings: path.join(root, ".avoozl", "demo-machine"),
    pluginSettingsFile: path.join(
      root,
      ".avoozl",
      "demo-machine",
      "plugins.json",
    ),
  };
}

// The sample's workspace configuration. Its home is the sample folder, so
// no machine-wide Avoozl settings are read into it.
export function demoConfig(root: string) {
  return workspaceConfig({
    workspace: root,
    home: root,
    env: { AVOOZL_WORKSPACE: root },
  });
}

// The install receipt, or null when the folder holds no finished sample.
export function demoReceipt(root: string) {
  const config = demoConfig(root);
  if (!fs.existsSync(config.dbPath)) return null;
  const store = new Store(config.dbPath);
  try {
    return store.get("receipts", DEMO_RECEIPT) || null;
  } finally {
    store.close();
  }
}

// Install the sample once. A finished sample is returned as it is, edits
// and all; only a missing one is built. Returns {root, receipt, existing}.
// `build` is the sample builder; tests pass one that fails part way.
export async function installDemo(
  root = defaultDemoRoot(),
  {
    now = Date.now(),
    build = buildDemo,
  }: {
    now?: number;
    build?: (
      root: string,
      options: { finalRoot: string; now: number },
    ) => Promise<void>;
  } = {},
) {
  const existing = demoReceipt(root);
  if (existing) return { root, receipt: existing, existing: true };
  if (fs.existsSync(root))
    throw Object.assign(
      Error(
        `${root} exists but holds no finished demo. Move it away, then start the demo again.`,
      ),
      { status: 409 },
    );
  fs.mkdirSync(path.dirname(root), { recursive: true });
  const staging = fs.mkdtempSync(`${root}.staging-`);
  try {
    await build(staging, { finalRoot: root, now });
    try {
      fs.renameSync(staging, root);
    } catch (error) {
      // Another start won the race: keep its sample, drop this one.
      const raced = demoReceipt(root);
      if (!raced) throw error;
      fs.rmSync(staging, { recursive: true, force: true });
      return { root, receipt: raced, existing: true };
    }
  } catch (error) {
    fs.rmSync(staging, { recursive: true, force: true });
    throw error;
  }
  return { root, receipt: demoReceipt(root), existing: false };
}

// --- Fake GitHub ------------------------------------------------------------

const ISSUE = (
  number: number,
  title: string,
  state: string,
  extra: Partial<DemoIssue> = {},
): DemoIssue => ({
  number,
  title,
  state,
  html_url: `https://github.com/${DEMO_REPOSITORY}/issues/${number}`,
  url: `https://api.github.com/repos/${DEMO_REPOSITORY}/issues/${number}`,
  body: "Made-up issue for the Avoozl demo.",
  labels: [],
  assignees: [{ login: "demo-owner" }],
  user: { login: "demo-owner" },
  updated_at: "2026-01-05T10:00:00Z",
  created_at: "2026-01-02T10:00:00Z",
  ...extra,
});
const PULL = (
  number: number,
  title: string,
  head: string,
  checks: DemoCheck[],
  state = "open",
  times: { created_at?: string; merged_at?: string } = {},
) => ({
  number,
  title,
  state,
  merged: state === "merged",
  created_at: times.created_at ?? null,
  merged_at: times.merged_at ?? null,
  html_url: `https://github.com/${DEMO_REPOSITORY}/pull/${number}`,
  head: { ref: head, sha: `${number}`.repeat(40).slice(0, 40) },
  base: { ref: "main" },
  checks,
});

// Leaf titles, from the sample specs' tasks.md.
const LEAF_TITLES: Record<string, string> = {
  "recipe-import.1.1": "Import a recipe from a link",
  "recipe-import.1.2": "Parse ingredients into lines",
  "recipe-import.2.1": "Show import errors in plain words",
  "recipe-import.2.2": "Check the import on a phone",
  "meal-planner.1.1": "Week grid for the meal planner",
  "meal-planner.1.2": "Drag a recipe onto a day",
  "meal-planner.2.1": "Share the week with a link",
  "shopping-list.1.1": "Build the shopping list",
  "shopping-list.1.2": "Merge the same ingredient",
  "shopping-list.2.1": "Tick items off in the shop",
};
const DONE = new Set(["recipe-import.1.1", "recipe-import.1.2"]);
// Each pull request's checks: passing, failing, and still running.
const CHECKS: Record<number, DemoCheck[]> = {
  20: [{ name: "test", status: "COMPLETED", conclusion: "SUCCESS" }],
  21: [{ name: "test", status: "COMPLETED", conclusion: "SUCCESS" }],
  22: [
    { name: "test", status: "COMPLETED", conclusion: "FAILURE" },
    { name: "lint", status: "COMPLETED", conclusion: "SUCCESS" },
  ],
  23: [{ name: "test", status: "IN_PROGRESS", conclusion: null }],
};

// Two other Avoozl instances, so In flight shows more than one group.
const DEMO_INSTANCES = Object.freeze([
  { id: "inst-00000000a001", name: "Mira" },
  { id: "inst-00000000b002", name: "Juno" },
]);
const DIGEST = "0".repeat(64);
const releasedBy = (_instance: string, taskId: string) =>
  renderMarker({
    version: 2,
    taskId,
    namespace: "avz_demodemodemodemo",
    kind: "leaf",
    source: { commit: null, manifest: DIGEST },
    applied: { title: DIGEST, body: DIGEST, labels: [], blockers: [] },
  });

// What the fake GitHub holds: an epic issue with one sub-issue per leaf, a
// Project, pull requests and their checks, and two issues for Intake.
// Every name is made up.
function demoGitHubData(now = Date.now()) {
  const issues = [
    ISSUE(1, "Recipe Box: first release", "open", {
      labels: [{ name: "epic" }],
    }),
    ...Object.entries(DEMO_LINKS).map(([taskId, link]) =>
      ISSUE(
        link.issue,
        LEAF_TITLES[taskId],
        DONE.has(taskId) ? "closed" : "open",
        {
          parent: 1,
          body: `Made-up issue for the Avoozl demo.`,
        },
      ),
    ),
    ISSUE(30, "Pantry photos crash the importer", "open", {
      labels: [{ name: "bug" }],
    }),
    ISSUE(31, "Dark mode for the meal grid", "open", {
      labels: [{ name: "idea" }],
    }),
  ];
  // Who released the claimed issues. #31 has no marker: a person's issue.
  const released: [number, string][] = [
    [4, DEMO_INSTANCES[0].id],
    [30, DEMO_INSTANCES[1].id],
  ];
  for (const [number, instance] of released) {
    const issue = found(issues.find((entry) => entry.number === number));
    issue.body = `${releasedBy(instance, `demo.${number}`)}\n${issue.body}`;
  }
  const pulls: (ReturnType<typeof PULL> & { user?: { login: string } })[] =
    Object.entries(DEMO_LINKS).flatMap(([taskId, link]) =>
      link.pull === undefined
        ? []
        : [
            PULL(
              link.pull,
              LEAF_TITLES[taskId],
              `task/${taskId}`,
              CHECKS[link.pull],
              DONE.has(taskId) ? "merged" : "open",
            ),
          ],
    );
  // A contributor's pull request.
  pulls.push({
    ...PULL(
      24,
      "Dark mode for the meal grid",
      "contrib/dark-grid",
      [],
      "open",
      {
        created_at: new Date(now - 4 * 3600_000).toISOString(),
      },
    ),
    user: { login: "demo-contributor" },
  });
  const project = {
    title: "Recipe Box",
    url: "https://github.com/orgs/example/projects/1",
    fields: [
      { name: "Status", options: ["Todo", "In progress", "Done"] },
      { name: "Wave", options: [] },
      { name: "Release", options: ["First release"] },
    ],
    items: issues.map((issue) => ({
      issue: issue.number,
      status:
        issue.state === "closed"
          ? "Done"
          : [4, 6].includes(issue.number)
            ? "In progress"
            : "Todo",
    })),
  };
  return {
    repository: DEMO_REPOSITORY,
    issues,
    pulls,
    project,
  };
}

// GitHubClient methods that write. The fake refuses each one, so no path
// in demo mode can write to GitHub even past the operation gate.
export const GITHUB_WRITE_METHODS = Object.freeze([
  "addProjectItem",
  "updateProjectItem",
  "addIssueBlocker",
  "removeIssueBlocker",
  "ensureLabel",
  "createIssue",
  "createIssueComment",
  "setRepoVariable",
  "updateIssueComment",
  "createCommitComment",
  "updateCommitComment",
  "addSubIssue",
  "removeSubIssue",
  "setIssueType",
  "createLinkedBranch",
  "addDiscussionComment",
  "updateIssue",
  "addLabels",
  "removeLabel",
  "addAssignees",
  "removeAssignees",
  "createPullRequest",
  "markPullRequestReadyForReview",
  "enablePullRequestAutoMerge",
  "createRuleset",
  "updateRuleset",
  // Raw calls could carry a write, so they are refused too.
  "request",
  "graphql",
  "paginate",
  "paginateCursor",
]);

function refuseWrite(name: string) {
  return Object.assign(
    Error(`Demo mode: GitHub is fake here, so ${name} wrote nothing.`),
    {
      status: 409,
      demo: true,
    },
  );
}

// A GitHub client over demoGitHubData(). Reads answer from the sample; a
// write, a raw call, or any method it does not know is refused.
export function demoGitHub(sample = demoGitHubData()) {
  const issue = (n: unknown) =>
    sample.issues.find((i) => i.number === Number(n)) || null;
  const pull = (n: unknown) =>
    sample.pulls.find((p) => p.number === Number(n)) || null;
  const open = () => sample.issues.filter((i) => i.state === "open");
  const reads: Record<string, Read> = {
    available: () => true,
    signedIn: () => true,
    rateLimit: async () => ({ remaining: 5000, limit: 5000 }),
    currentUser: async () => ({ login: "demo-owner" }),
    repository: async () => ({
      full_name: sample.repository,
      private: false,
      default_branch: "main",
      permissions: { admin: true, push: true, pull: true },
    }),
    permission: async () => "admin",
    listIssues: async () => sample.issues,
    listOpenIssues: async () => open(),
    searchOpenIssues: async () => open(),
    issue: async (_repo, n) => issue(n),
    listSubIssues: async (_repo, n) =>
      sample.issues.filter((i) => i.parent === Number(n)),
    parentIssue: async (_repo, n) => issue(issue(n)?.parent),
    listIssueBlockers: async () => [],
    listIssueBlocking: async () => [],
    listLabels: async () => [
      { name: "epic" },
      { name: "bug" },
      { name: "idea" },
      { name: "avoozl" },
    ],
    listRepoVariables: async () => [],
    listIssueComments: async () => [],
    issueLinks: async () => [],
    listIssueTypes: async () => [],
    listDiscussions: async () => [],
    projectFields: async () => sample.project.fields,
    projectItems: async () => sample.project.items,
    projectStatusChanges: async () => [],
    branchHead: async () => ({ sha: "0".repeat(40) }),
    branch: async () => ({ name: "main", protected: true }),
    branchRules: async () => [],
    branchProtection: async () => null,
    branchPullRequests: async () =>
      sample.pulls.filter((p) => p.state === "open"),
    listPullRequests: async () => sample.pulls,
    closingPullRequests: async () => [],
    pullRequest: async (_repo, n) => pull(n),
    pullRequestHeads: async () => [],
    feedbackRead: async () => ({ pulls: {}, issues: {} }),
    pullRequestReviews: async () => [],
    listPullRequestReviewComments: async () => [],
    listPullRequestFiles: async () => [],
    listCommits: async () => [],
    checkRuns: async (_repo, ref) => ({
      check_runs: (
        sample.pulls.find((p) => p.head.sha === ref || p.head.ref === ref)
          ?.checks || []
      ).map((c) => ({
        name: c.name,
        status: c.status.toLowerCase(),
        conclusion: c.conclusion?.toLowerCase() ?? null,
      })),
    }),
    commitStatus: async () => ({ state: "success", statuses: [] }),
  };
  // `calls` names every method asked for, so tests can see no write ran.
  const calls: string[] = [];
  return new Proxy(
    { demo: true, sample, calls },
    {
      get(target, name) {
        if (name in target) return Reflect.get(target, name);
        if (typeof name !== "string" || name === "then") return undefined;
        if (Object.hasOwn(reads, name))
          return (...args: Parameters<Read>) => {
            calls.push(name);
            return reads[name](...args);
          };
        // A write, a raw call, or a method this fake does not know.
        return () => {
          calls.push(name);
          return Promise.reject(refuseWrite(name));
        };
      },
    },
  );
}

// --- The gate ---------------------------------------------------------------

// Reads that still reach outside the sample (a folder picker, a scan of the
// disk) are previews too, even though they change nothing.
const OUTSIDE_READS = new Set(["repositories.detect"]);

// What a change would do, said plainly. The first matching prefix wins.
const SAYS = [
  [
    "workspace.tick",
    "check the graph, start ready tasks in Kiro Crew chats, and sync GitHub",
  ],
  ["task.start", "open a Kiro Crew worker chat for this task now"],
  ["task.", "change this task"],
  ["plan.approve", "approve this spec and turn its tasks into the graph"],
  ["plan.delete", "delete this spec"],
  ["plan.archive", "archive this spec"],
  ["plan.", "change this spec"],
  ["github.setup", "create labels, fields and a Project on GitHub"],
  ["github.", "write to GitHub"],
  ["intake.", "take this item into the graph"],
  ["flow.stop", "stop the line: no new work starts until you resume"],
  ["flow.resume", "resume the line so new work can start"],
  ["flow.", "change Flow settings"],
  ["route.", "change where this task runs"],
  ["provider", "switch a running chat to another model"],
  ["delivery.", "change delivery"],
  ["plugin", "change plugins"],
  ["content.", "change content rules"],
  ["conflicts.", "settle this conflict"],
  ["activity.settings", "change Activity settings"],
];

function demoPreview(operation: string) {
  const said =
    SAYS.find(([prefix]) => operation.startsWith(prefix))?.[1] ||
    `run ${operation}`;
  return `Demo mode: in your own workspace this would ${said}. Nothing changed here.`;
}

// Whether the demo runs an operation for real: only reads of the sample.
function demoRuns(operation: string) {
  try {
    return (
      classifyOperation(operation) === "observe" &&
      !OUTSIDE_READS.has(operation)
    );
  } catch {
    return false;
  }
}

// An error the backend sends back as the preview. Status 409 so the page
// treats it like any refused change and shows its sentence.
export function demoRefusal(operation: string) {
  return Object.assign(Error(demoPreview(operation)), {
    status: 409,
    demo: true,
    preview: demoPreview(operation),
  });
}

// Operations over the sample with no reach outside it: the fake GitHub,
// no notifier, crew reader, session stopper or driver, and machine
// settings inside the sample folder.
export function demoOperations(root: string) {
  const config = demoConfig(root),
    paths = demoPaths(root),
    store = new Store(config.dbPath);
  const ops = new Operations(store, {
    operator: OWNER,
    github: demoGitHub(),
    workspaceRoot: config.workspaceRoot,
    plansRoot: null,
    configDirectory: paths.settings,
    pluginSettingsFile: paths.pluginSettingsFile,
    notifier: null,
    sessionStopper: null,
  });
  const demo = {
    store,
    ops,
    github: ops.github,
    // Reads run; every other operation answers with its preview.
    async execute(
      operation: string,
      input: Record<string, unknown> = {},
      expectedRevision?: number,
    ) {
      if (!demoRuns(operation)) throw demoRefusal(operation);
      return ops.execute(operation, input, expectedRevision);
    },
    close: () => store.close(),
  };
  return demo;
}

// --- The sample -------------------------------------------------------------

function git(cwd: string, ...args: string[]) {
  execFileSync("git", args, { cwd, stdio: "ignore" });
}

const hoursAgo = (now: number, hours: number) =>
  new Date(now - hours * 3600_000).toISOString();

// Build the sample in `root` (the staging folder). Stored paths name
// `finalRoot`, where the folder lands after the rename.
export async function buildDemo(
  root: string,
  {
    finalRoot = root,
    now = Date.now(),
  }: { finalRoot?: string; now?: number } = {},
) {
  const paths = demoPaths(root);
  fs.mkdirSync(paths.settings, { recursive: true });
  // Single-repo mode on the fake repository: specs live in the code
  // repository and every leaf is a (fake) GitHub issue.
  fs.writeFileSync(
    path.join(root, ".avoozl.json"),
    JSON.stringify(
      {
        version: 1,
        name: DEMO_NAME,
        delivery: { runner: "tick" },
        github: {
          mode: "single-repo",
          repositories: { [DEMO_REPOSITORY]: { baseBranch: "main" } },
        },
      },
      null,
      2,
    ) + "\n",
  );
  // The code repository the leaves name, with one commit.
  const checkout = path.join(root, "app");
  fs.mkdirSync(checkout);
  git(checkout, "init", "-q", "-b", "main");
  git(checkout, "config", "user.name", "Demo");
  git(checkout, "config", "user.email", "demo@example.test");
  git(checkout, "config", "commit.gpgsign", "false");
  fs.writeFileSync(
    path.join(checkout, "README.md"),
    "# Recipe Box\n\nMade-up demo app.\n",
  );
  const { files, members } = sampleSpecs();
  for (const [name, folder] of Object.entries(files))
    for (const [file, text] of Object.entries(folder)) {
      const target = path.join(specsDirectory(checkout), name, file);
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.writeFileSync(target, text);
    }
  git(checkout, "add", ".");
  git(checkout, "commit", "-q", "-m", "Start");

  const config = demoConfig(root),
    store = new Store(config.dbPath);
  try {
    store.initialize(emptySnapshot(DEMO_NAME));
    const repository = {
      id: "app",
      name: "Recipe Box app",
      root: fs.realpathSync.native(checkout),
      baseBranch: "main",
      github: DEMO_REPOSITORY,
    };
    store.put("repositories", repository);
    const ops = new Operations(store, {
      operator: OWNER,
      github: demoGitHub(),
      workspaceRoot: root,
      configDirectory: paths.settings,
      pluginSettingsFile: paths.pluginSettingsFile,
    });
    // The sample specs arrive approved: built through the same create and
    // approve path as a person's, inside this throwaway folder only. The
    // epic goes last, after its members. The pantry draft stays a draft.
    for (const name of [...members, "recipe-box"]) {
      const plan = await ops.execute<{ id: string; hash: string }>(
        "plan.create",
        { spec: name },
      );
      await ops.execute("plan.approve", {
        id: plan.id,
        expectedHash: plan.hash,
        expectedRevision: store.read().revision,
        approvedBy: "Demo sample",
      });
    }
    await ops.execute("plan.create", { spec: "pantry-photos" });
    seedState(store, now);
    seedActivity(store, now);
    // The checkout as it reads after the rename.
    const finalReal = path.join(
      fs.realpathSync.native(path.dirname(finalRoot)),
      path.basename(finalRoot),
    );
    store.put("repositories", {
      ...repository,
      root: path.join(finalReal, "app"),
    });
    store.put("receipts", {
      id: DEMO_RECEIPT,
      kind: "demo",
      version: DEMO_VERSION,
      at: new Date(now).toISOString(),
      specs: [...members, "recipe-box", "pantry-photos"],
    });
  } finally {
    store.close();
  }
}

// The fake issue and pull request behind each sample leaf.
export const DEMO_LINKS: Readonly<
  Record<string, { issue: number; pull?: number }>
> = Object.freeze({
  "recipe-import.1.1": { issue: 2, pull: 20 },
  "recipe-import.1.2": { issue: 3, pull: 21 },
  "recipe-import.2.1": { issue: 4, pull: 22 },
  "recipe-import.2.2": { issue: 5 },
  "meal-planner.1.1": { issue: 6, pull: 23 },
  "meal-planner.1.2": { issue: 7 },
  "meal-planner.2.1": { issue: 8 },
  "shopping-list.1.1": { issue: 9 },
  "shopping-list.1.2": { issue: 10 },
  "shopping-list.2.1": { issue: 11 },
});

// Task states, GitHub records, deliveries, intake, and Flow.
function seedState(store: Store, now: number) {
  const at = (h: number) => hoursAgo(now, h);
  store.mutate("Demo sample state", (data) => {
    const states: Record<string, Record<string, unknown>> = {
      "recipe-import.1.1": { status: "accepted" },
      "recipe-import.1.2": { status: "accepted" },
      "recipe-import.2.1": { status: "review" },
      "meal-planner.1.1": { status: "partial" },
      "meal-planner.2.1": { needsReview: true },
      "shopping-list.1.2": {
        status: "blocked",
        decision: "Count by weight or by item? Pick one before this starts.",
      },
    };
    for (const task of data.tasks) {
      Object.assign(task, states[task.id] || {});
      const link = DEMO_LINKS[task.id];
      if (!link) continue;
      task.github = {
        repository: DEMO_REPOSITORY,
        number: link.issue,
        url: `https://github.com/${DEMO_REPOSITORY}/issues/${link.issue}`,
        parent: 1,
        ...(link.pull
          ? {
              pullRequests: [
                {
                  number: link.pull,
                  url: `https://github.com/${DEMO_REPOSITORY}/pull/${link.pull}`,
                },
              ],
            }
          : {}),
      };
    }
  });
  // The sample holds no worker session and no running local delivery.
  const running = "meal-planner.1.1",
    review = "recipe-import.2.1";
  store.transaction(() => {
    store.put("task_deliveries", {
      id: review,
      taskId: review,
      state: "review",
      attempts: [],
      updatedAt: at(2),
    });
    store.put("evidence", {
      id: "demo-evidence-1",
      taskId: review,
      kind: "checks",
      argv: ["npm", "test"],
      exitCode: 1,
      startedAt: at(2),
    });
    const pull = `https://github.com/${DEMO_REPOSITORY}/pull/22`,
      item = {
        taskId: review,
        spec: "recipe-import",
        source: { kind: "pull", number: 22 },
        author: "demo-owner",
        role: "writer",
        reason: null,
        editedAfter: false,
        answer: null,
      } as const,
      feedback: FeedbackRow[] = [
        {
          ...item,
          id: `${DEMO_REPOSITORY}#line:2219`,
          kind: "line",
          at: at(1.6),
          url: `${pull}#discussion_r2219`,
          body: "Keep the old `colour` key working.",
          path: "src/import.ts",
          line: 88,
          originalLine: 88,
          commit: "3f2a1c9d0e7b5a6c4d3e2f1a0b9c8d7e6f5a4b3c",
          outdated: false,
          state: "delivered",
          deliveredAt: at(1.5),
          answer: "fixed",
          answerNote: "The importer reads `colour` as `color`.",
        },
        {
          ...item,
          id: `${DEMO_REPOSITORY}#comment:3090`,
          kind: "comment",
          author: "passer-by",
          role: null,
          at: at(1),
          url: `${pull}#issuecomment-3090`,
          body: "Could this also import from my blog?",
          commit: null,
          state: "shown",
          reason: NOT_COUNTED,
          deliveredAt: null,
        },
        {
          ...item,
          id: `${DEMO_REPOSITORY}#comment:3120`,
          taskId: null,
          source: { kind: "issue", number: 1 },
          kind: "comment",
          at: at(0.4),
          url: `https://github.com/${DEMO_REPOSITORY}/issues/1#issuecomment-3120`,
          body: "Should imports keep the source link on each recipe?",
          commit: null,
          state: "spec",
          deliveredAt: null,
        },
        {
          ...item,
          id: `${DEMO_REPOSITORY}#comment:3104`,
          kind: "comment",
          at: at(0.5),
          url: `${pull}#issuecomment-3104`,
          body: "The import test still fails on Windows.",
          commit: null,
          state: "pending",
          deliveredAt: null,
        },
      ];
    for (const row of feedback) store.put("pr_feedback", row);
    // The task's early review: its pull request, one pushed checkpoint and
    // one the content rules refused.
    const point = (number: number, extra: Record<string, unknown>) =>
      store.put("task_checkpoints", {
        id: `${review}#${number}`,
        taskId: review,
        attempt: 1,
        number,
        commit: `${number}f2a1c9d0e7b5a6c4d3e2f1a0b9c8d7e6f5a4b3c`,
        underway: "",
        criteria: [1],
        reason: null,
        at: at(1.8 - number / 10),
        ...extra,
      });
    point(1, {
      ready: "The importer reads a recipe page and lists its steps.",
      state: "pushed",
      pr: { number: 22 },
    });
    point(2, {
      ready: "The importer keeps the old colour key.",
      state: "refused",
      reason: "content rules refused the push",
      findings: [
        { target: "src/import.ts", line: 91, rule: "private-name" },
        { target: "commit:7c1d2e3f4a5b", line: 1, rule: "macos-home" },
      ],
    });
    store.put("task_checkpoints", {
      id: `${review}#pr`,
      taskId: review,
      number: 22,
      url: pull,
    });
    const intake: [number, string, string][] = [
      [30, "Pantry photos crash the importer", "bug"],
      [31, "Dark mode for the meal grid", "idea"],
    ];
    for (const [n, title, label] of intake)
      store.put("incoming_items", {
        id: `github\0${DEMO_REPOSITORY}#${n}`,
        source: "github",
        itemId: `${DEMO_REPOSITORY}#${n}`,
        firstSeenAt: at(5),
        seenAt: at(1),
        record: {
          source: "github",
          id: `${DEMO_REPOSITORY}#${n}`,
          kind: "issue",
          state: "open",
          title,
          body: "Made-up issue for the Avoozl demo.",
          labels: [label],
          assignees: [],
          author: "demo-owner",
          updatedAt: at(1),
          link: `https://github.com/${DEMO_REPOSITORY}/issues/${n}`,
          repository: DEMO_REPOSITORY,
          number: n,
        },
        route: { state: "untriaged", at: at(1) },
        taskId: null,
        findings: [],
        history: [],
      });
    // Flow history: queued, work and verify spans for four leaves.
    ["recipe-import.1.1", "recipe-import.1.2", review, running].forEach(
      (taskId, i) => {
        const start = now - (30 - i * 6) * 3600_000;
        const stages: [string, number, number][] = [
          ["queued", 0, 0.3],
          ["coding", 0.3, 1.5 + i * 0.4],
          ["tests", 1.8 + i * 0.4, 0.4],
        ];
        for (const [stage, offset, length] of stages) {
          if (taskId === running && stage === "tests") continue;
          const ended =
            taskId === running && stage === "coding"
              ? null
              : new Date(start + (offset + length) * 3600_000).toISOString();
          span(store, {
            key: `demo:${taskId}:${stage}`,
            taskId,
            attempt: 1,
            role: "worker",
            stage,
            startedAt: new Date(start + offset * 3600_000).toISOString(),
            endedAt: ended,
            source: "demo",
          });
        }
      },
    );
    // A stop the line opened and closed earlier: Flow's time to fix.
    store.put("flow_stops", {
      id: "stop:demo:1",
      manual: true,
      by: OWNER,
      reason: "Tests went red on main after the parser change.",
      scope: "repo",
      repositoryId: "app",
      planId: null,
      spec: null,
      taskId: null,
      check: null,
      culprit: null,
      fixTaskId: null,
      openedAt: at(20),
      closedAt: at(19),
      timeToFixMs: 3600_000,
      runAnyway: null,
    });
    // GitHub Project items, as the projection records them.
    for (const [taskId, link] of Object.entries(DEMO_LINKS))
      store.put("receipts", {
        id: `demo:project-item:${taskId}`,
        kind: "project-item",
        taskId,
        repository: DEMO_REPOSITORY,
        issue: link.issue,
        project: "Recipe Box",
        at: at(3),
      });
  });
}

function seedActivity(store: Store, now: number) {
  const rows: [string, string, string, number][] = [
    ["local", "plan.approve", "Approved spec recipe-import", 26],
    [
      "github",
      "github.merge",
      "Crew Vega merged pull request #20 (recipe-import 1.1)",
      22,
    ],
    ["github", "github.close", "Issue #2 closed by pull request #10", 21],
    ["local", "flow.stop", "Stopped the line: tests red on main", 20],
    ["local", "flow.resume", "Resumed the line", 19],
    [
      "github",
      "github.merge",
      "Crew Draco merged pull request #21 (recipe-import 1.2)",
      12,
    ],
    ["github", "github.check", "Check test failed on pull request #12", 2],
    [
      "github",
      "github.handback",
      "Crew Nova handed back issue #6: it needs a person",
      1,
    ],
  ];
  for (const [source, kind, summary, hours] of rows)
    recordActivity(store, {
      source,
      actor:
        source === "local"
          ? OWNER
          : source === "github"
            ? "demo-owner"
            : "worker",
      kind,
      summary,
      at: hoursAgo(now, hours),
    });
}
