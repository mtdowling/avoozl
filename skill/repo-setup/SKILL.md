---
name: repo-setup
description: Set a GitHub repository up for minimal Avoozl - labels, the
  Minimal workflow, the merge queue lens gate, the AGENTS.md settings
  section and the default branch's ruleset. Prints a plan first, stops for
  a person's yes before each one-way write, and plans nothing on a second
  run.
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
- `DEFAULT`: its default branch, from the command above.
- `LABEL`: the work loop's label, such as `task`.
- `CHECKS`: the CI check contexts the caller names for the ruleset, such
  as `test (ubuntu-latest)`.
- `APPROVED`: yes only when the caller says the owner approved setup for
  `REPO`. Otherwise no.

The folder holds the two workflow files the skill copies:
[minimal.yml](minimal.yml), the same file as this repository's
`.github/workflows/minimal.yml`, and [lens-gate.yml](lens-gate.yml).
Follow [doors.md](../doors.md): every ruleset and workflow write is a
one-way door.

## Plan

Read the live state and print each write the apply steps would make, one
line each, marked `one-way` or `two-way`. Write nothing. When no write is
left, print `No writes planned.`

1. **Queue.** Read the default branch's rules once:

```sh
gh api repos/REPO/rules/branches/DEFAULT
```

   A rule of type `merge_queue` makes `REPO` a queue repository. Its
   `parameters.merge_method` is the queue's method.

2. **Labels.** Read them with
   `gh label list --repo REPO --limit 500 --json name`. Plan a two-way
   write for each of `LABEL`, `hold`, `needs-human`, `stale` and
   `one-way-door` that is missing.

3. **Setup PR files.** Compare each file at `DEFAULT` with its source by
   blob SHA:

```sh
gh api "repos/REPO/contents/.github/workflows/minimal.yml?ref=DEFAULT" --jq .sha
git hash-object skill/repo-setup/minimal.yml
```

   Plan a one-way write when `.github/workflows/minimal.yml` is missing
   or differs. On a queue repository, do the same for
   `.github/workflows/lens-gate.yml` against `lens-gate.yml`. Read
   `AGENTS.md` at `DEFAULT`:

```sh
gh api "repos/REPO/contents/AGENTS.md?ref=DEFAULT" -H 'Accept: application/vnd.github.raw'
```

   Plan a two-way write when it is missing, has no `## Avoozl settings`
   section, or the section lacks a key of the
   [section below](#the-settings-section). Keep the values a section
   already has.

   When the section's `SPEC_PR` is `auto`, or any spec carries a
   `PRs: one` line, the repository lands some specs as one PR. Then add a
   plan line that says its CI must skip draft PRs and run on
   `ready_for_review`, or each checkpoint push of a one-PR spec pays a CI
   run.

4. **Ruleset.** Find the active branch ruleset whose `conditions` include
   `DEFAULT` or `~DEFAULT_BRANCH`:

```sh
gh api repos/REPO/rulesets --jq '.[] | select(.target == "branch") | .id'
gh api repos/REPO/rulesets/ID
```

   Plan a one-way write when no such ruleset exists, or when it lacks any
   of these rules:

   - `pull_request` whose `allowed_merge_methods` is only `squash`, or
     only the queue's method in lowercase on a queue repository,
   - `non_fast_forward` and `deletion`,
   - `required_status_checks` with every context in `CHECKS` plus
     `lens/design`, `lens/code`, `lens/doors` and `spec/graph`. On a queue
     repository, plan the four contexts as their own write, after the
     [queue tests](#queue-tests).

   Extra rules and extra contexts stay: the skill only adds.

   Narrowing `allowed_merge_methods` and adding contexts change the rules
   for PRs already open. List the open PRs into `DEFAULT`:

```sh
gh pr list --repo REPO --base DEFAULT --state open --limit 500 --json number,headRefOid
```

   When any is open, mark those two writes `waits for open PRs`, with the
   PR numbers. When they share one ruleset write with other rules, that
   whole write waits. They apply once every PR on that list has merged or
   closed, or earlier when the caller says to go on.

5. **Old PRs.** Minimal posts statuses only on a new head, so a PR
   opened before the setup PR landed has no `lens/*` status until its
   next push. When the plan adds the four contexts, plan a two-way write
   for each open PR into `DEFAULT` whose head lacks any of them.

## Apply

Apply the plan in this order. Before each one-way write, stop and ask a
person for a yes that names the write, unless `APPROVED` is yes. Skip
every write the plan didn't list.

1. **Labels.** Create each missing one:
   `gh label create NAME --repo REPO --color 0E8A16`.
2. **Setup PR.** Make one branch from `DEFAULT`, such as
   `repo-setup/minimal`, that copies `minimal.yml` to
   `.github/workflows/minimal.yml`, on a queue repository copies
   `lens-gate.yml` to `.github/workflows/lens-gate.yml`, and adds the
   settings section to `AGENTS.md`. Open one PR into `DEFAULT` and land it
   by the work loop's PR rules: CI and the lenses pass, then it merges
   with the ruleset's method.

   On a queue repository, the setup PR also adds the
   [trigger guard](#the-trigger-guard) to a CI job that the ruleset
   requires on every PR. When no such job exists, add a plan line that
   says a person must add the guard.
3. **Old PRs.** Run this step right before the write that adds the four
   contexts. For each open PR into `DEFAULT`, read its changed files and
   its head's combined status as the `defaults` job in `minimal.yml`
   does. Post each status that job would post and that the head lacks,
   with the same state and description, with `HEAD` the PR's
   `headRefOid`. Never replace a status a lens already posted.

```sh
gh api "repos/REPO/commits/HEAD/status?per_page=100" --jq '[.statuses[].context]'
gh api repos/REPO/statuses/HEAD -f state=success -f context=lens/design -f description='Not needed: no spec files'
```

4. **Ruleset.** Save the current ruleset JSON outside Git as the undo,
   such as `/tmp/repo-setup-REPO-ruleset.json`, with
   `gh api repos/REPO/rulesets/ID`. Write the new rules and keep every
   existing rule and context. Keep each existing check's
   `integration_id`.

```sh
gh api -X PUT repos/REPO/rulesets/ID --input ruleset.json
gh api -X POST repos/REPO/rulesets --input ruleset.json
```

   Use `PUT` for an existing ruleset and `POST` for a new one, whose JSON
   names `"target": "branch"`, `"enforcement": "active"` and
   `"conditions": {"ref_name": {"include": ["~DEFAULT_BRANCH"], "exclude": []}}`.
   Read the ruleset back and compare its rules with what you wrote. On
   any difference, `PUT` the saved JSON back and stop with a comment that
   names the difference.

Apply a write marked `waits for open PRs` only once its PRs have merged
or closed, or the caller says to go on. On a queue repository, the
ruleset write leaves out the four lens contexts. Add them in a second
ruleset write, the same way, only after both queue tests pass and the
old PRs step has run.

## Queue tests

Run both while the ruleset doesn't require the four contexts yet. Read
the check runs on a group commit with
`gh api repos/REPO/commits/SHA/check-runs --jq '.check_runs[] | [.name, .conclusion] | @tsv'`.

1. A queued PR with all four statuses `success` gets four passing check
   runs, `lens/design`, `lens/code`, `lens/doors` and `spec/graph`, on
   its group commit. The setup PR is this test's PR when it lands
   through the queue.
2. A queued PR with one lens status `pending` gets a failing check run of
   that name on its group commit as soon as the job runs. The job waits
   for a runner like any other, so time the test from the job's start,
   not from the queue entry. Use a test PR that changes no file a reader
   sees, post `pending` for one lens on its head, queue it, read the
   runs, then remove it from the queue and close it.

When either test fails, add no context and stop with a comment that
names the failing run. Undo, after the contexts are in, is to drop them
from the ruleset.

## The trigger guard

Each lens gate job is named for a required context. On any trigger but
`merge_group`, a later edit could post check runs by those names on PR
heads, and a check run by that name could stand in for, or block, the
lens status. This Bash step fails when `lens-gate.yml` names any other
trigger:

```sh
f=.github/workflows/lens-gate.yml
triggers=$(awk '/^on:/ { on = 1; sub(/^on:[ \t]*/, ""); sub(/[ \t]*#.*/, ""); if ($0 != "") print $0 ":"; next }
  on && /^[^ #]/ { on = 0 }
  on && /^  [^ #]/ { print $1 }' "$f")
if [ "$triggers" != "merge_group:" ]; then
  echo "$f: lens-gate.yml may run on merge_group only, not: $triggers"
  exit 1
fi
```

## The settings section

```markdown
## Avoozl settings

Work-loop sessions merge the base into a branch and never rebase or force
push it.

- `STALE_HOURS`: 6
- `CHUNK_MAX`: 8
- `LENS_CHECKS`: run
- `SMALL_PR_LINES`: 100
- `SPEC_PR`: auto

A key or a section that is missing takes the default shown here. A value
from a session's seed wins over this file.
```

## Report

Post the plan, and after an apply each write it made, as one comment on
the issue or PR that asked for setup, starting with
`<!-- minimal-agent -->`. A second run on a repository this skill set up
plans nothing.
