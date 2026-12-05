import { test } from "node:test";
import assert from "node:assert/strict";
import { homedir } from "node:os";
import { parseLog, scrub, squashedInOrder } from "../scripts/stack-proof.ts";

const log = parseLog(
  [
    "aaa111 fff000 | Move main",
    "bbb222 aaa111 | Add one (#9)",
    "ccc333 bbb222 | Add two (#10)",
    "ddd444 ccc333 | Add three (#11)",
  ].join("\n"),
);

test("a stack's squash commits land one per PR, in order", () => {
  assert.deepEqual(log[1], {
    sha: "bbb222",
    parents: ["aaa111"],
    subject: "Add one (#9)",
  });
  assert.equal(squashedInOrder(log, [9, 10, 11]), true);
  assert.equal(squashedInOrder(log, [10, 9, 11]), false);
  assert.equal(squashedInOrder(log.slice(0, 3), [9, 10, 11]), false);
});

test("a merge commit or a repeated PR fails the order check", () => {
  const merged = parseLog(
    "bbb222 aaa111 | Add one (#9)\nccc333 bbb222 zzz999 | Add two (#10)",
  );
  assert.equal(squashedInOrder(merged, [9, 10]), false);
  const twice = parseLog(
    "aaa111 fff000 | Add one (#9)\nbbb222 aaa111 | Add one (#9)\nccc333 bbb222 | Add two (#10)",
  );
  assert.equal(squashedInOrder(twice, [9, 10]), false);
});

test("the report drops local paths and tokens", () => {
  const text = scrub(
    `cloned into /tmp/proof-x at ${homedir()}/repo, ?token=AB12CD& and gho_abc123`,
    ["/tmp/proof-x"],
  );
  assert.equal(
    text,
    "cloned into <local> at <local>/repo, ?token=<redacted>& and <redacted>",
  );
});
