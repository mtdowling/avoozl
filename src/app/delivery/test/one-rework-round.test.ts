// A task gets one rework round: after a review has sent it back, only a
// finding labeled "blocking" stays a defect; the rest are follow-ups.
import assert from "node:assert/strict";
import test from "node:test";
import { settleLaterRound } from "../delivery.ts";

const finding = (id: string, kind: string, text: string) => ({
  id,
  kind,
  paths: ["src/a.txt"],
  text,
});
const review = (verdict: string, findings: ReturnType<typeof finding>[]) =>
  ({ verdict, findings, closures: [] }) as never;
const sentBack = {
  attempts: [{ outcome: "failed", review: "correctness" }],
  verifications: [],
} as never;
const fresh = { attempts: [{ outcome: "done" }], verifications: [] } as never;
const kinds = (r: { findings: { kind: string }[] }) =>
  r.findings.map((f) => f.kind);

test("round 1 keeps every defect", () => {
  const input = review("changes-requested", [
    finding("F1", "defect", "important: weak test"),
  ]);
  assert.deepEqual(settleLaterRound(fresh, "correctness", input), input);
});

test("after a rework round a non-blocking defect becomes a follow-up", () => {
  const out = settleLaterRound(
    sentBack,
    "correctness",
    review("changes-requested", [
      finding("F2", "defect", "important: weak test"),
    ]),
  );
  assert.deepEqual(kinds(out), ["observation"]);
  assert.equal(out.verdict, "approved");
});

test("after a rework round a blocking defect still sends it back", () => {
  const out = settleLaterRound(
    sentBack,
    "correctness",
    review("changes-requested", [
      finding("F2", "defect", "blocking: wrong result"),
      finding("F3", "defect", "important: weak test"),
    ]),
  );
  assert.deepEqual(kinds(out), ["defect", "observation"]);
  assert.equal(out.verdict, "changes-requested");
});
