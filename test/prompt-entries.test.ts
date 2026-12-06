import assert from "node:assert/strict";
import test from "node:test";
import { runPass } from "../src/pass.ts";
import { policy } from "../src/policy.ts";
import type { GitHub, RepairSource } from "../src/github.ts";
import type { Assignment } from "../src/state.ts";
import {
  branch,
  folder,
  pull,
  settings,
  setup,
  slug,
} from "./epic-fixtures.ts";

// PH2, PH3: `design` is the first ready task on the only destination, `sdk`.
const sdk = settings.repositories.sdk,
  hooked = (prompts: Record<string, string | null>, repo = {}, lenses = {}) =>
    policy({
      ...settings,
      tasks: {},
      prompts,
      lenses,
      repositories: { sdk: { ...sdk, ...repo } },
    });
const texts = {
  "prompts/start.md": "Start from the fixtures.\n",
  "prompts/checks.md": "Fix the check, not the test.\n",
  "prompts/review.md": "Answer each review thread.\n",
  "prompts/conflict.md": "Keep both sides' tests.\n",
  "prompts/steer.md": "Reply on the steering comment.\n",
};
const all = {
  start: "prompts/start.md",
  "repair.checks": "prompts/checks.md",
  "repair.review": "prompts/review.md",
  "repair.conflict": "prompts/conflict.md",
  "repair.steer": "prompts/steer.md",
};
type Call = { operation: string; assignment: Assignment };

// Two tasks that can run side by side.
const pair = {
  ...folder,
  files: {
    "mapping.md": [
      "---",
      "repo: sdk",
      "---",
      "# Mapping",
      "## Tasks",
      "- [ ] `work` Map unions (**PARALLEL**)",
      "  - [ ] `design` Define union mapping",
      "    - Review the mapping.",
      "  - [ ] `other` Write fixtures",
      "    - Fixtures compile.",
    ].join("\n"),
  },
};

/** A remote worker that accepts every request, with each file read logged. */
function remote(
  prompts: Record<string, string | null> = all,
  spec = folder,
  reply: (operation: string) => "accepted" | "not-started" = () => "accepted",
) {
  const { c, hub } = setup(spec);
  c.policy = hooked(prompts);
  delete c.session;
  for (const [path, text] of Object.entries(texts)) hub.files.set(path, text);
  const reads: string[] = [],
    file = (hub as GitHub).file.bind(hub);
  (hub as GitHub).file = (repo, path, ref) => {
    reads.push(`${path}@${ref}`);
    return file(repo, path, ref);
  };
  const calls: Call[] = [];
  let runs = 0;
  c.worker = {
    call(operation, assignment, run) {
      calls.push({ operation, assignment: structuredClone(assignment) });
      if (operation === "dispatch") runs++;
      return { state: reply(operation), id: run ?? `run-${runs}` };
    },
  };
  return { c, hub, calls, reads };
}
const ofTask = (calls: Call[], operation: string, task = "design") =>
  calls.filter((x) => x.operation === operation && x.assignment.task === task);
const stored = (hub: ReturnType<typeof setup>["hub"]) =>
  hub.stateComments().map((x) => x.body);

test("PH2.1, PH3.2: a dispatch carries the start text read at the tracker commit, and a hook changed on a task branch has no effect", () => {
  const { c, hub, calls, reads } = remote();
  (hub as GitHub).file = (_repo, path, ref) => {
    reads.push(`${path}@${ref}`);
    return ref === c.tip
      ? (texts[path as keyof typeof texts] ?? null)
      : "Edited on the task branch.\n";
  };
  runPass(c, true);
  const [dispatch] = ofTask(calls, "dispatch");
  assert.equal(dispatch.assignment.prompt, "Start from the fixtures.");
  // A dispatch with no repair round reads only `start`, once, at the tip.
  assert.ok(reads.length > 0);
  assert.ok(reads.every((r) => r === "prompts/start.md@base"));
  // The hook text stays out of the stored assignment.
  assert.equal(
    c.ledger.read().state.tasks.design.attempt!.assignment.prompt,
    undefined,
  );
});

test("PH3.1, PH3.3: a repair round with a failed check and a steer carries the repair.checks text, a blank line, then the repair.steer text", () => {
  const { c, hub, calls, reads } = remote({
    ...all,
    // PH2.2: a hook no entry needs is never read.
    "repair.review": "prompts/missing.md",
  });
  runPass(c, true);
  const check: RepairSource = {
    kind: "check",
    name: "test",
    head: "head-design",
    url: `https://github.com/${slug}/actions/runs/1`,
  };
  hub.pulls.set(
    branch("design"),
    pull("design", { failed: ["test"], sources: [check] }),
  );
  hub.command(1, "/avoozl steer design\nAdd a fixture.", "alice");
  reads.length = 0;
  assert.equal(runPass(c, true).rows[0].phase.kind, "repair");
  const [repair] = ofTask(calls, "repair");
  assert.equal(
    repair.assignment.prompt,
    "Fix the check, not the test.\n\nReply on the steering comment.",
  );
  assert.ok(!reads.some((r) => r.startsWith("prompts/missing.md")));
  // PH2.2: each path is read at most once in a pass.
  assert.equal(new Set(reads).size, reads.length);
});

test("PH3.1: an entry no hook applies to carries no prompt", () => {
  const { c, calls } = remote({ "repair.checks": "prompts/checks.md" });
  runPass(c, true);
  const [dispatch] = ofTask(calls, "dispatch");
  assert.ok(dispatch);
  assert.ok(!("prompt" in dispatch.assignment));
});

test("PH3.4: stop and review requests carry no prompt", () => {
  const { c, hub, calls } = remote();
  c.policy = hooked(
    all,
    { lenses: ["correctness"] },
    { correctness: "review/correctness.md" },
  );
  hub.files.set("review/correctness.md", "Check the mapping.\n");
  runPass(c, true);
  const lens = "avoozl/lens/correctness";
  hub.pulls.set(branch("design"), pull("design", { missing: [lens] }));
  runPass(c, true);
  hub.command(1, "/avoozl stop design", "alice");
  runPass(c, true);
  const [review] = ofTask(calls, "review"),
    [stop] = ofTask(calls, "stop");
  assert.ok(review && stop);
  assert.ok(!("prompt" in review.assignment));
  assert.ok(!("prompt" in stop.assignment));
  assert.ok(ofTask(calls, "dispatch")[0].assignment.prompt);
});

test("PH3.5: a local claim's entry in assignments shows its prompt, in the text and --json report", () => {
  const { c, hub } = setup();
  c.policy = hooked(all);
  for (const [path, text] of Object.entries(texts)) hub.files.set(path, text);
  const report = runPass(c, true),
    [a] = report.assignments.filter((x) => x.task === "design");
  assert.equal(a.prompt, "Start from the fixtures.");
  // `avoozl advance` prints each assignment as JSON in both modes.
  assert.match(JSON.stringify(report), /"prompt":"Start from the fixtures\."/);
  assert.match(
    JSON.stringify(a, null, 2),
    /"prompt": "Start from the fixtures\."/,
  );
});

test("PH2.3: a missing or oversized hook file fails the pass, naming the event and path", () => {
  const missing = remote({ start: "prompts/gone.md" });
  const row = runPass(missing.c, true).rows[0];
  assert.equal(row.phase.kind, "configuration");
  assert.equal(
    row.phase.next,
    "Add the file prompts/gone.md for prompt hook start.",
  );
  // The request was never made, so the next pass isn't waiting on it.
  assert.deepEqual(ofTask(missing.calls, "dispatch"), []);
  assert.equal(
    missing.c.ledger.read().state.tasks.design?.attempt?.requested,
    undefined,
  );
  const big = remote();
  big.hub.files.set("prompts/start.md", "x".repeat(16384));
  runPass(big.c, true);
  assert.equal(
    ofTask(big.calls, "dispatch")[0].assignment.prompt,
    "x".repeat(16384),
  );
  const over = remote();
  over.hub.files.set("prompts/start.md", "é".repeat(8193));
  const [failed] = runPass(over.c, true).rows;
  assert.equal(failed.phase.kind, "configuration");
  assert.equal(
    failed.phase.next,
    "Shorten prompts/start.md for prompt hook start to 16 KiB or less.",
  );
});

test("PH3.6, §D5: a changed hook file gives the next entry the new text with no new attempt, no resent request and no prompt in tracker state", () => {
  const local = setup();
  local.c.policy = hooked(all);
  local.hub.files.set("prompts/start.md", "Old start.\n");
  const first = runPass(local.c, true).assignments[0];
  assert.equal(first.prompt, "Old start.");
  local.hub.files.set("prompts/start.md", "New start.\n");
  const next = runPass(local.c, true).assignments[0];
  assert.equal(next.prompt, "New start.");
  assert.equal(next.attempt, first.attempt);
  assert.ok(stored(local.hub).every((b) => !/start\.|"prompt"/.test(b)));

  const { c, hub, calls } = remote();
  runPass(c, true);
  const attempt = c.ledger.read().state.tasks.design.attempt!;
  hub.files.set("prompts/start.md", "New start.\n");
  calls.length = 0;
  runPass(c, true);
  assert.deepEqual(ofTask(calls, "dispatch"), []);
  const after = c.ledger.read().state.tasks.design.attempt!;
  assert.equal(after.assignment.attempt, attempt.assignment.attempt);
  assert.equal(after.requested, attempt.requested);
  assert.ok(stored(hub).every((b) => !/Start from|New start|"prompt"/.test(b)));
});

test("PH2.2, §D6: lens briefs load through the same loader and keep their error", () => {
  const { c, hub, calls, reads } = remote(all, pair);
  // A lens brief and a hook on the same path are read once in a pass.
  c.policy = hooked(
    all,
    { lenses: ["correctness"] },
    { correctness: "prompts/start.md" },
  );
  c.only = ["design"];
  runPass(c, true);
  delete c.only;
  hub.pulls.set(
    branch("design"),
    pull("design", { missing: ["avoozl/lens/correctness"] }),
  );
  reads.length = 0;
  calls.length = 0;
  const report = runPass(c, true);
  assert.equal(report.reviews[0].brief, "Start from the fixtures.\n");
  assert.equal(
    ofTask(calls, "dispatch", "other")[0].assignment.prompt,
    "Start from the fixtures.",
  );
  assert.deepEqual(reads, ["prompts/start.md@base"]);
  c.policy.lenses = { correctness: "review/gone.md" };
  const row = runPass(c, true).rows[0];
  assert.equal(row.phase.kind, "configuration");
  assert.equal(
    row.phase.next,
    "Add the brief review/gone.md for lens correctness.",
  );
});

/** A local claim on `design`, with every hook. */
function local() {
  const { c, hub } = setup();
  c.policy = hooked(all);
  for (const [path, text] of Object.entries(texts)) hub.files.set(path, text);
  runPass(c, true);
  return { c, hub };
}
const prompts = (r: ReturnType<typeof runPass>) =>
  r.assignments.filter((a) => a.task === "design").map((a) => a.prompt);

test("PH3.3: a local claim's repair in assignments selects its round's events and not start", () => {
  const failed = local();
  const check: RepairSource = {
    kind: "check",
    name: "test",
    head: "head-design",
    url: `https://github.com/${slug}/actions/runs/1`,
  };
  failed.hub.pulls.set(
    branch("design"),
    pull("design", { failed: ["test"], sources: [check] }),
  );
  assert.deepEqual(prompts(runPass(failed.c, true)), [
    "Fix the check, not the test.",
  ]);
  const conflict = local();
  conflict.hub.conflictPaths = () => ["docs/guide.md"];
  conflict.hub.pulls.set(
    branch("design"),
    pull("design", {
      incorporated: false,
      behind: true,
      baseHead: "moved-base",
      mergeable: false,
      pending: [],
    }),
  );
  const report = runPass(conflict.c, true);
  assert.equal(report.rows[0].phase.kind, "repair");
  assert.deepEqual(prompts(report), ["Keep both sides' tests."]);
});

test("PH3.2: a replaced run's dispatch selects start and its round's events", () => {
  let gone = false;
  const { c, hub, calls } = remote(all, folder, (operation) =>
    gone && operation === "repair" ? "not-started" : "accepted",
  );
  runPass(c, true);
  hub.pulls.set(branch("design"), pull("design", { missing: ["test"] }));
  runPass(c, true);
  gone = true;
  calls.length = 0;
  hub.command(11, "/avoozl steer design\nKeep one decoder.", "alice");
  runPass(c, true);
  assert.equal(
    ofTask(calls, "repair")[0].assignment.prompt,
    "Reply on the steering comment.",
  );
  assert.equal(
    ofTask(calls, "dispatch")[0].assignment.prompt,
    "Start from the fixtures.\n\nReply on the steering comment.",
  );
});

test("PH3.2, §D2: a resumed attempt's dispatch or local entry selects start", () => {
  for (const where of ["remote", "local"]) {
    const { c, hub, calls } =
      where === "remote" ? remote() : { ...local(), calls: [] as Call[] };
    if (where === "remote") runPass(c, true);
    hub.pulls.set(branch("design"), pull("design", { missing: ["test"] }));
    runPass(c, true);
    hub.command(1, "/avoozl stop design", "alice");
    runPass(c, true);
    hub.command(1, "/avoozl resume design", "alice");
    calls.length = 0;
    const report = runPass(c, true);
    assert.ok(report.actions.includes("Restarted design"), where);
    const [sent] =
      where === "remote"
        ? ofTask(calls, "dispatch").map((x) => x.assignment)
        : report.assignments;
    assert.equal(sent.prompt, "Start from the fixtures.", where);
  }
});

test("PH2.3: a bad repair hook stores no round, and the round goes out once the file is added", () => {
  const check: RepairSource = {
    kind: "check",
    name: "test",
    head: "head-design",
    url: `https://github.com/${slug}/actions/runs/1`,
  };
  const cases = {
    "prompts/checks.md": (hub: ReturnType<typeof setup>["hub"]) =>
      hub.pulls.set(
        branch("design"),
        pull("design", { failed: ["test"], sources: [check] }),
      ),
    "prompts/conflict.md": (hub: ReturnType<typeof setup>["hub"]) => {
      hub.conflictPaths = () => ["docs/guide.md"];
      hub.pulls.set(
        branch("design"),
        pull("design", {
          incorporated: false,
          behind: true,
          baseHead: "moved-base",
          mergeable: false,
          pending: [],
        }),
      );
    },
    "prompts/steer.md": (hub: ReturnType<typeof setup>["hub"]) => {
      hub.branches.set(branch("design"), "pushed");
      hub.command(1, "/avoozl steer design\nSplit the change.", "alice");
    },
  };
  for (const [path, make] of Object.entries(cases)) {
    const { c, hub, calls } = remote();
    runPass(c, true);
    hub.files.delete(path);
    make(hub);
    const row = runPass(c, true).rows[0];
    assert.equal(row.phase.kind, "configuration", path);
    assert.match(row.phase.next, new RegExp(`Add the file ${path} `), path);
    assert.deepEqual(ofTask(calls, "repair"), [], path);
    assert.equal(c.ledger.read().state.tasks.design.attempt!.repair, undefined);
    hub.files.set(path, texts[path as keyof typeof texts]);
    assert.equal(runPass(c, true).rows[0].phase.kind, "repair", path);
    const [sent] = ofTask(calls, "repair");
    assert.equal(
      sent.assignment.prompt,
      texts[path as keyof typeof texts].trimEnd(),
    );
  }
});

test("PH2.3: a bad start hook spends no resume and strands no round a gone run would get as a dispatch", () => {
  const start = "Start from the fixtures.",
    steerText = "Reply on the steering comment.",
    conflictText = "Keep both sides' tests.";
  type Hub = ReturnType<typeof setup>["hub"];
  const prPending = (hub: Hub) =>
    hub.pulls.set(branch("design"), pull("design", { missing: ["test"] }));
  const stopped = (c: ReturnType<typeof setup>["c"], hub: Hub) => {
    prPending(hub);
    runPass(c, true);
    hub.command(1, "/avoozl stop design", "alice");
    runPass(c, true);
    hub.command(1, "/avoozl resume design", "alice");
  };
  // Each case breaks `start`, runs a bad pass, then a pass with it back.
  const cases: Record<
    string,
    () => {
      c: ReturnType<typeof setup>["c"];
      hub: Hub;
      calls: Call[];
      want: string;
      local?: boolean;
    }
  > = {
    "remote resume": () => {
      const r = remote();
      runPass(r.c, true);
      stopped(r.c, r.hub);
      return { ...r, want: start };
    },
    "local resume": () => {
      const r = local();
      stopped(r.c, r.hub);
      return { ...r, calls: [], want: start, local: true };
    },
    "local steer with no PR": () => {
      const r = local();
      r.hub.command(1, "/avoozl steer design\nOne decoder.", "alice");
      return { ...r, calls: [], want: `${start}\n\n${steerText}`, local: true };
    },
  };
  let gone = false;
  const goneRun = () => {
    gone = false;
    const r = remote(all, folder, (operation) =>
      gone && operation === "repair" ? "not-started" : "accepted",
    );
    runPass(r.c, true);
    gone = true;
    return r;
  };
  cases["replaced steer on a PR"] = () => {
    const r = goneRun();
    prPending(r.hub);
    runPass(r.c, true);
    r.hub.command(11, "/avoozl steer design\nKeep one decoder.", "alice");
    return { ...r, want: `${start}\n\n${steerText}` };
  };
  cases["replaced steer with no PR"] = () => {
    const r = goneRun();
    r.hub.branches.set(branch("design"), "pushed");
    r.hub.command(1, "/avoozl steer design\nSplit it.", "alice");
    return { ...r, want: `${start}\n\n${steerText}` };
  };
  cases["replaced conflict"] = () => {
    const r = goneRun();
    r.hub.conflictPaths = () => ["docs/guide.md"];
    r.hub.pulls.set(
      branch("design"),
      pull("design", {
        incorporated: false,
        behind: true,
        baseHead: "moved-base",
        mergeable: false,
        pending: [],
      }),
    );
    return { ...r, want: `${start}\n\n${conflictText}` };
  };
  for (const [name, make] of Object.entries(cases)) {
    const { c, hub, calls, want, local: here } = make();
    hub.files.delete("prompts/start.md");
    calls.length = 0;
    const bad = runPass(c, true),
      [row] = bad.rows;
    assert.equal(row.phase.kind, "configuration", name);
    assert.equal(
      row.phase.next,
      "Add the file prompts/start.md for prompt hook start.",
      name,
    );
    assert.deepEqual(
      calls.filter((x) => x.operation !== "lookup"),
      [],
      name,
    );
    hub.files.set("prompts/start.md", texts["prompts/start.md"]);
    const good = runPass(c, true);
    const sent = here
      ? good.assignments.filter((a) => a.task === "design")
      : ofTask(calls, "dispatch").map((x) => x.assignment);
    assert.deepEqual(
      sent.map((a) => a.prompt),
      [want],
      name,
    );
  }
});

test("PH3.1: a hook file of only whitespace adds no blank paragraph", () => {
  const { c, hub, calls } = remote();
  hub.files.set("prompts/start.md", " \n\n");
  runPass(c, true);
  assert.ok(!("prompt" in ofTask(calls, "dispatch")[0].assignment));
});
