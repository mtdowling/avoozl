import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { GitHub, type Issue } from "../src/github.ts";
import { loadApproved } from "../src/source.ts";
import { policy } from "../src/policy.ts";
import { runPass } from "../src/pass.ts";
import { Ledger } from "../src/state.ts";
import {
  openSpecIssue,
  plannedSpecIssues,
  requireSpecLabel,
  setupLabels,
} from "../src/spec-issues.ts";
import {
  slug,
  now,
  markdown,
  settings,
  Forge,
  setup,
  pull,
  branch,
  specRepo,
} from "./epic-fixtures.ts";

const specLabel = "spec:deliver",
  bot = "avoozl-gate[bot]",
  workflow = { ...settings, gateApp: bot, workflowSpecIssues: true };

/** A Forge whose issues list filters by label, as GitHub's does. */
class Labeled extends Forge {
  lists: string[] = [];
  override list<T>(endpoint: string): T[] {
    if (
      !endpoint.includes(
        `/issues?labels=${encodeURIComponent(this.labels.spec)}`,
      )
    )
      return super.list<T>(endpoint);
    this.lists.push(endpoint);
    return structuredClone(
      this.tickets.filter((t) =>
        t.labels.some((l) => l.name === this.labels.spec),
      ),
    ) as T[];
  }
  // The App's issues come from its bot, which is no collaborator.
  override openIssue(
    repo: string,
    title: string,
    body: string,
    assignees: string[],
    labels: string[] = [],
  ) {
    const t = super.openIssue(repo, title, body, assignees, labels);
    this.tickets[t.number - 1].user = { login: this.login() };
    return t;
  }
  override login() {
    return process.env.AVOOZL_LOGIN ?? "driver";
  }
  override writer(_repo?: string, login?: string) {
    return login !== bot;
  }
}

// One merged spec commit, removed after the test.
function tracker(t: TestContext) {
  const { root, commit } = specRepo(t, "spec-issues"),
    sha = commit(markdown),
    hub = new Labeled();
  hub.gateApp = bot;
  hub.branches.set("main", sha);
  hub.commits.set(sha, { ...hub.commits.get("base")!, sha });
  hub.mergedPull = (_r, s) =>
    s === sha
      ? {
          sha,
          at: now,
          number: 9,
          merger: { login: "owner", type: "User" },
          head: sha,
          commits: 1,
        }
      : null;
  return { root, hub, sha };
}

function asApp<T>(run: () => T) {
  process.env.AVOOZL_LOGIN = bot;
  try {
    return run();
  } finally {
    delete process.env.AVOOZL_LOGIN;
  }
}

test("GP9.2: a spec push opens one labeled spec issue, and a second run opens none", (t) => {
  const { root, hub, sha } = tracker(t);
  const run = () =>
    asApp(() =>
      plannedSpecIssues(root, slug, workflow, hub).map((s) =>
        openSpecIssue(hub, s),
      ),
    );
  assert.equal(run().length, 1);
  const [issue] = hub.tickets;
  assert.equal(issue.html_url, "Run spec mapping");
  assert.equal(issue.user.login, bot);
  assert.deepEqual(issue.labels, [{ name: specLabel }]);
  assert.ok(issue.body?.startsWith(`<!-- avoozl-spec:mapping -->\n\n`));
  // IS10.1, IS10.2: the PR that approved it and the spec at that commit.
  assert.ok(
    issue.body?.includes(
      [
        "<!-- avoozl-revision -->",
        `- Spec: [specs/mapping.md](https://github.com/${slug}/blob/${sha}/specs/mapping.md) at \`${sha.slice(0, 12)}\``,
        "- Approved by #9",
        "<!-- /avoozl-revision -->",
      ].join("\n"),
    ),
  );
  assert.deepEqual(
    issue.body?.split("\n").filter((l) => l.startsWith("- [")),
    [
      "- [ ] `design` Define union mapping",
      "- [ ] `generate` Generate unions",
      "- [ ] `fixtures` Write fixtures",
      "- [ ] `release` Authorize release (**MANUAL**)",
    ],
  );
  assert.deepEqual(run(), []);
  // A queued plan that another run already served opens nothing.
  const late = {
    repository: slug,
    spec: "mapping",
    title: "Run spec mapping",
    body: "",
    label: specLabel,
  };
  assert.equal(
    asApp(() => openSpecIssue(hub, late)),
    undefined,
  );
  assert.equal(hub.tickets.length, 1);
  // Without the opt-in, the pass opens spec issues and the workflow plans none.
  assert.deepEqual(plannedSpecIssues(root, slug, settings, hub), []);
});

test("GP9.6: the pass ticks the App's spec issue only for a verified landing", (t) => {
  const { root, hub } = tracker(t);
  asApp(() =>
    plannedSpecIssues(root, slug, workflow, hub).map((s) =>
      openSpecIssue(hub, s),
    ),
  );
  const facts = loadApproved(root, slug, workflow, "mapping", hub),
    c = {
      ...setup().c,
      ...facts,
      hub,
      policy: workflow,
      ledger: new Ledger(hub, slug, "mapping"),
    };
  runPass(c, true);
  assert.equal(hub.tickets.length, 1);
  const spec = hub.tickets[0],
    first = () =>
      (spec.body ?? "").split("\n").find((l) => l.startsWith("- ["));
  // A merge without its required check is not a verified landing.
  hub.pulls.set(
    branch("design"),
    pull("design", {
      missing: ["test"],
      merged: now,
      contained: true,
      commit: "merged-design",
      open: false,
    }),
  );
  runPass(c, true);
  assert.match(first()!, /^- \[ \] `design`/);
  hub.pulls.get(branch("design"))!.missing = [];
  runPass(c, true);
  assert.equal(first(), "- [x] `design` Define union mapping (#11)");
  assert.equal(spec.state, "open");
});

test("GP9.2: with the workflow opening spec issues, the pass waits for it", () => {
  const { c, hub } = setup();
  c.policy = workflow;
  const report = runPass(c, true);
  assert.equal(hub.tickets.length, 0);
  assert.ok(
    report.rows.some((r) =>
      r.phase.next.includes("The Avoozl workflow opens the spec issue"),
    ),
  );
});

/** A Forge whose tracker starts without the spec label, as GitHub's does. */
function unlabeled(hub: Forge) {
  const created: string[] = [];
  hub.hasLabel = (_repo: string, name: string) => created.includes(name);
  const api = hub.api.bind(hub),
    list = hub.list.bind(hub);
  hub.api = <T>(endpoint: string, method = "GET", input?: unknown): T => {
    if (method === "POST" && endpoint === `repos/${slug}/labels`) {
      created.push((input as { name: string }).name);
      return null as T;
    }
    const add = /\/issues\/(\d+)\/labels$/.exec(endpoint);
    if (add && method === "POST") {
      for (const name of (input as { labels: string[] }).labels)
        hub.tickets[+add[1] - 1].labels.push({ name });
      return null as T;
    }
    return api<T>(endpoint, method, input);
  };
  // Without a known number, GitHub finds a spec issue only by its label.
  const tracking = hub.trackingIssue.bind(hub);
  hub.trackingIssue = (repo: string, marker: string, known?: number) =>
    known ||
    hub.tickets.some(
      (t) =>
        t.body?.split("\n").includes(marker) &&
        t.labels.some((l) => l.name === hub.labels.spec),
    )
      ? tracking(repo, marker, known)
      : undefined;
  hub.list = <T>(endpoint: string): T[] =>
    endpoint.startsWith("search/issues?")
      ? (structuredClone(hub.tickets) as T[])
      : list<T>(endpoint);
  return created;
}

test("GP9.2: a writing pass adds the label before it opens a spec issue", () => {
  const { c, hub } = setup();
  unlabeled(hub);
  runPass(c, true);
  assert.ok(hub.hasLabel(slug, specLabel));
  assert.equal(hub.tickets.length, 1);
  assert.deepEqual(
    hub.tickets[0].labels.map((l) => l.name),
    [specLabel],
  );
});

test("GP9.2: a writing pass labels and adopts the spec issue it already has", () => {
  const { c, hub } = setup();
  unlabeled(hub);
  hub.openIssue(slug, "Run spec mapping", "<!-- avoozl-spec:mapping -->\n", []);
  hub.tickets[0].labels = [];
  runPass(c, true);
  assert.equal(hub.tickets.length, 1);
  assert.deepEqual(
    hub.tickets[0].labels.map((l) => l.name),
    [specLabel],
  );
});

test("GP9.2: a read-only caller names the commands that add the label", () => {
  const hub = new Forge();
  hub.hasLabel = () => false;
  assert.throws(
    () => requireSpecLabel(hub, slug),
    /Run avoozl advance or avoozl setup/,
  );
});

test("GP9.2: spec issues come from every page of the labeled list, without PRs", () => {
  const marker = "<!-- avoozl-spec:mapping -->",
    issue = (number: number, login: string, extra: Partial<Issue> = {}) =>
      ({
        number,
        state: "open",
        body: number > 100 ? `${marker}\n` : "other",
        user: { login },
        assignees: [],
        labels: [{ name: specLabel }],
        html_url: "",
        ...extra,
      }) as Issue;
  const pages = new Map([
    [1, Array.from({ length: 100 }, (_, i) => issue(i + 1, "owner"))],
    [
      2,
      [
        issue(101, "owner", { pull_request: {} }),
        issue(102, "stranger"),
        issue(103, bot),
      ],
    ],
  ]);
  const read: string[] = [];
  class Pages extends GitHub {
    override api<T>(endpoint: string): T {
      read.push(endpoint);
      return pages.get(
        +new URL(endpoint, "https://x/").searchParams.get("page")!,
      ) as T;
    }
    override writer(_repo: string, login: string) {
      return login === "owner";
    }
  }
  const hub = new Pages();
  assert.equal(hub.trackingIssue(slug, marker), undefined);
  hub.gateApp = bot;
  assert.equal(hub.trackingIssue(slug, marker)?.number, 103);
  assert.ok(
    read.every((e) =>
      e.startsWith(
        `repos/${slug}/issues?labels=spec%3Adeliver&state=all&sort=created&direction=asc&per_page=100&page=`,
      ),
    ),
  );
});

test("GP9.2: workflowSpecIssues names the App first", () => {
  assert.throws(
    () => policy({ ...settings, workflowSpecIssues: true }),
    /Set gateApp/,
  );
  assert.equal(
    policy({ ...settings, gateApp: bot, workflowSpecIssues: true })
      .workflowSpecIssues,
    true,
  );
});

const custom = policy({
  ...settings,
  labels: { spec: "plan:run", paused: "plan:hold" },
});

test("GP9.2, GP9.5: labels default to spec:deliver and spec:paused, and the policy can name others", () => {
  assert.deepEqual(settings.labels, {
    spec: "spec:deliver",
    paused: "spec:paused",
  });
  assert.deepEqual(new GitHub().labels, settings.labels);
  assert.deepEqual(policy({ ...settings, labels: { spec: "run" } }).labels, {
    spec: "run",
    paused: "spec:paused",
  });
  assert.deepEqual(custom.labels, { spec: "plan:run", paused: "plan:hold" });
  for (const labels of [
    { spec: "a,b" },
    { paused: "" },
    { spec: "x".repeat(51) },
    { spec: "Hold", paused: "hold" },
    { stopped: "x" },
  ])
    assert.throws(() => policy({ ...settings, labels }), /labels/);
});

test("GP9.2: the workflow opens and finds spec issues by the policy's label", (t) => {
  const { root, hub } = tracker(t);
  hub.labels = custom.labels;
  const run = () =>
    asApp(() =>
      plannedSpecIssues(root, slug, { ...workflow, labels: custom.labels }, hub)
        .map((s) => (assert.equal(s.label, "plan:run"), openSpecIssue(hub, s)))
        .filter(Boolean),
    );
  assert.equal(run().length, 1);
  assert.deepEqual(hub.tickets[0].labels, [{ name: "plan:run" }]);
  assert.deepEqual(run(), []);
  assert.ok(
    hub.lists.every((e) => e.includes("/issues?labels=plan%3Arun&")),
    hub.lists.join(),
  );
});

test("GP9.2: a writing pass creates and adds the policy's spec label", () => {
  const { c, hub } = setup();
  c.policy = custom;
  hub.labels = custom.labels;
  const created = unlabeled(hub);
  hub.openIssue(slug, "Run spec mapping", "<!-- avoozl-spec:mapping -->\n", []);
  hub.tickets[0].labels = [];
  runPass(c, true);
  assert.deepEqual(created, ["plan:run"]);
  assert.equal(hub.tickets.length, 1);
  assert.deepEqual(
    hub.tickets[0].labels.map((l) => l.name),
    ["plan:run"],
  );
});

test("GP9.2, GP9.5: setup warns when a label name already marks issues Avoozl didn't open", () => {
  const hub = new Forge(),
    lists: string[] = [],
    spec = { number: 4, body: "<!-- avoozl-spec:mapping -->\n" },
    other = { number: 7, body: "A bug report." };
  hub.labels = custom.labels;
  hub.api = <T>(endpoint: string): T => {
    lists.push(endpoint);
    return (endpoint.includes("plan%3Arun") ? [spec, other] : [spec]) as T;
  };
  const { warnings, labeled } = setupLabels(hub, slug);
  assert.equal(labeled, false);
  assert.deepEqual(warnings, [
    `${slug} already uses the plan:run label on issues Avoozl didn't open, such as #7. Pick another name in labels.spec in .github/avoozl-toolkit.json.`,
  ]);
  assert.deepEqual(lists, [
    `repos/${slug}/issues?labels=plan%3Arun&state=all&per_page=100`,
    `repos/${slug}/issues?labels=plan%3Ahold&state=all&per_page=100`,
  ]);
});

test("GP9.2, GP9.5: setup creates both missing labels with plain descriptions", () => {
  const hub = new Forge();
  const created = unlabeled(hub);
  const writes: unknown[] = [];
  const api = hub.api.bind(hub);
  hub.api = <T>(endpoint: string, method = "GET", input?: unknown): T => {
    if (method === "POST" && endpoint.endsWith("/labels")) writes.push(input);
    return api<T>(endpoint, method, input);
  };
  assert.deepEqual(setupLabels(hub, slug), { warnings: [], labeled: true });
  assert.deepEqual(created, ["spec:paused", "spec:deliver"]);
  assert.deepEqual(writes, [
    {
      name: "spec:paused",
      color: "fbca04",
      description: "Pauses every task in this spec",
    },
    {
      name: "spec:deliver",
      color: "1d76db",
      description: "A spec that Avoozl delivers",
    },
  ]);
});
