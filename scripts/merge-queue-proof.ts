// MQ9.1: proves GitHub's merge queue live on a throwaway public repository
// in the nupp-lang organization, since a user-owned repository can't have
// a queue. It creates the repository, pushes CI, a hop-style workflow and a
// `workflow_run` caller, adds a ruleset with a squash `ALLGREEN` merge
// queue that requires CI's `test` and a commit status, and opens PRs that
// enter and leave the queue in each way the spec uses. It prints a Markdown
// report of each command, GitHub's answer, the base's log and the MQ9.1
// answers, then archives the repository, also after a failure. The owner
// deletes it.
//
//   node scripts/merge-queue-proof.ts --name avoozl-mq-proof-1
//
// With --jump it proves MQ17.1 instead on the same setup: it queues three
// PRs, jumps PRs to the front in each way the spec asks about, including
// from a workflow's GITHUB_TOKEN, then lets the queue land them.
//
// With --cap it proves MQ23.1 instead: a build limit of 1, an auto-merge
// held by a pending required status, what an unbuilt entry reads and how
// many entries build at once; then a build limit of 2 with a failing check
// on the first entry, to see whether the run behind it keeps running.
//
// With --trains it proves MQ26.1 instead: a rebase queue given a head that
// merged the base in and a head that holds commits already landed as
// rebased copies, then a PR merging two other open PRs' heads, landed
// through a squash, a rebase and a merge queue in turn.
//
// With --dry-run it prints what it would do and calls nothing. It never
// deletes a repository.
//
// The script refuses a name that exists unless an earlier run of it made
// that repository, which a rerun unarchives and reuses.
import { spawnSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { GitHub } from "../src/github.ts";
import { type Answer, pause, proofKit, scrub } from "./proof-kit.ts";

export { scrub };

export const ORG = "nupp-lang";
/** The commit status the ruleset requires besides CI, as `avoozl/gate` is. */
const REQUIRED = "mq-proof/required";
/** GitHub Actions' App ID, which posts the `test` check. */
const ACTIONS = 15368;
const BASE = "main";
const RULESET = "Merge queue proof";
/** Opens the description of each repository this script creates. */
export const MARK = "Throwaway merge queue proof";
/** Whether an existing repository is one this script created. */
export const ours = (r: { description?: string | null; private?: boolean }) =>
  r.private === false && !!r.description?.startsWith(`${MARK} `);
const CI = `name: CI
on:
  pull_request:
  merge_group:
    types: [checks_requested]
permissions:
  contents: read
jobs:
  test:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - run: test ! -e FAIL
`;
// MQ23.1's CI: a queued commit builds for two minutes, so the build counts
// show, and the queued commit that squashes a PR named "Add fails" fails
// after 60 seconds, while the run on the group behind it is under way.
const CAP_CI = `name: CI
on:
  pull_request:
  merge_group:
    types: [checks_requested]
permissions:
  contents: read
jobs:
  test:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
        with:
          fetch-depth: 2
      - if: github.event_name == 'merge_group'
        run: |
          git diff --name-only HEAD~1 HEAD
          if git diff --name-only HEAD~1 HEAD | grep -q '^fails-'; then sleep 60; exit 1; fi
          sleep 120
`;
// Avoozl's hop: no secret, no permission and one skipped job.
const HOP = `name: Hop
on:
  pull_request:
  merge_group:
    types: [checks_requested]
permissions: {}
jobs:
  hop:
    if: false
    runs-on: ubuntu-latest
    steps:
      - run: "true"
`;
// The gate's caller runs from the default branch; its run name records the
// run that fired it.
const CALLER = `name: Caller
run-name: "caller \${{ github.event.workflow_run.name }} \${{ github.event.workflow_run.event }} \${{ github.event.workflow_run.head_branch }} \${{ github.event.workflow_run.head_sha }}"
on:
  workflow_run:
    workflows: [CI, Hop]
    types: [completed]
permissions: {}
jobs:
  caller:
    if: false
    runs-on: ubuntu-latest
    steps:
      - run: "true"
`;
// MQ17.1's last step: a jump from the GITHUB_TOKEN of a workflow in the
// repository, with the most a workflow token may hold. It comments GitHub's
// answers on the PR, so the script reads them without the run's logs.
const JUMP = `name: Jump
on:
  workflow_dispatch:
    inputs:
      pr:
        required: true
      id:
        required: true
      head:
        required: true
permissions:
  contents: write
  pull-requests: write
  issues: write
jobs:
  jump:
    runs-on: ubuntu-latest
    steps:
      - env:
          GH_TOKEN: \${{ github.token }}
          PR: \${{ inputs.pr }}
          ID: \${{ inputs.id }}
          HEAD: \${{ inputs.head }}
        run: |
          perm=$(gh api graphql -f owner="\${GITHUB_REPOSITORY%/*}" -f name="\${GITHUB_REPOSITORY#*/}" -f query='query($owner: String!, $name: String!) { repository(owner: $owner, name: $name) { viewerPermission } }' 2>&1) || true
          jump=$(gh api graphql -f id="$ID" -f head="$HEAD" -f query='mutation($id: ID!, $head: GitObjectID!) { enqueuePullRequest(input: { pullRequestId: $id, expectedHeadOid: $head, jump: true }) { mergeQueueEntry { position jump } } }' 2>&1) || true
          gh api "repos/$GITHUB_REPOSITORY/issues/$PR/comments" -f body="viewerPermission: $perm
          jump: $jump"
`;

/**
 * The PR and the commit it was queued on top of, from a
 * `gh-readonly-queue/{base}/pr-{n}-{sha}` ref; the ref points at the queued
 * commit.
 */
export function queueRef(ref: string) {
  const m =
    /^(?:refs\/heads\/)?gh-readonly-queue\/(.+)\/pr-(\d+)-([0-9a-f]{40})$/.exec(
      ref,
    );
  return m ? { base: m[1], number: Number(m[2]), sha: m[3] } : undefined;
}
/**
 * The PRs whose queued commit changed between two reads of the queue, so
 * GitHub rebuilt their entry. A PR missing from either read isn't counted.
 */
export function rebuilt(
  before: {
    pullRequest: { number: number };
    headCommit: { oid: string } | null;
  }[],
  after: typeof before,
) {
  const was = new Map(
    before.map((e) => [e.pullRequest.number, e.headCommit?.oid]),
  );
  return after
    .filter(
      (e) =>
        was.has(e.pullRequest.number) &&
        was.get(e.pullRequest.number) !== e.headCommit?.oid,
    )
    .map((e) => e.pullRequest.number);
}
/** The position the Jump workflow's comment says its jump answered, or 0. */
export const tokenPosition = (body: string) =>
  Number(/"position":(\d+)/.exec(body)?.[1] ?? 0);
/** The fired run's name, event, branch and head from a caller run name. */
export function callerTitle(title: string) {
  const m = /^caller (\S+) (\S+) (\S+) ([0-9a-f]{40})$/.exec(title);
  return m
    ? { workflow: m[1], event: m[2], branch: m[3], sha: m[4] }
    : undefined;
}

/**
 * The proof's ruleset on the base, with or without strict status checks.
 * `timeout` is how long a queued commit waits for its required checks,
 * `build` is the rule's `max_entries_to_build` and `method` its merge method.
 */
export const rules = (
  strict: boolean,
  timeout = 10,
  build = 5,
  method: Method = "SQUASH",
) => ({
  name: RULESET,
  target: "branch",
  enforcement: "active",
  conditions: { ref_name: { include: ["~DEFAULT_BRANCH"], exclude: [] } },
  rules: [
    {
      type: "merge_queue",
      parameters: {
        merge_method: method,
        grouping_strategy: "ALLGREEN",
        max_entries_to_build: build,
        max_entries_to_merge: 5,
        min_entries_to_merge: 1,
        min_entries_to_merge_wait_minutes: 0,
        check_response_timeout_minutes: timeout,
      },
    },
    {
      type: "required_status_checks",
      parameters: {
        strict_required_status_checks_policy: strict,
        do_not_enforce_on_create: false,
        required_status_checks: [
          { context: "test", integration_id: ACTIONS },
          { context: REQUIRED },
        ],
      },
    },
  ],
});

/** Every PR the proof opens, by tag; `fail` adds a file that fails CI. */
export const TAGS = [
  "queue",
  "auto",
  "fail",
  "push",
  "dequeue",
  "one",
  "two",
  "strict",
];
/** The PRs `--jump` opens: three that wait in the queue, then one per jump. */
export const JUMP_TAGS = ["first", "second", "third", "jump", "wrong", "token"];
/**
 * How long a queued commit waits for its checks under `--jump`, which holds
 * the queue while it jumps.
 */
const HOLD = 60;
/**
 * The PRs `--cap` opens: one held by its status, two behind it, then a
 * failing first entry and two behind it.
 */
export const CAP_TAGS = ["held", "second", "third", "fails", "next", "last"];
/** A queue rule's merge method. */
export type Method = "SQUASH" | "REBASE" | "MERGE";
/** The methods `--trains` lands a train through, in order. */
export const TRAIN_METHODS: Method[] = ["SQUASH", "REBASE", "MERGE"];
/**
 * The PRs `--trains` opens: one that merges the base in, one landed first
 * and one holding its commit, then two lanes per method; each train PR
 * opens later from its lanes' heads.
 */
export const TRAIN_TAGS = [
  "based",
  "early",
  "copies",
  ...TRAIN_METHODS.flatMap((m) => [
    `${m.toLowerCase()}-a`,
    `${m.toLowerCase()}-b`,
  ]),
];
/** Which proof a run makes: MQ9.1, MQ17.1, MQ23.1 or MQ26.1. */
export type Mode = "queue" | "jump" | "cap" | "trains";
const TAGS_OF = {
  queue: TAGS,
  jump: JUMP_TAGS,
  cap: CAP_TAGS,
  trains: TRAIN_TAGS,
};
/** The requirement each mode proves. */
const PROVES = {
  queue: "MQ9.1",
  jump: "MQ17.1",
  cap: "MQ23.1",
  trains: "MQ26.1",
};
/** What a run would do, offline: no GitHub call and no Git command. */
export function plan(name: string, mode: Mode = "queue") {
  const repo = `${ORG}/${name}`;
  const jump = mode === "jump";
  const steps =
    mode === "trains"
      ? [
          `4. PATCH repos/${repo} {"delete_branch_on_merge":true}; POST repos/${repo}/rulesets ${JSON.stringify(rules(false, 10, 5, "REBASE"))}`,
          `5. Merge \`${BASE}\` into #based with --no-ff; enqueuePullRequest #based; read which commits land.`,
          "6. enqueuePullRequest #early and land it; then enqueuePullRequest #copies, whose head holds #early's commit; read which commits land.",
          ...TRAIN_METHODS.map(
            (m, i) =>
              `${7 + i}. PUT the ruleset with merge_method ${m}; push a --no-ff merge of #${m.toLowerCase()}-a's and #${m.toLowerCase()}-b's heads and open a train PR; enqueuePullRequest it; read both lanes' merged, mergedBy, mergeCommit and branches.`,
          ),
        ]
      : mode === "cap"
        ? [
            `4. POST repos/${repo}/rulesets ${JSON.stringify(rules(false, HOLD, 1))}`,
            `5. ${REQUIRED} pending on #held's head, then enablePullRequestAutoMerge; time how long after ${REQUIRED} passes GitHub adds it.`,
            "6. enqueuePullRequest #second and #third; read the open PR read's mergeQueueEntry for each.",
            "7. Count the entries with a headCommit and the merge_group runs in progress; land the three.",
            `8. PUT the ruleset with max_entries_to_build 2; enqueuePullRequest #fails, #next and #last; pass ${REQUIRED} on each queued commit.`,
            "9. #fails's CI fails; follow #next's first merge_group run after GitHub rebuilds #next; land the rest.",
          ]
        : jump
          ? [
              `4. POST repos/${repo}/rulesets ${JSON.stringify(rules(false, HOLD))}`,
              `5. enqueuePullRequest #first and #second, auto-merge on #third; hold ${REQUIRED} on their queued commits.`,
              "6. enqueuePullRequest with jump on #jump; read where it lands and which entries rebuild.",
              "7. enqueuePullRequest with jump on queued #second.",
              "8. dequeuePullRequest #third, read its auto-merge, then enqueuePullRequest with jump; time its new position.",
              "9. enqueuePullRequest with jump on #wrong with an expectedHeadOid that isn't its head.",
              "10. Dispatch jump.yml: viewerPermission and a jump on #token from the workflow's GITHUB_TOKEN.",
              `11. Pass ${REQUIRED} on each queued commit until the queue lands.`,
            ]
          : [
              `4. POST repos/${repo}/rulesets ${JSON.stringify(rules(false))}`,
              `5. merge-async on #queue; hold and release ${REQUIRED} on its queued commit.`,
              "6. enablePullRequestAutoMerge (mergeMethod MERGE) on #auto with its status pending.",
              "7. merge-async on #fail, whose CI fails.",
              "8. enqueuePullRequest #push, then push to it; enqueuePullRequest #dequeue, then dequeuePullRequest.",
              "9. enqueuePullRequest #one and #two; pass the later queued commit first.",
              "10. Turn on strict status checks; merge-async on behind #strict.",
              "11. Read merge_group runs and their workflow_run callers.",
            ];
  return [
    `Dry run for ${repo}, base \`${BASE}\`. Nothing was created.`,
    "",
    `1. POST orgs/${ORG}/repos {"name":"${name}","private":false,"auto_init":true}`,
    `2. Push .github/workflows/ci.yml, hop.yml, caller.yml${jump ? " and jump.yml" : ""} to \`${BASE}\`.`,
    `3. Open one PR per tag from that commit: ${TAGS_OF[mode].join(", ")}; move \`${BASE}\` past them.`,
    ...steps,
    `${steps.length + 4}. PATCH repos/${repo} {"archived":true}, only when this script made it.`,
    "",
    "```yaml",
    mode === "cap" ? CAP_CI : CI,
    HOP,
    CALLER,
    ...(jump ? [JUMP] : []),
    "```",
    "",
    `Undo for a run that stopped early: \`gh repo delete ${repo} --yes\``,
  ].join("\n");
}

interface Entry {
  position: number;
  state: string;
  jump: boolean;
  headCommit: { oid: string; parents: { nodes: { oid: string }[] } };
  baseCommit: { oid: string } | null;
  pullRequest: { number: number; headRefOid: string };
}
/** A queue entry as listed: a QUEUED one has no commit yet. */
type Listed = Omit<Entry, "headCommit"> & {
  headCommit: Entry["headCommit"] | null;
};
interface Pr {
  number: number;
  id: string;
  branch: string;
  head: string;
}
interface Event {
  __typename: string;
  createdAt: string;
  reason?: string;
  actor?: { login: string } | null;
  enqueuer?: { login: string } | null;
}
interface State {
  state: string;
  merged: boolean;
  isInMergeQueue: boolean;
  headRefOid: string;
  mergedBy: { login: string } | null;
  autoMergeRequest: { enabledAt: string } | null;
  mergeCommit: { oid: string; parents: { totalCount: number } } | null;
  mergeQueueEntry: { position: number; state: string } | null;
  timelineItems: { nodes: Event[] };
}

const QUEUE = `query($owner: String!, $name: String!) {
  repository(owner: $owner, name: $name) {
    mergeQueue(branch: "${BASE}") {
      entries(first: 20) {
        nodes {
          position state jump
          headCommit { oid parents(first: 2) { nodes { oid } } }
          baseCommit { oid }
          pullRequest { number headRefOid }
        }
      }
    }
  }
}`;
const PULL = `query($owner: String!, $name: String!, $number: Int!) {
  repository(owner: $owner, name: $name) {
    pullRequest(number: $number) {
      state merged isInMergeQueue headRefOid
      mergedBy { login }
      autoMergeRequest { enabledAt }
      mergeCommit { oid parents(first: 3) { totalCount } }
      mergeQueueEntry { position state }
      timelineItems(last: 10, itemTypes: [ADDED_TO_MERGE_QUEUE_EVENT, REMOVED_FROM_MERGE_QUEUE_EVENT]) {
        nodes {
          __typename
          ... on AddedToMergeQueueEvent { createdAt actor { login } enqueuer { login } }
          ... on RemovedFromMergeQueueEvent { createdAt reason actor { login } enqueuer { login } }
        }
      }
    }
  }
}`;

// The fields of Avoozl's open PR read that MQ18.2 counts from, plus the
// entry's commit.
const OPEN = `query($owner: String!, $name: String!) {
  repository(owner: $owner, name: $name) {
    pullRequests(states: OPEN, first: 25) {
      nodes {
        number isInMergeQueue
        autoMergeRequest { enabledAt }
        mergeQueueEntry { position state headCommit { oid } }
      }
    }
  }
}`;

/** A workflow run as the runs list reads it. */
export interface Run {
  id: number;
  name: string;
  event: string;
  head_branch: string;
  head_sha: string;
  conclusion: string | null;
  status: string;
}
/**
 * At one read: the entries GitHub built and those it hasn't, and the CI
 * `merge_group` runs running and waiting for a runner.
 */
export function counts(
  all: { headCommit: { oid: string } | null }[],
  runs: Run[],
) {
  const ci = runs.filter((r) => r.name === "CI" && r.event === "merge_group");
  return {
    built: all.filter((e) => e.headCommit).length,
    unbuilt: all.filter((e) => !e.headCommit).length,
    running: ci.filter((r) => r.status === "in_progress").length,
    waiting: ci.filter((r) =>
      ["queued", "waiting", "pending"].includes(r.status),
    ).length,
  };
}
/** The largest of each count over a run's reads. */
export const peak = (all: ReturnType<typeof counts>[]) => ({
  built: Math.max(0, ...all.map((c) => c.built)),
  unbuilt: Math.max(0, ...all.map((c) => c.unbuilt)),
  running: Math.max(0, ...all.map((c) => c.running)),
  waiting: Math.max(0, ...all.map((c) => c.waiting)),
  busy: Math.max(0, ...all.map((c) => c.running + c.waiting)),
});

/** Runs a proof on a new repository `nupp-lang/{name}` and returns the report. */
export function proof(name: string, log = console.error, mode: Mode = "queue") {
  const jump = mode === "jump";
  const repo = `${ORG}/${name}`;
  const hub = new GitHub();
  const id = new Date().toISOString().replace(/\D/g, "").slice(0, 14);
  const dir = mkdtempSync(join(tmpdir(), "avoozl-mq-proof-"));
  const real = realpathSync(dir);
  const report: string[] = [];
  const answers: string[] = [];
  const { steps, clip, record, summarize, call, must, until, ...kit } =
    proofKit(hub, [dir, real], log, 14);
  const git = (...args: string[]) => {
    const r = spawnSync("git", args, {
      cwd: dir,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
      env: { ...process.env, GIT_EDITOR: "true", GH_PROMPT_DISABLED: "1" },
      timeout: 120000,
    });
    if (r.status !== 0) {
      const why = `${r.stdout ?? ""}${r.stderr ?? ""}` || `exit ${r.status}`;
      record(`git ${args.join(" ")}`, `failed: ${why}`);
      throw Error(`git ${args.join(" ")} failed: ${clip(why, 6)}`);
    }
    return (r.stdout ?? "").trim();
  };
  const tryUntil = <T>(what: string, read: () => T | undefined, tries = 60) => {
    try {
      return until(what, read, tries);
    } catch (e) {
      record(`wait for ${what}`, (e as Error).message);
    }
  };
  const graphql = (
    query: string,
    variables: Record<string, unknown>,
    note: boolean | string = false,
  ) => call("POST", "graphql", { query, variables }, note);
  const mutate = (
    label: string,
    query: string,
    vars: Record<string, unknown>,
  ) => graphql(query, vars, label);
  const pr = (n: number) =>
    must(graphql(PULL, { owner: ORG, name, number: n }), `PR #${n}`).data
      .repository.pullRequest as State;
  const entries = () =>
    (must(graphql(QUEUE, { owner: ORG, name }), "queue").data.repository
      .mergeQueue?.entries.nodes ?? []) as Listed[];
  const showQueue = (label: string) => {
    const all = entries();
    record(
      `graphql mergeQueue(branch: "${BASE}").entries ${label}`,
      all.length
        ? all
            .map(
              (e) =>
                `#${e.pullRequest.number} position ${e.position} ${e.state} jump ${e.jump} headCommit ${short(e.headCommit?.oid)} parents ${e.headCommit?.parents.nodes.map((p) => short(p.oid)).join(",") ?? "none"} base ${e.baseCommit?.oid.slice(0, 9)} pr head ${e.pullRequest.headRefOid.slice(0, 9)}`,
            )
            .join("\n")
        : "no entries",
    );
    return all;
  };
  const entry = (n: number, tries = 60) =>
    until(
      `#${n} in the queue`,
      // A QUEUED entry has no headCommit until GitHub builds it.
      () =>
        entries().find((e) => e.pullRequest.number === n && e.headCommit) as
          | Entry
          | undefined,
      tries,
    );
  const showPr = (n: number, label: string) => {
    const s = pr(n);
    record(
      `graphql pullRequest(${n}) ${label}`,
      [
        `state ${s.state} merged ${s.merged} isInMergeQueue ${s.isInMergeQueue} head ${s.headRefOid.slice(0, 9)}`,
        `mergeQueueEntry ${s.mergeQueueEntry ? `${s.mergeQueueEntry.position} ${s.mergeQueueEntry.state}` : "null"} autoMergeRequest ${s.autoMergeRequest?.enabledAt ?? "null"}`,
        `mergeCommit ${s.mergeCommit ? `${s.mergeCommit.oid.slice(0, 9)} (${s.mergeCommit.parents.totalCount} parent)` : "null"} mergedBy ${s.mergedBy?.login ?? "null"}`,
        ...s.timelineItems.nodes.map(
          (e) =>
            `${e.__typename} ${e.createdAt}${e.reason ? ` reason ${e.reason}` : ""} actor ${e.actor?.login ?? "null"} enqueuer ${e.enqueuer?.login ?? "null"}`,
        ),
      ].join("\n"),
    );
    return s;
  };
  // Hosted runners in the organization can queue for many minutes.
  const ci = (sha: string) => kit.ci(repo, sha, 240);
  const status = (sha: string, s: "pending" | "success" | "failure") =>
    must(
      call(
        "POST",
        `repos/${repo}/statuses/${sha}`,
        { state: s, context: REQUIRED, description: `Merge queue proof ${id}` },
        `POST repos/${repo}/statuses/${sha.slice(0, 9)} ${REQUIRED} ${s}`,
      ),
      "status",
    );
  const merged = (n: number, tries = 60) =>
    until(`#${n} to merge`, () => (pr(n).merged ? true : undefined), tries);
  const left = (n: number) =>
    tryUntil(
      `#${n} to leave the queue`,
      () => (pr(n).isInMergeQueue ? undefined : true),
      24,
    ) ?? false;
  const dequeueId = (n: number) => dequeue({ number: n, id: pullId(n) } as Pr);
  const pullId = (n: number) =>
    must(call("GET", `repos/${repo}/pulls/${n}`, undefined, false), "PR")
      .node_id as string;
  const dequeue = (p: Pr) =>
    mutate(
      `graphql dequeuePullRequest #${p.number}`,
      `mutation($id: ID!) { dequeuePullRequest(input: { id: $id }) { mergeQueueEntry { position state } } }`,
      { id: p.id },
    );
  const commit = (path: string, text: string, message: string) => {
    writeFileSync(join(dir, path), text);
    git("add", path);
    git("commit", "--quiet", "-m", message);
    return git("rev-parse", "HEAD");
  };
  const start = { sha: "" };
  /** Opens a PR from `from`, the first commit of the base, with one file. */
  const open = (tag: string, fail = false, from = start.sha): Pr => {
    const branch = `mq-proof/${id}/${tag}`;
    git("checkout", "--quiet", "-b", branch, from);
    const head = commit(
      fail ? "FAIL" : `${tag}-${id}.txt`,
      `${tag}\n`,
      `Add ${tag}`,
    );
    git("push", "--quiet", "origin", branch);
    const body = must(
      call("POST", `repos/${repo}/pulls`, {
        title: `Add ${tag}`,
        head: branch,
        base: BASE,
        body: `Merge queue proof ${id}.`,
      }),
      "PR",
    );
    return { number: body.number, id: body.node_id, branch, head };
  };
  const mergeAsync = (n: number, sha: string) => {
    const first = call("PUT", `repos/${repo}/pulls/${n}/merge-async`, {
      sha,
      merge_action: "merge_queue",
    });
    const uuid = first.body?.details?.uuid ?? first.body?.uuid;
    if (!uuid) return { first, result: undefined };
    const result = until(`merge-async ${uuid}`, () => {
      const r = call(
        "GET",
        `repos/${repo}/pulls/${n}/merge-async/${uuid}`,
        undefined,
        false,
      ).body;
      return r?.status === "pending" ? undefined : r;
    });
    record(
      `GET repos/${repo}/pulls/${n}/merge-async/${uuid}`,
      summarize(result),
    );
    return { first, result };
  };
  const enqueue = (p: Pr, head = p.head, jump = false) =>
    mutate(
      `graphql enqueuePullRequest #${p.number} expectedHeadOid ${head.slice(0, 9)}${jump ? " jump true" : ""}`,
      `mutation($id: ID!, $head: GitObjectID!, $jump: Boolean) { enqueuePullRequest(input: { pullRequestId: $id, expectedHeadOid: $head, jump: $jump }) { mergeQueueEntry { position state jump headCommit { oid } } } }`,
      { id: p.id, head, jump },
    );
  const groupRuns = () =>
    must(
      call(
        "GET",
        `repos/${repo}/actions/runs?event=merge_group&per_page=100`,
        undefined,
        false,
      ),
      "runs",
    ).workflow_runs as Run[];
  const autoMerge = (settings: { allow_auto_merge: boolean }) => {
    if (!settings.allow_auto_merge)
      must(
        call("PATCH", `repos/${repo}`, { allow_auto_merge: true }),
        "auto-merge setting",
      );
  };
  const arm = (p: Pr) =>
    mutate(
      `graphql enablePullRequestAutoMerge #${p.number} mergeMethod SQUASH`,
      `mutation($id: ID!) { enablePullRequestAutoMerge(input: { pullRequestId: $id, mergeMethod: SQUASH }) { pullRequest { isInMergeQueue autoMergeRequest { enabledAt } } } }`,
      { id: p.id },
    );
  /**
   * Passes the required status on each queued commit once, as GitHub builds
   * it, until the queue is empty; `each` sees every read.
   */
  const land = (
    passed = new Set<string>(),
    each: (all: Listed[]) => void = () => {},
  ) =>
    tryUntil(
      "the queue to land",
      () => {
        const all = entries();
        each(all);
        for (const e of all)
          if (e.headCommit && !passed.has(e.headCommit.oid)) {
            passed.add(e.headCommit.oid);
            status(e.headCommit.oid, "success");
          }
        return all.length ? undefined : true;
      },
      360,
    );
  const removal = (n: number) =>
    pr(n)
      .timelineItems.nodes.filter(
        (e) => e.__typename === "RemovedFromMergeQueueEvent",
      )
      .at(-1);
  const yes = (ok: boolean, detail: string) =>
    `${ok ? "yes" : "no"}: ${scrub(detail, [dir])}`;
  const short = (sha?: string) => sha?.slice(0, 9) ?? "none";

  const at = (all: Listed[], n: number) =>
    all.find((e) => e.pullRequest.number === n);
  const where = (all: Listed[], n: number) => {
    const e = at(all, n);
    return e ? `position ${e.position} (jump ${e.jump})` : "not in the queue";
  };
  const answer = (a: Answer) => summarize(a.body?.errors ?? a.body?.data);
  /**
   * Seconds from `since` until PR `n` shows ahead of the position its jump
   * first answered, read every 2 seconds for up to 3 minutes.
   */
  const moves = (n: number, jumped: Answer | number, since: number) => {
    const from =
      typeof jumped === "number"
        ? jumped
        : jumped.body?.data?.enqueuePullRequest?.mergeQueueEntry?.position;
    for (let i = 0; i < 90 && from; i++) {
      const e = at(entries(), n);
      if (e && e.position < from)
        return { from, seconds: Math.round((Date.now() - since) / 1000) };
      pause(2000);
    }
    return { from, seconds: undefined };
  };
  const took = (m: ReturnType<typeof moves>) =>
    m.seconds === undefined
      ? `didn't move ahead of position ${m.from} in 180 seconds`
      : `moved ahead of position ${m.from} after ${m.seconds} seconds`;

  /** MQ17.1: three PRs wait in the queue while others jump ahead of them. */
  const jumps = (
    p: Record<string, Pr>,
    settings: { allow_auto_merge: boolean },
  ) => {
    const [one, two, three, j] = [p.first, p.second, p.third, p.jump];
    const viewer = must(
      graphql(
        `query($owner: String!, $name: String!) { repository(owner: $owner, name: $name) { viewerPermission } }`,
        { owner: ORG, name },
        "graphql repository.viewerPermission (the script's login)",
      ),
      "permission",
    ).data.repository.viewerPermission as string;
    enqueue(one);
    entry(one.number);
    enqueue(two);
    entry(two.number);
    autoMerge(settings);
    arm(three);
    pause(20000);
    const armed = showPr(
      three.number,
      "20 seconds after auto-merge, status unset",
    );
    status(three.head, "success");
    entry(three.number);
    const entered = showPr(three.number, "in the queue through auto-merge");
    // No step passes REQUIRED on a queued commit until the end, so the
    // three entries wait while the jumps run.
    const before = showQueue("with three PRs waiting");

    // Q: where a jump puts a PR not in the queue, and what rebuilds.
    const jumped = enqueue(j, j.head, true);
    const jMoved = moves(j.number, jumped, Date.now());
    const settled =
      tryUntil(
        "every entry to rebuild after the jump",
        () => {
          const all = entries();
          return at(all, j.number)?.headCommit &&
            rebuilt(before, all).length === before.length
            ? all
            : undefined;
        },
        24,
      ) ?? entries();
    const afterJump = showQueue(`after the jump of #${j.number}`);
    const moved = rebuilt(before, settled);
    const fresh = settled
      .filter(
        (e) =>
          e.headCommit &&
          !before.some((b) => b.headCommit?.oid === e.headCommit?.oid),
      )
      .map((e) => ({ n: e.pullRequest.number, sha: e.headCommit?.oid ?? "" }));
    tryUntil(
      "merge_group runs on the new queued commits",
      () => {
        const shas = new Set(groupRuns().map((r) => r.head_sha));
        return fresh.every((f) => shas.has(f.sha)) ? true : undefined;
      },
      24,
    );
    const runs = groupRuns();
    record(
      `GET repos/${repo}/actions/runs?event=merge_group (after the jump)`,
      runs
        .map(
          (r) =>
            `${r.name} ${r.status}/${r.conclusion} ${short(r.head_sha)}${fresh.some((f) => f.sha === r.head_sha) ? " (new)" : ""}`,
        )
        .join("\n"),
    );
    const ran = (sha: string) =>
      runs
        .filter((r) => r.head_sha === sha)
        .map((r) => r.name)
        .join(" and ") || "no run";

    // Q: a jump for a PR already in the queue.
    const already = enqueue(two, two.head, true);
    const twoAt = where(entries(), two.number);

    // Q: dequeue, then jump, a queued PR that came in through auto-merge.
    const dq = dequeue(three);
    const out = showPr(three.number, "right after the dequeue");
    const sent = Date.now();
    const rejump = enqueue(three, three.head, true);
    const shown = moves(three.number, rejump, sent);
    const afterRejump = showQueue(
      `after the dequeue and jump of #${three.number}`,
    );
    const back = showPr(three.number, "after its jump");

    // Q: a jump with an expectedHeadOid that isn't the head.
    const w = p.wrong;
    const wrong = enqueue(w, start.sha, true);
    const wState = pr(w.number);

    // Q: a jump from a workflow's GITHUB_TOKEN.
    const t = p.token;
    tryUntil(
      "jump.yml to take a dispatch",
      () =>
        call("POST", `repos/${repo}/actions/workflows/jump.yml/dispatches`, {
          ref: BASE,
          inputs: { pr: String(t.number), id: t.id, head: t.head },
        }).status < 300
          ? true
          : undefined,
      6,
    );
    const said = tryUntil(
      `the Jump workflow's comment on #${t.number}`,
      () =>
        (
          must(
            call(
              "GET",
              `repos/${repo}/issues/${t.number}/comments`,
              undefined,
              false,
            ),
            "comments",
          ) as { body: string; user: { login: string } }[]
        ).find((c) => c.body.startsWith("viewerPermission:")),
      // Hosted runners in the organization can queue for many minutes.
      180,
    );
    record(
      `GET repos/${repo}/issues/${t.number}/comments (the Jump workflow's answers)`,
      said ? `${said.user.login}: ${said.body}` : "no comment",
    );
    const tMoved = moves(t.number, tokenPosition(said?.body ?? ""), Date.now());
    const afterToken = showQueue("after the GITHUB_TOKEN jump");
    // An event a GITHUB_TOKEN causes starts no workflow, so its entry may
    // get no CI and hold every entry behind it until the timeout.
    const tSha = tryUntil(
      `#${t.number}'s queued commit`,
      () => at(entries(), t.number)?.headCommit?.oid,
      24,
    );
    const tRuns = tSha
      ? (tryUntil(
          `merge_group runs on #${t.number}'s queued commit`,
          () => {
            const r = groupRuns().filter((r) => r.head_sha === tSha);
            return r.length ? r : undefined;
          },
          24,
        ) ?? [])
      : [];
    record(
      `GET repos/${repo}/actions/runs?event=merge_group (on #${t.number}'s queued commit ${short(tSha)})`,
      tRuns.map((r) => `${r.name} ${r.status}/${r.conclusion}`).join("\n") ||
        "no run",
    );
    if (at(entries(), t.number) && !tRuns.length) dequeue(t);

    // Let the queue land, so the base's log shows the order.
    land();
    for (const x of [one, two, three, j, t]) showPr(x.number, "at the end");

    const jumpEntry = at(afterJump, j.number);
    answers.push(
      `- Where \`enqueuePullRequest\` with \`jump\` puts a PR not in the queue, and which entries get a new \`headCommit\` and \`merge_group\` run: #${j.number} answered ${answer(jumped)}, ${took(jMoved)}, and showed at ${where(afterJump, j.number)} ahead of #${one.number}, #${two.number} and #${three.number}. ${moved.length} of ${before.length} waiting entries got a new \`headCommit\` (${moved.map((n) => `#${n}`).join(", ") || "none"}): ${fresh.map((f) => `#${f.n} ${short(f.sha)} ran ${ran(f.sha)}`).join("; ") || "no new commit"}. ${jumpEntry?.headCommit ? `#${j.number}'s queued commit ${short(jumpEntry.headCommit.oid)} has parent ${short(jumpEntry.headCommit.parents.nodes[0]?.oid)}.` : ""}`,
      `- GitHub's answer to \`jump\` for a PR already in the queue: ${answer(already)} (HTTP ${already.status}); #${two.number} then read ${twoAt}.`,
      `- Where \`dequeuePullRequest\` and then \`enqueuePullRequest\` with \`jump\` put a queued PR, how long the new position takes to show, and whether auto-merge is still on after the dequeue: before the dequeue, auto-merge with the status pending left #${three.number} ${armed.isInMergeQueue ? "in" : "out of"} the queue with auto-merge ${armed.autoMergeRequest ? "on" : "off"}, and once it entered auto-merge read ${entered.autoMergeRequest ? "on" : "off"}. The dequeue answered ${answer(dq)}; right after it #${three.number} was ${out.isInMergeQueue ? "still in" : "out of"} the queue with auto-merge ${out.autoMergeRequest ? `still on (enabled ${out.autoMergeRequest.enabledAt})` : "off"}. The jump answered ${answer(rejump)}, and #${three.number} ${took(shown)}; it then read ${where(afterRejump, three.number)}, auto-merge ${back.autoMergeRequest ? "on" : "off"}.`,
      `- What \`MergeQueueEntry.jump\` reads after each jump: after #${j.number}'s jump, ${afterJump.map((e) => `#${e.pullRequest.number} ${e.jump}`).join(", ")}; after #${three.number}'s, ${afterRejump.map((e) => `#${e.pullRequest.number} ${e.jump}`).join(", ")}; after the GITHUB_TOKEN's, ${afterToken.map((e) => `#${e.pullRequest.number} ${e.jump}`).join(", ") || "no entries"}.`,
      `- GitHub's answer to \`jump\` with an \`expectedHeadOid\` that isn't the head: ${answer(wrong)} (HTTP ${wrong.status}); #${w.number} ${wState.isInMergeQueue ? "entered" : "stayed out of"} the queue.`,
      `- GitHub's answer to \`jump\` from the \`GITHUB_TOKEN\` of a workflow in that repository, and the \`viewerPermission\` it reads: ${said ? scrub(said.body.replace(/\s+/g, " "), [dir]) : "the workflow left no comment"}; #${t.number} ${took(tMoved)} from when the comment showed, then read ${where(afterToken, t.number)}. Its queued commit ${short(tSha)} got ${tRuns.length ? tRuns.map((r) => r.name).join(" and ") : "no `merge_group` run in 2 minutes, so the run dequeued it to let the queue land"}. The script's own login reads \`viewerPermission\` ${viewer}.`,
    );
  };

  /** Seconds until `read` is true, read every 2 seconds for up to `max`. */
  const secondsUntil = (read: () => boolean, max = 180) => {
    const from = Date.now();
    while (Date.now() - from < max * 1000) {
      if (read()) return Math.round((Date.now() - from) / 1000);
      pause(2000);
    }
  };
  /** Records each change in the counts, with the seconds since `from`. */
  const tally = (label: string) => {
    const from = Date.now();
    const reads: ReturnType<typeof counts>[] = [];
    const lines: string[] = [];
    const take = (all: Listed[], runs = groupRuns()) => {
      const c = counts(all, runs);
      const text = `${c.built} built, ${c.unbuilt} unbuilt, ${c.running} CI runs in progress, ${c.waiting} waiting for a runner`;
      if (lines.at(-1)?.endsWith(text) !== true)
        lines.push(`+${Math.round((Date.now() - from) / 1000)}s ${text}`);
      reads.push(c);
    };
    const done = () => {
      record(
        `counts at each change, every 5 seconds (${label})`,
        lines.join("\n"),
      );
      return { ...peak(reads), reads: reads.length };
    };
    return { take, done };
  };
  const peaks = (c: ReturnType<typeof peak> & { reads: number }) =>
    `at most ${c.built} entries with a \`headCommit\` and ${c.unbuilt} without, ${c.running} CI \`merge_group\` runs in progress and ${c.waiting} waiting for a runner (${c.busy} not completed) at once, over ${c.reads} reads`;

  /** MQ23.1: a held auto-merge, unbuilt entries and build counts. */
  const caps = (
    p: Record<string, Pr>,
    settings: { allow_auto_merge: boolean },
    ruleset: number,
  ) => {
    const [held, second, third] = [p.held, p.second, p.third];
    autoMerge(settings);

    // Q: auto-merge on, CI passed and the required status pending.
    status(held.head, "pending");
    const armed = arm(held);
    pause(30000);
    const out = showPr(
      held.number,
      `30 seconds after auto-merge, CI passed and ${REQUIRED} pending`,
    );
    const posted = status(held.head, "success") as { created_at: string };
    const after = secondsUntil(() => pr(held.number).isInMergeQueue);
    const into = showPr(held.number, `after ${REQUIRED} passed on its head`);
    const added = into.timelineItems.nodes.find(
      (e) => e.__typename === "AddedToMergeQueueEvent",
    );
    const server = added
      ? Math.round(
          (Date.parse(added.createdAt) - Date.parse(posted.created_at)) / 1000,
        )
      : undefined;
    // The questions behind it need the entry, whatever auto-merge did.
    if (after === undefined) enqueue(held);
    entry(held.number);

    // Q: what the open PR read's mergeQueueEntry reads for an unbuilt entry.
    enqueue(second);
    enqueue(third);
    until(
      "three entries",
      () => (entries().length >= 3 ? true : undefined),
      24,
    );
    pause(10000);
    const listed = showQueue("with three entries, max_entries_to_build 1");
    const open = must(graphql(OPEN, { owner: ORG, name }), "open PRs").data
      .repository.pullRequests.nodes as {
      number: number;
      isInMergeQueue: boolean;
      autoMergeRequest: { enabledAt: string } | null;
      mergeQueueEntry: {
        position: number;
        state: string;
        headCommit: { oid: string } | null;
      } | null;
    }[];
    const read = (n: number) => {
      const e = open.find((o) => o.number === n)?.mergeQueueEntry;
      return e
        ? `position ${e.position} state ${e.state} headCommit ${short(e.headCommit?.oid)}`
        : "null";
    };
    record(
      `graphql pullRequests(states: OPEN) mergeQueueEntry (the open PR read)`,
      open
        .filter((o) => Object.values(p).some((x) => x.number === o.number))
        .map(
          (o) =>
            `#${o.number} isInMergeQueue ${o.isInMergeQueue} autoMergeRequest ${o.autoMergeRequest ? "on" : "null"} mergeQueueEntry ${read(o.number)}`,
        )
        .join("\n"),
    );
    const unbuilt = listed.filter((e) => !e.headCommit);

    // Q: how many entries build at once, with #held's status held for two
    // minutes while its queued commit builds, then while the three land.
    const one = tally("max_entries_to_build 1, three entries");
    for (let i = 0; i < 24; i++) {
      one.take(entries());
      pause(5000);
    }
    land(undefined, (all) => one.take(all));
    const first = one.done();
    for (const x of [held, second, third]) showPr(x.number, "at the end");

    // Q: does a merge_group run keep running after GitHub removes the
    // entry ahead and rebuilds the ref it ran on?
    must(
      call(
        "PUT",
        `repos/${repo}/rulesets/${ruleset}`,
        rules(false, HOLD, 2),
        `PUT repos/${repo}/rulesets/${ruleset} max_entries_to_build 2`,
      ),
      "ruleset",
    );
    const [f, n, l] = [p.fails, p.next, p.last];
    const passed = new Set<string>();
    const two = tally("max_entries_to_build 2, the first entry fails");
    const pass = (all: Listed[], runs?: Run[]) => {
      two.take(all, runs);
      for (const e of all)
        if (e.headCommit && !passed.has(e.headCommit.oid)) {
          passed.add(e.headCommit.oid);
          status(e.headCommit.oid, "success");
        }
    };
    for (const x of [f, n, l]) enqueue(x);
    const built = until(
      `#${f.number} and #${n.number} to build`,
      () => {
        const all = entries();
        pass(all);
        return at(all, f.number)?.headCommit && at(all, n.number)?.headCommit
          ? all
          : undefined;
      },
      60,
    );
    showQueue("with #fails and #next built, max_entries_to_build 2");
    const old = at(built, n.number)?.headCommit?.oid ?? "";
    const run = until(
      `CI on #${n.number}'s first queued commit`,
      () => groupRuns().find((r) => r.name === "CI" && r.head_sha === old),
      60,
    );
    const from = Date.now();
    const at2 = () => Math.round((Date.now() - from) / 1000);
    const seen: {
      removed?: number;
      rebuilt?: number;
      fresh?: string;
      then?: string;
      refs?: string;
      done?: number;
      end?: string;
    } = {};
    tryUntil(
      `#${n.number}'s first run to finish after the rebuild`,
      () => {
        const all = entries();
        const runs = groupRuns();
        pass(all, runs);
        const r = runs.find((x) => x.id === run.id);
        const e = at(all, n.number);
        if (seen.removed === undefined && !at(all, f.number))
          seen.removed = at2();
        if (
          seen.rebuilt === undefined &&
          e?.headCommit &&
          e.headCommit.oid !== old
        ) {
          seen.rebuilt = at2();
          seen.fresh = e.headCommit.oid;
          seen.then = r ? `${r.status}/${r.conclusion}` : "not listed";
          seen.refs = (
            call(
              "GET",
              `repos/${repo}/git/matching-refs/heads/gh-readonly-queue/${BASE}/`,
            ).body as { ref: string }[]
          )
            .map((x) => {
              const q = queueRef(x.ref);
              return q ? `pr-${q.number}-${short(q.sha)}` : x.ref;
            })
            .join(", ");
        }
        if (seen.done === undefined && r?.status === "completed") {
          seen.done = at2();
          seen.end = r.conclusion ?? "none";
        }
        return seen.done !== undefined && (seen.rebuilt !== undefined || !e)
          ? true
          : undefined;
      },
      120,
    );
    const final = call(
      "GET",
      `repos/${repo}/actions/runs/${run.id}`,
      undefined,
      false,
    ).body;
    record(
      `GET repos/${repo}/actions/runs/${run.id} (#${n.number}'s first CI run)`,
      `${final?.status}/${final?.conclusion} on ${final?.head_branch} ${short(final?.head_sha)}, started ${final?.run_started_at}, updated ${final?.updated_at}`,
    );
    land(passed, (all) => pass(all));
    const second2 = two.done();
    const gone = removal(f.number);
    for (const x of [f, n, l]) showPr(x.number, "at the end");

    answers.push(
      `- Whether a PR with auto-merge on, its CI passed and the required status \`pending\`, stays out of the queue, and how many seconds after the status turns \`success\` GitHub adds it: ${yes(
        !out.isInMergeQueue && !out.mergeQueueEntry,
        `\`enablePullRequestAutoMerge\` answered HTTP ${armed.status} ${answer(armed)}; 30 seconds later #${held.number} read isInMergeQueue ${out.isInMergeQueue}, mergeQueueEntry ${out.mergeQueueEntry ? `${out.mergeQueueEntry.position} ${out.mergeQueueEntry.state}` : "null"}, auto-merge ${out.autoMergeRequest ? "on" : "off"}. After \`${REQUIRED}\` turned \`success\`, ${after === undefined ? "GitHub didn't add it in 180 seconds, so the run enqueued it" : `the PR read showed it in the queue after ${after} seconds (read every 2 seconds)`}; its AddedToMergeQueueEvent came ${server === undefined ? "never" : `${server} seconds`} after the status's \`created_at\`, by ${added?.actor?.login ?? "null"}`,
      )}.`,
      `- What the open PR read's \`mergeQueueEntry\` reads for an entry GitHub hasn't built yet: ${
        unbuilt.length
          ? unbuilt
              .map(
                (e) =>
                  `#${e.pullRequest.number} (the queue listed it ${e.state} at position ${e.position} with no \`headCommit\`) read \`${read(e.pullRequest.number)}\``,
              )
              .join("; ")
          : `every entry was built, so none was unbuilt: ${listed.map((e) => `#${e.pullRequest.number} ${read(e.pullRequest.number)}`).join("; ")}`
      }. Avoozl's open PR read asks for \`position\` and \`state\`.`,
      `- How many entries have a \`headCommit\` and how many \`merge_group\` runs are in progress at once with three entries, \`max_entries_to_build\` 1: ${peaks(first)}.`,
      `- Whether a \`merge_group\` run keeps running after GitHub removes the entry ahead and rebuilds the ref it ran on, \`max_entries_to_build\` 2 with a failing check on the first entry: ${yes(
        seen.rebuilt !== undefined &&
          (seen.done ?? 0) > seen.rebuilt &&
          seen.end !== "cancelled",
        `#${n.number}'s first CI run ${run.id} on ${short(old)} (group with #${f.number}); #${f.number} left the queue ${seen.removed === undefined ? "never" : `${seen.removed} seconds`} after that run was listed, reason \`${gone?.reason ?? "none"}\`; GitHub rebuilt #${n.number} as ${short(seen.fresh)} ${seen.rebuilt === undefined ? "never" : `at ${seen.rebuilt} seconds`}, when the first run read ${seen.then ?? "unseen"}; the queue refs then were ${seen.refs || "none"}; the first run completed at ${seen.done ?? "never"} seconds as \`${seen.end ?? "none"}\`. Over this step: ${peaks(second2)}`,
      )}.`,
    );
  };

  /** The base's head, fetched. */
  const tip = () => {
    git("fetch", "--quiet", "origin");
    return git("rev-parse", `origin/${BASE}`);
  };
  /** The commits that landed on the base since `from`, oldest first. */
  const landedSince = (from: string, label: string) => {
    const to = tip();
    const lines = git(
      "log",
      "--reverse",
      "--format=%h %p | %s",
      `${from}..${to}`,
    );
    record(`git log ${short(from)}..origin/${BASE} (${label})`, lines);
    const list = lines ? lines.split("\n") : [];
    const merges = list.filter((l) => l.split(" | ")[0].split(" ").length > 2);
    return `${list.length} commit${list.length === 1 ? "" : "s"} (${merges.length} with two parents): ${list.map((l) => `\`${l}\``).join(", ") || "none"}`;
  };
  const branchLeft = (branch: string) =>
    call(
      "GET",
      `repos/${repo}/git/ref/heads/${branch}`,
      undefined,
      `GET repos/${repo}/git/ref/heads/${branch}`,
    ).status === 200;
  /**
   * Adds `p` to the queue, passes the required status on each queued commit
   * and waits for the queue to empty; returns the PR's end state and the
   * commits that landed.
   */
  const through = (q: Pr, label: string) => {
    const from = tip();
    const added = enqueue(q);
    land();
    const done = showPr(q.number, `after the queue (${label})`);
    const gone = done.merged ? undefined : removal(q.number);
    return {
      added,
      done,
      gone,
      landed: landedSince(from, label),
      says: `\`enqueuePullRequest\` answered HTTP ${added.status} ${answer(added)}; #${q.number} ${done.merged ? `merged as ${short(done.mergeCommit?.oid)} (${done.mergeCommit?.parents.totalCount} parent)` : `didn't merge${gone ? `, removed with reason \`${gone.reason}\`` : ""}`}`,
    };
  };
  /** Runs one question, so a failed one still lets the others run. */
  const ask = (question: string, run: () => string) => {
    try {
      answers.push(`- ${question}: ${scrub(run(), [dir])}.`);
    } catch (e) {
      answers.push(
        `- ${question}: the step stopped: ${scrub((e as Error).message, [dir])}.`,
      );
      for (const e of entries()) dequeueId(e.pullRequest.number);
    }
  };

  /** MQ26.1: rebase queues, and a train landed through each method. */
  const trains = (p: Record<string, Pr>, ruleset: number) => {
    ask(
      "Whether a queue whose `merge_method` is `rebase` lands a PR whose head holds a merge of the base into its branch, and which commits land on the base",
      () => {
        const r = through(p.based, "#based, rebase queue");
        return `${r.done.merged ? "yes" : "no"}: #${p.based.number}'s head ${short(p.based.head)} merged \`${BASE}\` in with \`--no-ff\`; ${r.says}. Landed: ${r.landed}`;
      },
    );
    ask(
      "The same for a head that holds commits whose changes already landed on the base as rebased copies",
      () => {
        const e = through(p.early, "#early, rebase queue");
        const c = through(p.copies, "#copies, rebase queue");
        tip();
        const twice = git("log", "--format=%s", `origin/${BASE}`)
          .split("\n")
          .filter((s) => s === "Add early").length;
        return `${c.done.merged ? "yes" : "no"}: #${p.early.number} landed first (${e.says}; ${e.landed}). #${p.copies.number}'s head ${short(p.copies.head)} holds #${p.early.number}'s original commit ${short(p.early.head)} and one more; ${c.says}. Landed: ${c.landed}. \`${BASE}\` holds ${twice} commit${twice === 1 ? "" : "s"} titled "Add early"`;
      },
    );
    for (const m of TRAIN_METHODS) {
      const low = m.toLowerCase();
      ask(
        `For a PR whose head merges the heads of two other open PRs, landed through a \`${low}\` queue, whether GitHub marks each of the two PRs merged, what their \`mergedBy\` and \`mergeCommit\` read, and whether GitHub deletes their branches`,
        () => {
          must(
            call(
              "PUT",
              `repos/${repo}/rulesets/${ruleset}`,
              rules(false, 10, 5, m),
              `PUT repos/${repo}/rulesets/${ruleset} merge_method ${m}`,
            ),
            "ruleset",
          );
          const [a, b] = [p[`${low}-a`], p[`${low}-b`]];
          const branch = `mq-proof/${id}/train-${low}`;
          git("checkout", "--quiet", "-b", branch, a.head);
          git(
            "merge",
            "--quiet",
            "--no-ff",
            "-m",
            `Merge #${b.number} into the ${low} train`,
            b.head,
          );
          const head = git("rev-parse", "HEAD");
          git("push", "--quiet", "origin", branch);
          const made = must(
            call("POST", `repos/${repo}/pulls`, {
              title: `Land ${low} lanes`,
              head: branch,
              base: BASE,
              body: `Merge queue proof ${id}: lanes #${a.number} and #${b.number}.`,
            }),
            "train PR",
          );
          const t: Pr = { number: made.number, id: made.node_id, branch, head };
          record(`check run test on #${t.number} ${short(head)}`, ci(head));
          status(head, "success");
          const r = through(t, `the ${low} train #${t.number}`);
          pause(15000);
          const lanes = [a, b].map((x) => {
            const s = showPr(x.number, `after the ${low} train`);
            return `#${x.number} state ${s.state}, merged ${s.merged}, mergedBy ${s.mergedBy?.login ?? "null"}, mergeCommit ${s.mergeCommit ? `${short(s.mergeCommit.oid)} (${s.mergeCommit.parents.totalCount} parent)` : "null"}, branch ${branchLeft(x.branch) ? "kept" : "deleted"}`;
          });
          return `train #${t.number} at ${short(head)} merges #${a.number}'s ${short(a.head)} and #${b.number}'s ${short(b.head)}; ${r.says}, mergedBy ${r.done.mergedBy?.login ?? "null"}, train branch ${branchLeft(branch) ? "kept" : "deleted"}. Lanes: ${lanes.join("; ")}. Landed: ${r.landed}. The repository's \`delete_branch_on_merge\` is on`;
        },
      );
    }
  };

  let created = false;
  let stopped: string | undefined;
  let deleted = "";
  try {
    const made = call("POST", `orgs/${ORG}/repos`, {
      name,
      private: false,
      auto_init: true,
      description: `${MARK} ${id}; archived when the run ends.`,
      has_issues: false,
      has_projects: false,
      has_wiki: false,
    });
    if (made.status === 422) {
      // A run that stopped before its delete leaves its repository; a
      // rerun reuses it only when this script made it.
      const old = call("GET", `repos/${repo}`).body;
      if (!ours(old))
        throw Error(`${repo} exists and this script didn't create it.`);
      created = true;
      if (old.archived)
        must(call("PATCH", `repos/${repo}`, { archived: false }), "unarchive");
      for (const e of entries())
        if (e.pullRequest.number) dequeueId(e.pullRequest.number);
      const sets = must(call("GET", `repos/${repo}/rulesets`), "rulesets") as {
        id: number;
        name: string;
      }[];
      for (const r of sets.filter((r) => r.name === RULESET))
        call("DELETE", `repos/${repo}/rulesets/${r.id}`);
    } else must(made, "create");
    created = true;
    git("clone", "--quiet", `https://github.com/${repo}.git`, ".");
    git("config", "--local", "credential.helper", "");
    git(
      "config",
      "--local",
      "--add",
      "credential.helper",
      "!gh auth git-credential",
    );
    mkdirSync(join(dir, ".github/workflows"), { recursive: true });
    writeFileSync(
      join(dir, ".github/workflows/ci.yml"),
      mode === "cap" ? CAP_CI : CI,
    );
    writeFileSync(join(dir, ".github/workflows/hop.yml"), HOP);
    writeFileSync(join(dir, ".github/workflows/caller.yml"), CALLER);
    if (jump) writeFileSync(join(dir, ".github/workflows/jump.yml"), JUMP);
    git("add", ".github");
    if (git("status", "--porcelain")) {
      git("commit", "--quiet", "-m", "Add CI, the hop and its caller");
      git("push", "--quiet", "origin", `HEAD:${BASE}`);
    }
    start.sha = git("rev-parse", "HEAD");
    record(`git push origin HEAD:${BASE}`, `${BASE} at ${short(start.sha)}`);
    const settings = call("GET", `repos/${repo}`, undefined, false).body;
    record(
      `GET repos/${repo}`,
      `private ${settings.private} allow_auto_merge ${settings.allow_auto_merge} allow_squash_merge ${settings.allow_squash_merge} allow_merge_commit ${settings.allow_merge_commit} allow_rebase_merge ${settings.allow_rebase_merge} delete_branch_on_merge ${settings.delete_branch_on_merge}`,
    );

    // Every PR opens from the same base commit, then the base moves, so
    // each is behind.
    const tags = TAGS_OF[mode];
    const p: Record<string, Pr> = {};
    // #copies holds #early's commit, so it opens from #early's head.
    for (const t of tags)
      p[t] = open(t, t === "fail", t === "copies" ? p.early.head : start.sha);
    git("checkout", "--quiet", "-b", "move", start.sha);
    commit(`moved-${id}.txt`, "moved\n", `Move ${BASE}`);
    git("push", "--quiet", "origin", `HEAD:${BASE}`);
    record(`git push origin HEAD:${BASE}`, `${BASE} moved past every PR`);
    if (mode === "trains") {
      // MQ26.1's first question: a head that merged the base in.
      const b = p.based;
      git("checkout", "--quiet", b.branch);
      git(
        "merge",
        "--quiet",
        "--no-ff",
        "-m",
        `Merge ${BASE} into based`,
        "move",
      );
      b.head = git("rev-parse", "HEAD");
      git("push", "--quiet", "origin", b.branch);
      record(
        `git merge --no-ff ${BASE} && git push origin ${b.branch}`,
        `#${b.number} head ${short(b.head)}, a merge of ${short(start.sha)}'s branch and ${BASE}`,
      );
      must(
        call("PATCH", `repos/${repo}`, { delete_branch_on_merge: true }),
        "delete_branch_on_merge",
      );
    }
    const ruleset = must(
      call(
        "POST",
        `repos/${repo}/rulesets`,
        mode === "queue"
          ? rules(false)
          : mode === "trains"
            ? rules(false, 10, 5, "REBASE")
            : rules(false, HOLD, mode === "cap" ? 1 : 5),
      ),
      "ruleset",
    ).id as number;
    const read = call("GET", `repos/${repo}/rules/branches/${BASE}`).body as {
      type: string;
      parameters?: object;
    }[];
    const queueRule = read.find((r) => r.type === "merge_queue");

    // Required checks on each head: CI everywhere, the status on all but
    // the auto-merge PR, which waits on it.
    for (const t of tags) {
      const result = ci(p[t].head);
      record(`check run test on #${p[t].number} ${short(p[t].head)}`, result);
      if (t !== { queue: "auto", jump: "third", cap: "held", trains: "" }[mode])
        status(p[t].head, "success");
    }

    if (jump) jumps(p, settings);
    else if (mode === "cap") caps(p, settings, ruleset);
    else if (mode === "trains") trains(p, ruleset);
    else {
      // Q: a behind PR with passing checks enters through merge-async, and a
      // commit status on its queued commit holds and releases the merge.
      const q = p.queue;
      const queued = mergeAsync(q.number, q.head);
      const qEntry = entry(q.number);
      showQueue(`after merge-async on #${q.number}`);
      const refs = call(
        "GET",
        `repos/${repo}/git/matching-refs/heads/gh-readonly-queue/${BASE}/`,
      ).body as { ref: string; object: { sha: string } }[];
      const ref = refs
        .map((r) => ({ ...r, parsed: queueRef(r.ref) }))
        .find((r) => r.parsed?.number === q.number);
      status(qEntry.headCommit.oid, "pending");
      const queuedCi = ci(qEntry.headCommit.oid);
      pause(45000);
      const held = showPr(
        q.number,
        "45 seconds after CI passed with the status pending",
      );
      status(qEntry.headCommit.oid, "success");
      merged(q.number);
      const qDone = showPr(q.number, "after the status passed");
      answers.push(
        `- A behind PR with passing checks enters the queue without a strict rule: ${yes(
          queued.result?.status === "enqueued" && !!qEntry,
          `#${q.number} was behind \`${BASE}\`; \`merge-async\` answered HTTP ${queued.first.status} and its result was \`${queued.result?.status}\`, and the entry showed at position ${qEntry.position}, ${qEntry.state}`,
        )}.`,
        `- \`merge-async\` with \`merge_action\` \`merge_queue\` answers \`enqueued\`: ${yes(
          queued.result?.status === "enqueued",
          `first answer HTTP ${queued.first.status} ${summarize(queued.first.body)}, result ${summarize(queued.result)}`,
        )}.`,
        `- A commit status on the queued commit holds and releases the merge: ${yes(
          !held.merged && qDone.merged,
          `with \`${REQUIRED}\` pending on ${short(qEntry.headCommit.oid)} and CI ${queuedCi} there, #${q.number} was still unmerged 45 seconds later (entry ${held.mergeQueueEntry?.state}); it merged after the status passed`,
        )}.`,
        `- \`MergeQueueEntry.headCommit\` is the queued commit, and the \`gh-readonly-queue/${BASE}/\` ref names the PR: ${yes(
          !!ref &&
            ref.object.sha === qEntry.headCommit.oid &&
            ref.parsed?.number === q.number,
          `the entry's headCommit was ${short(qEntry.headCommit.oid)} on base ${short(qEntry.baseCommit?.oid)}; the queue ref was ${scrub(ref?.ref ?? "missing", [])} at ${short(ref?.object.sha)}, so its name's SHA is the ${ref?.parsed?.sha === qEntry.baseCommit?.oid ? "base commit" : ref?.parsed?.sha === qEntry.headCommit.oid ? "queued commit" : "neither commit"}`,
        )}.`,
        `- The PR's merge commit equals the queued commit, for one PR: ${yes(
          qDone.mergeCommit?.oid === qEntry.headCommit.oid,
          `#${q.number}'s mergeCommit was ${short(qDone.mergeCommit?.oid)} with ${qDone.mergeCommit?.parents.totalCount} parent, the queued commit ${short(qEntry.headCommit.oid)}`,
        )}.`,
      );
      const enqueuer = qDone.timelineItems.nodes.find(
        (e) => e.__typename === "AddedToMergeQueueEvent",
      )?.enqueuer?.login;

      // Q: auto-merge on a PR whose checks are pending, with a merge method
      // the queue doesn't use and the repository's auto-merge off.
      const a = p.auto;
      const arm = () =>
        mutate(
          `graphql enablePullRequestAutoMerge #${a.number} mergeMethod MERGE`,
          `mutation($id: ID!) { enablePullRequestAutoMerge(input: { pullRequestId: $id, mergeMethod: MERGE }) { pullRequest { isInMergeQueue autoMergeRequest { enabledAt mergeMethod } } } }`,
          { id: a.id },
        );
      const refused = settings.allow_auto_merge ? undefined : arm();
      if (refused)
        must(
          call("PATCH", `repos/${repo}`, { allow_auto_merge: true }),
          "auto-merge setting",
        );
      const armed = arm();
      pause(20000);
      const waiting = showPr(
        a.number,
        "20 seconds after auto-merge, status unset",
      );
      status(a.head, "success");
      let aEntry: Entry | undefined;
      try {
        aEntry = entry(a.number);
      } catch (e) {
        record(`wait for #${a.number} in the queue`, (e as Error).message);
      }
      showQueue(`after #${a.number}'s status passed`);
      if (aEntry) {
        status(aEntry.headCommit.oid, "success");
        merged(a.number);
      }
      const aDone = showPr(a.number, "after its queued commit passed");
      answers.push(
        `- \`enablePullRequestAutoMerge\` on a PR whose checks are pending adds it once they pass, and ignores \`mergeMethod\`: ${yes(
          !armed.body?.errors &&
            !waiting.isInMergeQueue &&
            aDone.merged &&
            aDone.mergeCommit?.parents.totalCount === 1,
          `${refused ? `with the repository's \`allow_auto_merge\` off the call answered ${summarize(refused.body?.errors ?? refused.body?.data)}; with it on, ` : ""}the call answered HTTP ${armed.status} ${summarize(armed.body?.errors ?? armed.body?.data)}; before the status passed #${a.number} was ${waiting.isInMergeQueue ? "in" : "not in"} the queue, then it ${aEntry ? `entered at position ${aEntry.position}` : "never entered"}, and it merged as ${short(aDone.mergeCommit?.oid)} with ${aDone.mergeCommit?.parents.totalCount} parent although the request named \`MERGE\``,
        )}.`,
      );

      // Q: merge-async on a PR whose required check failed.
      const f = p.fail;
      const failed = mergeAsync(f.number, f.head);
      const fState = showPr(f.number, "after merge-async with CI failed");
      answers.push(
        `- What \`merge-async\` answers for a PR whose required checks fail: HTTP ${failed.first.status} ${summarize(failed.first.body)}, result ${summarize(failed.result)}; #${f.number} ${fState.isInMergeQueue ? "entered" : "stayed out of"} the queue.`,
      );

      // Q: a push to a queued PR removes it.
      const pu = p.push;
      const pushed = enqueue(pu);
      entry(pu.number);
      git("checkout", "--quiet", pu.branch);
      const newHead = commit(`push-${id}.txt`, "more\n", "Push to a queued PR");
      const push = spawnSync("git", ["push", "--quiet", "origin", pu.branch], {
        cwd: dir,
        encoding: "utf8",
      });
      const pushRefused = push.status !== 0;
      record(
        `git push origin ${pu.branch} (while queued)`,
        pushRefused ? `refused: ${push.stderr}` : `head ${short(newHead)}`,
      );
      const puLeft = pushRefused ? false : left(pu.number);
      const puGone = puLeft ? removal(pu.number) : undefined;
      showPr(pu.number, "after the push");
      // A PR the push left in the queue would hold the entries behind it.
      let afterDequeue = "";
      if (!puLeft) {
        dequeue(pu);
        left(pu.number);
        if (pushRefused) {
          const again = spawnSync(
            "git",
            ["push", "--quiet", "origin", pu.branch],
            {
              cwd: dir,
              encoding: "utf8",
            },
          );
          afterDequeue =
            again.status === 0 ? "accepted" : `refused: ${again.stderr}`;
          record(
            `git push origin ${pu.branch} (after the dequeue)`,
            afterDequeue,
          );
        }
      }

      // Q: dequeuePullRequest removes it.
      const d = p.dequeue;
      enqueue(d);
      entry(d.number);
      const dq = dequeue(d);
      left(d.number);
      const dGone = removal(d.number);
      showPr(d.number, "after the dequeue");
      answers.push(
        `- A push to a queued PR removes it: ${yes(
          puLeft,
          pushRefused
            ? `\`enqueuePullRequest\` answered HTTP ${pushed.status}; GitHub refused the push to #${pu.number}'s branch while it was queued (${clip(push.stderr, 3).replace(/\s+/g, " ")}), and after a dequeue the same push was ${afterDequeue}`
            : `\`enqueuePullRequest\` answered HTTP ${pushed.status}; two minutes after the push to ${short(newHead)} #${pu.number} ${puLeft ? "had left" : "was still in"} the queue, and its RemovedFromMergeQueueEvent reason was \`${puGone?.reason}\` (actor ${puGone?.actor?.login ?? "null"})`,
        )}.`,
        `- \`dequeuePullRequest\` removes it: ${yes(
          !dq.body?.errors && !!dGone,
          `the mutation answered HTTP ${dq.status} ${summarize(dq.body?.errors ?? dq.body?.data)}, and #${d.number}'s removal reason was \`${dGone?.reason}\` (actor ${dGone?.actor?.login ?? "null"})`,
        )}.`,
      );

      // Q: two PRs in one group.
      const [one, two] = [p.one, p.two];
      enqueue(one);
      entry(one.number);
      enqueue(two);
      entry(two.number);
      const e1 = entry(one.number);
      const e2 = entry(two.number);
      showQueue("with two PRs");
      for (const e of [e2, e1]) if (e) ci(e.headCommit.oid);
      // The later commit passes first, so both can merge in one push.
      if (e2) status(e2.headCommit.oid, "success");
      if (e1) status(e1.headCommit.oid, "success");
      merged(one.number);
      merged(two.number);
      const d1 = showPr(one.number, "after the group merged");
      const d2 = showPr(two.number, "after the group merged");
      answers.push(
        `- The PR's merge commit equals the queued commit, for two PRs in one group: ${yes(
          d1.mergeCommit?.oid === e1?.headCommit.oid &&
            d2.mergeCommit?.oid === e2?.headCommit.oid,
          `#${one.number} queued ${short(e1?.headCommit.oid)} merged ${short(d1.mergeCommit?.oid)}; #${two.number} queued ${short(e2?.headCommit.oid)} on parent ${short(e2?.headCommit.parents.nodes[0]?.oid)}, merged ${short(d2.mergeCommit?.oid)}`,
        )}.`,
        `- \`mergedBy\` on a queue merge names the person who added it or a bot: ${scrub(
          `\`mergedBy\` read ${qDone.mergedBy?.login ?? "null"} for #${q.number} (added through \`merge-async\`, enqueuer ${enqueuer ?? "null"}), ${aDone.mergedBy?.login ?? "null"} for #${a.number} (auto-merge), ${d1.mergedBy?.login ?? "null"} and ${d2.mergedBy?.login ?? "null"} for #${one.number} and #${two.number} (\`enqueuePullRequest\`)`,
          [dir],
        )}.`,
      );

      // Q: a behind PR with passing checks under a strict status check rule.
      must(
        call("PUT", `repos/${repo}/rulesets/${ruleset}`, rules(true)),
        "ruleset",
      );
      const s = p.strict;
      const strict = mergeAsync(s.number, s.head);
      let sEntry: Entry | undefined;
      try {
        sEntry = entry(s.number, 12);
      } catch {}
      if (sEntry) {
        ci(sEntry.headCommit.oid);
        status(sEntry.headCommit.oid, "success");
        merged(s.number);
      }
      const sDone = showPr(s.number, "under the strict rule");
      answers.push(
        `- A behind PR with passing checks enters the queue with a strict status check rule: ${yes(
          !!sEntry,
          `\`merge-async\` on behind #${s.number} answered HTTP ${strict.first.status}, result ${summarize(strict.result)}; it ${sEntry ? `entered at position ${sEntry.position} and ${sDone.merged ? "merged" : "did not merge"}` : "never entered"}`,
        )}.`,
      );

      // Q: workflow_run for a merge_group run, and the hop on merge_group.
      const queuedShas = [qEntry, aEntry, e1, e2, sEntry]
        .filter(Boolean)
        .map((e) => (e as Entry).headCommit.oid);
      const callers = () =>
        (
          must(
            call(
              "GET",
              `repos/${repo}/actions/runs?event=workflow_run&per_page=100`,
              undefined,
              false,
            ),
            "runs",
          ).workflow_runs as { display_title: string; head_branch: string }[]
        )
          .map((r) => ({ ...callerTitle(r.display_title), on: r.head_branch }))
          .filter((r) => r.event === "merge_group");
      // A missing caller is an answer, so the wait doesn't stop the run.
      tryUntil(
        "callers for each merge_group run",
        () =>
          groupRuns().every((r) => r.status === "completed") &&
          callers().length >= groupRuns().length
            ? true
            : undefined,
        36,
      );
      const runs = groupRuns();
      const fired = callers();
      record(
        `GET repos/${repo}/actions/runs?event=merge_group`,
        runs
          .map(
            (r) =>
              `${r.name} ${r.event} ${r.status}/${r.conclusion} ${r.head_branch} ${short(r.head_sha)}`,
          )
          .join("\n"),
      );
      record(
        `GET repos/${repo}/actions/runs?event=workflow_run (merge_group callers)`,
        fired
          .map(
            (c) =>
              `caller on ${c.on} for ${c.workflow} ${c.event} ${c.branch} ${short(c.sha)}`,
          )
          .join("\n"),
      );
      const named = fired.filter(
        (c) => queuedShas.includes(c.sha ?? "") && !!queueRef(c.branch ?? ""),
      );
      const hops = runs.filter((r) => r.name === "Hop");
      answers.push(
        `- A \`workflow_run\` fires for a run started by \`merge_group\`, with \`event\`, \`head_branch\` and \`head_sha\` naming the queued commit: ${yes(
          named.length > 0 && fired.every((c) => c.on === BASE),
          `${fired.length} caller runs on \`${BASE}\` for ${runs.length} \`merge_group\` runs; ${named.length} named a queued commit and its \`gh-readonly-queue\` branch, for example ${named[0] ? `\`${named[0].event}\` \`${named[0].branch}\` ${short(named[0].sha)}` : "none"}`,
        )}.`,
        `- The hop-style workflow with \`merge_group\` runs with no secret: ${yes(
          hops.length > 0 && hops.every((r) => r.status === "completed"),
          `${hops.length} Hop runs on \`merge_group\`, concluded ${[...new Set(hops.map((r) => r.conclusion))].join(", ")}, with \`permissions: {}\` and no secret`,
        )}.`,
      );
    }
    git("fetch", "--quiet", "origin");
    report.push(
      `### \`${BASE}\` at the end`,
      "",
      "```text",
      git("log", "--graph", "--format=%h %p | %s", `origin/${BASE}`),
      "```",
      "",
      "### The queue rule as `GET rules/branches` reads it",
      "",
      "```json",
      JSON.stringify(queueRule, null, 2),
      "```",
      "",
    );
  } catch (e) {
    stopped = (e as Error).message;
  } finally {
    rmSync(dir, { recursive: true, force: true });
    // The owner deletes the repository; the run archives it, so nothing
    // more runs there. A failed archive still returns the report.
    if (created)
      try {
        const r = call("PATCH", `repos/${repo}`, { archived: true });
        deleted = `Archived ${repo} (HTTP ${r.status}). The owner deletes it: \`gh repo delete ${repo} --yes\``;
      } catch (e) {
        deleted = `Archiving ${repo} failed: ${(e as Error).message}. Archive it: \`gh api -X PATCH repos/${repo} -F archived=true\``;
      }
  }
  const text = scrub(
    [
      `Throwaway repository: ${repo}, base \`${BASE}\`, run ${id}.`,
      ...(stopped ? ["", `**Run stopped:** ${stopped}`] : []),
      "",
      `### ${PROVES[mode]} answers`,
      "",
      ...answers,
      "",
      ...report,
      "### Commands and GitHub's answers",
      "",
      "```text",
      ...steps,
      "```",
      "",
      deleted || "No repository was created.",
      "",
      `Undo for a run that stopped early: \`gh repo delete ${repo} --yes\``,
    ].join("\n"),
    [dir],
  );
  if (stopped) throw Error(text);
  return text;
}

const argv1 = process.argv[1];
if (
  argv1 &&
  realpathSync(argv1) === realpathSync(fileURLToPath(import.meta.url))
)
  try {
    const { values } = parseArgs({
      options: {
        name: { type: "string" },
        "dry-run": { type: "boolean", default: false },
        jump: { type: "boolean", default: false },
        cap: { type: "boolean", default: false },
        trains: { type: "boolean", default: false },
      },
    });
    if (!values.name || !/^[\w.-]+$/.test(values.name))
      throw Error(`Name the new repository with --name NAME (in ${ORG}).`);
    if ([values.jump, values.cap, values.trains].filter(Boolean).length > 1)
      throw Error("Pick one of --jump, --cap and --trains.");
    const mode: Mode = values.trains
      ? "trains"
      : values.cap
        ? "cap"
        : values.jump
          ? "jump"
          : "queue";
    console.log(
      values["dry-run"]
        ? plan(values.name, mode)
        : proof(values.name, console.error, mode),
    );
  } catch (e) {
    console.error((e as Error).message);
    process.exitCode = 1;
  }
