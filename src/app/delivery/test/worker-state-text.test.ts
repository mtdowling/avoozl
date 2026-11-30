// Task stall-1.2: workerState derives one state per row of the §D3 table,
// and workerStateText gives each row's words exactly as §D3 writes them
// (stalled-workers SW1.1-SW1.4).
import assert from "node:assert/strict";
import test from "node:test";
import { previousAttemptEnded } from "../delivery.ts";
import { workerState, type WorkerFacts } from "../worker-state.ts";
import { age, clock, workerStateText } from "../worker-state-text.ts";

const NOW = Date.parse("2026-11-24T16:40:00.000Z");
const at = (hhmm: string, day = "2026-11-24") => `${day}T${hhmm}:00.000Z`;
const LIMITS = {
  stallMinutes: 30,
  continueMinutes: 2,
  continueMaxMinutes: 30,
  continueAttempts: 3,
  quotaRetryMinutes: 60,
};
const OPTIONS = { now: NOW, timeZone: "UTC" };
const quota = (extra: Partial<NonNullable<WorkerFacts["quota"]>>) => ({
  quota: { at: at("16:30"), primary: "claude-code", ...extra },
});
const CHECKPOINT = {
  commit: "0a1b2c3d4e5f6071",
  report: "Parser done; lexer next",
  at: at("15:20"),
};
const CHECKPOINT_NEXT = `Last checkpoint: commit 0a1b2c3, report "Parser done; lexer next" at 15:20. Open the session or retry the task.`;

// One case per row of §D3: the facts, the state they derive, and the words.
const ROWS: {
  row: string;
  facts: WorkerFacts;
  state: Record<string, unknown>;
  text: [string, string, string];
}[] = [
  {
    row: "working",
    facts: {
      status: "working",
      boundAt: at("16:00"),
      report: { kind: "progress", at: at("16:12") },
    },
    state: { state: "working", since: at("16:12") },
    text: [
      "Working",
      "Worker is running. Last progress report was 28 minutes ago.",
      "Nothing to do.",
    ],
  },
  {
    row: "working, no report yet",
    facts: { status: "working", boundAt: at("16:30") },
    state: { state: "working", since: at("16:30") },
    text: [
      "Working",
      "Worker is running. It has not reported yet.",
      "Nothing to do.",
    ],
  },
  {
    row: "stalled",
    facts: {
      status: "working",
      boundAt: at("14:00"),
      report: { kind: "progress", at: at("15:10") },
    },
    state: { state: "stalled", since: at("15:40") },
    text: [
      "No recent progress",
      "Worker is still running. Last progress report was 1 hour 30 minutes ago.",
      "Avoozl will not replace it. Open or message the session.",
    ],
  },
  {
    row: "stalled, no report yet",
    facts: { status: "working", boundAt: at("14:35") },
    state: { state: "stalled", since: at("15:05") },
    text: [
      "No recent progress",
      "Worker is still running. It has not reported in 2 hours 5 minutes.",
      "Avoozl will not replace it. Open or message the session.",
    ],
  },
  {
    row: "turn-ended",
    facts: {
      status: "idle",
      boundAt: at("16:00"),
      statusAt: at("16:30"),
      continues: { count: 1, at: at("16:38") },
    },
    state: {
      state: "turn-ended",
      since: at("16:30"),
      nextAt: at("16:42"),
      try: 2,
      tries: 3,
    },
    text: [
      "Turn ended",
      "The worker's turn ended before a done report.",
      "Continuing in the same session at 16:42 (try 2 of 3).",
    ],
  },
  {
    row: "not-listed",
    facts: { status: "gone", boundAt: at("16:00"), statusAt: at("16:38") },
    state: { state: "not-listed", since: at("16:38"), nextAt: at("16:43") },
    text: [
      "Session not listed",
      "Kiro Crew does not list the session.",
      "Checking again until 16:43.",
    ],
  },
  {
    row: "gone on kirocrew",
    facts: {
      executor: "kirocrew",
      status: "gone",
      boundAt: at("16:00"),
      statusAt: at("16:30"),
    },
    state: { state: "gone", since: at("16:35"), nextAt: at("16:41") },
    text: [
      "Session gone",
      "Kiro Crew confirmed the session disappeared.",
      "Retrying in the same worktree at 16:41.",
    ],
  },
  {
    row: "gone on process",
    facts: {
      executor: "process",
      harness: "claude-code",
      status: "gone",
      boundAt: at("16:00"),
      statusAt: at("16:30"),
    },
    state: { state: "gone", since: at("16:35"), nextAt: at("16:41") },
    text: [
      "Session gone",
      "The supervisor confirmed the claude-code process is gone.",
      "Retrying in the same worktree at 16:41.",
    ],
  },
  {
    row: "waiting",
    facts: {
      wait: {
        until: at("14:00", "2026-11-25"),
        reason: "Check the hardware test result after 2 p.m.",
        at: at("16:10"),
      },
    },
    state: {
      state: "waiting",
      since: at("16:10"),
      nextAt: at("14:00", "2026-11-25"),
    },
    text: [
      "Waiting",
      "Worker is waiting: Check the hardware test result after 2 p.m.",
      "Resuming at Nov 25, 14:00, or when you press Wake now.",
    ],
  },
  {
    row: "wait-held",
    facts: {
      wait: { until: at("16:00"), reason: "Rig results", at: at("12:00") },
      hold: "Autopilot is off",
    },
    state: { state: "wait-held", since: at("12:00"), nextAt: at("16:00") },
    text: [
      "Waiting, held",
      "Worker is waiting: Rig results",
      "Wake-up was due at 16:00. Held: Autopilot is off.",
    ],
  },
  {
    row: "quota-fallback",
    facts: quota({ fallback: "claude-code-bedrock" }),
    state: { state: "quota-fallback", since: at("16:30"), nextAt: at("16:41") },
    text: [
      "Quota limit",
      "claude-code hit its usage limit.",
      "Starting claude-code-bedrock in the same worktree at 16:41.",
    ],
  },
  {
    row: "quota-retry",
    facts: quota({ resetAt: at("18:00") }),
    state: { state: "quota-retry", since: at("16:30"), nextAt: at("18:00") },
    text: [
      "Quota limit",
      "claude-code hit its usage limit. No fallback is set.",
      "Retrying claude-code at 18:00.",
    ],
  },
  ...[
    ["is not approved on this machine", "Approve it in Settings › Models."],
    [
      "changed since it was approved",
      "Approve the new version in Settings › Models.",
    ],
    [
      "would loosen permissions: Write roots",
      "Choose a fallback with the same sandbox.",
    ],
  ].map(([refusal, fix]) => ({
    row: `quota-refused, ${refusal}`,
    facts: quota({ fallback: "codex", refusal }),
    state: { state: "quota-refused", since: at("16:30"), nextAt: at("17:30") },
    text: [
      "Quota limit",
      `claude-code hit its usage limit. Fallback codex ${refusal}.`,
      `${fix} Retrying claude-code at 17:30.`,
    ] as [string, string, string],
  })),
  {
    row: "quota-running",
    facts: quota({ running: true, fallback: "claude-code-bedrock" }),
    state: { state: "quota-running", since: at("16:30") },
    text: [
      "Quota limit",
      "claude-code is waiting for its usage limit to reset.",
      "Avoozl will not replace it while it runs. Stop and fall back to claude-code-bedrock, or let it wait.",
    ],
  },
  {
    row: "quota-running, no fallback",
    facts: quota({ running: true }),
    state: { state: "quota-running", since: at("16:30") },
    text: [
      "Quota limit",
      "claude-code is waiting for its usage limit to reset.",
      "Avoozl will not replace it while it runs.",
    ],
  },
  {
    row: "needs-you, turns",
    facts: {
      continues: { count: 3, at: at("15:30") },
      decision: { stage: "turns", at: at("16:00"), checkpoint: CHECKPOINT },
    },
    state: { state: "needs-you", since: at("16:00") },
    text: [
      "Needs you",
      "The worker's turn ended 3 times without progress.",
      CHECKPOINT_NEXT,
    ],
  },
  {
    row: "needs-you, vanished",
    facts: {
      decision: { stage: "vanished", at: at("16:00"), checkpoint: CHECKPOINT },
    },
    state: { state: "needs-you", since: at("16:00") },
    text: [
      "Needs you",
      "The session disappeared twice without a report.",
      CHECKPOINT_NEXT,
    ],
  },
];

for (const { row, facts, state, text } of ROWS)
  test(`§D3 row ${row}: its state and its words`, () => {
    const derived = workerState(facts, LIMITS, NOW);
    assert.ok(derived, row);
    const { since, nextAt, try: attempt, tries } = derived;
    assert.deepEqual(
      Object.fromEntries(
        Object.entries({
          state: derived.state,
          since,
          nextAt,
          try: attempt,
          tries,
        }).filter(([, value]) => value !== undefined),
      ),
      state,
    );
    const { label, cause, next } = workerStateText(derived, OPTIONS);
    assert.deepEqual([label, cause, next], text);
  });

test("no two §D3 states share a label, cause and next action", () => {
  const seen = new Map<string, string>();
  for (const { row, text } of ROWS) {
    const key = JSON.stringify(text);
    assert.equal(seen.get(key), undefined, `${row} reads as ${seen.get(key)}`);
    seen.set(key, row);
  }
  assert.equal(seen.size, ROWS.length);
});

test('"Session gone" and "No recent progress" share none of the three', () => {
  const words = (name: string) =>
    ROWS.filter((row) => row.text[0] === name).map((row) => row.text);
  const gone = words("Session gone"),
    stalled = words("No recent progress");
  assert.ok(gone.length && stalled.length);
  for (const a of gone)
    for (const b of stalled)
      for (const i of [0, 1, 2]) assert.notEqual(a[i], b[i]);
});

test("a gone process child inside the grace reads as gone, retried when the grace ends", () => {
  const state = workerState(
    {
      executor: "process",
      harness: "claude-code",
      status: "gone",
      boundAt: at("16:00"),
      statusAt: at("16:38"),
    },
    LIMITS,
    NOW,
  );
  assert.deepEqual(
    [state?.state, state?.since, state?.nextAt],
    ["gone", at("16:38"), at("16:43")],
  );
  assert.deepEqual(Object.values(workerStateText(state!, OPTIONS)), [
    "Session gone",
    "The supervisor confirmed the claude-code process is gone.",
    "Retrying in the same worktree at 16:43.",
  ]);
});

test("a turn ended past continueAttempts needs you, and progress resets it", () => {
  const idle = {
    status: "idle",
    boundAt: at("15:00"),
    statusAt: at("15:10"),
    head: "0a1b2c3d4e5f6071",
    report: { kind: "progress", at: at("15:05"), text: "Parser done" },
    continues: { count: 3, at: at("16:00") },
  };
  const spent = workerState(idle, LIMITS, NOW);
  assert.equal(spent?.state, "needs-you");
  assert.deepEqual(Object.values(workerStateText(spent!, OPTIONS)), [
    "Needs you",
    "The worker's turn ended 3 times without progress.",
    'Last checkpoint: commit 0a1b2c3, report "Parser done" at 15:05. Open the session or retry the task.',
  ]);
  // A report newer than the last continue is progress: the count starts over.
  const reset = workerState(
    { ...idle, report: { kind: "progress", at: at("16:20") } },
    LIMITS,
    NOW,
  );
  assert.deepEqual(
    [reset?.state, reset?.try, reset?.nextAt],
    ["turn-ended", 1, at("16:22")],
  );
});

test("an attempt that ended has no state; a due unheld wait wakes next tick", () => {
  for (const facts of [
    { status: "closed" },
    { status: "lost" },
    {
      status: "idle",
      statusAt: at("16:01"),
      report: { kind: "done", at: at("16:00") },
    },
    {
      status: "idle",
      statusAt: at("16:00"),
      report: { kind: "blocked", at: at("16:00") },
    },
  ])
    assert.equal(workerState(facts, LIMITS, NOW), null);
  // The guard still counts these live (§D2), so they stay in flight.
  for (const facts of [
    {
      status: "working",
      boundAt: at("16:00"),
      report: { kind: "done", at: at("16:39") },
    },
    {
      status: "idle",
      boundAt: at("16:00"),
      statusAt: at("16:10"),
      report: { kind: "done", at: at("16:39") },
    },
  ])
    assert.deepEqual(
      [
        workerState(facts, LIMITS, NOW)?.state,
        previousAttemptEnded(facts, NOW),
      ],
      ["working", false],
    );
  const due = workerState(
    { wait: { until: at("16:00"), reason: "Rig", at: at("12:00") } },
    LIMITS,
    NOW,
  );
  assert.deepEqual([due?.state, due?.nextAt], ["waiting", at("16:41")]);
});

test("a fallback attempt carries the fallback line; a checkpoint with no report reads report none", () => {
  const state = workerState(
    {
      status: "working",
      boundAt: at("16:35"),
      fallback: {
        from: "claude-code",
        harness: "claude-code-bedrock",
        at: at("16:30"),
      },
    },
    LIMITS,
    NOW,
  );
  assert.equal(
    workerStateText(state!, OPTIONS).fallback,
    "Running on claude-code-bedrock because claude-code hit its usage limit at 16:30.",
  );
  const none = workerState(
    {
      decision: {
        stage: "vanished",
        at: at("16:00"),
        checkpoint: { commit: "abcdef0123", at: at("15:00") },
      },
    },
    LIMITS,
    NOW,
  );
  assert.equal(
    workerStateText(none!, OPTIONS).next,
    "Last checkpoint: commit abcdef0, report none at 15:00. Open the session or retry the task.",
  );
  const long = "x".repeat(200);
  assert.match(
    workerStateText({ ...none!, checkpoint: { report: long } }, OPTIONS).next,
    new RegExp(`report "x{120}"`),
  );
});

test("{age} and {time} read as §D3 writes them", () => {
  const ago = (minutes: number) => age(NOW - minutes * 60_000, NOW);
  assert.deepEqual(
    [ago(1), ago(28), ago(60), ago(125), ago(3 * 1440 + 10)],
    ["1 minute", "28 minutes", "1 hour", "2 hours 5 minutes", "3 days"],
  );
  assert.equal(clock(at("09:05"), OPTIONS), "09:05");
  assert.equal(clock(at("14:00", "2026-11-25"), OPTIONS), "Nov 25, 14:00");
  // The viewer's zone decides both the clock and which day is today.
  assert.equal(
    clock(at("14:00"), { now: NOW, timeZone: "Asia/Tokyo" }),
    "Nov 24, 23:00",
  );
});
