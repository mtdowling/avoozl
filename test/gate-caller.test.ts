import { test } from "node:test";
import assert from "node:assert/strict";
import { check, type Run } from "../scripts/check/gate-caller.ts";

const V0 = "1".repeat(40),
  HEAD = "h".repeat(40),
  REPO = "example/widget",
  BRANCH = "avoozl/gate-check-test",
  WORKFLOW = "mtdowling/avoozl/.github/workflows/avoozl-gate.yml";

type Fake = {
  statuses?: object[][];
  used?: string;
  /** The referenced workflow's path before `@v0`. */
  path?: string;
  failOn?: string;
};

/** A fake gh for one repo that records each call as `METHOD path`. */
function fakeGh(f: Fake = {}) {
  const calls: string[] = [],
    bodies: Record<string, unknown> = {};
  let reads = 0;
  const gh: Run = (args, input) => {
    const [, , method, path] = args,
      call = `${method} ${path}`;
    calls.push(call);
    if (input) bodies[call] = JSON.parse(input);
    if (f.failOn === call) throw Error(`gh: ${call} failed`);
    const reply = (o: unknown) => JSON.stringify(o);
    switch (call) {
      case "GET repos/mtdowling/avoozl/commits/v0":
        return reply({ sha: V0 });
      case `GET repos/${REPO}`:
        return reply({ default_branch: "trunk" });
      case `GET repos/${REPO}/git/ref/heads/trunk`:
        return reply({ object: { sha: "s".repeat(40) } });
      case `PUT repos/${REPO}/contents/.avoozl-gate-check`:
        return reply({ commit: { sha: HEAD } });
      case `POST repos/${REPO}/pulls`:
        return reply({ number: 7, head: { sha: HEAD } });
      case `GET repos/${REPO}/commits/${HEAD}/statuses`: {
        const all = f.statuses ?? [[green()]];
        return reply(all[Math.min(reads++, all.length - 1)]);
      }
      case `GET repos/${REPO}/actions/runs/99`:
        return reply({
          referenced_workflows: [
            {
              path: `${f.path ?? WORKFLOW}@v0`,
              sha: f.used ?? V0,
              ref: "refs/tags/v0",
            },
          ],
        });
    }
    return "";
  };
  return { gh, calls, bodies };
}

function green(state = "success", creator = "widget-gate[bot]") {
  return {
    context: "avoozl/gate",
    state,
    target_url: `https://github.com/${REPO}/actions/runs/99`,
    creator: { login: creator },
  };
}

const cleanup = [
  `PATCH repos/${REPO}/pulls/7`,
  `DELETE repos/${REPO}/git/refs/heads/${BRANCH}`,
];

function run(f: Fake) {
  const fake = fakeGh(f),
    out: string[] = [];
  const result = () =>
    check(REPO, "widget-gate", {
      gh: fake.gh,
      log: (s) => out.push(s),
      sleep: () => {},
      tries: 3,
      branch: BRANCH,
    });
  return { ...fake, out, result };
}

test("GP12.2: passes on a green gate from the App at v0's commit, then cleans up", () => {
  const r = run({
    statuses: [[], [green("pending")], [green(), green("pending")]],
  });
  r.result();
  assert.deepEqual(r.calls, [
    "GET repos/mtdowling/avoozl/commits/v0",
    `GET repos/${REPO}`,
    `GET repos/${REPO}/git/ref/heads/trunk`,
    `POST repos/${REPO}/git/refs`,
    `PUT repos/${REPO}/contents/.avoozl-gate-check`,
    `POST repos/${REPO}/pulls`,
    `GET repos/${REPO}/commits/${HEAD}/statuses`,
    `GET repos/${REPO}/commits/${HEAD}/statuses`,
    `GET repos/${REPO}/commits/${HEAD}/statuses`,
    `GET repos/${REPO}/actions/runs/99`,
    ...cleanup,
  ]);
  assert.deepEqual(r.bodies[`POST repos/${REPO}/git/refs`], {
    ref: `refs/heads/${BRANCH}`,
    sha: "s".repeat(40),
  });
  assert.equal(
    (r.bodies[`POST repos/${REPO}/pulls`] as { base: string }).base,
    "trunk",
  );
  assert.deepEqual(r.bodies[cleanup[0]], { state: "closed" });
  assert.match(r.out.at(-1)!, /widget-gate\[bot\] posted green .* at v0/);
});

test("GP12.2: fails for another workflow commit and still cleans up", () => {
  const r = run({ used: "2".repeat(40) });
  assert.throws(r.result, /Run 99 used .* at 2{40}, not v0's 1{40}/);
  assert.deepEqual(r.calls.slice(-2), cleanup);
});

test("GP12.2: fails for a fork's workflow at v0's commit and still cleans up", () => {
  const r = run({ path: WORKFLOW.replace("mtdowling/", "someone/") });
  assert.throws(
    r.result,
    /Run 99 used no mtdowling\/avoozl\/.*, not v0's 1{40}/,
  );
  assert.deepEqual(r.calls.slice(-2), cleanup);
});

test("GP12.2: fails for a status from another creator and still cleans up", () => {
  const r = run({ statuses: [[green("success", "someone")]] });
  assert.throws(r.result, /is from someone, not widget-gate\[bot\]/);
  assert.deepEqual(r.calls.slice(-2), cleanup);
  assert.ok(!r.calls.includes(`GET repos/${REPO}/actions/runs/99`));
});

test("GP12.2: fails on a red gate or none in time, and deletes the branch when the PR never opened", () => {
  const red = run({ statuses: [[green("failure")]] });
  assert.throws(red.result, /avoozl\/gate on h{40} is failure/);
  assert.deepEqual(red.calls.slice(-2), cleanup);
  const late = run({ statuses: [[green("pending")]] });
  assert.throws(late.result, /No green avoozl\/gate .* in time/);
  assert.deepEqual(late.calls.slice(-2), cleanup);
  const unopened = run({ failOn: `POST repos/${REPO}/pulls` });
  assert.throws(unopened.result, /pulls failed/);
  assert.deepEqual(unopened.calls.slice(-1), [cleanup[1]]);
});
