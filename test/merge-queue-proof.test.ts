import { test } from "node:test";
import assert from "node:assert/strict";
import { homedir } from "node:os";
import {
  callerTitle,
  MARK,
  ours,
  plan,
  queueRef,
  rebuilt,
  rules,
  scrub,
  tokenPosition,
} from "../scripts/merge-queue-proof.ts";

const sha = "0123456789abcdef0123456789abcdef01234567";

test("a queue ref names its base, PR and queued commit", () => {
  assert.deepEqual(queueRef(`refs/heads/gh-readonly-queue/main/pr-12-${sha}`), {
    base: "main",
    number: 12,
    sha,
  });
  assert.deepEqual(queueRef(`gh-readonly-queue/core-dev/pr-3-${sha}`), {
    base: "core-dev",
    number: 3,
    sha,
  });
  assert.equal(queueRef(`mq-proof/queue`), undefined);
  assert.equal(queueRef(`gh-readonly-queue/main/pr-12-abc`), undefined);
});

test("a caller's run name gives the run that fired it", () => {
  assert.deepEqual(
    callerTitle(
      `caller CI merge_group gh-readonly-queue/main/pr-12-${sha} ${sha}`,
    ),
    {
      workflow: "CI",
      event: "merge_group",
      branch: `gh-readonly-queue/main/pr-12-${sha}`,
      sha,
    },
  );
  assert.equal(callerTitle("caller CI pull_request mq-proof/queue"), undefined);
  assert.equal(callerTitle("Add CI"), undefined);
});

test("a dry run names the repository, the queue rule and the undo", () => {
  const text = plan("mq-x");
  assert.match(
    text,
    /POST orgs\/nupp-lang\/repos \{"name":"mq-x","private":false/,
  );
  assert.match(text, /"grouping_strategy":"ALLGREEN"/);
  assert.match(text, /"merge_method":"SQUASH"/);
  assert.match(text, /merge_group:/);
  assert.ok(text.endsWith("`gh repo delete nupp-lang/mq-x --yes`"));
  assert.equal(
    rules(true).rules[1].parameters.strict_required_status_checks_policy,
    true,
  );
  assert.equal(
    rules(false).rules[1].parameters.strict_required_status_checks_policy,
    false,
  );
});

test("a jump dry run holds the queue and adds the token workflow", () => {
  const text = plan("mq-x", true);
  assert.match(text, /"check_response_timeout_minutes":60/);
  assert.match(text, /first, second, third, jump, wrong, token/);
  assert.match(text, /name: Jump\non:\n {2}workflow_dispatch:/);
  assert.match(text, /PATCH repos\/nupp-lang\/mq-x \{"archived":true\}/);
  // The inputs reach the shell through env only, never inline.
  const run = text.slice(text.indexOf("run: |"));
  assert.doesNotMatch(run.slice(0, run.indexOf("```")), /\$\{\{/);
  assert.match(text, /PR: \$\{\{ inputs\.pr \}\}/);
  const plain = plan("mq-x");
  assert.doesNotMatch(plain, /name: Jump/);
  assert.match(plain, /"check_response_timeout_minutes":10/);
  assert.equal(
    rules(false, 60).rules[0].parameters.check_response_timeout_minutes,
    60,
  );
});

test("the Jump workflow's comment gives the position its jump answered", () => {
  const body = `viewerPermission: {"data":{"repository":{"viewerPermission":null}}}
jump: {"data":{"enqueuePullRequest":{"mergeQueueEntry":{"position":15,"jump":true}}}}`;
  assert.equal(tokenPosition(body), 15);
  assert.equal(tokenPosition('jump: {"errors":[{"message":"no"}]}'), 0);
});

test("a rebuilt entry is one whose queued commit changed", () => {
  const e = (number: number, oid?: string) => ({
    pullRequest: { number },
    headCommit: oid ? { oid } : null,
  });
  assert.deepEqual(
    rebuilt(
      [e(1, "a"), e(2, "b"), e(3)],
      [e(4, "d"), e(1, "a2"), e(2, "b"), e(3, "c")],
    ),
    [1, 3],
  );
  assert.deepEqual(rebuilt([e(1, "a")], [e(2, "b")]), []);
});

test("a rerun reuses only a public repository this script made", () => {
  assert.equal(ours({ private: false, description: `${MARK} 2026; x` }), true);
  assert.equal(ours({ private: true, description: `${MARK} 2026; x` }), false);
  assert.equal(ours({ private: false, description: "Nupp's compiler" }), false);
  assert.equal(ours({ private: false, description: null }), false);
});

test("the report drops local paths and tokens", () => {
  assert.equal(
    scrub(`in /tmp/mq-x at ${homedir()}/r, ?token=AB1& gho_abc`, ["/tmp/mq-x"]),
    "in <local> at <local>/r, ?token=<redacted>& <redacted>",
  );
});
