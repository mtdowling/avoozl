import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { created, store, type Run } from "../scripts/gate-app-setup.ts";

const KEY =
  "-----BEGIN RSA PRIVATE KEY-----\nfixture\n-----END RSA PRIVATE KEY-----\n";
const ENV = "repos/example/widget/environments/avoozl-gate";

/** A fake gh that records each call and the key it reads from stdin. */
function fakeGh(policies: { name: string }[] = []) {
  const calls: { args: string[]; input?: string; stdin?: string }[] = [];
  const gh: Run = (args, options = {}) => {
    calls.push({
      args,
      input: options.input,
      stdin:
        options.stdin === undefined
          ? undefined
          : readFileSync(options.stdin, "utf8"),
    });
    if (args.includes("/app-manifests/c0de/conversions"))
      return JSON.stringify({ id: 42, slug: "avoozl-gate-example", pem: KEY });
    if (args.length === 2 && args[1] === `${ENV}/deployment-branch-policies`)
      return JSON.stringify({ branch_policies: policies });
    return "";
  };
  return { gh, calls };
}

test("GP6.2: setup stores a main-only environment, its key and the ID, and prints no key", () => {
  const { gh, calls } = fakeGh(),
    out: string[] = [];
  store("example/widget", "c0de", gh, (s: string) => out.push(s));
  assert.deepEqual(
    calls.map((c) => c.args),
    [
      ["api", "-X", "POST", "/app-manifests/c0de/conversions"],
      ["api", "-X", "PUT", ENV, "--input", "-"],
      ["api", `${ENV}/deployment-branch-policies`],
      [
        "api",
        "-X",
        "POST",
        `${ENV}/deployment-branch-policies`,
        "-f",
        "name=main",
        "-f",
        "type=branch",
      ],
      [
        "secret",
        "set",
        "AVOOZL_APP_KEY",
        "--env",
        "avoozl-gate",
        "--repo",
        "example/widget",
      ],
      [
        "variable",
        "set",
        "AVOOZL_APP_ID",
        "--body",
        "42",
        "--repo",
        "example/widget",
      ],
    ],
  );
  assert.deepEqual(JSON.parse(calls[1].input!), {
    deployment_branch_policy: {
      protected_branches: false,
      custom_branch_policies: true,
    },
  });
  // The key reaches gh only on stdin, never on a command line or the console.
  assert.equal(calls[4].stdin, KEY);
  for (const c of calls) assert.ok(!c.args.join(" ").includes("PRIVATE KEY"));
  assert.ok(
    out.includes(
      "Install it on example/widget: https://github.com/apps/avoozl-gate-example/installations/new",
    ),
  );
  assert.ok(out.every((s) => !s.includes("PRIVATE KEY")));
});

test("GP6.2: setup keeps an existing main policy and refuses any other branch", () => {
  const kept = fakeGh([{ name: "main" }]);
  store("example/widget", "c0de", kept.gh, () => {});
  assert.equal(
    kept.calls.filter((c) => c.args.includes("POST")).length,
    1,
    "only the conversion posts",
  );
  const wide = fakeGh([{ name: "main" }, { name: "dev" }]);
  assert.throws(
    () => store("example/widget", "c0de", wide.gh, () => {}),
    /avoozl-gate also allows dev/,
  );
  assert.ok(
    wide.calls.every((c) => c.args[0] === "api"),
    "no secret or variable is set",
  );
});

test("GP6.2: the setup page and its redirect stay on 127.0.0.1 and check the state", async () => {
  let shown!: (url: string) => void;
  const url = new Promise<string>((resolve) => (shown = resolve));
  const code = created("example/widget", shown);
  const base = new URL(await url);
  assert.equal(base.hostname, "127.0.0.1");
  const html = await (await fetch(base)).text();
  assert.ok(html.includes(`http://127.0.0.1:${base.port}/created`));
  const state = /apps\/new\?state=(\w+)/.exec(html)![1];
  const wrong = await fetch(new URL("/created?code=c0de&state=x", base));
  assert.equal(wrong.status, 400);
  await wrong.text();
  const right = await fetch(new URL(`/created?code=c0de&state=${state}`, base));
  assert.equal(right.status, 200);
  await right.text();
  assert.equal(await code, "c0de");
});
