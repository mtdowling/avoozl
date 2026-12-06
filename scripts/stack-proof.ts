// SK9.1: proves GitHub's stacked PRs live on a scratch repository. It opens
// three stacked PRs with `gh stack`, pushes a commit to the bottom, merges
// the base into the bottom, rebases with `gh stack rebase`, pushes, lands the
// bottom alone with `merge-async` and the rest with `gh stack merge --squash`.
// Two short stacks then try GitHub's auto-merge on a bottom PR and a rule
// that requires up-to-date branches. It prints a Markdown report of each
// command, GitHub's answer, the base's log and the SK9.1 answers.
//
// Install gh stack first: gh extension install github/gh-stack
//
//   node scripts/stack-proof.ts --repo OWNER/SCRATCH
//
// The repository must be private and yours. For the run, the script turns on
// auto-merge and squash merges, lets Actions approve PRs, adds an approval
// workflow to the base if it lacks one, and adds a ruleset on the base. It
// restores the settings and deletes the ruleset when it ends.
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { GitHub } from "../src/github.ts";

export const INSTALL = "gh extension install github/gh-stack";
/** The commit status the proof's ruleset requires besides CI. */
const REQUIRED = "stack-proof/required";
/** GitHub Actions' App ID, which posts the scratch repository's `test` check. */
const ACTIONS = 15368;
const APPROVE = `name: Approve
on:
  workflow_dispatch:
    inputs:
      pr:
        required: true
permissions:
  pull-requests: write
jobs:
  approve:
    runs-on: ubuntu-latest
    steps:
      - run: gh pr review "$PR" --approve --body "Stack proof approval." -R "$GITHUB_REPOSITORY"
        env:
          GH_TOKEN: \${{ github.token }}
          PR: \${{ inputs.pr }}
`;

/** One line of the base's log: `sha parents | subject`. */
export interface LogLine {
  sha: string;
  parents: string[];
  subject: string;
}
export const parseLog = (text: string): LogLine[] =>
  text
    .split("\n")
    .filter(Boolean)
    .map((line) => {
      const [left, ...rest] = line.split(" | ");
      const [sha, ...parents] = left.trim().split(" ");
      return { sha, parents, subject: rest.join(" | ") };
    });
/**
 * Whether the base's new commits, oldest first, end with exactly one squash
 * commit per PR in `numbers`, in that order, each with one parent.
 */
export function squashedInOrder(log: LogLine[], numbers: number[]) {
  const tail = log.slice(-numbers.length);
  return (
    tail.length === numbers.length &&
    numbers.every(
      (n, i) =>
        tail[i].parents.length === 1 && tail[i].subject.endsWith(`(#${n})`),
    ) &&
    log.filter((l) => numbers.some((n) => l.subject.endsWith(`(#${n})`)))
      .length === numbers.length
  );
}
/** Removes local paths and the home folder from text bound for a public PR. */
export const scrub = (text: string, dirs: string[]) =>
  [...dirs, homedir()]
    .filter(Boolean)
    .reduce((t, d) => t.split(d).join("<local>"), text)
    .replace(/([?&]token=)[^"&\s]+/g, "$1<redacted>")
    .replace(/\bgh[opsu]_[A-Za-z0-9]+/g, "<redacted>");

const pause = (ms: number) =>
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

interface Pull {
  number: number;
  html_url: string;
  node_id: string;
  state: string;
  merged: boolean;
  draft: boolean;
  mergeable_state: string;
  head: { ref: string; sha: string };
  base: { ref: string; sha: string };
  [key: string]: unknown;
}
interface Answer {
  status: number;
  // biome-ignore lint/suspicious/noExplicitAny: GitHub's JSON as read.
  body: any;
}

/** Runs SK9.1 on `repo` and returns the report as Markdown. */
export function proof(repo: string, base: string, log = console.error) {
  const hub = new GitHub();
  const id = new Date().toISOString().replace(/\D/g, "").slice(0, 14);
  const dir = mkdtempSync(join(tmpdir(), "avoozl-stack-proof-"));
  const token =
    process.env.GH_TOKEN ||
    execFileSync("gh", ["auth", "token"], { encoding: "utf8" }).trim();
  const report: string[] = [];
  const steps: string[] = [];
  const answers: string[] = [];
  const clip = (text: string, lines = 12) => {
    const all = scrub(text.trim(), [dir, realpathSync(dir)]).split("\n");
    return all.length > lines
      ? [...all.slice(0, lines), `... (${all.length - lines} more lines)`].join(
          "\n",
        )
      : all.join("\n");
  };
  const record = (command: string, answer: string) => {
    steps.push(`$ ${command}`, clip(answer) || "(no output)", "");
    log(`$ ${command}\n${clip(answer, 4)}`);
  };
  /** A command in the clone, recorded with its output. */
  const sh = (cmd: string, args: string[], quiet = false, gitTrace = false) => {
    const r = spawnSync(cmd, args, {
      cwd: dir,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
      env: {
        ...process.env,
        // gh hands its extensions a token of its own choosing, which
        // GitHub's stacks list answered 404 in a live run, so `gh stack`
        // gets the login Avoozl's own calls use.
        GH_TOKEN: token,
        GH_PROMPT_DISABLED: "1",
        GIT_EDITOR: "true",
        NO_COLOR: "1",
        // gh stack's debug output lists each Git command it runs.
        ...(gitTrace ? { GH_DEBUG: "1" } : {}),
      },
      timeout: 300000,
    });
    let text = `${r.stdout ?? ""}${r.stderr ?? ""}`;
    // Keep gh stack's Git commands and its own messages, not its HTTP trace.
    if (gitTrace)
      text = text
        .split("\n")
        .filter(
          (l) =>
            /^\[git (-c \S+ )*(push|rebase|merge|reset|update-ref) /.test(l) ||
            /^[^*<>{}\s"[]/.test(l),
        )
        .join("\n");
    if (r.status !== 0) {
      const why = text || r.error?.message || `exit ${r.status}`;
      record(`${cmd} ${args.join(" ")}`, `failed: ${why}`);
      throw Error(`${cmd} ${args.join(" ")} failed: ${clip(why, 6)}`);
    }
    if (!quiet) record(`${cmd} ${args.join(" ")}`, text);
    return (r.stdout ?? "").trim();
  };
  const git = (...args: string[]) => sh("git", args, true);
  /** A REST or GraphQL call through Avoozl's GitHub layer, with its status. */
  const call = (
    method: string,
    endpoint: string,
    body?: unknown,
    note = true,
  ): Answer => {
    const [r] = hub.exchange([{ method, endpoint, body }]);
    if (r instanceof Error) throw r;
    let parsed: unknown = null;
    try {
      parsed = r.text ? JSON.parse(r.text) : null;
    } catch {
      parsed = r.text;
    }
    if (note) {
      const shown =
        parsed && typeof parsed === "object" && "message" in parsed
          ? JSON.stringify(parsed)
          : summarize(parsed);
      record(
        `${method} ${endpoint}${body === undefined ? "" : ` ${JSON.stringify(body)}`}`,
        `HTTP ${r.status} ${shown}`,
      );
    }
    return { status: r.status, body: parsed };
  };
  const summarize = (v: unknown): string => {
    const text = JSON.stringify(v) ?? "";
    return text.length > 600 ? `${text.slice(0, 600)}...` : text;
  };
  const must = (a: Answer, what: string) => {
    if (a.status >= 300) throw Error(`${what}: HTTP ${a.status}`);
    return a.body;
  };
  const pull = (n: number) =>
    must(
      call("GET", `repos/${repo}/pulls/${n}`, undefined, false),
      "PR",
    ) as Pull;
  const until = <T>(what: string, read: () => T | undefined, tries = 60) => {
    for (let i = 0; i < tries; i++) {
      const v = read();
      if (v !== undefined) return v;
      pause(5000);
    }
    throw Error(`${what} didn't happen in ${tries * 5} seconds.`);
  };
  const MERGE_STATE = `query($owner: String!, $name: String!, $number: Int!) {
    repository(owner: $owner, name: $name) {
      pullRequest(number: $number) {
        number baseRefName headRefOid mergeable mergeStateStatus reviewDecision
      }
    }
  }`;
  const [owner, name] = repo.split("/");
  /** GitHub's merge state of a PR once it has computed it. */
  const state = (n: number) =>
    until(`PR #${n}'s merge state`, () => {
      const p = must(
        call(
          "POST",
          "graphql",
          { query: MERGE_STATE, variables: { owner, name, number: n } },
          false,
        ),
        "merge state",
      ).data.repository.pullRequest;
      return p.mergeStateStatus === "UNKNOWN" ? undefined : p;
    });
  const states = (label: string, numbers: number[]) => {
    // GitHub recomputes merge states a few seconds after a change.
    pause(10000);
    const all = numbers.map((n) => state(n));
    record(
      `graphql mergeStateStatus ${label}`,
      all
        .map(
          (p) =>
            `#${p.number} base ${p.baseRefName} head ${p.headRefOid.slice(0, 9)}: ${p.mergeStateStatus}, ${p.mergeable}, review ${p.reviewDecision}`,
        )
        .join("\n"),
    );
    return all as { number: number; mergeStateStatus: string }[];
  };
  /** Waits for the `test` check run to finish on `sha` and returns its conclusion. */
  const ci = (sha: string) =>
    until(`CI on ${sha.slice(0, 9)}`, () => {
      const runs = must(
        call(
          "GET",
          `repos/${repo}/commits/${sha}/check-runs?check_name=test`,
          undefined,
          false,
        ),
        "check runs",
      ).check_runs as { status: string; conclusion: string }[];
      return runs.find((r) => r.status === "completed")?.conclusion;
    });
  const status = (sha: string, s: "pending" | "success") => {
    const r = call(
      "POST",
      `repos/${repo}/statuses/${sha}`,
      { state: s, context: REQUIRED, description: `Stack proof ${id}` },
      false,
    );
    record(
      `POST repos/${repo}/statuses/${sha.slice(0, 9)} ${REQUIRED} ${s}`,
      `HTTP ${r.status}`,
    );
    must(r, "status");
  };
  const approvals = (n: number) =>
    (
      must(
        call("GET", `repos/${repo}/pulls/${n}/reviews`, undefined, false),
        "reviews",
      ) as { user: { login: string }; state: string; commit_id: string }[]
    ).filter((r) => r.user.login === "github-actions[bot]");
  const approve = (n: number) => {
    const before = approvals(n).length;
    must(
      call("POST", `repos/${repo}/actions/workflows/approve.yml/dispatches`, {
        ref: base,
        inputs: { pr: String(n) },
      }),
      "approval dispatch",
    );
    until(`an approval on #${n}`, () =>
      approvals(n).length > before ? true : undefined,
    );
  };
  /** Readies PRs to merge: CI done, the required status and an approval. */
  const ready = (numbers: number[], skipStatus: number[] = []) => {
    for (const n of numbers) {
      const p = pull(n);
      if (!skipStatus.includes(n)) status(p.head.sha, "success");
      const live = approvals(n).filter((r) => r.state === "APPROVED");
      if (!live.length) approve(n);
      const result = ci(p.head.sha);
      if (result !== "success") throw Error(`CI ${result} on #${n}.`);
    }
  };
  const stackOf = (n: number) =>
    (
      must(call("GET", `repos/${repo}/stacks?pull_request=${n}`), "stacks") as {
        number: number;
        pull_requests: { number: number }[];
      }[]
    )[0];
  const commit = (path: string, text: string, message: string) => {
    writeFileSync(join(dir, path), text);
    git("add", path);
    git("commit", "--quiet", "-m", message);
    return git("rev-parse", "HEAD");
  };
  /** Opens a stack of PRs, one commit each, with `gh stack`; bottom first. */
  const openStack = (tag: string, count: number) => {
    const branches = Array.from(
      { length: count },
      (_, i) => `stack-proof/${id}/${tag}-${i + 1}`,
    );
    git("checkout", "--quiet", base);
    git("merge", "--quiet", "--ff-only", `origin/${base}`);
    sh("gh", ["stack", "init", "--base", base, branches[0]]);
    branches.forEach((b, i) => {
      if (i) sh("gh", ["stack", "add", b]);
      commit(`${b.replace(/\//g, "-")}.txt`, `${b}\n`, `Add ${tag} ${i + 1}`);
    });
    sh("gh", ["stack", "submit", "--auto", "--open"]);
    const numbers = branches.map(
      (b) =>
        (
          must(
            call(
              "GET",
              `repos/${repo}/pulls?head=${owner}:${b}&state=open`,
              undefined,
              false,
            ),
            "PR list",
          ) as Pull[]
        )[0].number,
    );
    return { branches, numbers };
  };
  /** Disables or restores the ruleset so the proof can push to the base. */
  let ruleset: number | undefined;
  const rules = (strict: boolean, enforcement = "active") => ({
    name: `Stack proof ${id}`,
    target: "branch",
    enforcement,
    conditions: { ref_name: { include: [`refs/heads/${base}`], exclude: [] } },
    rules: [
      { type: "non_fast_forward" },
      {
        type: "required_status_checks",
        parameters: {
          strict_required_status_checks_policy: strict,
          required_status_checks: [
            { context: "test", integration_id: ACTIONS },
            { context: REQUIRED },
          ],
        },
      },
      {
        type: "pull_request",
        parameters: {
          required_approving_review_count: 1,
          dismiss_stale_reviews_on_push: true,
          require_code_owner_review: false,
          require_last_push_approval: false,
          required_review_thread_resolution: false,
        },
      },
    ],
  });
  const setRules = (strict: boolean, enforcement = "active") =>
    must(
      call(
        "PUT",
        `repos/${repo}/rulesets/${ruleset}`,
        rules(strict, enforcement),
      ),
      "ruleset",
    );
  const pushBase = (message: string) => {
    git("checkout", "--quiet", base);
    git("merge", "--quiet", "--ff-only", `origin/${base}`);
    commit(`base-${id}-${Date.now()}.txt`, `${message}\n`, message);
    sh("git", ["push", "origin", `HEAD:${base}`]);
    git("fetch", "--quiet", "origin");
  };
  const mergeAsync = (n: number, sha: string) => {
    const first = call("PUT", `repos/${repo}/pulls/${n}/merge-async`, {
      sha,
      merge_method: "squash",
      merge_action: "direct_merge",
    });
    if (first.status !== 202 && first.status !== 409 && first.status !== 200)
      return first.body;
    const uuid = first.body.details?.uuid;
    if (!uuid) return first.body;
    return until(`merge-async ${uuid}`, () => {
      const r = call(
        "GET",
        `repos/${repo}/pulls/${n}/merge-async/${uuid}`,
        undefined,
        false,
      ).body;
      return r.status === "pending" ? undefined : r;
    });
  };
  const yes = (ok: boolean, detail: string) =>
    `${ok ? "yes" : "no"}: ${scrub(detail, [dir])}`;

  const settings = must(
    call("GET", `repos/${repo}`, undefined, false),
    `Reading ${repo}`,
  ) as {
    private: boolean;
    allow_auto_merge: boolean;
    allow_squash_merge: boolean;
    default_branch: string;
  };
  if (settings.private !== true)
    throw Error(`${repo} is public; the proof runs only on a private repo.`);
  const actions = must(
    call("GET", `repos/${repo}/actions/permissions/workflow`, undefined, false),
    "Reading Actions permissions",
  ) as {
    default_workflow_permissions: string;
    can_approve_pull_request_reviews: boolean;
  };
  const opened: number[] = [];
  const branches: string[] = [];
  try {
    sh("gh", ["stack", "--version"]);
    git(...["clone", "--quiet", `https://github.com/${repo}.git`, "."]);
    git("config", "--local", "credential.helper", "");
    git(
      "config",
      "--local",
      "--add",
      "credential.helper",
      "!gh auth git-credential",
    );
    const start = git("rev-parse", `origin/${base}`);

    // Settings for the run.
    must(
      call("PATCH", `repos/${repo}`, {
        allow_auto_merge: true,
        allow_squash_merge: true,
      }),
      "settings",
    );
    must(
      call("PUT", `repos/${repo}/actions/permissions/workflow`, {
        default_workflow_permissions: actions.default_workflow_permissions,
        can_approve_pull_request_reviews: true,
      }),
      "Actions approvals",
    );
    const workflow = call(
      "GET",
      `repos/${repo}/contents/.github/workflows/approve.yml?ref=${base}`,
      undefined,
      false,
    );
    if (workflow.status === 404) {
      must(
        call("PUT", `repos/${repo}/contents/.github/workflows/approve.yml`, {
          message: "Add the stack proof's approval workflow",
          content: Buffer.from(APPROVE).toString("base64"),
          branch: base,
        }),
        "approval workflow",
      );
      git("fetch", "--quiet", "origin");
    }

    // Three stacked PRs.
    const main = openStack("main", 3);
    opened.push(...main.numbers);
    branches.push(...main.branches);
    const [bottom, middle, top] = main.numbers;
    const stack = stackOf(bottom);
    const first = pull(middle);
    const stackFields = Object.keys(first).filter((k) => /stack/i.test(k));
    record(
      `GET repos/${repo}/pulls/${middle} (stack fields)`,
      stackFields.length
        ? stackFields.map((k) => `${k}: ${JSON.stringify(first[k])}`).join("\n")
        : "no field naming a stack",
    );

    // The base moves before the ruleset exists, so the bottom falls behind.
    pushBase(`Move ${base} for stack proof ${id}`);
    ruleset = must(
      call("POST", `repos/${repo}/rulesets`, rules(false)),
      "ruleset",
    ).id as number;

    // Q1: CI and a required status on the middle PR.
    status(first.head.sha, "pending");
    ready([bottom, middle, top], [middle]);
    const middleCi = ci(first.head.sha);
    const pending = states("with the middle's required status pending", [
      middle,
    ])[0];
    status(first.head.sha, "success");
    let passed = states("after CI, statuses and approvals", [
      bottom,
      middle,
      top,
    ]);
    for (let i = 0; i < 6 && passed[1].mergeStateStatus === "BLOCKED"; i++)
      passed = states("after CI, statuses and approvals, again", [
        bottom,
        middle,
        top,
      ]);
    answers.push(
      `- CI and a required status run on the middle PR: ${yes(
        middleCi === "success" && pending.mergeStateStatus === "BLOCKED",
        `the \`test\` check ran on #${middle} (base ${first.base.ref}) and concluded ${middleCi}; with \`${REQUIRED}\` pending the middle's merge state was ${pending.mergeStateStatus}, and ${passed[1].mergeStateStatus} once it passed`,
      )}.`,
    );

    // A commit on the bottom, then a merge update of the bottom from the base.
    git("checkout", "--quiet", main.branches[0]);
    commit(`bottom-${id}.txt`, "fix\n", "Fix the bottom");
    sh("git", ["push", "origin", main.branches[0]]);
    const bottomPushed = git("rev-parse", "HEAD");
    until("the bottom's push", () =>
      pull(bottom).head.sha === bottomPushed ? true : undefined,
    );
    // BU1's merge update through GitHub's API, then the same merge by Git
    // when GitHub refuses it for a stacked PR.
    const update = call("PUT", `repos/${repo}/pulls/${bottom}/update-branch`, {
      expected_head_sha: bottomPushed,
    });
    if (update.status !== 202) {
      git("fetch", "--quiet", "origin");
      sh("git", ["merge", "--no-edit", `origin/${base}`]);
      sh("git", ["push", "origin", main.branches[0]]);
    }
    until("the bottom's merge update", () =>
      pull(bottom).head.sha !== bottomPushed ? true : undefined,
    );
    const updated = states("after the bottom's merge update", [
      bottom,
      middle,
      top,
    ]);
    git("fetch", "--quiet", "origin");
    git("checkout", "--quiet", main.branches[0]);
    git("merge", "--quiet", "--ff-only", `origin/${main.branches[0]}`);

    // Rebase the rest with gh stack, then push with --force-with-lease.
    const before = {
      bottom: git("rev-parse", main.branches[0]),
      middle: git("rev-parse", main.branches[1]),
      top: git("rev-parse", main.branches[2]),
      oldBottom: first.base.sha,
    };
    const ownDiff = (below: string, head: string) =>
      git("diff", "--full-index", below, head);
    const diffBefore = ownDiff(before.oldBottom, before.middle);
    sh("gh", ["stack", "rebase", "--no-trunk"], false, true);
    sh("gh", ["stack", "push"], false, true);
    git("fetch", "--quiet", "origin");
    const rebased = pull(middle);
    const sameDiff =
      ownDiff(before.bottom, rebased.head.sha) === diffBefore &&
      rebased.head.sha !== before.middle;
    pause(10000);
    const afterRebase = approvals(middle);
    record(
      `GET repos/${repo}/pulls/${middle}/reviews`,
      afterRebase
        .map((r) => `${r.user.login} ${r.state} on ${r.commit_id.slice(0, 9)}`)
        .join("\n"),
    );
    const kept = afterRebase.some((r) => r.state === "APPROVED");
    answers.push(
      `- An approval survives a same-diff rebase pushed with \`--force-with-lease\` under dismissal of stale approvals: ${yes(
        kept && sameDiff,
        `the middle's own diff ${sameDiff ? "was unchanged" : "changed"} across \`gh stack push\` (${before.middle.slice(0, 9)} to ${rebased.head.sha.slice(0, 9)}), and its approval then read ${afterRebase.map((r) => r.state).join(", ")}`,
      )}.`,
    );

    ready([bottom, middle, top]);
    const rebasedStates = states("after the rebase", [bottom, middle, top]);
    const clean = rebasedStates.every((s) => s.mergeStateStatus === "CLEAN");
    const how =
      update.status === 202
        ? "through `update-branch`"
        : `through a Git merge pushed by name, since \`update-branch\` answered ${update.status} (${update.body?.message ?? ""})`;
    answers.push(
      `- A merge update of the bottom from \`${base}\` keeps the stack mergeable: ${yes(
        clean,
        `the update went ${how}; right after it the states were ${updated.map((s) => `#${s.number} ${s.mergeStateStatus}`).join(", ")}, and after the rebase and push ${rebasedStates.map((s) => `#${s.number} ${s.mergeStateStatus}`).join(", ")}`,
      )}.`,
    );

    // Q4: the synchronous merge of a stacked PR.
    const sync = call("PUT", `repos/${repo}/pulls/${middle}/merge`, {
      sha: pull(middle).head.sha,
      merge_method: "squash",
    });
    answers.push(
      `- \`PUT .../merge\` refuses a stacked PR: ${yes(
        sync.status >= 400,
        `HTTP ${sync.status} ${sync.body?.message ?? ""} for #${middle}`,
      )}.`,
    );

    // Q8: merge-async on the bottom alone.
    const above = { middle: pull(middle), top: pull(top) };
    const alone = mergeAsync(bottom, pull(bottom).head.sha);
    record(`merge-async result for #${bottom}`, JSON.stringify(alone));
    const moved = until(
      "the PRs above to move",
      () => {
        const m = pull(middle);
        return m.base.ref === base && m.head.sha !== above.middle.head.sha
          ? m
          : undefined;
      },
      36,
    );
    const topAfter = pull(top);
    git("fetch", "--quiet", "origin");
    const squashBottom = git("rev-parse", `origin/${base}`);
    git("fetch", "--quiet", "origin", moved.head.sha);
    const onSquash = git("rev-parse", `${moved.head.sha}^`) === squashBottom;
    answers.push(
      `- A bottom-only \`merge-async\` rebases and retargets the PRs above: ${yes(
        alone?.status === "merged" &&
          moved.head.sha !== above.middle.head.sha &&
          onSquash,
        `the request ended ${alone?.status}; #${middle}'s base went from ${above.middle.base.ref} to ${moved.base.ref} and its head from ${above.middle.head.sha.slice(0, 9)} to ${moved.head.sha.slice(0, 9)}, ${onSquash ? "on" : "not on"} the bottom's squash commit ${squashBottom.slice(0, 9)}; #${top}'s base is ${topAfter.base.ref}, head ${above.top.head.sha.slice(0, 9)} to ${topAfter.head.sha.slice(0, 9)}`,
      )}.`,
    );

    // The rest lands with gh stack merge.
    ready([middle, top]);
    states("before gh stack merge", [middle, top]);
    const rest = stackOf(middle) ?? stack;
    sh(
      "gh",
      ["stack", "merge", String(rest.number), "--yes", "--squash"],
      false,
      true,
    );
    until("the stack to merge", () =>
      pull(top).merged && pull(middle).merged ? true : undefined,
    );
    git("fetch", "--quiet", "origin");
    const baseLog = git(
      "log",
      "--reverse",
      "--format=%h %p | %s",
      `${start}..origin/${base}`,
    );
    report.push(
      `### \`${base}\` after the three-PR stack`,
      "",
      "```text",
      git("log", "--graph", "--format=%h %p | %s", `${start}..origin/${base}`),
      "```",
      "",
    );
    answers.push(
      `- \`${base}\` gets one squash commit per PR, in order: ${yes(
        squashedInOrder(parseLog(baseLog), main.numbers),
        `the log after the stack's last landing ends with ${parseLog(baseLog)
          .slice(-3)
          .map((l) => `${l.sha} (${l.parents.length} parent) ${l.subject}`)
          .join("; ")}`,
      )}.`,
    );

    // Q5: GitHub's auto-merge on a bottom PR.
    const auto = openStack("auto", 2);
    opened.push(...auto.numbers);
    branches.push(...auto.branches);
    const autoBottom = pull(auto.numbers[0]);
    status(autoBottom.head.sha, "pending");
    ready(auto.numbers, [auto.numbers[0]]);
    const armed = call("POST", "graphql", {
      query: `mutation($id: ID!) { enablePullRequestAutoMerge(input: { pullRequestId: $id, mergeMethod: SQUASH }) { pullRequest { autoMergeRequest { enabledAt } } } }`,
      variables: { id: autoBottom.node_id },
    });
    status(autoBottom.head.sha, "success");
    let autoMerged = false;
    try {
      until(
        "auto-merge of the bottom",
        () => (pull(auto.numbers[0]).merged ? true : undefined),
        36,
      );
      autoMerged = true;
    } catch {}
    const autoTop = pull(auto.numbers[1]);
    answers.push(
      `- GitHub's auto-merge merges a bottom PR: ${yes(
        autoMerged,
        `enabling it on #${auto.numbers[0]} answered ${armed.status}${armed.body?.errors ? ` ${JSON.stringify(armed.body.errors)}` : ""}; three minutes after its last required status passed it was ${autoMerged ? "merged" : "still open"}, and #${auto.numbers[1]}'s base is ${autoTop.base.ref}`,
      )}.`,
    );
    for (const n of auto.numbers)
      if (pull(n).state === "open")
        call("PATCH", `repos/${repo}/pulls/${n}`, { state: "closed" });

    // Q3: a rule that requires up-to-date branches, on an up-to-date stack.
    setRules(true);
    const strict = openStack("strict", 2);
    opened.push(...strict.numbers);
    branches.push(...strict.branches);
    ready(strict.numbers);
    // The base moves past the bottom while the ruleset is off.
    setRules(true, "disabled");
    pushBase(`Move ${base} past the strict stack ${id}`);
    setRules(true);
    const behind = states("with the bottom behind under strict checks", [
      ...strict.numbers,
    ]);
    // A Git merge update of the bottom, then the top rebased onto it.
    git("checkout", "--quiet", strict.branches[0]);
    sh("git", ["merge", "--no-edit", `origin/${base}`]);
    sh("git", ["push", "origin", strict.branches[0]]);
    sh("gh", ["stack", "rebase", "--no-trunk"], false, true);
    sh("gh", ["stack", "push"], false, true);
    ready(strict.numbers);
    const strictStates = states("with strict status checks", strict.numbers);
    const strictTop = pull(strict.numbers[1]);
    const strictMerge = mergeAsync(strict.numbers[1], strictTop.head.sha);
    record(
      `merge-async result for #${strict.numbers[1]}`,
      JSON.stringify(strictMerge),
    );
    answers.push(
      `- A rule that requires up-to-date branches blocks a stacked PR: ${yes(
        strictMerge?.status !== "merged",
        `with \`${base}\` past the bottom the states were ${behind.map((s) => `#${s.number} ${s.mergeStateStatus}`).join(", ")}; after a Git merge update of the bottom and a rebase of the top, both up to date with \`${base}\`, they were ${strictStates.map((s) => `#${s.number} ${s.mergeStateStatus}`).join(", ")}, and \`merge-async\` on #${strict.numbers[1]} ended ${strictMerge?.status}${strictMerge?.details?.message ? ` (${strictMerge.details.message})` : ""}`,
      )}.`,
    );
    for (const n of strict.numbers)
      if (pull(n).state === "open")
        call("PATCH", `repos/${repo}/pulls/${n}`, { state: "closed" });

    git("fetch", "--quiet", "origin");
    report.push(
      `### \`${base}\` at the end`,
      "",
      "```text",
      git("log", "--graph", "--format=%h %p | %s", `${start}..origin/${base}`),
      "```",
      "",
    );
    return [
      `Scratch repository: ${repo}, base \`${base}\`, run ${id}, gh stack ${sh("gh", ["stack", "--version"], true)}.`,
      "",
      "### SK9.1 answers",
      "",
      ...answers,
      "",
      ...report,
      "### Commands and GitHub's answers",
      "",
      "```text",
      ...steps,
      "```",
    ].join("\n");
  } catch (e) {
    const partial = [
      `Run ${id} stopped: ${(e as Error).message}`,
      "",
      ...answers,
      "",
      "```text",
      ...steps,
      "```",
    ].join("\n");
    throw Error(scrub(partial, [dir]));
  } finally {
    // Each cleanup step runs even when an earlier one fails.
    const attempt = (step: () => unknown) => {
      try {
        step();
      } catch (e) {
        log(`Cleanup step failed: ${(e as Error).message}`);
      }
    };
    if (ruleset)
      attempt(() => call("DELETE", `repos/${repo}/rulesets/${ruleset}`));
    attempt(() =>
      call("PATCH", `repos/${repo}`, {
        allow_auto_merge: settings.allow_auto_merge,
        allow_squash_merge: settings.allow_squash_merge,
      }),
    );
    attempt(() =>
      call("PUT", `repos/${repo}/actions/permissions/workflow`, actions),
    );
    for (const n of opened)
      attempt(() => {
        if (pull(n).state === "open")
          call("PATCH", `repos/${repo}/pulls/${n}`, { state: "closed" });
      });
    for (const b of branches)
      attempt(() =>
        call("DELETE", `repos/${repo}/git/refs/heads/${b}`, undefined, false),
      );
    rmSync(dir, { recursive: true, force: true });
  }
}

const argv1 = process.argv[1];
if (
  argv1 &&
  realpathSync(argv1) === realpathSync(fileURLToPath(import.meta.url))
)
  try {
    const { values } = parseArgs({
      options: {
        repo: { type: "string" },
        base: { type: "string", default: "main" },
      },
    });
    if (!values.repo || !/^[\w.-]+\/[\w.-]+$/.test(values.repo))
      throw Error("Name the scratch repository with --repo OWNER/NAME.");
    try {
      execFileSync("gh", ["stack", "--version"], { stdio: "ignore" });
    } catch {
      throw Error(`gh stack is missing. Install it with: ${INSTALL}`);
    }
    console.log(proof(values.repo, values.base ?? "main"));
  } catch (e) {
    console.error((e as Error).message);
    process.exitCode = 1;
  }
