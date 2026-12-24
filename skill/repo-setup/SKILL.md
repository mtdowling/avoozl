---
name: repo-setup
description: Set a GitHub repository up for Avoozl - the hold
  label, CI rules, the merge queue review gate, the default
  branch's ruleset and an opt-in spec status issue. Prints a plan
  first, stops for a person's yes before each one-way write, and plans
  nothing on a second run.
---

# Set a repository up

This skill readies a repository for the [work loop](../work-loop/SKILL.md)
and the [lens-review](../lens-review/SKILL.md) skill. It prints a plan,
then applies it in an order that never leaves a PR waiting on a status
nothing posts yet.

```sh
gh repo view mtdowling/avoozl --json nameWithOwner,defaultBranchRef --jq .defaultBranchRef.name
```

Run it with `gh` signed in as an admin of the repository. Use the real
values of these names in every command:

- `REPO`: the repository, such as `mtdowling/avoozl`.
- `SCRIPTS`: the [internal scripts](../rules.md#internal-scripts)
  folder.
- `DEFAULT`: its default branch, from the command above.
- `CHECKS`: the CI check contexts the caller names for the ruleset, such
  as `test (ubuntu-latest)`.
- `APPROVED`: yes only when the caller says the owner approved setup for
  `REPO`. Otherwise no.
- `STATUS`: on only when the caller turns on the
  [status issue](../rules.md#the-status-issue) for `REPO`. Otherwise
  off, the [setting](../rules.md#settings)'s default.
- `AVOOZL_SHA`: with `STATUS` on, the full SHA of the Avoozl commit
  these skills come from, such as `git -C SCRIPTS rev-parse HEAD`. It
  must be on GitHub:
  `gh api repos/mtdowling/avoozl/commits/AVOOZL_SHA --jq .sha`.

The folder holds the two workflow files the skill writes.
[lens-gate.yml](lens-gate.yml) is copied as it is.
[spec-status.yml](spec-status.yml) is copied with each `DEFAULT` and
`AVOOZL_SHA` in it replaced by its value:

```sh
sed -e "s|DEFAULT|main|" -e "s|AVOOZL_SHA|$(git -C SCRIPTS rev-parse HEAD)|" spec-status.yml
```

Follow [One-way doors](../rules.md#one-way-doors): every ruleset,
workflow and repository setting write is a one-way door.

## Review mode

Read [review mode](../rules.md#review-mode) on `DEFAULT`. Change it only
at the owner's request. Include the setting in the setup PR. Follow the
current base policy until that PR lands. These choices override the
review-specific steps in Plan and Apply below.

- With `waived`, omit the lens gate, its trigger guard, old PR reviews,
  queue review tests and the `review` requirement from new setup. On an
  existing repository, save the ruleset as in step 4. Remove only the
  Avoozl `review` context, verify the remaining rules and disable the
  dedicated lens gate workflow if active. Leave required CI, branch
  protections, human approvals and the merge queue intact. Verify that
  no other rule still requires the context. Never post substitute passes.
- With `required`, follow the usual setup. When restoring reviews, enable
  the gate before the queue tests and cover open PRs before adding back
  the required context.

For either transition, drain active merge groups before changing the
gate. Preserve the previous workflow state for rollback. In local mode
change only the base setting. On a second setup run, leave matching
settings, rules and workflows alone.

## Rare paths

Keep GitHub integration by default. Only if the owner selects local
integration, use [local setup](../work-loop/local-integration.md#setup)
for the integration plan. Keep the label, review and tracking choices.
Skip the GitHub CI, queue and ruleset writes for local integration.
Report incompatible protections and leave the decision to the owner.

Read [queue.md](queue.md), beside this file, when the default branch's
rules have a `merge_queue` rule or the [plan](#plan) turns a queue on.
It holds the queue tests and the trigger guard.

## Plan

Read the live state and print each write the apply steps would make, one
line each, with `one-way` on each one-way write. Write nothing. When no write is
left, print `No writes planned.` Plan and Apply share one order of
steps, so step N of each covers the same writes.

First read the default branch's rules once:

```sh
gh api repos/REPO/rules/branches/DEFAULT
```

A rule of type `merge_queue` makes `REPO` a queue repository. Its
`parameters.merge_method` must be `SQUASH`: when it is not, stop and
say so, since every Avoozl PR lands as one squash commit.

With no such rule, plan to turn a merge queue on, and plan steps 2 and 4
as for a queue repository. Without a queue, two PRs that each pass
against an older `DEFAULT`, such as two that regenerate the same code,
can merge one after the other and break it together; the queue tests
each PR on top of the ones ahead of it. GitHub offers a queue only for
a public repository an organization owns, or a private one whose
organization is on Enterprise Cloud, and a plan can't read the plan of
an organization it doesn't own. So plan the queue only when this prints
`Organization public`:

```sh
gh api repos/REPO --jq '[.owner.type, .visibility] | join(" ")'
```

Otherwise plan no queue, and print one line that says so, names the
risk and says a person may turn one on where the plan allows it.

1. **Labels.** Read them with
   `gh label list --repo REPO --limit 500 --json name`. Plan a
   write when `hold` is missing.

2. **Setup PR.** Compare each file at `DEFAULT` with its source by blob
   SHA, such as with
   `gh api "repos/REPO/contents/PATH?ref=DEFAULT" --jq .sha` and
   `git hash-object FILE`.

   On a queue repository, plan a one-way write when
   `.github/workflows/lens-gate.yml` is missing or differs from
   `lens-gate.yml`, and plan
   the [trigger guard](queue.md#the-trigger-guard) on a CI job that the
   ruleset requires on every PR. When no such job exists, add a plan
   line that says a person must add the guard.

   With `STATUS` on, plan a one-way write when
   `.github/workflows/spec-status.yml` is missing or differs from
   `spec-status.yml` with its names filled in. With `STATUS` off, plan
   nothing for it, and a copy already there stays.

   The setup PR also carries the repository-wide review rules,
   `.github/review.md`, and the CI workflows the caller names, so they
   land before the first spec. A spec PR never carries them.

   Read each CI workflow at `DEFAULT`, every file in
   `.github/workflows/` but `lens-gate.yml` and `spec-status.yml`, and each
   CI workflow the caller names for the setup PR:

```sh
gh api "repos/REPO/contents/.github/workflows?ref=DEFAULT" --jq '.[].name'
gh api "repos/REPO/contents/.github/workflows/FILE?ref=DEFAULT" -H 'Accept: application/vnd.github.raw'
```

   Plan a one-way write in the setup PR for each of these rules a
   workflow breaks, one line per rule and file. A called workflow runs
   inside its caller and reads the caller's `github` context, so its
   own `concurrency` group would match the caller's and deadlock. A
   workflow with `workflow_call` among its triggers therefore gets no
   stale-run rule, and one whose only trigger is `workflow_call` gets
   only the timeout rule.

   - **Drafts wait.** Each job that runs the code suite on
     `pull_request` skips a draft, and the trigger lists
     `types: [opened, synchronize, reopened, ready_for_review]`. Cheap
     text checks, such as whitespace or front matter, may still run on
     drafts. Without this, each checkpoint push of a draft pays a full
     CI run. A first job reads the PR's draft state live, and each gated
     job `needs:` it. A failed read, or a run with no PR, counts as
     ready, so the suite runs:

```yaml
jobs:
  draft:
    runs-on: ubuntu-latest
    timeout-minutes: 5
    permissions:
      pull-requests: read
    outputs:
      draft: ${{ steps.read.outputs.draft }}
    steps:
      - id: read
        env:
          GH_TOKEN: ${{ github.token }}
          PR: ${{ github.event.pull_request.number }}
        run: |
          [ -n "$PR" ] || exit 0
          draft=$(gh api "repos/$GITHUB_REPOSITORY/pulls/$PR" --jq .draft) || draft=false
          echo "draft=$draft" >> "$GITHUB_OUTPUT"
  test:
    needs: draft
    if: ${{ !cancelled() && needs.draft.outputs.draft != 'true' }}
```

     Don't gate on `github.event.pull_request.draft`. A push and a
     ready step in the same second can start one run whose event still
     says draft, and a rerun reuses that event. GitHub counts a skipped
     required check as passing, so the PR could merge with its suite
     never run. The `pass` script also posts no `review` while a
     required check on a ready PR is skipped.
   - **Stale runs stop.** A `concurrency` group keyed on the PR cancels
     the older run of the same PR. Other events key on the run, so a
     push to `DEFAULT` never cancels or drops another. A rerun, whose
     `run_attempt` is over 1, keys on its own run too, so it never
     cancels a sibling run. Without that, rerunning an old cancelled
     run cancels the newest, and rerunning that one cancels it back:

```yaml
concurrency:
  group: ${{ github.workflow }}-${{ github.run_attempt == 1 && github.event.pull_request.number || github.run_id }}
  cancel-in-progress: ${{ github.event_name == 'pull_request' }}
```

     Plan this rule for a group keyed on the PR that leaves out
     `run_attempt`.

   - **Queue runs.** On a queue repository, each workflow whose job
     the ruleset requires lists `merge_group` among its triggers, or the
     queue waits on a check that never reports on the group commit.
   - **Jobs time out.** Every job that runs steps sets
     `timeout-minutes`. A job that calls a reusable workflow with
     `uses:` can't, and its called workflow's jobs carry the limit.
   - **Text PRs skip the code suite.** A PR that changes only specs, docs
     or reports skips the code suite, and every required check still
     reports. Use a `paths-ignore` filter only on a workflow with no
     required check, since a required check that never starts stays
     pending. A required job instead starts, reads the changed files,
     such as with `git diff --name-only BASE_SHA HEAD_SHA`, and skips
     its test steps when every file is text.

3. **Old PRs.** Nothing posts `review` on a PR until a session reviews
   it. When step 4 adds the `review` context, plan a review run for each
   open PR into `DEFAULT` whose head lacks a `review` status.

4. **Ruleset.** Find the active branch ruleset whose `conditions`
   include `DEFAULT` or `~DEFAULT_BRANCH`:

```sh
gh api repos/REPO/rulesets --jq '.[] | select(.target == "branch") | .id'
gh api repos/REPO/rulesets/ID
```

   Plan a one-way write when no such ruleset exists, or when it lacks any
   of these rules:

   - `pull_request` whose `allowed_merge_methods` is only `squash`,
   - `non_fast_forward` and `deletion`,
   - `required_status_checks` with every context in `CHECKS` plus
     `review`. On a queue repository, plan `review` as its own write,
     after the [queue tests](queue.md#queue-tests).
   - `merge_queue`, when the plan turns a queue on, with these
     parameters, GitHub's own defaults with squash merges:

```json
{
  "type": "merge_queue",
  "parameters": {
    "merge_method": "SQUASH",
    "grouping_strategy": "ALLGREEN",
    "max_entries_to_build": 5,
    "min_entries_to_merge": 1,
    "max_entries_to_merge": 5,
    "min_entries_to_merge_wait_minutes": 5,
    "check_response_timeout_minutes": 60
  }
}
```

   Extra rules and extra contexts stay.

   Narrowing `allowed_merge_methods` and adding contexts change the rules
   for PRs already open. List the open PRs into `DEFAULT`:

```sh
gh pr list --repo REPO --base DEFAULT --state open --limit 500 --json number,headRefOid
```

   When any is open, mark those two writes `waits for open PRs`, with the
   PR numbers. When they share one ruleset write with other rules, that
   whole write waits.

5. **Squash message.** Read the repository's squash defaults:

```sh
gh api repos/REPO --jq '[.squash_merge_commit_title, .squash_merge_commit_message] | @tsv'
```

   Plan a one-way write unless they are `PR_TITLE` and `BLANK`. With
   those, a squash commit holds the PR's title and no commit list, as
   the work loop's
   [Land the phase](../work-loop/SKILL.md#land-the-phase) says.

## Apply

Apply the plan in the same order. Before each one-way write, stop and ask
a person for a yes that names the write, unless `APPROVED` is yes. Skip
every write the plan didn't list.

1. **Labels.** Create `hold` when it is missing:
   `gh label create hold --repo REPO --color 0E8A16`.
2. **Setup PR.** Make one branch from `DEFAULT`, such as
   `repo-setup/avoozl`, that on a queue repository copies
   `lens-gate.yml` to `.github/workflows/lens-gate.yml` and adds the
   [trigger guard](queue.md#the-trigger-guard) to the CI job the plan
   named, writes `.github/workflows/spec-status.yml` when the plan
   listed it, and makes each CI workflow change the plan listed. Open one
   PR into `DEFAULT`
   and land it as the work loop's [Review](../work-loop/SKILL.md#review)
   and [Land the phase](../work-loop/SKILL.md#land-the-phase) say. Its
   merge starts the first `Spec status` run, which creates the issue.
   Check that the run passed:
   `gh run list --repo REPO --workflow spec-status.yml --limit 1`.
3. **Old PRs.** Run this step right before the write that adds
   `review`. For each open PR into `DEFAULT` whose head lacks a `review`
   status, run a pushed PR review on it with the
   [lens-review](../lens-review/SKILL.md) skill in a fresh context.

```sh
gh api "repos/REPO/commits/HEAD/status?per_page=100" --jq '[.statuses[].context]'
```

4. **Ruleset.** Apply a write marked `waits for open PRs` only once
   every PR on its list has merged or closed, or earlier when the caller
   says to go on. Save the current ruleset JSON outside Git as the undo,
   such as `/tmp/repo-setup-SLUG-ruleset.json`, with
   `gh api repos/REPO/rulesets/ID`. Write the new rules and keep every
   existing rule and context. Keep each existing check's
   `integration_id`.

```sh
gh api -X PUT repos/REPO/rulesets/ID --input ruleset.json
gh api -X POST repos/REPO/rulesets --input ruleset.json
```

   Use `PUT` for an existing ruleset and `POST` for a new one, whose JSON names
   these keys:

```json
{
  "target": "branch",
  "enforcement": "active",
  "conditions": {
    "ref_name": {
      "include": [
        "~DEFAULT_BRANCH"
      ],
      "exclude": []
    }
  }
}
```

   Read the ruleset back and compare its rules with what you wrote. On any
   difference, `PUT` the saved JSON back and stop with a comment that names the
   difference.

   On a queue repository, this write leaves out `review`. Add it in a
   second ruleset write, the same way, only after both
   [queue tests](queue.md#queue-tests) pass and step 3 has run.

5. **Squash message.** Set the squash defaults, then read them back:

```sh
gh api -X PATCH repos/REPO -f squash_merge_commit_title=PR_TITLE -f squash_merge_commit_message=BLANK --jq '[.squash_merge_commit_title, .squash_merge_commit_message] | @tsv'
```

   Undo is the same call with the two old values.

## Report

Post the plan, and after an apply each write it made, as one comment on
the PR that asked for setup, as
[rules.md](../rules.md#post-with-gh-subcommands) says, or print it for
the caller when no PR asked.
