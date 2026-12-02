import {
  COMMAND_SINK_KEYS,
  NOTIFICATIONS_KEYS,
  WEBHOOK_SINK_KEYS,
} from "../../tick/notification-sinks.ts";
// src/avoozl-config.schema.json is what an editor checks a `.avoozl.json`
// against, so a key the loader accepts and the schema lacks is flagged in a
// valid file (simplification audit §2.3, F19). These tests hold the schema to
// the validators' own key lists, every closed object in the schema to one of
// those lists, every open object to the keys its reader reads, and mark as
// ignored exactly the keys accepted only so an old file loads.
import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import { ruleKeys, whenKeys } from "../../agents/agent-instructions.ts";
import {
  CONTENT_RULES_KEYS,
  RULE_SET_KEYS,
} from "../../content/content-rules.ts";
import {
  AGENT_ROLE_FIELDS,
  HARNESS_ROLE_FIELDS,
  ROLE_FIELDS,
  ROLES,
} from "../../agents/role-table.ts";
import {
  DELIVERY_KEYS,
  DELIVERY_REPOSITORY_KEYS,
  REVIEWER_KEYS,
} from "../../delivery/delivery.ts";
import { FEEDBACK_KEYS } from "../../delivery/feedback-routing.ts";
import { FLOW_PATHS } from "../../flow/flow.ts";
import { GITHUB_BLOCK_KEYS, POLICY_KEYS } from "../../github/github-policy.ts";
import { SOURCE_KEYS } from "../../intake/intake.ts";
import { SERVE_KEYS } from "../serve-config.ts";
import { TELEMETRY_KEYS } from "../telemetry-config.ts";
import { LOOP_KEYS } from "../../tick/loop.ts";
import { GITHUB_SOURCE_KEYS } from "../../github/github-sources.ts";
import { DEFAULT_LANES } from "../../tick/lanes.ts";
import { avoozlConfigSchemaPath, SPECS_KEYS } from "../layered-config.ts";
import { ENTRY_KEYS } from "../../plugins/plugins.ts";
import {
  CONVERSATION_KEYS,
  PLANNING_REPOSITORY_KEYS,
  REPOSITORY_KEYS,
  SANDBOX_KEYS,
  CLAIMS_KEYS,
  LABELS_KEYS,
} from "../repository-settings.ts";
import { CHECK_KEYS } from "../../workspace/repository-checks.ts";
import { ISOLATION_KEYS } from "../../workspace/check-isolation.ts";
import {
  BEFORE_DONE_KEYS,
  MANUAL_TASKS_KEYS,
} from "../../tasks/manual-task-command.ts";

const schema = JSON.parse(fs.readFileSync(avoozlConfigSchemaPath, "utf8"));

// The schema object a JSON pointer names, or undefined.
const at = (pointer: string) =>
  pointer
    .split("/")
    .slice(1)
    .reduce((node, part) => node?.[part], schema);

const REPOSITORY = "#/$defs/githubRepositoryPolicy/properties";

// The settings below one `flow` group, from the dotted paths.
const flowGroup = (group: string) =>
  FLOW_PATHS.filter((path) => path.startsWith(`${group}.`)).map((path) =>
    path.slice(group.length + 1),
  );

// Each closed schema object and the keys its validator accepts.
const PAIRS: [string, readonly string[]][] = [
  ["#/properties/roles", ROLES],
  ["#/$defs/chatRole", ROLE_FIELDS],
  ["#/$defs/agentRole", AGENT_ROLE_FIELDS],
  ["#/$defs/harnessRole", HARNESS_ROLE_FIELDS],
  ["#/properties/lanes", Object.keys(DEFAULT_LANES)],
  ["#/properties/specs", SPECS_KEYS],
  ["#/properties/notifications", NOTIFICATIONS_KEYS],
  ["#/$defs/commandSink", COMMAND_SINK_KEYS],
  ["#/$defs/webhookSink", WEBHOOK_SINK_KEYS],
  ["#/properties/serve", SERVE_KEYS],
  ["#/properties/telemetry", TELEMETRY_KEYS],
  ["#/properties/loop", LOOP_KEYS],
  ["#/properties/manualTasks", MANUAL_TASKS_KEYS],
  ["#/properties/manualTasks/properties/beforeDone", BEFORE_DONE_KEYS],
  ["#/properties/plugins/items", ENTRY_KEYS],
  ["#/properties/contentRules", CONTENT_RULES_KEYS],
  ["#/properties/contentRules/properties/sets/items", RULE_SET_KEYS],
  // Plugin and MCP keys plus the GitHub kind's (§4.39).
  [
    "#/properties/intake/properties/sources/additionalProperties",
    [...new Set([...SOURCE_KEYS, ...GITHUB_SOURCE_KEYS])],
  ],
  ["#/properties/delivery", DELIVERY_KEYS],
  ["#/$defs/deliveryReviewer", REVIEWER_KEYS],
  [
    "#/properties/delivery/properties/repositories/additionalProperties",
    DELIVERY_REPOSITORY_KEYS,
  ],
  [
    "#/$defs/flow",
    [...new Set(FLOW_PATHS.map((path) => path.split(".")[0] ?? path))],
  ],
  ...["stopTheLine", "verify"].map((group): [string, readonly string[]] => [
    `#/$defs/flow/properties/${group}`,
    flowGroup(group),
  ]),
  ["#/$defs/agentInstructionRule", [...ruleKeys]],
  ["#/$defs/agentInstructionWhen", [...whenKeys]],
  ["#/$defs/conversations", [...CONVERSATION_KEYS]],
  // `flow` is the repository's own flow settings: Settings > Flow writes it
  // and flowPolicy in flow.mjs reads it, beside the keys repositoryInput lists.
  ["#/$defs/repository", REPOSITORY_KEYS],
  ["#/$defs/repository/properties/sandbox", SANDBOX_KEYS],
  ["#/$defs/repository/properties/claims", CLAIMS_KEYS],
  ["#/$defs/repository/properties/labels", LABELS_KEYS],
  ["#/$defs/repository/properties/isolation", ISOLATION_KEYS],
  [
    "#/$defs/repository/properties/checks/oneOf/0/additionalProperties/oneOf/1",
    CHECK_KEYS,
  ],
  ["#/$defs/planningRepository", PLANNING_REPOSITORY_KEYS],
  ["#/$defs/github", POLICY_KEYS],
  ["#/$defs/githubRepositoryPolicy", GITHUB_BLOCK_KEYS.repository],
  [`${REPOSITORY}/discussions`, GITHUB_BLOCK_KEYS.discussions],
  [`${REPOSITORY}/conflicts`, GITHUB_BLOCK_KEYS.conflicts],
  [`${REPOSITORY}/landing`, GITHUB_BLOCK_KEYS.landing],
  // validateLandingConfig in landing-config.mjs.
  ["#/properties/landing", ["pr", "earlyReview", "unionPaths"]],
  ["#/properties/machine", ["alias"]],
  ["#/properties/feedback", FEEDBACK_KEYS],
];

// Closed schema objects whose validator keeps its few keys inline, so there
// is no list to compare. Each was read against the code named beside it.
const UNPAIRED = new Map([
  ["#/properties/intake", "sourceDeclarations in intake.mjs reads sources"],
  ["#/properties/activity", "validateActivitySettings in activity-log.mjs"],
  ["#/$defs/agentInstructions", "agent-instructions.mjs accepts only rules"],
  ["#/properties/specs", "validateSpecs in layered-config.mjs"],
]);

// Open schema objects (unknown keys pass) and the keys their readers read.
const OPEN = new Map([
  [
    "#",
    [
      "$schema",
      "version",
      "workspaceId",
      "namespace",
      "name",
      "operator",
      "dbPath",
      "documents",
      "port",
      "host",
      "url",
      "agentInstructions",
      "conversations",
      "repositories",
      "github",
      "roles",
      "lanes",
      "landing",
      "planningRepository",
      "specs",
      "plugins",
      "intake",
      "activity",
      "delivery",
      "flow",
      "contentRules",
      "machine",
      "notifications",
      "serve",
      "telemetry",
      "loop",
      "manualTasks",
      "feedback",
      "specs",
    ],
  ],
]);

// Keys a validator accepts only so an old file loads, and never reads.
const IGNORED = new Map([
  [
    "#/properties/delivery/properties/runner",
    "deliveryPolicy: tick is ignored, crew-mode holds (worker-paths WP1)",
  ],
]);

// Every closed object in the schema, by pointer.
function closedObjects() {
  const found = [];
  (function walk(node, pointer) {
    if (!node || typeof node !== "object") return;
    if (node.additionalProperties === false) found.push(pointer);
    for (const [key, child] of Object.entries(node))
      walk(child, `${pointer}/${key}`);
  })(schema, "#");
  return found;
}

test("the schema lists every key the validators accept, and no other", () => {
  const problems = [];
  for (const [pointer, keys] of PAIRS) {
    const node = at(pointer);
    if (!node?.properties) {
      problems.push(`${pointer} is not an object schema with properties`);
      continue;
    }
    const listed = Object.keys(node.properties);
    for (const key of keys)
      if (!listed.includes(key))
        problems.push(`${pointer} lacks ${key}, which its validator accepts`);
    // A key only the schema lists is offered by an editor and then refused.
    if (node.additionalProperties === false)
      for (const key of listed)
        if (!keys.includes(key))
          problems.push(`${pointer} lists ${key}, which its validator refuses`);
  }
  assert.deepEqual(problems, []);
});

test("every closed schema object is held to a validator's key list", () => {
  const paired = new Set(PAIRS.map(([pointer]) => pointer));
  for (const pointer of UNPAIRED.keys())
    assert.equal(at(pointer)?.additionalProperties, false, pointer);
  assert.deepEqual(
    closedObjects().filter(
      (pointer) => !paired.has(pointer) && !UNPAIRED.has(pointer),
    ),
    [],
    "pair each new closed object with its validator's key list in PAIRS",
  );
});

test("every open schema object lists exactly the keys its reader reads", () => {
  const paired = new Set(PAIRS.map(([pointer]) => pointer)),
    problems = [];
  for (const [pointer, keys] of OPEN) {
    const listed = Object.keys(at(pointer)?.properties ?? {});
    for (const key of keys)
      if (!listed.includes(key)) problems.push(`${pointer} lacks ${key}`);
    for (const key of listed)
      if (!keys.includes(key))
        problems.push(`${pointer} lists ${key}, which nothing reads`);
  }
  for (const pointer of openObjects())
    if (!OPEN.has(pointer) && !paired.has(pointer))
      problems.push(`${pointer} is open and has no key list in OPEN`);
  assert.deepEqual(problems, []);
});

// An old key is refused when a file loads; only a key a validator still
// ignores on purpose is deprecated.
test("the schema marks deprecated exactly the keys a validator ignores", () => {
  assert.deepEqual(deprecatedKeys(), [...IGNORED.keys()]);
});

// Every open object with properties, and every deprecated key, by pointer.
function openObjects() {
  const found = [];
  (function walk(node, pointer) {
    if (!node || typeof node !== "object") return;
    if (node.properties && node.additionalProperties !== false)
      found.push(pointer);
    for (const [key, child] of Object.entries(node))
      walk(child, `${pointer}/${key}`);
  })(schema, "#");
  return found;
}
function deprecatedKeys() {
  const found = [];
  (function walk(node, pointer) {
    if (!node || typeof node !== "object") return;
    if (node.deprecated === true) found.push(pointer);
    for (const [key, child] of Object.entries(node))
      walk(child, `${pointer}/${key}`);
  })(schema, "#");
  return found;
}
