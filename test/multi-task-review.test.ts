import assert from "node:assert/strict";
import test from "node:test";
import { runPass, type Context } from "../src/pass.ts";
import { policy } from "../src/policy.ts";
import { reportLens, reviewText } from "../src/review.ts";
import type { RepairSource } from "../src/github.ts";
import type { LensReview } from "../src/state.ts";
import { GitHub } from "../src/github.ts";
import {
  atMinute,
  branch,
  pull,
  settings,
  setup,
  slug,
} from "./epic-fixtures.ts";

// MT6, §D4: the parser set p-read, p-report and p-name on PR #11, whose
// sdk destination runs the adversarial lens for a remote worker.
const lens = "avoozl/lens/adversarial",
  pullUrl = `https://github.com/${slug}/pull/11`;
const leaf = (id: string) => [`- [ ] \`${id}\` Do ${id}`, `  - ${id} works.`];
const spec = (lines: string[]) => ({
  name: "mapping",
  exists: true,
  flat: true,
  files: {
    "mapping.md": ["---", "repo: sdk", "---", "# Mapping", "## Tasks"]
      .concat(lines)
      .join("\n"),
  },
});
const lensFail = (head: string): RepairSource => ({
  kind: "check",
  name: lens,
  head,
  url: `${pullUrl}#pullrequestreview-${head}`,
});
type Call = {
  operation: string;
  task: string;
  round?: Parameters<NonNullable<Context["worker"]>["call"]>[3];
  review?: LensReview;
  prompt?: string;
};
function reviewed(sdk: Record<string, unknown> = {}) {
  const { c, hub } = setup(
    spec(["p-read", "p-report", "p-name", "p-out"].flatMap(leaf)),
  );
  delete c.session;
  const calls: Call[] = [];
  c.worker = {
    call(operation, a, run, round, review) {
      if (operation !== "lookup")
        calls.push({
          operation,
          task: a.task,
          round,
          review,
          prompt: a.prompt,
        });
      return {
        state: "accepted",
        id: operation === "dispatch" ? `run-${a.task}` : run!,
      };
    },
  };
  c.policy = policy({
    ...settings,
    lenses: { adversarial: "review/adversarial.md" },
    repositories: {
      sdk: {
        ...settings.repositories.sdk,
        lenses: ["adversarial"],
        tasksPerPull: 3,
        ...sdk,
      },
    },
  });
  hub.files.set("review/adversarial.md", "Try to break it.\n");
  hub.files.set("prompts/steer.md", "Reply on the steering comment.\n");
  runPass(c, true);
  const state = () => c.ledger.read().state.tasks;
  if (sdk.tasksPerPull === undefined)
    assert.deepEqual(state()["p-read"].members, ["p-report", "p-name"]);
  const pr = pull("p-read", { head: "h1", missing: [lens] });
  hub.pulls.set(branch("p-read"), pr);
  /** A pass at minute `n` on the PR at `head` with `failed` lens sources. */
  const at = (n: number, over: Partial<typeof pr> = {}) => {
    Object.assign(pr, over);
    return runPass({ ...c, now: atMinute(n) }, true);
  };
  const fail = (n: number, head: string) =>
    at(n, {
      head,
      missing: [],
      failed: [lens],
      sources: [lensFail(head)],
    });
  return { c, hub, calls, pr, state, at, fail };
}
const row = (r: ReturnType<typeof runPass>, task: string) =>
  r.rows.find((x) => x.task === task)!;
const listing = (...ids: string[]) =>
  ["Part of #1", ...ids.map((id) => `### \`${id}\` Do ${id}`)].join("\n");

test("MT6.1, MT6.2: a set's head gets one entry per lens, the lead's, with its members in list order", () => {
  const { calls, at } = reviewed();
  const r = at(1);
  assert.equal(r.reviews.length, 1);
  const [entry] = r.reviews;
  assert.equal(entry.task, "p-read");
  assert.equal(entry.title, "Do p-read");
  assert.deepEqual(entry.acceptance, ["p-read works."]);
  assert.deepEqual(entry.members, [
    { task: "p-report", title: "Do p-report", acceptance: ["p-report works."] },
    { task: "p-name", title: "Do p-name", acceptance: ["p-name works."] },
  ]);
  assert.match(entry.id, /^p-read\/adversarial\/h1\/[0-9a-f]{12}$/);
  // One review request, the lead's, and none for a member.
  assert.deepEqual(
    calls.filter((x) => x.operation === "review").map((x) => x.task),
    ["p-read"],
  );
  assert.deepEqual(calls.find((x) => x.operation === "review")!.review, entry);
});

test("MT6.2: the entry's id changes when a task's text or the listed tasks change", () => {
  const first = reviewed().at(1).reviews[0];
  // The same set on another pass keeps the id.
  assert.equal(reviewed().at(1).reviews[0].id, first.id);
  // A body that lists two of the three tasks leaves p-name out.
  const shorter = reviewed().at(1, { body: listing("p-read", "p-report") })
    .reviews[0];
  assert.deepEqual(
    shorter.members?.map((m) => m.task),
    ["p-report"],
  );
  assert.notEqual(shorter.id, first.id);
  // A member's acceptance text changed.
  const f = reviewed();
  f.c.plan.tasks.find((t) => t.id === "p-name")!.acceptance = [
    "p-name works twice.",
  ];
  const changed = f.at(1).reviews[0];
  assert.deepEqual(changed.members?.[1].acceptance, ["p-name works twice."]);
  assert.notEqual(changed.id, first.id);
  // A set of one keeps the id one task always had.
  const one = reviewed({ tasksPerPull: 1 }).at(1).reviews[0];
  assert.equal(one.members, undefined);
});

test("MT6.3: the review text names each of a set's lines by task ID and number", () => {
  const entry = reviewed().at(1).reviews[0];
  const text = reviewText(entry);
  assert.match(
    text,
    /mapping p-read: Do p-read\n {2}`p-read` 1\. p-read works\./,
  );
  assert.match(text, /`p-report` 1\. p-report works\./);
  assert.match(text, /`p-name` 1\. p-name works\./);
  // One task's lines keep their plain numbers.
  const solo = reviewText({ ...entry, members: undefined });
  assert.match(solo, /\n {2}1\. p-read works\./);
  assert.doesNotMatch(solo, /`p-read`/);
});

test("MT6.4, MT6.5: a failed lens sends one round to the lead's attempt and uses one of the lead's review rounds", () => {
  const { calls, state, fail } = reviewed({ reviewRounds: 2 });
  const r = fail(1, "h1");
  assert.equal(row(r, "p-read").phase.kind, "repair");
  assert.deepEqual(
    calls.filter((x) => x.operation === "repair").map((x) => x.task),
    ["p-read"],
  );
  const tasks = state();
  assert.equal(Object.keys(tasks["p-read"].attempt!.repairs!).length, 1);
  for (const id of ["p-report", "p-name"]) {
    assert.equal(tasks[id].attempt!.repairs, undefined, id);
    assert.equal(row(r, id).phase.kind, "repair", id);
  }
  // A second round, then the cap holds the third.
  fail(2, "h2");
  const capped = fail(3, "h3");
  assert.equal(row(capped, "p-read").phase.kind, "review-cap");
  assert.match(row(capped, "p-read").phase.next, /used 2 of 2 review rounds/);
  assert.equal(calls.filter((x) => x.operation === "repair").length, 2);
});

test("MT6.5: at a set's cap the row names the member steer, and the steer sends one members round that counts", () => {
  const { hub, calls, state, fail } = reviewed({
    reviewRounds: 1,
    prompts: { "repair.steer": "prompts/steer.md" },
  });
  fail(1, "h1");
  const capped = row(fail(2, "h2"), "p-read");
  assert.equal(capped.phase.kind, "review-cap");
  assert.match(
    capped.phase.next,
    /To drop a member and the members after it, post `\/avoozl steer MEMBER` naming one of `p-report`, `p-name`\./,
  );
  const steer = hub.command(
    11,
    "/avoozl steer p-report\nDrop it: p-report fails.",
    "alice",
  );
  const r = fail(3, "h2");
  assert.equal(row(r, "p-read").phase.kind, "repair");
  const rounds = calls.filter((x) => x.operation === "repair");
  assert.equal(rounds.length, 2);
  const round = rounds[1].round!;
  assert.equal(rounds[1].task, "p-read");
  assert.deepEqual(
    round.sources?.map((s) => s.kind),
    ["check", "members"],
  );
  const members = round.sources!.find((s) => s.kind === "members")!;
  assert.deepEqual(members.tasks, ["p-report", "p-name"]);
  assert.equal(members.name, "alice");
  assert.equal(members.head, "h2");
  assert.equal(members.url, `${pullUrl}#issuecomment-${steer.id}`);
  assert.match(
    round.finding ?? "",
    /Drop `p-report`, `p-name` from the set as alice steered/,
  );
  // MT8.1: a `members` round selects the lead's steer hook; a lens round
  // alone doesn't.
  assert.equal(rounds[0].prompt, undefined);
  assert.equal(rounds[1].prompt, "Reply on the steering comment.");
  // The steer is spent, and the round counts: the next head is held.
  assert.equal(state()["p-report"].steers, undefined);
  const again = row(fail(4, "h3"), "p-read");
  assert.equal(again.phase.kind, "review-cap");
  assert.match(again.phase.next, /used 2 of 1 review rounds/);
  assert.equal(calls.filter((x) => x.operation === "repair").length, 2);
});

test("MT6.5: a steer naming the last member drops only it, and a set of one names no member steer", () => {
  const { hub, calls, fail } = reviewed({ reviewRounds: 1 });
  fail(1, "h1");
  fail(2, "h2");
  hub.command(11, "/avoozl steer p-name\nDrop p-name.", "alice");
  fail(3, "h2");
  const round = calls.filter((x) => x.operation === "repair")[1].round!;
  assert.deepEqual(round.sources!.find((s) => s.kind === "members")!.tasks, [
    "p-name",
  ]);
  const one = reviewed({ reviewRounds: 1, tasksPerPull: 1 });
  one.fail(1, "h1");
  const capped = row(one.fail(2, "h2"), "p-read");
  assert.equal(capped.phase.kind, "review-cap");
  assert.doesNotMatch(capped.phase.next, /MEMBER/);
});

test("MT6.6: a lens status posted before the lead's listed time counts as missing on the same head", () => {
  const { calls, state, at } = reviewed();
  // The lens passed on h1 at minute 1 while CI still ran.
  const running = at(1, { missing: ["test"], lensAt: { [lens]: atMinute(1) } });
  assert.equal(running.reviews.length, 0);
  // The body drops p-name at minute 2, with no new head.
  at(2, { body: listing("p-read", "p-report") });
  assert.equal(state()["p-read"].listed, atMinute(2));
  // CI passes on the same head: the old lens status counts as missing.
  const r = at(3, { missing: [] });
  assert.ok(!r.actions.some((x) => x.startsWith("Requested merge")));
  assert.equal(row(r, "p-read").phase.kind, "checks");
  assert.equal(r.reviews.length, 1);
  assert.equal(r.reviews[0].head, "h1");
  assert.deepEqual(
    r.reviews[0].members?.map((m) => m.task),
    ["p-report"],
  );
  assert.equal(calls.filter((x) => x.operation === "review").length, 1);
  // A status posted after the listed time counts, and the set lands.
  // The fake hands each pass the same fact, so it is reset as GitHub would.
  const fresh = at(4, { missing: [], lensAt: { [lens]: atMinute(4) } });
  assert.equal(fresh.reviews.length, 0);
  assert.ok(fresh.actions.some((x) => x.startsWith("Requested merge")));
});

test("MT6.6: a clean base merge carries the set's lens, but not an approval from before the listed time", () => {
  const { hub, at } = reviewed();
  const approval = (n: number) => () => [
    {
      head: "h1",
      state: "success" as const,
      reviewUrl: `${pullUrl}#r300`,
      at: atMinute(n),
    },
  ];
  hub.sameChange = () => true;
  // As for one task: the approval on h1 carries to h2, a clean merge.
  hub.lensHistory = approval(1);
  const carried = at(1, { head: "h2", baseHead: "b2" });
  assert.ok(
    carried.actions.includes("Carried adversarial approval for p-read from h1"),
  );
  assert.deepEqual(carried.reviews, []);
  // The list changed at minute 5, after that approval: it doesn't carry.
  const listed = at(5, { head: "h3", body: listing("p-read", "p-report") });
  assert.ok(!listed.actions.some((x) => x.startsWith("Carried")));
  assert.equal(listed.reviews.length, 1);
  // An approval after the listed time carries again.
  hub.lensHistory = approval(6);
  const later = at(40, { head: "h4", baseHead: "b4" });
  assert.ok(
    later.actions.includes("Carried adversarial approval for p-read from h1"),
  );
});

test("MT6.7: avoozl review with the lead's ID finds the set's PR", () => {
  const hub = new GitHub(),
    head = "a".repeat(40),
    p = policy({
      ...settings,
      lenses: { adversarial: "review/adversarial.md" },
      repositories: {
        sdk: { ...settings.repositories.sdk, lenses: ["adversarial"] },
      },
    }),
    pr = {
      number: 11,
      draft: false,
      html_url: pullUrl,
      head: { ref: branch("p-read"), sha: head, repo: { full_name: slug } },
      base: { ref: "main", repo: { full_name: slug } },
    };
  hub.list = <T>(endpoint: string) =>
    (endpoint.startsWith(`repos/${slug}/pulls?state=open`) ? [pr] : []) as T[];
  hub.api = <T>() => ({}) as T;
  const result = reportLens(hub, p, "p-read", "adversarial", head, {
    start: true,
  });
  assert.equal(result.pullUrl, pullUrl);
  assert.equal(result.state, "pending");
  // The set's branch is the lead's, so a member's ID names no PR.
  assert.throws(
    () => reportLens(hub, p, "p-report", "adversarial", head, { start: true }),
    /No open PR for task p-report/,
  );
});
