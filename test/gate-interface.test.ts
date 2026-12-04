import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { GATE } from "../src/gate.ts";

// GP11.3, GP11.5: what a caller written for one major relies on. A change
// that breaks it needs a new major; a change to which conditions hold a
// head (GP2) doesn't touch it.
type Interface = {
  inputs: Record<string, { type: string; default?: string; required: boolean }>;
  secrets: Record<string, { required: boolean }>;
  /** App token permissions the reusable workflow asks for. */
  permissions: Record<string, string>;
  /** Caller triggers by event, with their activity types; [] means all. */
  triggers: Record<string, string[]>;
  contexts: string[];
};

/**
 * The recorded interface of each major. The release that moves
 * package.json to a new major records it here.
 */
const RECORDED: Record<number, Interface> = {
  0: {
    inputs: {
      tracker: { type: "string", default: "", required: false },
      repositories: { type: "string", default: "", required: false },
      destinations: { type: "string", default: "", required: false },
    },
    secrets: { AVOOZL_APP_KEY: { required: true } },
    permissions: {
      statuses: "write",
      contents: "write",
      "pull-requests": "write",
      issues: "write",
      checks: "read",
      actions: "read",
      metadata: "read",
    },
    triggers: {
      workflow_run: ["completed"],
      status: [],
      issue_comment: ["created", "deleted", "edited"],
      issues: ["closed", "edited", "labeled", "reopened", "unlabeled"],
      push: [],
      workflow_dispatch: [],
      repository_dispatch: ["avoozl-gate"],
    },
    contexts: ["avoozl/gate"],
  },
};

type Line = { indent: number; text: string };
const lines = (yaml: string): Line[] =>
  yaml
    .split("\n")
    .map((l) => l.replace(/\s+#.*$/, ""))
    .filter((l) => l.trim() && !l.trim().startsWith("#"))
    .map((l) => ({ indent: l.search(/\S/), text: l.trim() }));

/** The immediate `key: value` children of a block, each with its body. */
function entries(block: Line[]) {
  const out: Record<string, { value: string; body: Line[] }> = {};
  const top = Math.min(...block.map((l) => l.indent));
  let current: Line[] = [];
  for (const l of block)
    if (l.indent === top) {
      const [, key, value] = /^([\w-]+):\s*(.*)$/.exec(l.text) ?? [];
      current = [];
      if (key) out[key] = { value, body: current };
    } else current.push(l);
  return out;
}

/** The block under `path` of top-level and nested keys, or []. */
function section(yaml: string, ...path: string[]) {
  let block = lines(yaml);
  for (const key of path) block = entries(block)[key]?.body ?? [];
  return block;
}

const unquote = (s: string) => s.replace(/^(["'])(.*)\1$/, "$2");
const list = (s = "") =>
  s
    .replace(/^\[|]$/g, "")
    .split(",")
    .map((x) => unquote(x.trim()))
    .filter(Boolean)
    .sort();

/** Reads the interface from the reusable workflow and the caller. */
function readInterface(
  reusable: string,
  caller: string,
  contexts = [GATE],
): Interface {
  const inputs: Interface["inputs"] = {};
  for (const [name, { body }] of Object.entries(
    entries(section(reusable, "on", "workflow_call", "inputs")),
  )) {
    const e = entries(body);
    inputs[name] = {
      type: e.type?.value ?? "string",
      default: e.default && unquote(e.default.value),
      required: e.required?.value === "true",
    };
  }
  const secrets: Interface["secrets"] = {};
  for (const [name, { body }] of Object.entries(
    entries(section(reusable, "on", "workflow_call", "secrets")),
  ))
    secrets[name] = { required: entries(body).required?.value === "true" };
  const permissions: Interface["permissions"] = {};
  for (const [, name, level] of reusable.matchAll(
    /^\s*permission-([\w-]+):\s*(\w+)/gm,
  ))
    if (permissions[name] !== "write") permissions[name] = level;
  const triggers: Interface["triggers"] = {};
  for (const [event, { body }] of Object.entries(
    entries(section(caller, "on")),
  ))
    triggers[event] = list(entries(body).types?.value);
  return { inputs, secrets, permissions, triggers, contexts };
}

const RANK: Record<string, number> = { none: 0, read: 1, write: 2, admin: 3 };

/** GP11.3: each change a caller of `old` would have to follow. */
function breaks(old: Interface, now: Interface) {
  const out: string[] = [];
  const keyed = (
    kind: string,
    was: Record<string, { required: boolean }>,
    is: Record<string, { required: boolean }>,
  ) => {
    for (const [name, o] of Object.entries(was)) {
      const n = is[name];
      if (!n) out.push(`${kind} ${name} removed`);
      else if (n.required && !o.required) out.push(`${kind} ${name} required`);
    }
    for (const [name, n] of Object.entries(is))
      if (!was[name] && n.required) out.push(`new required ${kind} ${name}`);
  };
  keyed("input", old.inputs, now.inputs);
  keyed("secret", old.secrets, now.secrets);
  for (const [name, o] of Object.entries(old.inputs)) {
    const n = now.inputs[name];
    if (n && n.type !== o.type)
      out.push(`input ${name} type ${o.type} -> ${n.type}`);
    if (n && n.default !== o.default)
      out.push(`input ${name} default ${o.default} -> ${n.default}`);
  }
  for (const [name, level] of Object.entries(now.permissions))
    if ((RANK[level] ?? 3) > (RANK[old.permissions[name]] ?? 0))
      out.push(`permission ${name}: ${level}`);
  for (const [event, types] of Object.entries(now.triggers)) {
    const was = old.triggers[event];
    if (!was) out.push(`trigger ${event}`);
    else if (was.length && !types.length)
      out.push(`trigger ${event} all types`);
    else
      for (const t of types)
        if (was.length && !was.includes(t)) out.push(`trigger ${event} ${t}`);
  }
  for (const c of now.contexts)
    if (!old.contexts.includes(c)) out.push(`status context ${c}`);
  return out;
}

/** GP11.5: `now` must keep the interface of `major`. */
function keep(
  recorded: Record<number, Interface>,
  major: number,
  now: Interface,
) {
  const old = recorded[major];
  assert.ok(old, `Record major ${major}'s interface in RECORDED.`);
  const found = breaks(old, now);
  assert.ok(
    !found.length,
    `These changes need major ${major + 1}: ${found.join("; ")}`,
  );
}

const read = (path: string) =>
  readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
const workflows = () =>
  readInterface(
    read(".github/workflows/avoozl-gate.yml"),
    read(".github/workflows/avoozl.yml"),
  );

test("GP11.5: the gate workflow keeps its major's interface", () => {
  const major = Number(JSON.parse(read("package.json")).version.split(".")[0]);
  const now = workflows();
  assert.equal(now.inputs.tracker?.type, "string");
  assert.equal(now.permissions.statuses, "write");
  assert.ok(now.triggers.workflow_run?.includes("completed"));
  assert.deepEqual(now.contexts, [GATE]);
  keep(RECORDED, major, now);
});

const REUSABLE = `name: Gate
on:
  workflow_call:
    inputs:
      tracker:
        description: OWNER/REPO # the specs
        type: string
        default: ""
    secrets:
      KEY:
        required: true
jobs:
  gate:
    steps:
      - uses: actions/create-github-app-token@v3
        with:
          permission-statuses: write
          permission-contents: read
`;
const CALLER = `on:
  workflow_run:
    workflows: [Test]
    types: [completed]
  status:
  push:
    branches: [main]
`;
const v1 = { 1: readInterface(REUSABLE, CALLER) };
const under = (major: number, reusable: string, caller = CALLER) =>
  keep(v1, major, readInterface(reusable, caller));

test("GP11.5: under major 1 the interface test fails on a breaking change", () => {
  assert.deepEqual(v1[1], {
    inputs: { tracker: { type: "string", default: "", required: false } },
    secrets: { KEY: { required: true } },
    permissions: { statuses: "write", contents: "read" },
    triggers: { workflow_run: ["completed"], status: [], push: [] },
    contexts: [GATE],
  });
  const removed = REUSABLE.replace(/ {6}tracker:\n(?: {8}.*\n)+/, "");
  assert.throws(() => under(1, removed), /input tracker removed/);
  const defaulted = REUSABLE.replace('default: ""', "default: example/plans");
  assert.throws(() => under(1, defaulted), /input tracker default/);
  const typed = REUSABLE.replace("type: string", "type: boolean");
  assert.throws(() => under(1, typed), /input tracker type string -> boolean/);
  const granted = REUSABLE.replace(
    "permission-contents: read",
    "permission-contents: write\n          permission-administration: read",
  );
  assert.throws(
    () => under(1, granted),
    /permission contents: write[\s\S]*permission administration: read/,
  );
  const triggered = `${CALLER}  issues:\n    types: [labeled]\n`;
  assert.throws(() => under(1, REUSABLE, triggered), /trigger issues/);
  const required = REUSABLE.replace(
    "    secrets:",
    "      mode:\n        type: string\n        required: true\n    secrets:",
  );
  assert.throws(() => under(1, required), /new required input mode/);
  assert.throws(
    () => keep(v1, 1, { ...v1[1], contexts: [GATE, "avoozl/other"] }),
    /status context avoozl\/other/,
  );
});

test("GP11.5: a new optional input or a dropped permission passes", () => {
  const optional = REUSABLE.replace(
    "    secrets:",
    '      mode:\n        type: string\n        default: "fast"\n    secrets:',
  );
  under(1, optional);
  under(1, REUSABLE.replace("          permission-contents: read\n", ""));
  assert.throws(() => under(2, REUSABLE), /Record major 2's interface/);
});

test("GP11.5: under major 0 the gate workflow fails on a breaking change and passes a new optional input", () => {
  const gate = read(".github/workflows/avoozl-gate.yml");
  const caller = read(".github/workflows/avoozl.yml");
  const zero = (reusable: string) =>
    keep(RECORDED, 0, readInterface(reusable, caller));
  zero(gate);
  const removed = gate.replace(/ {6}destinations:\n(?: {8}.*\n)+/, "");
  assert.notEqual(removed, gate);
  assert.throws(
    () => zero(removed),
    /need major 1: input destinations removed/,
  );
  const defaulted = gate.replace(
    /(tracker:\n(?: {8}.*\n)*? {8}default: )""/,
    "$1example/plans",
  );
  assert.notEqual(defaulted, gate);
  assert.throws(() => zero(defaulted), /input tracker default/);
  const granted = gate.replace(
    "permission-checks: read",
    "permission-checks: write",
  );
  assert.throws(() => zero(granted), /permission checks: write/);
  const optional = gate.replace(
    "    secrets:",
    '      mode:\n        type: string\n        default: "fast"\n    secrets:',
  );
  assert.notEqual(optional, gate);
  zero(optional);
});
