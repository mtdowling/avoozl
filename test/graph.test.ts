import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { draft } from "../src/plan.ts";
import { graph } from "../src/graph.ts";

test("the README image matches the SDK plan and its five prerequisite arrows", () => {
  const plan = draft(
    fileURLToPath(new URL("../pilot", import.meta.url)),
    "union-mapping",
  );
  const svg = graph([plan]);
  assert.equal(
    readFileSync(
      new URL("../docs/images/union-mapping.svg", import.meta.url),
      "utf8",
    ),
    svg + "\n",
  );
  assert.equal(svg.match(/marker-end=/g)?.length, 5);
  plan.tasks[0].title = "Use A & B <safely>";
  assert.match(graph([plan, plan]), /Use A &amp; B &lt;safely&gt;/);
  plan.tasks[0].requires = [plan.tasks[0].id];
  assert.throws(() => graph([plan]), /cyclic/);
});
