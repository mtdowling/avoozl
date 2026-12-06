import { externalWorker } from "../src/host.ts";
import type { Assignment } from "../src/state.ts";
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, writeFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { GitHub } from "../src/github.ts";
import { policy, requiredChecks, target } from "../src/policy.ts";
import { runPass } from "../src/pass.ts";
import { reportLens, reviewText } from "../src/review.ts";
import { hash } from "../src/plan.ts";
import {
  folder,
  markdown,
  slug,
  now,
  atMinute,
  settings,
  setup,
  pull,
  branch,
  restPull,
  designRow,
} from "./epic-fixtures.ts";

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
  const pr = restPull({ sha: head });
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
  // IS5.6: each lens status's time, and no other check's.
  assert.deepEqual(read().lensAt, { "avoozl/lens/conventions": now });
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

function lensSetup(spec = folder) {
  const { c, hub } = setup(spec);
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
    id: `design/correctness/head-design/${hash("Define union mapping\nReview the mapping.").slice(0, 12)}`,
    task: "design",
    spec: "mapping",
    title: "Define union mapping",
    acceptance: ["Review the mapping."],
    lens: "correctness",
    brief: "Check the mapping is correct.\n",
    pullUrl: `https://github.com/${slug}/pull/11`,
    head: "head-design",
    previous: [],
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
  const row = designRow(runPass(c, true));
  assert.equal(row.phase.kind, "configuration");
  assert.match(row.phase.next, /review\/correctness\.md/);
});

test("a lens review carries the task's acceptance lines in spec order, and revised lines change its ID", () => {
  const entry = (lines: string[]) => {
    const { c, hub } = lensSetup({
      ...folder,
      files: {
        "mapping.md": markdown.replace(
          "  - Review the mapping.",
          lines.map((l) => `  - ${l}`).join("\n"),
        ),
      },
    });
    runPass(c, true);
    hub.pulls.set(branch("design"), pull("design", { missing: [lensCheck] }));
    return runPass(c, true).reviews.find((r) => r.task === "design")!;
  };
  const first = entry(["Unions map to sealed types.", "Docs name each case."]);
  assert.deepEqual(first.acceptance, [
    "Unions map to sealed types.",
    "Docs name each case.",
  ]);
  const revised = entry(["Unions map to sealed types.", "Docs list cases."]);
  assert.deepEqual(revised.acceptance, [
    "Unions map to sealed types.",
    "Docs list cases.",
  ]);
  assert.notEqual(revised.id, first.id);
  assert.ok(revised.id.startsWith("design/correctness/head-design/"));
});

/** A design PR waiting on its lens, whose earlier commits carry `statuses`. */
function historySetup(
  commits: string[],
  statuses: Record<string, [state: string, review?: number][]> = {},
) {
  const { c, hub } = lensSetup();
  runPass(c, true);
  hub.pulls.set(branch("design"), pull("design", { missing: [lensCheck] }));
  hub.pullCommits.set(11, [...commits, "head-design"]);
  for (const [sha, list] of Object.entries(statuses))
    hub.statuses.set(
      sha,
      list.map(([state, review], i) => ({
        context: lensCheck,
        state,
        created_at: atMinute(-i),
        ...(review
          ? { target_url: `https://github.com/${slug}/pull/11#r${review}` }
          : {}),
      })),
    );
  const nonGet: string[] = [],
    api = hub.api.bind(hub);
  hub.api = <T>(endpoint: string, method = "GET", input?: unknown) => {
    if (method !== "GET") nonGet.push(`${method} ${endpoint}`);
    return api<T>(endpoint, method, input);
  };
  const entry = () =>
    runPass(c, true).reviews.find((r) => r.task === "design")!;
  return { c, hub, entry, nonGet };
}

test("a repaired head's lens review lists earlier verdicts, newest first, at most five, with the same ID", () => {
  const plain = historySetup([]).entry();
  const { entry } = historySetup(["h1", "h2"], {
    h2: [["failure", 301], ["pending"]],
  });
  const repaired = entry();
  assert.deepEqual(repaired.previous, [
    {
      head: "h2",
      state: "failure",
      reviewUrl: `https://github.com/${slug}/pull/11#r301`,
      at: now,
    },
  ]);
  assert.equal(repaired.id, plain.id);
  assert.deepEqual(Object.keys(repaired.previous[0]).sort(), [
    "at",
    "head",
    "reviewUrl",
    "state",
  ]);
  const many = historySetup(["h1", "h2", "h3", "h4", "h5", "h6", "h7"], {
    h1: [["failure", 1]],
    h2: [["success", 2]],
    h3: [["failure", 3]],
    h4: [["success", 4]],
    h5: [["failure", 5]],
    h6: [["pending"], ["failure", 6]],
    h7: [["success", 7]],
  }).entry();
  assert.deepEqual(
    many.previous.map((v) => `${v.head} ${v.state}`),
    ["h7 success", "h5 failure", "h4 success", "h3 failure", "h2 success"],
  );
  assert.equal(many.id, plain.id);
});

test("a first lens review has no earlier verdicts, and pending ones never appear", () => {
  assert.deepEqual(historySetup([]).entry().previous, []);
  assert.deepEqual(
    historySetup(["h1", "h2"], { h1: [["pending"]], h2: [["pending"]] }).entry()
      .previous,
    [],
  );
});

test("building the lens history makes no GitHub write and stores nothing", () => {
  const record = (s: ReturnType<typeof historySetup>) =>
    JSON.stringify([
      s.nonGet,
      s.hub.writes,
      s.hub.comments,
      s.hub.tickets,
      s.hub.issueWrites,
      [...s.hub.branches],
      s.hub.autoMerges,
      s.hub.dispatches,
    ])
      .replaceAll("\\\\u002d", "-")
      .replace(/[\da-f]{8}(-[\da-f]{4}){3}-[\da-f]{12}/g, "attempt");
  const without = historySetup([]),
    withHistory = historySetup(["h1"], { h1: [["failure", 301]] });
  assert.deepEqual(without.entry().previous, []);
  assert.equal(withHistory.entry().previous.length, 1);
  assert.equal(record(withHistory), record(without));
  assert.doesNotMatch(record(withHistory), /#r301/);
});

test("an external runner's review operation carries the earlier verdicts", () => {
  const { c, entry } = historySetup(["h1", "h2"], {
    h1: [["success", 300]],
    h2: [["failure", 301]],
  });
  const sent: unknown[] = [];
  delete c.session;
  c.worker = {
    call(operation, _assignment, _run, _feedback, review) {
      if (operation === "review") sent.push(review);
      return { state: "accepted", id: "original" };
    },
  };
  const review = entry();
  assert.equal(sent.length, 1);
  assert.deepEqual(sent[0], review);
  assert.deepEqual(
    review.previous.map((v) => `${v.head} ${v.state}`),
    ["h2 failure", "h1 success"],
  );
});

test("advance text lists each earlier verdict with its head and review link under its entry", () => {
  const review = historySetup(["h1", "h2"], {
    h1: [["success", 300]],
    h2: [["failure", 301]],
  }).entry();
  const lines = reviewText(review).split("\n");
  assert.match(lines[0], /^Review /);
  assert.deepEqual(lines.slice(-2), [
    `  Earlier failure at h2: https://github.com/${slug}/pull/11#r301`,
    `  Earlier success at h1: https://github.com/${slug}/pull/11#r300`,
  ]);
  assert.doesNotMatch(reviewText(historySetup([]).entry()), /Earlier/);
});

test("this repo's policy runs the adversarial lens, and its entry carries the brief and the acceptance lines", () => {
  const read = (path: string) =>
      readFileSync(new URL(`../${path}`, import.meta.url), "utf8"),
    toolkit = JSON.parse(read(".github/avoozl-toolkit.json")),
    own = policy({ specsBranch: "main", ...toolkit }),
    path = own.lenses.adversarial;
  assert.equal(path, "templates/lenses/adversarial.md");
  assert.ok(
    requiredChecks(target(own, "any")).includes("avoozl/lens/adversarial"),
  );
  const { c, hub } = setup();
  c.policy = {
    ...settings,
    lenses: { adversarial: path },
    repositories: {
      sdk: { ...settings.repositories.sdk, lenses: ["adversarial"] },
    },
  };
  hub.files.set(path, read(path));
  runPass(c, true);
  hub.pulls.set(
    branch("design"),
    pull("design", { missing: ["avoozl/lens/adversarial"] }),
  );
  const entry = runPass(c, true).reviews.find((r) => r.task === "design")!;
  assert.equal(entry.lens, "adversarial");
  assert.equal(entry.brief, read(path));
  assert.match(entry.brief, /Fail only on a real finding/);
  assert.deepEqual(entry.acceptance, ["Review the mapping."]);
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

test("RL4.6: review --verdict accept turns a changes verdict on the head into a success linked to the ruling", () => {
  const { hub, head, p, pr, writes } = lensForge(),
    list = hub.list.bind(hub);
  let lensState = "success";
  hub.list = <T>(endpoint: string) =>
    (endpoint === `repos/${slug}/commits/${head}/statuses`
      ? [{ context: "avoozl/lens/correctness", state: lensState }]
      : list<T>(endpoint)) as T[];
  const accept = () =>
    reportLens(hub, p, "design", "correctness", head, {
      verdict: "accept",
      body: "Accepted at the cap; finding 2 moved to a spec task.\n",
    });
  assert.throws(accept, /no changes verdict/);
  assert.equal(writes.length, 0);
  lensState = "failure";
  const result = accept();
  assert.equal(result.state, "success");
  assert.equal(writes[0].endpoint, `repos/${slug}/pulls/11/reviews`);
  assert.deepEqual(writes[1].input, {
    state: "success",
    context: "avoozl/lens/correctness",
    target_url: `${pr.html_url}#pullrequestreview-5`,
    description: "Lens correctness findings accepted as is.",
  });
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
  pr.head.repo.full_name = slug;
  pr.base.repo.full_name = "fork/sdk";
  assert.throws(() => run("mapping.1", "correctness", head), /No open PR/);
  assert.equal(writes.length, 4);
});

test("ES3.5: review finds an early task's PR stacked on an open task PR's claim branch, and no other", () => {
  const { hub, head, p, pr, writes } = lensForge(),
    under = {
      number: 10,
      draft: false,
      html_url: "https://example.invalid/pull/10",
      head: {
        ref: "avoozl/mapping/model",
        sha: "c".repeat(40),
        repo: { full_name: slug },
      },
      base: { ref: "main", repo: { full_name: slug } },
    };
  hub.list = <T>(endpoint: string) =>
    (endpoint === `repos/${slug}/pulls?state=open` ? [under, pr] : []) as T[];
  const run = () =>
    reportLens(hub, p, "design", "correctness", head, {
      verdict: "approve",
      body: "x",
    });
  pr.base.ref = under.head.ref;
  run();
  assert.equal(writes[0].endpoint, `repos/${slug}/pulls/11/reviews`);
  const refused = (change: () => void) => {
    const saved = structuredClone({ under, pr });
    change();
    assert.throws(run, /No open PR/);
    Object.assign(under, saved.under);
    Object.assign(pr, saved.pr);
  };
  refused(() => (pr.base.ref = "feature/unrelated"));
  refused(() => (pr.base.ref = "avoozl/mapping/gone"));
  refused(() => (under.head.ref = pr.base.ref = "feature/unrelated"));
  refused(() => (under.head.repo.full_name = "fork/sdk"));
  refused(() => (under.base.ref = "develop"));
  refused(() => (under.base.repo.full_name = "fork/sdk"));
  refused(() => (pr.base.repo.full_name = "fork/sdk"));
  assert.equal(writes.length, 2);
  run();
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
      id: "t/l/h/x",
      task: "t",
      spec: "s",
      title: "T",
      acceptance: ["One.", "Two."],
      lens: "l",
      brief: "b",
      pullUrl: "u",
      head: "h",
      previous: [
        {
          head: "g",
          state: "failure" as const,
          reviewUrl: "https://github.com/o/r/pull/1#pullrequestreview-1",
          at: "2026-12-03T17:40:00Z",
        },
      ],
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
