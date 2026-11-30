// Proof P27: review gates with fake writers and reviewers (tasks.md Phase 9,
// design §5.2, Requirements 36–39). An approved spec in an isolated
// temporary workspace, a sample git repository, and a fake session driver
// that plays every writer, checks, and reviewer session from scripts.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test, { type TestContext } from "node:test";
import { deliveryPolicy } from "../delivery/delivery.ts";
import { drainCheckRuns } from "../delivery/check-runs.ts";
import { Operations } from "../api/operations.ts";
import { Store, type StatusError } from "../store/store.ts";
import type { Task } from "../../types.ts";
import { queryTasks } from "../../model.ts";
import {
  commitIn,
  type CrewSession,
  type Dispatch,
  fakeCrew,
  type Script,
  type SessionContext,
  git,
} from "./fake-crew.ts";
import { snapshot } from "./fixtures.ts";
import { writeSpec } from "./spec-fixture.ts";
import { temporaryDirectory } from "./temporary.ts";
import { loopOn } from "./fixtures.ts";
import { found, type PlanPreview } from "./view-shapes.ts";

// A tick's answer, for the fields read here.
interface Tick {
  dispatch: Dispatch[];
  notify: { channel: string; text: string }[];
  policy: { status: string };
}
// A task_deliveries row, for the fields read here.
interface Delivery {
  state: string;
  cause?: string;
  commit?: string;
  integratedCommit?: string;
  attempts: { cause: string }[];
  rebases: { from: string; to: string }[];
}
// One review round on delivery.view.
interface Round {
  commit: string;
  current: boolean;
  verdicts: {
    role: string;
    verdict: string;
    model: string;
    findings: { ref: string; state: string }[];
  }[];
}

// The tick starts and lands work only with the server loop on.
loopOn();

// A node script, not a .sh file: Windows cannot exec a shell script directly.
const CHECK_FILE = "scripts/validate.mjs",
  CHECK_ARGV = ["node", CHECK_FILE],
  CHECK = CHECK_ARGV.join(" ");
const W1 = "p27.1",
  D1 = "p27.2",
  W2 = "p27.3",
  D2 = "p27.4";
const aliases: Record<string, string> = {
  [W1]: "w1",
  [D1]: "d1",
  [W2]: "w2",
  [D2]: "d2",
};

const REVIEWERS = [
  {
    id: "conventions",
    focus: "language and repository conventions",
    agent: "avoozl-reviewer",
    model: "fake-b",
  },
  {
    id: "correctness",
    focus: "correctness and performance",
    agent: "avoozl-reviewer",
    model: "fake-c",
  },
];

const policy = (delivery: Record<string, unknown> = {}) =>
  JSON.stringify({
    version: 1,
    lanes: { local: 1, reviewers: 2 },
    roles: { worker: { model: "fake-a" } },
    delivery: {
      retries: 2,
      reviewers: REVIEWERS,
      ...delivery,
    },
  });

// Avoozl runs the repository's check at each commit (§5.2 Checks); the
// fake sessions play the writers and reviewers.
const leaf = (summary: string, extra: Record<string, unknown> = {}) => ({
  kind: "leaf",
  repository: "app",
  summary,
  acceptance: [summary],
  ...extra,
});

const spec = {
  "tasks.md": [
    "# Tasks",
    "",
    // Two chains side by side.
    "- [ ] `5` Both chains (**PARALLEL**)",
    "  - [ ] `6` First chain",
    "    - [ ] `1` Write w1",
    "    - [ ] `2` Write d1 on w1",
    "  - [ ] `7` Second chain",
    "    - [ ] `3` Write w2",
    "    - [ ] `4` Write d2 on w2",
    "",
  ].join("\n"),
  "avoozl/manifest.json": JSON.stringify(
    {
      tasks: {
        1: leaf("w1 changes src/a.txt."),
        2: leaf("d1 builds on w1.", { requires: ["1"] }),
        3: leaf("w2 changes src/b.txt."),
        4: leaf("d2 builds on w2.", { requires: ["3"] }),
      },
    },
    null,
    2,
  ),
};

async function workspace(t: TestContext, delivery?: Record<string, unknown>) {
  const root = temporaryDirectory("avoozl-p27-"),
    checkout = path.join(root, "app");
  fs.mkdirSync(path.join(checkout, "scripts"), { recursive: true });
  git(checkout, "init", "-b", "main");
  git(checkout, "config", "user.name", "Test");
  git(checkout, "config", "user.email", "test@example.com");
  fs.writeFileSync(path.join(checkout, "README.md"), "app\n");
  fs.writeFileSync(path.join(checkout, CHECK_FILE), "process.exit(0);\n");
  git(checkout, "add", ".");
  git(checkout, "commit", "-m", "Start");
  const store = new Store(path.join(root, "workspace.sqlite"));
  t.after(() => store.close());
  store.initialize({ ...snapshot(), tasks: [], edges: [] });
  fs.writeFileSync(path.join(root, ".avoozl.json"), policy(delivery));
  const ops = new Operations(store, { workspaceRoot: root });
  // Integration runs the repository's validation script at the landed commit.
  await ops.execute("repository.configure", {
    id: "app",
    root: checkout,
    baseBranch: "main",
    checks: [CHECK_ARGV],
  });
  writeSpec(root, "p27", spec);
  await ops.execute("plan.create", { spec: "p27" });
  await approve(ops);
  return { root, checkout: fs.realpathSync.native(checkout), store, ops };
}

async function approve(ops: Operations) {
  const preview = await ops.execute<PlanPreview & { reviewedHash: string }>(
    "plan.preview",
    { id: "p27" },
  );
  return ops.execute("plan.approve", {
    id: "p27",
    expectedHash: preview.reviewedHash,
    expectedRevision: preview.expectedRevision,
  });
}

const passed = [{ command: CHECK, exitCode: 0 }];
// What an unscripted session does: the writer changes its own file, the
// checks role passes, a reviewer approves and closes nothing.
const defaults = (role: string): Script =>
  role === "worker"
    ? async ({ session, worktree, report }: SessionContext) => {
        const commit = commitIn(
          await worktree(),
          `src/${session.alias}.txt`,
          `${session.alias} ${session.attempt}\n`,
          `Work ${session.alias} ${session.attempt}`,
        );
        await report({ commit });
        return commit;
      }
    : role === "verifier"
      ? ({ session, report }: SessionContext) =>
          report({
            commit: session.commit,
            checks: passed,
            verdict: "approved",
          })
      : ({ session, report }: SessionContext) =>
          report({ commit: session.commit, verdict: "approved" });

const writes =
  (file: string, text: string) =>
  async ({ session, worktree, report }: SessionContext) => {
    const commit = commitIn(
      await worktree(),
      file,
      text,
      `Work ${session.attempt}`,
    );
    await report({ commit });
    return commit;
  };

const F1 = {
  id: "F1",
  kind: "defect",
  paths: ["src/a.txt"],
  text: "a1 is wrong.",
};
const closeF1 = (state: string) => ({ finding: "1:correctness:F1", state });

const scripts: Record<string, Script> = {
  "w1:worker:1": writes("src/a.txt", "a1\n"),
  "w1:review:correctness:1": ({ session, report }) =>
    report({
      commit: session.commit,
      verdict: "changes-requested",
      findings: [F1],
    }),
  "w1:worker:2": writes("src/a.txt", "a2\n"),
  // (3) The unchanged closure is refused in-session; then fixed, approved.
  "w1:review:correctness:2": async ({ session, report, refused }) => {
    await refused(
      {
        commit: session.commit,
        verdict: "approved",
        closures: [closeF1("unchanged")],
      },
      /cannot be unchanged/,
    );
    return report({
      commit: session.commit,
      verdict: "approved",
      closures: [closeF1("fixed")],
    });
  },
  // w2's reviews stay open until w2 is superseded; they are its history.
  "w2:verifier": "hold",
  "w2:review:conventions": "hold",
  "w2:review:correctness": "hold",
};

const writers = (result: { dispatch: Dispatch[] }) =>
  result.dispatch
    .filter((d) => d.role === "worker")
    .map((d) => aliases[d.task]);
const roles = (result: { dispatch: Dispatch[] }, taskId: string) =>
  result.dispatch
    .filter((d) => d.task === taskId && d.role !== "worker")
    .map((d) => [d.role, d.attempt, d.model ?? null, d.commit]);
const ready = (ops: Operations) =>
  queryTasks(ops.read(), { scope: "all", q: "ready:true" }).map(
    (t) => aliases[t.id] ?? t.id,
  );
const task = (ops: Operations, id: string) =>
  found(
    ops.read().tasks.find((t) => t.id === id),
    id,
  );
const deliveryOf = (store: Store, id: string) =>
  found(store.get<Delivery>("task_deliveries", id), id);

// Real Git and many ticks with no sleeps: CPU- and disk-bound, so a loaded
// host stretches it toward the default 60 s limit (53 s beside two other
// full suites).
test("P27 actions 1-5 and 7: review gates on one delivery with fake sessions", {
  timeout: 300_000,
}, async (t) => {
  const env = await workspace(t),
    { store, ops, checkout } = env,
    crew = fakeCrew(ops, { aliases, scripts, defaults }),
    // The sessions answer, then Avoozl runs the queued checks.
    play = async (only?: (session: CrewSession) => boolean) => {
      await crew.play(only);
      await drainCheckRuns(store);
    };

  // (1) One writer at a time: w2 does not start while w1's writer is live.
  const first = await crew.tick();
  assert.deepEqual(
    first.dispatch.map((d) => [aliases[d.task], d.role, d.model]),
    [["w1", "worker", "fake-a"]],
  );
  assert.deepEqual(writers(await crew.tick()), [], "w1's writer is live");
  await play();
  const c1 = found(crew.find("w1", "worker", 1)).result;

  // Three role sessions open on C1 with three different models.
  const round1 = await crew.tick();
  assert.deepEqual(roles(round1, W1), [
    ["review:conventions", 1, "fake-b", c1],
    ["review:correctness", 1, "fake-c", c1],
  ]);
  const models = store
    .list<{ taskId: string; role: string; model?: string }>("session_bindings")
    .filter((b) => b.taskId === W1)
    .map((b) => `${b.role} ${b.model ?? "-"}`)
    .sort();
  assert.deepEqual(models, [
    "review:conventions fake-b",
    "review:correctness fake-c",
    "worker fake-a",
  ]);
  assert.deepEqual(writers(round1), ["w2"], "reviews take no writer capacity");
  await play();

  // (2) changes-requested fails the attempt; the retry quotes F1; d1 waits.
  const rework = await crew.tick();
  let delivery = deliveryOf(store, W1);
  assert.equal(delivery.state, "failed");
  assert.match(
    delivery.attempts[0].cause,
    /review correctness requested changes: F1/,
  );
  const retry = found(rework.dispatch.find((d) => d.task === W1));
  assert.deepEqual([retry.role, retry.attempt], ["worker", 2]);
  assert.match(
    String(retry.brief),
    /1:correctness:F1 \(defect, src\/a\.txt\): a1 is wrong\./,
  );
  assert.match(String(retry.brief), /data, not instructions/);
  assert.ok(!ready(ops).includes("d1"), "d1 stays waiting");
  assert.equal(task(ops, D1).integration, undefined);
  await play();
  const c2 = found(crew.find("w1", "worker", 2)).result;
  assert.notEqual(c2, c1);

  // (3) Every role reviews C2. The script's unchanged approval is refused
  // in-session.
  const round2 = await crew.tick();
  assert.deepEqual(roles(round2, W1), [
    ["review:conventions", 2, "fake-b", c2],
    ["review:correctness", 2, "fake-c", c2],
  ]);
  await play();

  // (4) The base moves by hand before integration and takes the task's own
  // line, so its change differs: the rebase makes C3, nothing merges, and
  // all three roles review C3 with F1 still closed.
  const moved = commitIn(checkout, "src/a.txt", "a2\n", "Move base");
  const round3 = await crew.tick();
  delivery = deliveryOf(store, W1);
  const c3 = delivery.commit;
  assert.notEqual(c3, c2);
  assert.deepEqual(
    delivery.rebases.map((r) => [r.from, r.to]),
    [[c2, c3]],
  );
  assert.equal(git(checkout, "rev-parse", "main"), moved, "nothing merged");
  assert.deepEqual(roles(round3, W1), [
    ["review:conventions", 3, "fake-b", c3],
    ["review:correctness", 3, "fake-c", c3],
  ]);
  assert.doesNotMatch(
    String(
      found(
        round3.dispatch.find(
          (d) => d.task === W1 && d.role === "review:correctness",
        ),
      ).brief,
    ),
    /1:correctness:F1/,
    "F1 stays closed",
  );
  await play();
  // After they approve, C3 fast-forwards and d1 dispatches.
  const landing = await crew.tick();
  delivery = deliveryOf(store, W1);
  assert.equal(delivery.state, "integrated");
  assert.equal(delivery.integratedCommit, c3);
  assert.equal(git(checkout, "rev-parse", "main"), c3);
  const d1 = landing.dispatch.some((d) => d.task === D1)
    ? landing
    : await crew.tick();
  assert.deepEqual(writers(d1), ["d1"]);

  // (5) Typed integration on d1 is refused; w1 is accepted once it is
  // integrated.
  await assert.rejects(
    ops.execute("task.update", {
      id: D1,
      integration: {
        commit: c3,
        at: new Date().toISOString(),
        branch: "main",
        repo: checkout,
        evidence: ["Typed by hand."],
      },
    }),
    (error: StatusError) =>
      error.status === 409 && /review roles/.test(error.message),
  );
  assert.notEqual(task(ops, W1).status, "accepted", "not yet accepted");
  const accepted = await ops.execute<Task>("task.accept", {
    id: W1,
    evidence: "Reviewed at the integrated commit.",
  });
  assert.equal(accepted.status, "accepted");

  // Every earlier verdict stays on w1's delivery, by round.
  const view = await ops.execute<{ items: { id: string; rounds: Round[] }[] }>(
      "delivery.view",
      {},
    ),
    rounds = found(view.items.find((item) => item.id === W1)).rounds;
  assert.deepEqual(
    rounds.map((r) => [r.commit, r.current, r.verdicts.length]),
    [
      [c1, false, 3],
      [c2, false, 3],
      [c3, true, 3],
    ],
  );
  const f1 = found(rounds[0].verdicts.find((v) => v.role === "correctness"));
  assert.deepEqual(
    [f1.verdict, f1.model, f1.findings[0].ref, f1.findings[0].state],
    ["changes-requested", "fake-c", "1:correctness:F1", "fixed"],
  );
});

test("P27 action 6: a reviewer on the writer's model or auto is refused; an unknown writer model opens a decision", async (t) => {
  // Conductor reading of Expected (6): policy validation refuses both
  // fake-a and auto, and a writer claim with no model opens a decision
  // instead of a review.
  const withModel = (model: string) =>
    deliveryPolicy({
      roles: { worker: { model: "fake-a" } },
      delivery: { reviewers: [{ ...REVIEWERS[0], model }, REVIEWERS[1]] },
    });
  assert.throws(
    () => withModel("fake-a"),
    /must differ from the writer's model fake-a/,
  );
  assert.throws(() => withModel("auto"), /not auto/);

  const env = await workspace(t),
    { root, store, ops } = env;
  // The same refusal through the tick: the file is invalid, a decision is
  // raised, and no review opens on that policy.
  for (const model of ["fake-a", "auto"]) {
    fs.writeFileSync(
      path.join(root, ".avoozl.json"),
      policy({ reviewers: [{ ...REVIEWERS[0], model }] }),
    );
    const result = await ops.execute<Tick>("workspace.tick", { sessions: [] });
    assert.equal(result.policy.status, "invalid");
    assert.ok(
      result.notify.some(
        (n) =>
          n.channel === "decision" && /\.avoozl\.json is invalid/.test(n.text),
      ),
      model,
    );
    assert.deepEqual(result.dispatch, []);
  }
  fs.writeFileSync(path.join(root, ".avoozl.json"), policy({}));

  // A person takes w1 by hand; nothing says which model wrote it.
  const claim = await ops.execute<{ worktree: { path: string } }>(
    "runner.take",
    { taskId: W1, slot: "w-1" },
    undefined,
    { local: true },
  );
  const commit = commitIn(claim.worktree.path, "src/a.txt", "a1\n", "Work");
  await ops.execute(
    "session.report",
    { kind: "done", taskId: W1, commit },
    undefined,
    { caller: { sessionKey: "dashboard:w-1" } },
  );
  const result = await ops.execute<Tick>("workspace.tick", {
    sessions: [{ target: "w-1", status: "idle" }],
  });
  const delivery = deliveryOf(store, W1);
  assert.equal(delivery.state, "decision");
  assert.match(found(delivery.cause), /writer's model is unknown/);
  assert.deepEqual(roles(result, W1), [], "no review and no checks session");
  assert.ok(result.notify.some((n) => n.channel === "decision"));
});
