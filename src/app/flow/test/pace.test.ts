// The pace alert and automatic retros (flow/pace.ts): a slow or reworked
// window raises one notice and one Needs you row naming the slowest stage
// and starts one retro; ten landed tasks start one too; one runs at a time.
import assert from "node:assert/strict";
import path from "node:path";
import test, { type TestContext } from "node:test";
import fs from "node:fs";
import { Operations } from "../../api/operations.ts";
import { Store } from "../../store/store.ts";
import { tickHealth, tickLogEntry } from "../../tick/tick.ts";
import { seedSpan, snapshot } from "../../test/fixtures.ts";
import { temporaryDirectory } from "../../test/temporary.ts";
import { leaf } from "../../test/delivery-fixture.ts";
import { kirocrewConfiguration } from "../../executors/kirocrew.ts";
import { found } from "../../test/view-shapes.ts";
import {
  flowPaceNeedsYou,
  markRetroSaved,
  paceNotices,
  planRetros,
} from "../pace.ts";

const MIN = 60_000,
  T0 = Date.parse("2026-11-12T10:00:00Z");
const iso = (ms: number) => new Date(T0 + ms).toISOString();

// `count` finished tasks, each `codingMin` coding then `checksMin` checks.
function setup(
  t: TestContext,
  {
    count = 10,
    codingMin = 2,
    checksMin = 10,
    failed = 0,
    // The first `slow` tasks' checks take 300 min.
    slow = 0,
    // Minutes a check run waited in the queue between coding and checks.
    gapMin = 0,
  } = {},
) {
  const store = new Store(
    path.join(temporaryDirectory("avoozl-pace-"), "w.sqlite"),
  );
  t.after(() => store.close());
  const ids = Array.from({ length: count }, (_, i) => `t${i}`),
    ends: number[] = [];
  store.initialize({ ...snapshot(), tasks: ids.map((id) => leaf(id)) });
  ids.forEach((id, i) => {
    const start = i * MIN,
      coded = start + codingMin * MIN,
      checked = coded + gapMin * MIN,
      end = checked + (i < slow ? 300 : checksMin) * MIN;
    ends.push(end);
    // The check runner's record: queued after coding, started after the gap.
    if (gapMin)
      store.put("flow_records", {
        id: `check-run:${id}:1`,
        kind: "check-run",
        taskId: id,
        state: "finished",
        queuedAt: iso(coded),
        startedAt: iso(checked),
      });
    seedSpan(
      store,
      `${id}-c`,
      id,
      1,
      "worker",
      "coding",
      iso(start),
      iso(coded),
      "events",
    );
    seedSpan(
      store,
      `${id}-k`,
      id,
      1,
      null,
      "checks",
      iso(checked),
      iso(end),
      "events",
    );
    if (i < failed)
      store.put("task_deliveries", {
        id,
        taskId: id,
        attempts: [{ attempt: 1, outcome: "failed" }],
      });
  });
  store.mutate("finish", (data) => {
    ids.forEach((id, i) => {
      found(data.tasks.find((x) => x.id === id)).integration = {
        at: iso(ends[i]),
      };
    });
  });
  return store;
}

const later = T0 + 24 * 60 * MIN;

test("a slow window raises one notice and one Needs you row naming the slowest stage", (t) => {
  // Nearby inputs: the same window under the setting, and a second read.
  const store = setup(t, { checksMin: 200 });
  assert.deepEqual(
    paceNotices(store, store.read(), { leadMinutes: 300, now: later }),
    [],
    "202 min is under 300",
  );
  assert.deepEqual(flowPaceNeedsYou(store, later), []);
  const now = later + 11 * MIN,
    [notice, ...rest] = paceNotices(store, store.read(), {
      leadMinutes: 120,
      now,
    });
  assert.equal(rest.length, 0);
  assert.match(String(notice.title), /median lead time is 202 min, over 120/);
  assert.match(String(notice.text), /slowest stage is checks: median 200 min/);
  const [row] = flowPaceNeedsYou(store, now);
  assert.equal(row.reason, "pace");
  assert.match(String(row.detail), /checks/);
  assert.deepEqual(
    paceNotices(store, store.read(), { leadMinutes: 120, now: now + 11 * MIN }),
    [],
    "a breach that holds notifies once",
  );
});

test("a first-pass rate under 50% raises the alert, and fewer than 10 tasks do not", (t) => {
  const few = setup(t, { count: 9, failed: 9 });
  assert.deepEqual(
    paceNotices(few, few.read(), { leadMinutes: 120, now: later }),
    [],
  );
  const store = setup(t, { failed: 6 });
  const [notice] = paceNotices(store, store.read(), {
    leadMinutes: 120,
    now: later,
  });
  assert.match(String(notice.title), /first-pass rate is 40%, not over 50%/);
  const half = setup(t, { failed: 5 });
  const [even] = paceNotices(half, half.read(), {
    leadMinutes: 120,
    now: later,
  });
  assert.match(
    String(even.title),
    /first-pass rate is 50%, not over 50%/,
    "the target is over 50%",
  );
});

test("a p90 lead time of 240 min or more raises the alert under a fast median", (t) => {
  // Nearby inputs: one slow task of ten, which the p90 skips.
  const one = setup(t, { slow: 1 });
  assert.deepEqual(
    paceNotices(one, one.read(), { leadMinutes: 120, now: later }),
    [],
  );
  const store = setup(t, { slow: 2 });
  const [notice] = paceNotices(store, store.read(), {
    leadMinutes: 120,
    now: later,
  });
  assert.match(String(notice.title), /p90 lead time is 302 min, not under 240/);
  assert.doesNotMatch(String(notice.title), /median/);
});

test("the alert names a wait stage, and the tick's receipt says slow while it holds", async (t) => {
  // Nearby inputs: the receipt once the pace recovers.
  const store = setup(t, { checksMin: 100, gapMin: 150 });
  const [notice] = paceNotices(store, store.read(), {
    leadMinutes: 120,
    now: later,
  });
  assert.match(String(notice.text), /slowest stage is check-wait: median 150/);
  const root = path.dirname(store.filename ?? "");
  fs.writeFileSync(path.join(root, ".avoozl.json"), '{"version":1}');
  const ops = new Operations(store, { workspaceRoot: root });
  await ops.execute("workspace.tick", {});
  const run = tickHealth(store).lastRun;
  assert.equal(run?.outcome, "slow");
  assert.match(tickLogEntry(found(run)).text, /slow: median lead time/);
  assert.equal(tickLogEntry(found(run)).level, "warn");
  store.setMeta("flow.pace", { breach: null });
  await ops.execute("workspace.tick", {});
  assert.equal(tickHealth(store).lastRun?.outcome, "ok");
});

test("the pace alert starts one retro, and only one runs at a time", (t) => {
  const store = setup(t, { checksMin: 200 });
  // The count starts at the first run, so history alone starts none.
  assert.deepEqual(
    planRetros(store, store.read(), { everyTasks: 10, now: later }),
    [],
  );
  paceNotices(store, store.read(), { leadMinutes: 120, now: later });
  const [start] = planRetros(store, store.read(), {
    everyTasks: 10,
    now: later + MIN,
  });
  assert.equal(start.role, "retro");
  assert.match(String(start.brief), /the pace alert fired/);
  assert.match(String(start.brief), /avoozl-retro skill/);
  // Unattended: the agent whose allowedTools run without asking, and a brief
  // that names only those tools.
  assert.equal(kirocrewConfiguration(store, start).agent, "avoozl-retro");
  assert.match(String(start.brief), /plans_save_retro/);
  assert.match(String(start.brief), /plans_retro \(actions insights, flow/);
  assert.doesNotMatch(
    String(start.brief).split("\n# Run a retro")[0],
    /retro save --scope/,
  );
  assert.match(String(start.brief), /"slowest"/);
  const again = planRetros(store, store.read(), {
    everyTasks: 10,
    now: later + 2 * MIN,
  });
  assert.deepEqual(
    again.map((r) => r.id),
    [start.id],
    "the same request until it binds; no second retro",
  );
  markRetroSaved(store, "2026-11-13-1000-workspace.md", later + 3 * MIN);
  assert.deepEqual(
    planRetros(store, store.read(), { everyTasks: 10, now: later + 4 * MIN }),
    [],
    "nothing more is due",
  );
  const rows = flowPaceNeedsYou(store, later + 4 * MIN).filter(
    (r) => r.reason === "retro",
  );
  assert.equal(rows.length, 1, "the saved report shows in Needs you");
});

test("a retro with no saved report after 30 min shows in Needs you until it saves", (t) => {
  const store = setup(t, { checksMin: 200 });
  paceNotices(store, store.read(), { leadMinutes: 120, now: later });
  planRetros(store, store.read(), { everyTasks: 10, now: later });
  const unsaved = (now: number) =>
    flowPaceNeedsYou(store, now).filter((r) =>
      String(r.id).startsWith("retro-unsaved:"),
    );
  assert.deepEqual(unsaved(later + 29 * MIN), [], "29 min is not yet late");
  const [row] = unsaved(later + 30 * MIN);
  assert.equal(row.reason, "retro");
  assert.match(String(row.title), /saved no report after 30 min/);
  assert.match(String(row.detail), /the pace alert fired/);
  markRetroSaved(store, "2026-11-13-1000-workspace.md", later + 31 * MIN);
  assert.deepEqual(unsaved(later + 32 * MIN), [], "a save clears it");
});

test("every 10 landed tasks start a retro, and 0 turns the count off", (t) => {
  const store = setup(t);
  store.setMeta("flow.retro", { since: iso(-MIN) });
  assert.deepEqual(
    planRetros(store, store.read(), { everyTasks: 0, now: later }),
    [],
  );
  assert.deepEqual(
    planRetros(store, store.read(), { everyTasks: 11, now: later }),
    [],
  );
  const [start] = planRetros(store, store.read(), {
    everyTasks: 10,
    now: later,
  });
  assert.match(String(start.brief), /10 tasks landed since the last retro/);
});
