---
repo: self
category: Delivery
---

# Gate landings with an avoozl/gate status and GitHub Actions

Avoozl's GitHub App posts one commit status, `avoozl/gate`, on the head of
each open PR into a destination base. It is green only when every
condition the pass checks before landing holds on that head. GitHub
Actions run the gate on events, and the jobs that need only GitHub facts
move there: bringing PRs up to date, opening spec issues, answering
`/avoozl` commands and handling stops. Avoozl keeps planning, claims,
workers and landing verification.

```sh
avoozl gate 34 --repo example/widget
avoozl gate report --since 2026-12-04T09:00Z --repo example/widget
```

For `union-fixtures`, PR #34 passes `test`. The gate posts `success` with
`Every landing condition holds. [pass: landing]`. When @alice posts
`/avoozl steer union-fixtures`, the next run posts `pending`, and the head
stays pending until the pass records the steering round closed.

The gate starts as an advisory pilot on `mtdowling/avoozl`: no ruleset
requires it, and the pass keeps every landing job. Work past the pilot
starts only after `gate-pilot` passes.

## Requirements

Today only the pass knows whether a head may land, on its own schedule.
A person's merge and a later auto-merged head are held only by the
ruleset, and jobs that need only GitHub facts wait up to a sweep.

### Requirement GP1: Post one gate status per head

1. `avoozl gate PR` and `avoozl event EVENT.json` MUST read state from
   GitHub only and post at most one `avoozl/gate` commit status on the PR
   head per evaluation.
2. The state MUST be `pending` while a condition waits, `failure` when one
   fails, and `success` only when every condition in GP2 holds.
3. The description MUST give a short reason ending in `[pass: KIND]`
   (GP5.1), within GitHub's 140 characters.
4. Before posting `success`, the gate MUST reread the PR and post nothing
   if its head moved, it closed or it became a draft. Green MUST be the
   run's last write for that head.
5. A run MUST make no write when the newest `avoozl/gate` status on the
   head already has the same state and description.

### Requirement GP2: Hold a task PR until the pass would land it

1. The gate MUST run the pass read-only over every merged epic, with no
   worker, session or `--land`, and use the row for the PR's task. The
   row carries the approved spec revision, pauses of the spec and its
   parents, the claim, checks, lenses, reviews, draft state, conflict
   rounds, closing keywords and authoring sign-off.
2. A `landing` or `human-merge` row MUST give `success`. A row that waits
   on checks, reviews, a base update, a queue, a run or a prerequisite,
   and a `repair` row whose sources are all steering comments, MUST give
   `pending`. Every other row MUST give `failure`.
3. A counted `/avoozl stop` for the task on its spec issue or PR, with no
   later `resume`, MUST give `failure`.
4. A counted `steer` above the pass's handled mark, a steer the pass
   accepted but hasn't delivered, and a steering round on this head that
   the pass hasn't recorded closed MUST each give `pending`. The hold MUST
   end when the pass records the round closed, with no new commit.
5. A draft MUST give `pending`. So MUST a PR on a task's branch that isn't
   the PR its claim holds, and any PR evaluated while an epic can't be
   read.
6. A spec, progress or other PR into a destination base MUST be green once
   the destination's `checks` pass on its head. A progress PR MUST also
   have the destination's `reviews` on its head.

### Requirement GP3: Evaluate on every event that can change the answer

1. When two open PRs share a head SHA, both MUST be `pending`.
2. The gate MUST find sharing PRs by listing open PRs, not by the commit's
   associated PRs.
3. The workflow MUST run when CI finishes, a status or review arrives, a
   PR opens, moves, closes or changes draft state, an Avoozl comment or
   label changes, `main` moves, and on a manual or repository dispatch.
   Each run MUST evaluate every open PR from current state, so the event
   only starts it.
4. Runs in one repository MUST run one at a time with at most one
   waiting. A newer run MUST replace the waiting one and MUST NOT cancel
   the running one. The caller MUST start no run for an event that can't
   change a gate: a CI run for a push to `main`; a `pending` status, the
   gate's own, or a status that is neither a lens nor named in the
   repository variable `AVOOZL_STATUS_CHECKS`; an issue without an Avoozl
   marker; or a comment, before or after an edit, that holds neither
   Avoozl state nor `/avoozl`.

### Requirement GP4: Verify who produced each check

1. A destination's `checkSources` MUST name, per check, the GitHub App ID
   whose check run counts or the login whose commit status counts. A check
   from any other producer MUST NOT count, for the gate and the pass.
2. A check with no entry MUST count from any producer, and a change to
   `checkSources` MUST NOT invalidate an existing claim.
3. The ruleset's native required checks and their GitHub Actions source
   MUST stay until source verification is proven.

### Requirement GP5: Compare the gate with the pass

1. Every evaluation MUST record the repository, PR, head, gate state,
   reason and the pass's decision for that head: its recorded phase kind,
   `done` for a verified landing, `unseen` when the pass hasn't recorded
   the head, or `none` for a PR no task holds.
2. `avoozl gate report --since TIME` MUST list each head that got a green
   gate status while the pass held it, using the status's tag, or the
   pass's later decision when the tag is `unseen`.
3. It MUST list each head the pass would land or landed that never got a
   green status, saying whether it stayed `pending`, got `failure` or got
   no status. It MUST rebuild both lists from GitHub statuses and the
   pass's state comments.

### Requirement GP6: Run the gate only from reviewed code

1. The App MUST be private, with Commit statuses write and read access to
   contents, pull requests, issues, checks, actions and metadata, and no
   webhook. Later tasks MAY add the writes their jobs need.
2. Its ID MUST be the repository variable `AVOOZL_APP_ID`, and its key the
   secret `AVOOZL_APP_KEY` of the environment `avoozl-gate`, whose
   deployment branch policy allows only `main`. The key MUST NOT be
   printed, logged or committed.
3. The caller workflow MUST use only triggers that run the default
   branch's workflow file, and `push` only for `main`. A PR or review
   event MUST reach it through a workflow with no secret and no permission.
4. The privileged job MUST check out Avoozl at the reusable workflow's own
   commit and the tracker at its default branch, and MUST NOT check out or
   run PR code.
5. The App token MUST name its owner and repositories and ask only for the
   permissions its jobs use.

### Requirement GP7: Require the gate

1. Each destination ruleset MUST require `avoozl/gate` with the App as
   its expected source, with strict checks on.
2. The pass MUST treat a gate repo's rules as covering its policy, and
   MUST stop merging task and progress PRs itself there. The owning
   session MUST record a landing decision by turning on auto-merge pinned
   to the head, as BU6 does, under today's `--land` and `landable` rules.
   With `landing: human` nobody turns it on. BU7 still turns it off.
3. A repo with no branch rules MUST keep human merges, and final
   integration PRs MUST keep the SHA-pinned merge.
4. When a task PR's gate is missing or disagrees with the pass for longer
   than one sweep, the pass MUST send a `workflow_dispatch`.

### Requirement GP8: Share one workflow

1. `mtdowling/avoozl` MUST hold the reusable workflow, and each driven
   repo MUST call it at the `v1` tag with a short caller and hold its own
   `avoozl-gate` environment and variable. A breaking change MUST get a
   new major tag. `mtdowling/avoozl` MUST call it by local path.
2. `avoozl setup` MUST name each trigger or activity type a caller lacks.
3. A tracker in another repository MUST route its events to each
   destination with `repository_dispatch`.

### Requirement GP9: Move the GitHub-only jobs

1. On each base push and CI result, the workflow MUST update at most one
   behind PR per base. It MUST pick from managed task and progress PRs,
   not from PRs with auto-merge on, in the pass's landing order with the
   progress PR last, including task PRs that wait for a human merge and
   excluding unrelated PRs. Its test MUST read CI checks, never
   `avoozl/gate`. An up-to-date candidate with CI running MUST hold the
   line; a behind PR with failed checks or a conflict MUST be left to the
   pass's rounds. A `method: merge` destination MUST keep BU8 in the pass.
2. A push that adds a task file MUST open the spec's issue `Run spec NAME`,
   with its marker, the `avoozl:spec` label and an unticked checklist,
   when the repository issues list, filtered by the label with every page
   read and PR entries dropped, holds no issue with its marker. Existing
   spec issues MUST get the label first, and the pass and `Ledger` MUST
   find spec issues the same way. The pass MUST still claim a child spec's
   tasks only once every parent issue is open and not stopped.
3. The workflow MUST answer each `/avoozl` comment on a spec issue or task
   PR once. It MUST check the author's write access, ignore bots, and read
   the body only from an environment variable. A good command gets an App
   receipt ending in `<!-- avoozl:accepted ID WORD TASK -->`, then a gate
   run; a bad one gets the refusal. A `steer` or `stop` for a task whose
   state records `finished` MUST be refused.
4. The pass MUST read only receipts from the App's login above its handled
   mark, turn a `steer` into a `comment` source and pass `stop` and
   `resume` to the host. Workers keep `commentRule`.
5. When a writer adds `avoozl:stopped`, the workflow MUST fail the gate of
   the spec's and child specs' open task PRs, and removing it MUST rerun
   them. A non-writer's label MUST be removed with one reply. The pass
   MUST read only whether the label is present.
6. The pass MUST stay the only writer of the spec issue body, tick a box
   only for a verified landing, revert a person's tick, and close spec and
   task issues as today. The workflow MUST NOT close them.

## Design

### D1 The gate is the pass, read-only

`avoozl gate` loads each merged epic as `avoozl status` does and runs the
pass with writes off and no worker, then maps the PR's row to a state. No
landing rule is written twice. Without a worker, the steering hold lasts
until a writing pass records `closed`. A PR belongs to an epic only
through a task branch of one of its specs or its progress branch, so a
run loads only the epics an open PR's branch names. The passes write
nothing and the gate writes only statuses, so they share one snapshot in
which each GitHub read answers once a run, and the tracker's full clone answers
commit comparisons it can. An installation token has no GraphQL viewer,
so `AVOOZL_LOGIN` names the App's bot login.

A run's reads grow with open PRs and the epics they name, so the run
reads in batches:

- One GraphQL query per 25 open PRs reads each PR with its head's latest
  check runs and their Apps, its head's latest statuses and their
  creators, its reviews and its mergeable state. Its answers stand in for
  the REST reads of those PRs. A list with a further GraphQL page, or a
  mergeable state GitHub hasn't computed, reads REST instead. So does a
  head's statuses list when a context's latest status comes from a
  creator some `checkSources` rejects, since an older status from the
  named creator still counts (GP4.1).
- Reads that don't wait on each other go six at a time: an epic's task
  comment threads, the open PRs' conversations, and an observed PR's
  check runs, statuses and reviews. When a run names more than one epic,
  each epic's pass runs in its own worker thread.
- Avoozl calls GitHub's API from its own process, reusing connections,
  with the token in `GH_TOKEN` or `GITHUB_TOKEN`, or the GitHub CLI's
  login.

### D2 Triggers and trust

`workflow_run`, `issue_comment`, `issues`, `status`,
`repository_dispatch` and `push` to `main` run the default branch's
`.github/workflows/avoozl.yml`
([events](https://docs.github.com/en/actions/reference/workflows-and-actions/events-that-trigger-workflows)).
`pull_request` and `pull_request_review` run the PR's copy, and GitHub
blocks `pull_request_target` in public repositories by default, so
`avoozl-hop.yml` takes those events with no secret and no permission. Its
completion fires `workflow_run`, so its one job is skipped and the run
completes without waiting for a runner. `workflow_dispatch` can name a branch, and a
branch can add triggers to its own copy; the environment gives the key
only to jobs on `main`
([deployment branches](https://docs.github.com/en/actions/how-tos/deploy/configure-and-manage-deployments/manage-environments#deployment-branches-and-tags)).
The caller runs `avoozl-gate.yml` with `secrets: inherit`, which an
environment secret needs; it uses `job.workflow_sha` for its own checkout
and skips until `AVOOZL_APP_ID` is set. A spoofed event only makes the gate
reread state. A fork's PR may need approval before the hop runs, so the
next event or the pass's dispatch evaluates it. The runs share one
concurrency group with GitHub's default queue of one waiting run
([concurrency](https://docs.github.com/en/actions/how-tos/write-workflows/choose-when-workflows-run/control-workflow-concurrency)).
A burst of events costs at most two runs. `queue: max` would keep up to
100 waiting runs that each redo the same work, and cancels the rest.

### D3 Shared heads

A status belongs to a SHA. A second PR on a green head turns it
`pending`, and closing that PR reevaluates the first, which goes green
without a push. The commit association endpoint answers differently for
commits already on the default branch, so the gate lists open PRs.

### D4 What green means

Green authorizes landing that exact head; it isn't a lock. A pause, steer
or handoff whose run is still queued doesn't stop a merge of that head,
and fails the next one. A new head has no status, so it waits while the
App or Actions is down.

### D5 The pilot

Each run writes its verdicts as JSON to the job summary and a 90-day
artifact. The status's pass tag lets `avoozl gate report` rebuild both
lists from statuses on the commits of PRs updated since the time and from
each epic's state comment, with no artifact.

### D6 After the pilot

The ruleset rule names the App, so GitHub refuses a status from anyone
else
([required checks](https://docs.github.com/en/repositories/configuring-branches-and-merges-in-your-repository/managing-rulesets/available-rules-for-rulesets#require-status-checks-to-pass-before-merging)).
With every rule in the gate, `covered()` becomes that one test, and
destinations with named reviewers auto-merge too. The receipts reach
workers as `comment` sources, as CS5 does. These go:

- the rule comparison in `covered()` and `branchRules()`, and the pass's
  merge fallback for gate repos;
- `updateBase()`, BU5, the BU8 line and `GitHub.updateBranch()`;
- the spec issue search and open in the pass and `trackingIssue()`'s
  search path;
- `parseCommand()`, `handleThread()`'s refusals and the per-author writer
  reads;
- the label event replay in `GitHub.stopped()`.

`progress: pull` stays in the pass. Each step is undone by removing the
caller or the ruleset rule and reverting its PR.

## Tasks

- [x] `gp-build` Build the advisory gate (**PARALLEL**)
  - [x] `gp-sources` Verify check producers [GP4.1, GP4.2, GP4.3]
    - A `test` run from app 999 doesn't count when `checkSources` names
      app 15368, one from 15368 does, and a status from another creator
      doesn't.
    - Adding `checkSources` keeps an open claim.
  - [x] `gp-core` Gate and report
    - [x] `gp-gate` Evaluate and post the gate [GP1.1, GP1.2, GP1.3, GP1.4, GP1.5, GP2.1, GP2.2, GP2.3, GP2.4, GP2.5, GP2.6, GP3.1, GP3.2] (§D1, §D3)
      - A green task PR that gets a steer isn't green, stays so on a
        second evaluation, and goes green on the same head once the pass
        records the round closed.
      - A task stop gives `failure`, and a later `resume` clears it.
      - Two open PRs on one head are `pending`; closing one makes the
        other green, for a task PR and an ordinary PR.
    - [x] `gp-report` Report differences both ways [GP5.1, GP5.2, GP5.3] (§D5)
      - A green status tagged `repair` is in the first list; a landed
        head with no status and a `landing` head left `pending` are in
        the second.
  - [x] `gp-workflows` Add the caller, reusable and hop workflows [GP3.3, GP3.4, GP6.3, GP6.4, GP6.5] (§D2)
    - A test reads the workflows: no `pull_request` trigger, `push` only
      for `main`, `workflow_run` names `Test Avoozl`, the job uses the
      `avoozl-gate` environment, and no checkout names a PR ref.
  - [x] `gp-app` Add the App setup script [GP6.1, GP6.2]
    - The script serves a manifest page on `127.0.0.1`, exchanges the
      code with `gh api`, creates the `main`-only environment, its secret
      and the variable, prints the install URL and prints no key.
- [x] `gp-install` Create and install the App on mtdowling/avoozl (**MANUAL**)
  - `gh api` lists `AVOOZL_APP_ID`, the `avoozl-gate` environment for
    `main` and its `AVOOZL_APP_KEY` secret by name.
- [ ] `gate-pilot` Run the gate advisory and compare it with the pass [GP5.2, GP5.3] (§D5)
  - The gate runs on `mtdowling/avoozl` for at least 3 hours and at least
    5 PRs it rated land on `main`, counting task, progress, fix and spec
    PRs, then `avoozl gate report --since` covers that window.
  - The report lists no head in either direction. Any difference fails
    this task and is fixed in code before it passes.
- [ ] `ga-move` Move the GitHub-only jobs (**PARALLEL**)
  - [ ] `ga-shared` Require and share the gate
    - [ ] `ga-require` Require the gate on mtdowling/avoozl [GP7.1, GP7.2, GP7.3, GP7.4] (§D4, §D6)
      - The `main` ruleset requires `avoozl/gate` from the App, a red
        gate blocks a person's merge, and `covered()` is one test.
      - A missing gate for a task PR gets one dispatch after a sweep.
    - [ ] `ga-central` Call one workflow from every driven repo [GP8.1, GP8.2, GP8.3]
      - Each driven repo's caller uses `@v1`, `avoozl setup` names a
        missing trigger, and a tracker event reaches its destination.
  - [ ] `ga-updater` Update one behind PR per base in the workflow [GP9.1] (§D6)
    - With two behind task PRs, the first in landing order is updated;
      an unrelated PR and the progress PR wait.
  - [ ] `ga-issues` Find and open spec issues from the issues list [GP9.2, GP9.6] (§D6)
    - A spec push opens one issue, and a second run opens none.
    - A merged PR that fails verification keeps its box empty.
  - [ ] `ga-commands` Answer commands and stops in the workflow [GP9.3, GP9.4, GP9.5] (§D6)
    - A writer's steer gets one App receipt that the pass delivers; a
      steer for a finished task gets one refusal.
    - `avoozl:stopped` from a writer fails open gates; from a non-writer
      it is removed with one reply.
