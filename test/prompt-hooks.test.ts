import assert from "node:assert/strict";
import test from "node:test";
import { runPass } from "../src/pass.ts";
import { policy, promptPaths } from "../src/policy.ts";
import { claims } from "../src/claims.ts";
import { settings, setup, slug } from "./epic-fixtures.ts";

// PH1: `sdk` is the only destination, and `design` its first ready task.
const sdk = settings.repositories.sdk,
  hooked = (over: Record<string, unknown> = {}, repo = {}) =>
    policy({
      ...settings,
      repositories: { sdk: { ...sdk, ...repo } },
      ...over,
    });

test("PH1.1: a policy with an unknown event or a path a lens couldn't use fails to load", () => {
  for (const [at, over, repo] of [
    ["the policy", { prompts: { finish: "p.md" } }, {}],
    ["repositories.sdk", {}, { prompts: { "repair.ci": "p.md" } }],
    ["tasks.design", { tasks: { design: { prompts: { stop: "p.md" } } } }, {}],
  ] as const)
    assert.throws(
      () => hooked(over, repo),
      new RegExp(`Unknown prompt event \\w+(\\.\\w+)? in ${at}\\.`),
    );
  for (const path of ["../p.md", "prompts/../../p.md", "/p.md", " ", 7])
    assert.throws(
      () => hooked({ prompts: { start: path } }),
      /Give prompt start in the policy a tracker path, or null/,
      String(path),
    );
  assert.throws(
    () => hooked({ tasks: { design: { prompts: ["start"] } } }),
    /Expected a policy object/,
  );
  // Every event loads, and `null` is no path to check.
  const all = hooked({
    prompts: {
      start: "prompts/start.md",
      "repair.checks": "prompts/checks.md",
      "repair.review": "prompts/review.md",
      "repair.conflict": "prompts/conflict.md",
      "repair.steer": null,
    },
  });
  assert.deepEqual(
    promptPaths(all, "design").map((x) => x.event),
    ["start", "repair.checks", "repair.review", "repair.conflict"],
  );
});

test("PH1.2, §D4: a task's path replaces its destination's, which replaces the policy's, and null turns a hook off", () => {
  const p = hooked(
    {
      prompts: {
        start: "prompts/start.md",
        "repair.checks": "prompts/checks.md",
        "repair.steer": "prompts/steer.md",
      },
      tasks: {
        ...settings.tasks,
        design: {
          ...settings.tasks.design,
          prompts: { start: "prompts/design.md", "repair.checks": null },
        },
      },
    },
    { prompts: { start: "prompts/sdk.md", "repair.steer": null } },
  );
  assert.deepEqual(promptPaths(p, "design"), [
    { event: "start", path: "prompts/design.md" },
  ]);
  // A task with no hooks of its own takes its destination's, and the
  // policy's where its destination has none.
  assert.deepEqual(promptPaths(p, "generate"), [
    { event: "start", path: "prompts/sdk.md" },
    { event: "repair.checks", path: "prompts/checks.md" },
  ]);
  // The task's other overrides still apply.
  assert.equal(p.tasks.design.landing, "human");
  // `null` at the task level turns off the policy's hook alone.
  const off = hooked({
    prompts: { start: "prompts/start.md" },
    tasks: { design: { prompts: { start: null } } },
  });
  assert.deepEqual(promptPaths(off, "design"), []);
  assert.deepEqual(promptPaths(off, "generate"), [
    { event: "start", path: "prompts/start.md" },
  ]);
  assert.throws(
    () => promptPaths(off, "design", "docs"),
    /No destination configured for design \(docs\)/,
  );
});

test("PH1.2: prompts under integrations fail to load", () => {
  const integrations = { sdk: { base: "next" } };
  assert.equal(hooked({ integrations }).integrations.sdk.base, "next");
  assert.throws(
    () =>
      hooked({
        integrations: {
          sdk: { base: "next", prompts: { start: "prompts/start.md" } },
        },
      }),
    /Set prompts on repositories\.sdk, not on its integration\./,
  );
  // An integration built from a destination with hooks loads.
  assert.equal(
    hooked({ integrations }, { prompts: { start: "prompts/start.md" } })
      .integrations.sdk.base,
    "next",
  );
});

test("PH1.2, PH3.6: a claim on a destination with prompts saves its state comment, which holds no hook path", () => {
  const { c, hub } = setup();
  // The local claim's entry reads its `start` hook (PH3.2).
  hub.files.set("prompts/start.md", "Start.\n");
  c.policy = hooked(
    {
      prompts: { "repair.steer": "prompts/steer.md" },
      tasks: {
        ...settings.tasks,
        design: {
          ...settings.tasks.design,
          prompts: { "repair.checks": "prompts/checks.md" },
        },
      },
    },
    { prompts: { start: "prompts/start.md" } },
  );
  const r = runPass(c, true);
  assert.equal(r.rows.find((x) => x.task === "design")!.phase.kind, "running");
  const attempt = c.ledger.read().state.tasks.design!.attempt!;
  assert.equal(attempt.assignment.task, "design");
  assert.ok(!("prompts" in attempt.assignment.destination));
  assert.ok(claims(hub, slug, { specIssue: 1, task: "design" }).current);
  const bodies = hub.comments.map((x) => x.body).join("\n");
  assert.match(bodies, /avoozl:state .*"task":"design"/);
  assert.doesNotMatch(bodies, /prompts\/|"prompts"/);
});
