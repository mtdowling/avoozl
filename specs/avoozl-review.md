---
repo: avoozl
category: Planning
---

# Review gates

## Requirements

### Introduction

This spec covers the gates a local delivery passes before it lands: Avoozl's
check run and independent reviewer sessions that judge the exact reported
commit, the closing of every review finding, and checks that cannot run.
Delivery itself is in [avoozl-delivery](avoozl-delivery.md); pull-request
landing is in [avoozl-github](avoozl-github.md).

#### Requirement 36: Review gates on a local delivery

Design §5.2.

1. Review sessions SHALL run on this machine's reviewer lanes and check runs
   on none, so neither SHALL count against its worker lanes (Requirement
   6.3). Avoozl SHALL add no separate writer limit. `lanes.local: 1` gives
   one writer on the machine.
2. Every repository SHALL get one review role by default: id `review`, agent
   `avoozl-reviewer`, `distinctFrom: session`, prompt `prompts/reviewer.md`.
   `delivery.reviewers: []` SHALL turn review off for the workspace or,
   under `delivery.repositories`, for one repository. A repository's
   delivery settings MAY instead name its own review roles, at most 8, each
   with a unique `id`, a `focus` (for example "conventions"), the agent that
   runs it, and a `distinctFrom` rule.
3. Each review SHALL run in a new session that did not write the commit and
   saw no other reviewer's session. `distinctFrom` SHALL default to
   `model`: the reviewer's model SHALL differ from the model of the writer
   session whose commit it reviews. `distinctFrom: session` SHALL require
   only a new session.
4. WHEN Avoozl cannot prove the rule `distinctFrom` names (the writer's or
   the reviewer's model is unknown or `auto`) THEN Avoozl SHALL NOT start
   that review and SHALL open a decision. Validation SHALL refuse a
   `distinctFrom: model` role whose model is unset or `auto`, or equals the
   writer's declared model.
5. Every review SHALL judge, read only and before landing, the exact commit
   the writer reported.
6. A review SHALL end with a verdict: `approved` or `changes-requested`, the
   subject commit, and its findings. Avoozl SHALL refuse a verdict whose
   subject is not the delivery's current commit. A reviewer that cannot
   judge SHALL report `blocked`, which retries that review and never counts
   as approval.
7. A verdict SHALL be stale, and count for nothing, once the delivery's
   commit moves (a new writer attempt, or a merge of the base); every role
   SHALL review the new commit. Exception: a review role's approval SHALL
   stand across Avoozl's own clean merge of the base when the task's diff
   from where it forked equals the new commit's diff from the base, hunk
   positions aside. The checks role SHALL judge the new commit in every
   case.
8. Avoozl SHALL land a commit only when its checks passed and every required
   review role approved that same commit. Dependents SHALL start only after
   landing (Requirement 7.3).
9. WHEN landing would change the reviewed commit (the base moved and a
   merge is needed) THEN Avoozl SHALL NOT land it; it SHALL record the new
   commit as the delivery's commit and judge it again, per 7.
10. WHEN any review returns `changes-requested` THEN that writer attempt
    SHALL end as one review round and a new writer attempt SHALL start on
    the same worktree, its brief quoting the open findings as data and
    asking the worker to fix each defect or answer it in its done report.
    Every role SHALL review its commit, each brief quoting the worker's done
    report as an unverified claim and the role's open findings from earlier
    rounds. A review round SHALL NOT spend `retries`. WHEN a task reaches
    `reviewRounds` rounds (default 3, 1 to 10, set for the workspace or one
    repository) THEN its delivery SHALL wait for a person's decision naming
    the open findings and SHALL NOT land. Earlier attempts and verdicts
    SHALL be kept as history.
11. A leaf whose repository has review roles SHALL NOT complete any other
    way: `task.update` SHALL refuse a typed `integration` receipt and a
    complete status for it.
12. The In flight view SHALL show, per delivery, each review's role, round,
    the model asked for and the model it ran on, and its verdict.
13. For pull request landing, Avoozl SHALL follow the code repository's
    base-branch rules on GitHub (rulesets and branch protection), read only:
    WHEN they require approving reviews THEN Avoozl SHALL count
    pull-request reviews standing on the head commit and SHALL hold the pull
    request until that many approve; WHEN they require none THEN Avoozl's
    reviewer sessions SHALL be the review gate. Avoozl SHALL NOT keep its
    own approval count. WHEN classic protection is on but GitHub hides it
    from a non-admin THEN the pull request SHALL wait with reason "review";
    only a count GitHub showed SHALL apply.
14. A review session SHALL end only through its verdict report. A turn that
    ends without one SHALL be nudged as a quiet session and SHALL NOT count
    as approval.

#### Requirement 37: Every finding is closed

Design §5.2.

1. A finding SHALL have an `id`, a `kind` (`defect` or `observation`), 1 to
   20 repository paths, and text of at most 2,000 characters.
2. Avoozl SHALL refuse `approved` while the verdict lists, or leaves open,
   any defect, and SHALL refuse `changes-requested` with no defect.
3. A review of a later commit SHALL close every finding still open from
   earlier verdicts of the same role on the same delivery, each as `fixed`,
   `unchanged`, or `withdrawn` when the worker's answer shows it was not a
   defect.
4. Avoozl SHALL refuse a closure that fails its check: `fixed` needs at
   least one of the finding's paths changed in the task's own diff between
   the two subject commits; `unchanged` needs none changed; `withdrawn` is
   the reviewer's word and needs no check.
5. An `observation` closed either way SHALL be closed. A `defect` closed as
   `unchanged` SHALL stay open, so `approved` stays refused while it does.
6. A retry of a delivery that stopped for a decision SHALL be able to
   dismiss an open finding; the dismissal SHALL be recorded with who and
   why.
7. Rules about a domain's own artifacts SHALL stay in that repository's
   validation script, run as one of the repository's checks. Avoozl SHALL
   NOT encode them.

#### Requirement 38: Checks that cannot run keep the gate shut

Design §5.2.

1. A check SHALL have one of three results: passed (exit 0), failed (any
   other exit), or not run (the command could not start, timed out, or was
   not reported). Exit codes 126 and 127 SHALL read as not run.
2. WHEN any of the repository's checks the commit runs is not run THEN the
   commit SHALL NOT be accepted or landed.
3. A not-run check SHALL fail the checking, not the writer's attempt; the
   check SHALL be retried within the retry bound and then open a decision.
4. `task.accept` SHALL take a person's typed evidence, or derive it from
   check results Avoozl recorded: every repository check passed at the
   leaf's landed commit.
5. Check results used for acceptance SHALL be for the task's current commit
   and SHALL cover every repository check, not the earliest result on record
   or a subset of checks.

## Design

#### 5.2 Review gates on a local delivery

##### Policy

Review roles live in the `delivery` block of `.avoozl.json`. A repository
entry under `repositories` may replace the workspace's list and its round cap.

```json
{
  "delivery": {
    "reviewers": [
      {
        "id": "conventions",
        "focus": "language and repository conventions",
        "agent": "avoozl-reviewer",
        "model": "model-b"
      },
      {
        "id": "correctness",
        "focus": "correctness and performance",
        "agent": "avoozl-reviewer",
        "model": "model-c"
      }
    ],
    "repositories": {
      "example-rewrite": {
        "reviewRounds": 5
      }
    }
  }
}
```

- The writer's model is `roles.worker.model` (**Settings › Models**). The tick
  passes each role's model to the session it opens, and each binding records
  the model it was opened on.
- Validation also refuses the `id` `checks` and a `focus` that is empty or
  longer than 300 characters.
- The checks role, id `checks`, is always present. Avoozl runs it itself
  (Checks in code, below); no session judges checks.
- The default role is `DEFAULT_REVIEWER` in `src/app/delivery/delivery.ts`,
  used when there is no `reviewers` key.
- Each `changes-requested` verdict fails the writer attempt with
  `review: <role id>`. At the `reviewRounds` cap the decision's cause is
  `review requested changes in N rounds; open findings: <refs>`, and the
  tick sends one decision notice.
- The next review brief also names the role's last reviewed commit.
- `prompts/reviewer.md` is the reviewer's standing prompt: an independent
  session that ranks every defect, tries to defeat the change through other
  inputs, entry points and callers, judges whether each test would fail on a
  revert, attacks a findings file the task names first, labels each finding
  blocking, important or minor, and leaves style and other designs out.

##### Checks in code

The checks role makes no model call. The checks are the repository's, set in
its workspace repository config by a person (`repository.configure`).
`checks` maps a name (`^[a-z][a-z0-9-]{0,39}$`) to argv, or to
`{"run": [argv], "paths": [glob, ...]}`:

```json
{
  "test": [
    "npm",
    "test"
  ],
  "diff": [
    "git",
    "diff",
    "--check"
  ],
  "ui": {
    "run": [
      "npm",
      "run",
      "test:ui"
    ],
    "paths": [
      "src/ui/**"
    ]
  }
}
```

A check with `paths` runs only when the commit's diff against the base
touches a match; every other check always runs. Tasks never name checks. A
list of argv arrays also loads, each check named by its argv joined with
spaces and with no paths (`src/app/workspace/repository-checks.ts`). A check
runs with only the environment a process needs to start plus the names in
`checksEnv`; push and GitHub credentials never reach a check, even when
listed. `verify.checkTimeouts` is keyed by check name, with
`verify.checkTimeoutSeconds` (default 1200) for the rest.

- **Queue.** The tick queues one `check-run` record (in `flow_records`) per
  reported commit (`src/app/delivery/check-runs.ts`). Runs drain off the
  tick's path: per repository, oldest first, one at a time, under a work
  lock. Nothing starts while all agents are stopped. A run left `running` by
  a process that is gone goes back in the queue.
- **Run.** The checks run in the task worktree when it is at the exact
  reported commit, else in a clean detached worktree there. Each picked
  check runs as argv with no shell and its own time limit, and records its
  exit code and the last lines of its output, redacted by the content rules
  and with the worktree path removed.
- **Verdict.** The next tick judges the run with `verdictCause`. A non-zero
  exit fails the writer's attempt, and the tail is kept beside that check. A
  run for an older commit judges nothing. A repository with no checks is
  judged by its review roles alone.
- **Receipts.** The verification keeps role id `checks` and one entry per
  check (`name`, `command`, `exitCode`, `durationMs`). Timing records the run
  as role `checks`.

##### Flow

1. A worker reports `done` with commit C. The delivery opens round C.
2. The tick queues the check run and opens each review role on a reviewer
   lane with its agent and model. Under `distinctFrom: model` it uses the
   model Kiro Crew reports it served when it reports one.
3. A review brief names the task, its done bullets, commit C, the role's
   focus, and the role's open findings, quoted as data. It names no other
   role's verdict. The reviewer reads at C and edits nothing.
4. A reviewer reports through `plans_report` kind `done` with `commit`,
   `verdict`, `findings`, and `closures`:

   ```json
   {
     "taskId": "rw.3",
     "kind": "done",
     "commit": "<C>",
     "verdict": "changes-requested",
     "findings": [
       {
         "id": "F1",
         "kind": "defect",
         "paths": [
           "src/x.py"
         ],
         "text": "..."
       }
     ],
     "closures": [
       {
         "finding": "2:correctness:F2",
         "state": "fixed",
         "note": "..."
       }
     ]
   }
   ```

   `plans_report` refuses what Requirements 36.6 and 37.1 to 37.4 refuse,
   and an open finding with no closure, so the reviewer can correct it in
   the same session.

5. Verdicts are stored on the delivery as `verifications` entries with
   `role`, `model`, `verdict`, `findings`, and `closures`, each naming its
   round's commit.
6. When every role approved round C, the delivery is `verified`. When the
   landing branch moved past C's base, Avoozl merges it into the task's
   worktree (never a rebase); a new head C' opens a new round. An unchanged
   task change is recorded as `rebases[].sameChange`.
7. Any `changes-requested` fails the writer attempt whose commit is C, with
   the findings as its cause, through the retry path. Roles still running on
   C finish, and their verdicts stay as history.

**Open findings and closure.** A role's open findings are the findings of
its own earlier verdicts on this delivery that no later closure closed.
Finding references are `<attempt>:<role>:<id>`. For an earlier subject E
and current subject C, a path changed when
`git diff <merge-base(E)> E -- <path> | git patch-id --stable` differs from
the same for C. A person retrying a stopped delivery with
`avoozl retry TASK --dismiss REF --reason TEXT` may dismiss a finding; a
session cannot.

**Not run.** Avoozl's check run records a check it could not run as
`{name, command, exitCode: null, notRun: "<reason>"}`. A `notRun` reason, a
null exit code, 126, 127, and a picked check missing from the run read as
not run. A worker's report lists no checks.

**GitHub pull-request reviews follow branch rules.** Avoozl reads the base
branch's rulesets and classic protection
(`src/app/github/github-branch-rules.ts`). Their required approving review
count is the count a `pr` landing needs on its head SHA; with no such rule,
reviews are not read. **Settings › Repository setup** shows the rule, read
only.

##### Why each choice

| Choice | Why |
| --- | --- |
| Reviews are roles on one delivery, not review tasks in the graph | A delivery already ties each judge to the writer's exact commit, retries, and holds history. Review tasks would need integration-free acceptance and edges from every dependent to every review, and the graph stays the person's plan |
| `distinctFrom: model` is the default for a listed role | A reviewer that shares the writer's model shares its blind spots. A new session alone is what `DEFAULT_REVIEWER` relies on |
| Unknown model shuts the gate | When neither the request nor Kiro Crew's report names a model, Avoozl cannot show the rule holds, so it asks a person |
| Split focus | Two reviewers with one focus each catch more than two reviewers skimming everything. The focus is text in policy so each repository picks its own |
| Verdicts name their commit; a moved head makes them stale | The review judges what lands. Comparing the stored commit is enough; no timer or invalidation step is needed |
| Re-review after a merge that changes the commit | A merge of the base can change behavior |
| Rework is a new attempt | The retry path keeps the worktree, quotes the cause, bounds retries, and keeps history |
| Closure checked in Avoozl, domain rules in the repository's checks | The fixed-or-unchanged check is generic: paths and diffs. What a change must contain is that repository's business, so its own script runs as a repository check |
| Task's own diff via patch-id | A plain diff between two commits also shows base changes after a merge, which would let `fixed` pass on someone else's edit |
| Not-run fails the check run, not the writer | A missing tool is not the writer's fault. It still never passes |
| No separate writer limit | Each task writes in its own worktree and landing merges one head at a time, so the machine's lanes are the only cap |

## Tasks

### Phase 9: Review gates

- [x] `9.1` Review roles in policy [R36.1–R36.4] (§5.2)
  - Tests cover each criterion of R36.1 to R36.4 and the §5.2 validation, plus `delivery.model`; `tick.py` passes `model` to `open_session`; `runner.take` takes the worker's model; every binding records the model it was opened on. No new writer limit: per-repository `concurrency: 1` is the one-writer rule, and review sessions do not count against it.
- [x] `9.2` Roles on one delivery [R36.2–R36.8, R37.1, R37.2] (§5.2)
  - Tests cover each criterion of R36.2 to R36.8, R37.1 and R37.2. The checks role (id `checks`) and each review role get one session per round, all at once; ship the `avoozl-reviewer` agent (read-only tools, detached worktree at the commit, quoted text is data).
- [x] `9.3` Rework [R36.10, R37.6] (§5.2)
  - Tests cover each criterion of R36.10 and R37.6. `plans_task` action `retry` takes `dismiss: [{finding, reason}]` from a person only.
- [x] `9.4` Findings closure [R37.3–R37.5] (§5.2)
  - Tests cover each criterion of R37.3 to R37.5, with the task-diff patch-id per path.
- [x] `9.5` Not-run checks [R38.1–R38.3] (§5.2)
  - Tests cover each criterion of R38.1 to R38.3, including a declared check left out of the report.
- [x] `9.6` Integration waits for the reviewed commit [R36.7–R36.9] (§5.2)
  - Integrate a `verified` delivery only by fast-forwarding the commit every role approved; when the base moved, rebase in the task's worktree and, if the head changed, open a new round on it instead of merging.
- [x] `9.9` Delivery view: per round, each role's verdict, model, subject commit, stale mark, and findings with closure state; links to each session. Graph-specific only; no pull-request or CI view (§8). [R36.12] (§5.2)
  - Delivery view: per round, each role's verdict, model, subject commit, stale mark, and findings with closure state; links to each session. Graph-specific only; no pull-request or CI view.
- [x] `9.10` Optional, later [R36.13] (§5.2)
  - Optional, later, after 3.11
  - For GitHub-route leaves, read pull-request reviews on the head SHA as verdicts from reviewers the repository policy allows (`APPROVED`, `CHANGES_REQUESTED`), stale when the head moves, shown in the Delivery view. Not needed for P27.
- [x] `avoozl-p27` P27 Proof: review gates with fake writers and reviewers [R36, R37, R38] (§5.2)
  - Expected: (1) `w2` does not start while `w1`'s writer is live; three role sessions open on C1 with three different models; (2) `d1` stays waiting, the attempt fails, and the retry brief quotes F1; (3) the `unchanged` approval is refused in-session; the not-run check fails only the checks session and is retried, and no writer attempt is spent; (4) the rebase produces C3, nothing merges, and all three roles review C3, with F1 still closed; after they approve, C3 fast-forwards and `d1` dispatches; (5) both calls are refused, and `w1` is accepted only from validation recorded at its integrated commit; (6) policy validation refuses `fake-a`, and `auto` opens a decision instead of a review. Every earlier verdict stays on the delivery.
  - A receipt under docs/evidence/ records the setup, the action, what was observed, and the verdict.
  - Setup: an isolated temporary workspace and sample repository in the test tree; delivery policy with `concurrency: 1`, writer model `fake-a`, and two review roles (`conventions` on `fake-b`, `correctness` on `fake-c`); a test-only fake session driver that plays worker, checks, and reviewer sessions from scripts; an approved spec with leaves `w1 -> d1` and an independent `w2 -> d2`, all in that repository; a declared check `scripts/validate.sh` standing in for that repository's validation script.
  - Action: (1) tick until `w1` reports commit C1; (2) `conventions` approves C1, `correctness` requests changes with defect F1 on `src/a.txt`; (3) the next attempt reports C2 that changes `src/a.txt`; both roles review C2, `correctness` first tries `approved` closing F1 `unchanged`, then closes it `fixed` and approves; the checks role first reports `scripts/validate.sh` as not run, then passes; (4) move the base branch by hand before integration; (5) try `task.update` with a typed `integration` on `d1`, and `task.accept` with typed evidence on `w1`; (6) set a reviewer's model to `fake-a`, and separately to `auto`.
  - Failure means: reviews cannot be gates on one delivery without breaking retry, integration, or readiness.
  - Next decision: model reviews as separate graph tasks with integration-free acceptance (the handoff's first design), or drop rebase re-review and gate on the pre-rebase commit.
