import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runPass } from "../src/pass.ts";
import { validate } from "../src/plan.ts";
import { settings, setup } from "./epic-fixtures.ts";

test("a destination's branch template names the assigned branch", () => {
  const { c, hub } = setup();
  c.login = hub.poster = "alice";
  c.policy = {
    ...settings,
    repositories: {
      sdk: { ...settings.repositories.sdk, branch: "{login}/{task}" },
    },
  };
  assert.deepEqual(
    runPass(c, true).assignments.map((a) => a.branch),
    ["alice/design"],
  );
});

test("omitting branch keeps avoozl/{spec}/{task}", () => {
  const { c } = setup();
  assert.deepEqual(
    runPass(c, true).assignments.map((a) => a.branch),
    ["avoozl/mapping/design"],
  );
});

function checkout(t: TestContext, branch?: string) {
  const root = mkdtempSync(join(tmpdir(), "avoozl-branch-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(join(root, ".github"));
  mkdirSync(join(root, "specs/todo/delivery"), { recursive: true });
  writeFileSync(
    join(root, ".github/avoozl-toolkit.json"),
    JSON.stringify({
      specsPath: "specs",
      repositories: {
        sdk: {
          repository: "test/sdk",
          base: "main",
          checks: ["test"],
          ...(branch === undefined ? {} : { branch }),
        },
      },
    }),
  );
  writeFileSync(
    join(root, "specs/todo/delivery/mapping.md"),
    "---\ncategory: Delivery\n---\n## Tasks\n- [ ] `b` Do the work\n  - It works.\n",
  );
  return root;
}
const codes = (root: string) =>
  validate(root, "mapping").diagnostics.map((d) => d.code);

test("validate refuses a template Git rejects or without {task}", (t) => {
  assert.deepEqual(codes(checkout(t)), []);
  assert.deepEqual(codes(checkout(t, "{login}/{task}")), []);
  assert.deepEqual(codes(checkout(t, "a..{task}")), ["claim.invalid-id"]);
  assert.match(
    validate(checkout(t, "a..{task}"), "mapping").diagnostics[0].message,
    /names a\.\.b, which Git rejects/,
  );
  assert.deepEqual(codes(checkout(t, "work/{spec}")), ["claim.invalid-id"]);
});
