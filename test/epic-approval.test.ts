import { checkboxEdits } from "../src/progress.ts";
import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { tmpdir } from "node:os";
import { type PullFact } from "../src/github.ts";
import { git, loadApproved, mergedEpics } from "../src/source.ts";
import { compile, epicRoots, revision, validate } from "../src/plan.ts";
import { expectedPlace, readFolders } from "../src/spec/folders.ts";
import { parseSpec } from "../src/spec/parse.ts";
import { linkedReader } from "../src/spec/order.ts";
import { policy } from "../src/policy.ts";
import { runPass } from "../src/pass.ts";
import { Ledger } from "../src/state.ts";
import {
  slug,
  now,
  markdown,
  folder,
  settings,
  Forge,
  setup,
  pull,
  approve,
} from "./epic-fixtures.ts";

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

test("a direct push names its commit on the approval row, and a revert approves again with claims kept", (t) => {
  const root = specRepo(t, "direct");
  mkdirSync(join(root, "specs"));
  const commit = (text: string) => {
    writeFileSync(join(root, "specs/mapping.md"), text);
    git(root, ["add", "."]);
    git(root, ["commit", "-qm", "Update spec"]);
    return git(root, ["rev-parse", "HEAD"]).trim();
  };
  const approved = commit(markdown),
    hub = new Forge();
  hub.mergedPull = (_r, sha) =>
    sha === approved
      ? {
          sha,
          at: now,
          number: 96,
          merger: { login: "repo-maintainer", type: "User" },
          head: sha,
          commits: 1,
        }
      : null;
  const pass = () => {
    const tip = git(root, ["rev-parse", "HEAD"]).trim();
    hub.branches.set("main", tip);
    hub.commits.set(tip, { ...hub.commits.get("base")!, sha: tip });
    const facts = loadApproved(root, slug, settings, "mapping", hub);
    return {
      facts,
      report: runPass(
        {
          ...setup().c,
          ...facts,
          hub,
          ledger: new Ledger(hub, slug, "mapping"),
        },
        true,
      ),
    };
  };
  assert.deepEqual(
    pass().report.assignments.map((a) => a.task),
    ["design"],
  );
  const claims = hub.claimComments().map((c) => c.body);
  const pushed = commit(
    markdown.replace("Review the mapping.", "Review the altered mapping."),
  );
  const edited = pass();
  assert.equal(edited.facts.approvals.mapping, null);
  assert.equal(edited.facts.unmerged.mapping, pushed);
  const rows = edited.report.rows.filter((r) => r.phase.kind === "approval");
  assert.ok(rows.some((r) => r.task === "design"));
  for (const r of rows) {
    assert.ok(r.phase.next.includes(`Revert ${pushed.slice(0, 9)}`));
    assert.ok(r.phase.next.includes("on main without a merged PR"));
  }
  commit(markdown);
  const reverted = pass();
  assert.equal(reverted.facts.approvals.mapping?.sha, approved);
  assert.ok(reverted.report.rows.every((r) => r.phase.kind !== "approval"));
  assert.ok(reverted.report.rows.some((r) => r.task === "design" && r.claim));
  assert.deepEqual(
    hub.claimComments().map((c) => c.body),
    claims,
  );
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
  const finalPass = () =>
    mergedEpics(root, slug, { ...settings, progress: "pull" }, hub);
  assert.deepEqual(finalPass(), []);
  const finished = ledger.read();
  ledger.save(finished, {
    ...finished.state,
    completed: false,
    completedTip: undefined,
  });
  assert.deepEqual(finalPass(), ["mapping"]);
  hub.tickets[0].state = "closed";
  assert.deepEqual(finalPass(), []);
  hub.tickets[0].state = "open";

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
  // One open and one finished spec of its own, so the test holds whatever
  // state this repository's specs are in.
  const spec = (name: string, mark: string) => ({
    name,
    exists: true,
    flat: true,
    files: {
      [`${name}.md`]: `---\nrepo: self\ncategory: Delivery\n---\n\n# ${name}\n\n## Tasks\n\n- [${mark}] \`${name}-task\` Build ${name}\n  - A reviewer can read it.\n`,
    },
  });
  const own = [
    ...readFolders(fileURLToPath(new URL("..", import.meta.url))),
    spec("fixture-open", " "),
    spec("fixture-done", "x"),
  ];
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

test("BU6.3: outside a gate repo, an approved authoring PR waiting only on checks never gets auto-merge, and the pass merges it", () => {
  const { hub, pr, rows } = authoring();
  hub.reviews = [approve("owner", pr.head)];
  pr.missing = ["test"];
  assert.equal(rows().write.phase.kind, "checks");
  assert.equal(pr.merged, null);
  pr.missing = [];
  assert.equal(rows().write.phase.kind, "landing");
  assert.equal(pr.merged, now);
  assert.deepEqual(hub.autoMerges, []);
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
