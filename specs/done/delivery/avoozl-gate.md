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

Another repository gets its own App and a caller of the released workflow
with one command, which shows every write first.

```sh
avoozl gate setup --repo example/widget --preview
avoozl gate setup --repo example/widget
```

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
4. Runs in one repository MUST run one at a time. A run MUST NOT end
   cancelled or failed because a newer run took its place: a run that
   finds another run waiting behind it MUST end with success before it
   evaluates or writes. The caller MUST start no run for an event that can't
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

1. The App MUST be private, with no webhook, and hold exactly the
   permissions that the reusable workflow's token steps ask for.
2. Its ID MUST be the repository variable `AVOOZL_APP_ID`, and its key the
   secret `AVOOZL_APP_KEY` of the caller repository's environment
   `avoozl-gate`, whose deployment branch policy allows only the default
   branch. The key MUST NOT be printed, logged or committed.
3. The caller workflow MUST use only triggers that run the default
   branch's workflow file, and `push` only for the default branch. A PR or
   review event MUST reach it through a workflow with no secret and no
   permission.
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

1. `mtdowling/avoozl` MUST hold the reusable workflow and call it by local
   path. Every other repo MUST call it at the `v1` tag or a full commit
   SHA, from a caller with no steps that holds the triggers, the GP3.4
   filter, the `uses` line, Actions read, its inputs and the key passed
   by name.
2. `avoozl gate setup` MUST name each trigger or activity type a caller
   lacks.
3. A tracker in another repository MUST route its events to each
   destination with `repository_dispatch`, using an App token that names
   only those destinations and asks only for Contents write.
4. A tracker and its destinations MUST have one owner, since a private App
   installs only on the account that owns it.
5. When the tracker is private and the destination public, a run MUST
   write to its job summary and artifact only the fields its statuses
   show: repository, PR, head, state and description.
6. The reusable workflow MUST declare `AVOOZL_APP_KEY` a required secret.

### Requirement GP9: Move the GitHub-only jobs

1. On each base push and CI result, the workflow MUST update at most one
   behind PR per base. It MUST pick from managed task and progress PRs,
   whether or not auto-merge is on, by the rank UL1 of the update-line
   spec gives, with the progress PR last, including task PRs that wait for
   a human merge and excluding unrelated PRs. Its test MUST read CI
   checks, never `avoozl/gate`. An up-to-date candidate with CI running
   MUST hold the line, and one whose CI passed MUST hold it only as UL3.2
   of the update-line spec says; a behind PR with failed checks or a
   conflict MUST be left to the pass's rounds. A `method: merge`
   destination MUST keep BU8 in the pass.
2. A push that adds a task file MUST open the spec's issue `Run spec NAME`,
   with its marker, the policy's spec label and an unticked checklist,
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
5. When a writer adds the policy's paused label, the workflow MUST fail
   the gate of the spec's and child specs' open task PRs, and removing it
   MUST rerun them. A non-writer's label MUST be removed with one reply.
   The pass MUST read only whether the label is present.
6. The pass MUST stay the only writer of the spec issue body, tick a box
   only for a verified landing, revert a person's tick, and close spec and
   task issues as today. The workflow MUST NOT close them.
7. The tracker policy's `labels.spec` and `labels.paused` MUST name the
   spec and paused labels, defaulting to `spec:deliver` and `spec:paused`.
   Every read and write MUST use those names. `avoozl setup` MUST create
   both with a plain description, and MUST warn when a name already marks
   an issue or PR with no spec marker.

### Requirement GP10: Set up the gate with one command

1. `avoozl gate setup --repo OWNER/REPO` MUST take a repo from no setup to
   a caller that posts `avoozl/gate`. For a tracker it MUST also set up
   each destination that the tracker's `repositories` names.
2. Each install MUST create its own App through the manifest flow, for a
   user or an organization owner, from a page on `127.0.0.1` with a random
   state. Avoozl MUST publish no shared App.
3. Setup MUST store the key only as GP6.2 says and set `AVOOZL_APP_ID`
   last. The key MUST pass only through a private temporary file that
   setup removes. To add a repo once the App exists, setup MUST read the
   key from `--key FILE` and leave that file in place.
4. Setup MUST print the App's install URL, open it in a browser when it
   can, and name each repo that the installation doesn't cover.
5. Setup MUST open one PR per repo that adds the caller and hop workflows,
   pinned to `@v0`, and MUST NOT push to a default branch. It MUST leave
   an existing caller as it is.
6. Setup MUST name each action and reusable workflow that a repo's Actions
   settings don't allow.
7. `--preview` MUST list every write setup would make, in order, and make
   none. A run on a complete setup MUST make no write and say so.
8. `--require` MUST add GP7.1's rule to the default branch's ruleset only
   after the App covers the repo and has posted `avoozl/gate` there. It
   MUST name the repo, ruleset and rule and ask in the terminal, and
   `--yes` MUST skip only the question. Without a terminal it MUST change
   no ruleset and print the command for the person to run. The epic skill
   MUST tell agents to leave `--require` to a person.

### Requirement GP11: Release the workflow under a major tag

1. Publishing release `vMAJOR.MINOR.PATCH` MUST create or move the tag
   `vMAJOR` to the release commit in the same run.
2. The person who publishes the release MUST run `scripts/release.ts` from
   their terminal. It MUST refuse a checkout that is dirty or not at
   `origin/main`, and a version whose tag exists.
3. A change MUST get a new major version when a caller written for the
   current major would need a change to its file, App, environment or
   variables to keep posting `avoozl/gate`. That covers removing or
   renaming an input or secret, changing an input's type or default,
   making an input or secret required, a token permission the major's App
   lacks, a trigger its caller lacks, and a new status context. A change
   to which conditions hold a head (GP2) MUST NOT count.
4. A tag ruleset MUST let only repository admins create, move or delete
   `v*` tags.
5. A test MUST record the major's interface: inputs with types and
   defaults, secrets, token permissions, caller triggers and the status
   context. It MUST fail on any change GP11.3 names while `package.json`
   keeps its major.

### Requirement GP12: Prove an install outside this repository

1. `docs/gate-setup.md` MUST take a reader from no setup to the first green
   `avoozl/gate` on another repo, with a private tracker, requiring the
   gate, moving to a new major and undoing setup, and `docs/README.md`
   MUST list it.
2. `node scripts/check/gate-caller.ts --repo OWNER/REPO` MUST open a PR on
   a set-up repo, wait for a green `avoozl/gate` from that repo's App on
   its head, check that the run's referenced workflow is
   `mtdowling/avoozl/.github/workflows/avoozl-gate.yml` at the commit `v0`
   names, then close the PR and delete its branch. It MUST use the
   person's `gh` login and write no credential to a file.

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
The caller passes `AVOOZL_APP_KEY` by name, because `secrets: inherit`
works only inside one organization or enterprise. A secret passed by name
may exist only in the environment, and the job that sets `environment`
gets the environment's value. A required secret makes a caller that
passes none fail instead of running with an empty key
([reuse workflows](https://docs.github.com/en/actions/how-tos/reuse-automations/reuse-workflows#using-inputs-and-secrets-in-a-reusable-workflow)).
The caller skips until `AVOOZL_APP_ID` is set. A spoofed event only makes
the gate reread state. A fork's PR may need approval before the hop runs, so the
next event or the pass's dispatch evaluates it. The runs share one
concurrency group with `queue: max`
([concurrency](https://docs.github.com/en/actions/reference/workflows-and-actions/workflow-syntax#concurrency)).
GitHub's default queue cancels the waiting run when a newer one arrives,
and a cancelled run marks the commit red; no setting changes that
conclusion. With `queue: max`, up to 100 runs wait in order and none is
replaced. Before the queued job, a job outside the queue lists this
workflow's unfinished default-branch runs. If a run with a higher run
number has a called job, that run started after this run's event and
evaluates or passes the work to a newer run still, so this run skips its
queued job and ends with success. A burst then queues about one job, not
one per event, whose turns cost about ten seconds each. The queued job's
first step after the branch check lists this
workflow's unfinished default-branch runs with the caller's
`GITHUB_TOKEN`, which needs Actions read. If one holds a called job
that is neither running nor finished, the run ends with success. That
job waits behind the running one, so it starts later, sees this run's
event and evaluates or passes the work on the same way, and the last
run in the queue evaluates. A job named without ` / ` hasn't been
called yet and may be skipped, and a running job may have read state
before this run's event, so neither counts. An API error evaluates. A
burst of events costs one evaluation for the running run and one for
the last, plus a few seconds for each run between. Past 100 waiting,
GitHub cancels the newest, which the waiting runs cover.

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

### D7 Running from another repository

A caller in `example/widget` runs the reusable workflow from
`mtdowling/avoozl`. In that job, `job.workflow_repository` and
`job.workflow_sha` name the repository and commit of the reusable
workflow file, so the job checks out Avoozl at the commit `v1` named when
the run started
([job context](https://docs.github.com/en/actions/reference/workflows-and-actions/contexts#job-context)).
The `github` context is the caller's, so the default-branch check and
the token's first repository are `example/widget`'s
([github context](https://docs.github.com/en/actions/reference/workflows-and-actions/reusing-workflow-configurations#github-context)).
Re-running failed jobs uses the first attempt's commit, and re-running
all jobs resolves `v1` again
([re-runs](https://docs.github.com/en/actions/reference/workflows-and-actions/reusing-workflow-configurations#behavior-of-reusable-workflows-when-re-running-jobs)).
The privileged code is then the caller's reviewed default-branch file and
a release commit of `mtdowling/avoozl`'s `main`, which only an admin can
tag (GP11.4). A team that wants no tag trust pins a full SHA.

```yaml
name: Avoozl
on:
  workflow_run:
    workflows: [Test, Avoozl hop]
    types: [completed]
  # The other GP3.3 triggers, with push only for the default branch.
permissions: {}
jobs:
  gate:
    # Followed by the GP3.4 filter.
    if: vars.AVOOZL_APP_ID != ''
    uses: mtdowling/avoozl/.github/workflows/avoozl-gate.yml@v0
    permissions:
      actions: read
    with:
      tracker: example/widget-plans
      repositories: widget-plans
    secrets:
      AVOOZL_APP_KEY: ${{ secrets.AVOOZL_APP_KEY }}
```

The package holds the caller and hop templates, and `avoozl gate setup`
fills in the default branch, the repo's CI workflow names and the tracker.
A public repo may call a workflow in a public repo, a private one may call
either, and the caller's Actions settings must allow public reusable
workflows and the actions the workflow uses
([access](https://docs.github.com/en/actions/reference/workflows-and-actions/reusing-workflow-configurations#access-to-reusable-workflows)).
The caller's account pays for the runner.

A private App installs only on the account that owns it
([private Apps](https://docs.github.com/en/apps/creating-github-apps/registering-a-github-app/making-a-github-app-public-or-private)),
so a tracker and its destinations share an owner. The destination's token
names the destination and the tracker. The tracker's own caller passes its
destinations in the `destinations` input. For each tracker event, the
workflow mints a token that names only them with Contents write, which
`POST /repos/{owner}/{repo}/dispatches` needs
([permissions](https://docs.github.com/en/rest/authentication/permissions-required-for-github-apps#repository-permissions-for-contents)),
and sends `avoozl-gate` to each. A public destination's Actions logs are
public, so with a private tracker its verdict log keeps only status
fields.

### D8 Setup

`avoozl gate setup` folds in the App script and moves into the package,
since `scripts/` isn't published. It reads first: the repo, its default
branch, its Actions settings, `AVOOZL_APP_ID`, the environment and its
branch policy, the caller files, the App's installations through the
person's `gh` login, and the rulesets. It then plans the writes in this
order, and `--preview` prints them:

1. Create the App from the manifest, at
   `https://github.com/settings/apps/new` for a user or
   `https://github.com/organizations/ORG/settings/apps/new` for an
   organization
   ([manifest flow](https://docs.github.com/en/apps/sharing-github-apps/registering-a-github-app-from-a-manifest)).
   GitHub returns the key once, so setup does every repo in the run with
   it.
2. Per repo, create the environment, its default-branch policy and the
   secret, then set the variable.
3. Print the install URL, then open the caller PR on branch
   `avoozl/gate-setup` in each repo.
4. With `--require`, change the ruleset after the question.

A rerun skips each write whose result already holds, so a complete setup
plans none. A missing installation or an unmerged caller PR is reported,
and the next run continues from there. The manifest's permissions come
from the reusable workflow's token steps, and a test keeps them equal.

### D9 Releases

The package version and the workflow tag share a major, since the
reusable workflow runs the CLI at its own commit. The first release with
the shared workflow is v0.3.0. `scripts/release.ts` packs the tarball,
creates the release at `origin/main`'s head with the tarball, and moves
`vMAJOR` with `PATCH /repos/{owner}/{repo}/git/refs/tags/vMAJOR` and
`force`, creating `v0` at v0.3.0. It runs as the person, whom the tag
ruleset lets move the tag
([rulesets](https://docs.github.com/en/repositories/configuring-branches-and-merges-in-your-repository/managing-rulesets/about-rulesets)).
A workflow doesn't move it, because a token that could would let any
branch's workflow move it. Moving `vMAJOR` is the only forced ref update.
A new major leaves the old tag where it is, so `@v0` callers keep running
until the team changes its caller. `avoozl gate setup` names a caller on
an older major.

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
- [x] `gate-pilot` Run the gate advisory and compare it with the pass [GP5.2, GP5.3] (§D5)
  - The gate runs on `mtdowling/avoozl` for at least 3 hours and at least
    5 PRs it rated land on `main`, counting task, progress, fix and spec
    PRs, then `avoozl gate report --since` covers that window.
  - The report lists no head in either direction. Any difference fails
    this task and is fixed in code before it passes.
- [x] `ga-move` Move the GitHub-only jobs and share the gate (**PARALLEL**)
  - [x] `ga-require` Require the gate on mtdowling/avoozl [GP7.1, GP7.2, GP7.3, GP7.4] (§D4, §D6)
    - The `main` ruleset requires `avoozl/gate` from the App, a red gate
      blocks a person's merge, and `covered()` is one test.
    - A missing gate for a task PR gets one dispatch after a sweep.
  - [x] `ga-shared` Share the gate with other repos
    - [x] `ga-central` Call the reusable workflow from other owners [GP6.2, GP6.3, GP8.1, GP8.3, GP8.4, GP8.5, GP8.6] (§D2, §D7)
      - The caller and hop templates live in the package, pass the key by
        name, and a test reads them as it reads this repo's workflows.
      - A caller that passes no key fails the run.
      - A tracker event sends one `avoozl-gate` dispatch to each
        destination with a token that names only the destinations and
        asks only for Contents write.
      - With a private tracker and a public destination, the summary and
        artifact hold only repository, PR, head, state and description.
    - [x] `gs-setup` Set up the gate with one command [GP6.1, GP8.2, GP10.1, GP10.2, GP10.3, GP10.4, GP10.5, GP10.6, GP10.7, GP10.8] (§D8)
      - With a fake `gh`, a first run on a user repo and on an organization
        repo makes D8's writes in order and prints no key, `--preview`
        lists the same writes and makes none, and a second run makes none.
      - A tracker run sets up each destination its `repositories` names,
        and a destination under another owner is refused by name.
      - A caller missing a trigger, a caller on an older major and an
        Actions setting that blocks a used action are each named.
      - `--require` with no terminal changes no ruleset and prints the
        command, asks in a terminal, and refuses before the App has
        posted a gate status. The epic skill says agents leave it to a
        person.
      - A test keeps the manifest's permissions equal to the reusable
        workflow's token requests. `scripts/gate-app-setup.ts` is removed
        and its tests move to the command.
  - [x] `gs-release` Release with a moving major tag [GP11.1, GP11.2, GP11.3, GP11.5] (§D9)
    - With a fake `gh` and `git`, `scripts/release.ts` refuses a dirty
      checkout, a head behind `origin/main` and an existing tag, and
      otherwise creates the release with the tarball and then moves
      `vMAJOR`.
    - The interface test fails when an input is removed, a default
      changes or a permission is added under one major, and passes for a
      new optional input.
  - [x] `gs-guide` Write the install guide [GP12.1]
    - `docs/gate-setup.md` goes from a new repo to its first green
      `avoozl/gate`, covers a private tracker, `--require`, a new major
      and undoing setup, and uses only fictitious names.
    - `docs/README.md` lists it, and `docs/gate.md` links to it instead of
      describing the App script.
  - [x] `gs-check` Add the outside caller check [GP12.2]
    - With a fake `gh`, the script passes when the App posts green on the
      PR head and the run's referenced workflow is at `v0`'s commit, fails
      for another commit or a status from another creator, and closes the
      PR and deletes its branch either way.
  - [x] `ga-updater` Update one behind PR per base in the workflow [GP9.1] (§D6)
    - With two behind task PRs, the first in landing order is updated;
      an unrelated PR and the progress PR wait.
  - [x] `ga-issues` Find and open spec issues from the issues list [GP9.2, GP9.6] (§D6)
    - A spec push opens one issue, and a second run opens none.
    - A merged PR that fails verification keeps its box empty.
  - [x] `ga-commands` Answer commands and stops in the workflow [GP9.3, GP9.4, GP9.5] (§D6)
    - A writer's steer gets one App receipt that the pass delivers; a
      steer for a finished task gets one refusal.
    - The paused label from a writer fails open gates; from a non-writer
      it is removed with one reply.
- [x] `gs-v1` Publish v0.3.0 and protect the major tags [GP11.1, GP11.4] (**MANUAL**)
  - The person merges the version bump to 0.3.0 and runs
    `scripts/release.ts`, and `git ls-remote origin v0` shows the release
    commit.
  - The tag ruleset for `v*` lets only repository admins create, move or
    delete those tags.
