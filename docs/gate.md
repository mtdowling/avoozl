# Gate status

Avoozl's GitHub App posts one commit status, `avoozl/gate`, on the head of
each open PR into a destination base. It is green only when the pass would
land that head. Green authorizes landing that exact head. A pause or steer
whose run is still queued doesn't stop its merge, and holds the next head.

When a base's ruleset requires `avoozl/gate` with the App as its source,
GitHub merges a PR only on a green head, whoever merges it. The pass then
turns on auto-merge instead of merging task and progress PRs itself.
When a task PR's gate is missing or disagrees with the pass for longer
than one sweep, the pass runs the caller workflow once with
`workflow_dispatch`.

```sh
avoozl gate 34 --repo example/widget --json
avoozl gate report --since 2026-12-04T09:00Z --repo example/widget
```

- `avoozl gate PR` evaluates PRs, named as `NUMBER` or `OWNER/REPO#NUMBER`,
  and posts `pending`, `failure` or `success` with a reason that ends in
  `[pass: KIND]`, the decision the pass last recorded for that head.
- `avoozl event EVENT.json` evaluates every open PR in the event's
  repository.
- `avoozl gate report --since TIME` lists heads the gate approved while
  the pass held them, and heads the pass would land that never went green.

A task PR follows its row in a read-only pass, and a stop, a steer the
pass hasn't delivered or an open steering round keeps it from going green.
Other PRs go green once the destination's `checks` pass. Two open PRs on
one head are both `pending`.

## Check sources

A destination's `checkSources` names who must produce each check. A check
from anyone else doesn't count, for the gate and the pass.

```json
{
  "checks": [
    "test (ubuntu-latest)"
  ],
  "checkSources": {
    "test (ubuntu-latest)": {
      "app": 15368
    }
  }
}
```

Use `{ "creator": "LOGIN" }` for a commit status.

## Workflows and setup

`.github/workflows/avoozl.yml` runs only on events that use the default
branch's copy of the file, and calls `.github/workflows/avoozl-gate.yml`.
`avoozl-hop.yml` turns PR, review and `merge_group` events, which run a PR's
or a queued commit's own copy of a workflow, into a `workflow_run` event.
Its one job is skipped, so the hop needs no runner. On a base with a merge
queue that requires `avoozl/gate`, each run also posts the gate on every
queued commit: `success` while its PR still lands on the head it entered
with, and `failure` once it doesn't. No step checks out a queued commit. The gate job reads `AVOOZL_APP_KEY` from the
`avoozl-gate` environment, which only `main` may use, and skips until the
variable `AVOOZL_APP_ID` exists.

One run goes at a time, and later runs wait in order. A run that finds a
newer run already started skips the queue, and a run that finds another
run waiting behind it ends with success at once, since that run sees the
same events, so a burst never marks `main` red with cancelled runs and
queues about one run. The caller's job needs `permissions: actions: read` for that
check. A run reads every open PR with its checks, statuses and reviews in one
GraphQL query per 25 PRs, reads lists that don't wait on each other six
at a time, and runs each epic's read-only pass in its own thread. Avoozl
calls GitHub's API with the token in `GH_TOKEN` or `GITHUB_TOKEN`, or
your `gh` login. No run starts for a CI run on `main`, a `pending` status, an issue or
comment with no Avoozl marker or `/avoozl` command, or a status that isn't
a lens. To count another commit status, name it in the repository
variable `AVOOZL_STATUS_CHECKS` as a JSON list, such as
`["ci/circleci"]`.

`.github/workflows/test.yml` skips a PR's test matrix when the push run on
the PR's head commit already tested the same tree, and the push run's
checks count. To retry a failed push run, re-run the push run, not the PR
run.

To give another repository its own App and caller, follow
[Set up the gate](gate-setup.md).

## Update behind branches

Grant the installed App **Contents** and **Pull requests** read and write
access in the destination repository and approve the installation change.
Then add `"workflowBranchUpdates": ["self"]` to the tracker's
`.github/avoozl-toolkit.json`, using the alias from `repositories`. Upgrade
the driver before enabling the setting so it hands the same PRs to Actions.

On a base push or CI result, the workflow updates at most one managed PR
per opted-in squash base. It shares the gate's read of open epics and
updates the task PR that ranks first across them, by the rank in
[Update a PR behind its base](github-workflow.md#update-a-pr-behind-its-base).
Progress PRs come last. Each PR it passes over gets the `queued` status
naming the PR ahead. A new run checks the current PR and base again.
Merge-method destinations and PRs published from forks keep their driver
updates. Removing the alias returns the base to the driver.

## Open spec issues

Avoozl finds spec issues by the policy's spec label, `spec:deliver`
unless `labels.spec` names another, reading every page of the tracker's
issues list. When the tracker has no such label, the first writing pass
creates it and adds it to each spec issue a writer opened. It then adopts
this spec's issue, if one exists, instead of opening another. `avoozl
setup` does the same, creates the paused label, and warns about a name
that already marks other issues. A read-only `status`
names those commands until the label exists. To label a tracker from a
checkout without running a pass:

```sh
node scripts/label-spec-issues.ts OWNER/REPO
```

To have the workflow open them, grant the installed App **Issues** read
and write access and approve the installation change. Then add the App's
bot login and the opt-in to the tracker's `.github/avoozl-toolkit.json`:

```json
{
  "gateApp": "avoozl-gate[bot]",
  "workflowSpecIssues": true
}
```

Each run in the tracker then opens `Run spec NAME` for every approved spec
with an unticked task and no labeled issue carrying its marker, with the
label and an unticked checklist. A second run finds the issue and opens
none. The pass stops opening spec issues, trusts issues the App opened,
and stays the only writer of their bodies: it ticks a box only for a
verified landing and closes the issue as before. The workflow never edits
or closes one. Removing `workflowSpecIssues` returns opening to the pass.

## Answer commands and stops

The workflow answers `/avoozl` commands and removes a non-writer's paused
label, as [Steer a task by comment](github-workflow.md#steer-a-task-by-comment)
describes. Grant the installed App **Issues** and **Pull requests** read
and write access and approve the installation change. Until then the
workflow's comment writes fail, and no command counts.

## Pilot on mtdowling/avoozl

The advisory gate ran on `mtdowling/avoozl` from 2026-12-03 17:44Z, after
the gate and workflow fixes in #1337 and #1326 landed, to 21:08Z. In that
window 14 PRs the gate rated landed on `main`: task, progress, fix and spec
PRs #1322, #1339, #1341 to #1352. The report found no difference either
way.

```sh
avoozl gate report --since 2026-12-03T17:44:00Z --repo mtdowling/avoozl --json
```

```json
[
  {
    "repository": "mtdowling/avoozl",
    "base": "main",
    "since": "2026-12-03T17:44:00Z",
    "heads": 39,
    "statuses": 58,
    "approvedWhileHeld": [],
    "eligibleNotGreen": []
  }
]
```

Two earlier runs in the window listed a MANUAL task's proof, a spec PR's
merge commit that no PR carries as a head. The report now skips those
proofs (#1345, #1352).
