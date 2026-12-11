---
name: repo-setup
description: Set a GitHub repository up for minimal Avoozl - labels, the
  Minimal workflow, the merge queue review gate, the AGENTS.md settings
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
- `SCRIPTS`: the [internal scripts](../rules.md#internal-scripts)
  folder.
- `DEFAULT`: its default branch, from the command above.
- `LABEL`: the work loop's label, such as `task`.
- `CHECKS`: the CI check contexts the caller names for the ruleset, such
  as `test (ubuntu-latest)`.
- `APPROVED`: yes only when the caller says the owner approved setup for
  `REPO`. Otherwise no.
- `TAG`: Avoozl's latest release tag, from
  `gh release view --repo mtdowling/avoozl --json tagName --jq .tagName`.

The folder holds the two workflow files the skill writes:
[minimal.yml](minimal.yml), a short caller of this repository's
`.github/workflows/minimal.yml` pinned with `@TAG`, and
[lens-gate.yml](lens-gate.yml), which the skill copies as it is. Fill in
the caller by replacing `TAG` in its `uses:` line with the value of
`TAG`, such as `@v1.2.0`. A repository still on an old full copy of the
workflow keeps working until the setup PR swaps it for the caller.

Follow [One-way doors](../rules.md#one-way-doors): every ruleset,
workflow and repository setting write is a one-way door.

## Rare paths

Read [queue.md](queue.md), beside this file, when the default branch's
rules have a `merge_queue` rule. It holds the queue tests and the
trigger guard.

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

1. **Labels.** Read them with
   `gh label list --repo REPO --limit 500 --json name`. Plan a
   write for each of `LABEL` and `hold` that is missing.

2. **Setup PR.** Compare each file at `DEFAULT` with its source by blob
   SHA. For `minimal.yml` the source is the filled-in caller, saved
   outside Git, such as `/tmp/repo-setup-SLUG-minimal.yml`, where `SLUG`
   is `REPO` with its `/` turned into `-`:

```sh
gh api "repos/REPO/contents/.github/workflows/minimal.yml?ref=DEFAULT" --jq .sha
git hash-object /tmp/repo-setup-SLUG-minimal.yml
```

   Plan a one-way write when `.github/workflows/minimal.yml` is missing
   or differs: an old full copy of the workflow, or a caller that pins
   an older tag. Show the file's change in the plan line. Plan none when
   it pins a newer tag, and none on `mtdowling/avoozl`, whose file is
   the called workflow. Before you plan the write, check that `TAG` has
   the called workflow:

```sh
gh api "repos/mtdowling/avoozl/contents/.github/workflows/minimal.yml?ref=TAG" -H 'Accept: application/vnd.github.raw' | grep -q '^  workflow_call:'
```

   When it doesn't, print a plan line that says `TAG` can't be called
   yet, and leave the file as it is.

   On a queue repository, plan a one-way write when
   `.github/workflows/lens-gate.yml` is missing or differs from
   `lens-gate.yml`, and plan
   the [trigger guard](queue.md#the-trigger-guard) on a CI job that the
   ruleset requires on every PR. When no such job exists, add a plan
   line that says a person must add the guard. Read `AGENTS.md` at
   `DEFAULT`:

```sh
gh api "repos/REPO/contents/AGENTS.md?ref=DEFAULT" -H 'Accept: application/vnd.github.raw'
```

   Plan a write when it is missing, has no `## Avoozl settings`
   section, or the section lacks a key of the
   [section below](#the-settings-section). Keep the values a section
   already has.

   The setup PR also carries the repository-wide review rules,
   `.github/review.md`, and the CI workflows the caller names, so they
   land before the first epic. A spec PR never carries them.

   Read each CI workflow at `DEFAULT`, every file in
   `.github/workflows/` but `minimal.yml` and `lens-gate.yml`, and each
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
     `pull_request` skips a draft, with
     `if: ${{ !github.event.pull_request.draft }}`, and the trigger lists
     `types: [opened, synchronize, reopened, ready_for_review]`. Cheap
     text checks, such as whitespace or front matter, may still run on
     drafts. Without this, each checkpoint push of a draft pays a full
     CI run. GitHub counts a skipped required check as passing, and a
     skipped matrix job posts none of its contexts, which stay expected.
     Either is safe only because a draft can't merge and `review` must
     still pass.
   - **Stale runs stop.** A `concurrency` group keyed on the PR cancels
     the older run of the same PR. Other events key on the run, so a
     push to `DEFAULT` never cancels or drops another:

```yaml
concurrency:
  group: ${{ github.workflow }}-${{ github.event.pull_request.number || github.run_id }}
  cancel-in-progress: ${{ github.event_name == 'pull_request' }}
```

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
   [Squash message](../work-loop/SKILL.md#squash-message) says.

## Apply

Apply the plan in the same order. Before each one-way write, stop and ask
a person for a yes that names the write, unless `APPROVED` is yes. Skip
every write the plan didn't list.

1. **Labels.** Create each missing one:
   `gh label create NAME --repo REPO --color 0E8A16`.
2. **Setup PR.** Make one branch from `DEFAULT`, such as
   `repo-setup/minimal`, that writes the filled-in caller to
   `.github/workflows/minimal.yml`, on a queue repository copies
   `lens-gate.yml` to `.github/workflows/lens-gate.yml` and adds the
   [trigger guard](queue.md#the-trigger-guard) to the CI job the plan
   named, makes each CI workflow change the plan listed, and adds the
   settings section to `AGENTS.md`. Open one PR into `DEFAULT`
   and land it by the work loop's PR rules: local review rounds pass
   before the push, CI passes and the `review` status is posted, then it
   merges with the ruleset's method.
3. **Old PRs.** Run this step right before the write that adds
   `review`. For each open PR into `DEFAULT` whose head lacks a `review`
   status, record the review on its head and run a pushed PR review on
   it, as the work loop's
   [Review a pushed head](../work-loop/SKILL.md#review-a-pushed-head)
   says, with the [lens-review](../lens-review/SKILL.md) skill in a
   fresh context. Its
   head is already pushed and no author runs local rounds on it, so the
   review posts its result on GitHub.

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

## The settings section

```markdown
## Avoozl settings

Work-loop sessions merge the base into a branch and never rebase or force
push it.

- `STALE_HOURS`: 6
- `CHUNK_MAX`: 8
- `LENS_CHECKS`: run
- `SMALL_PR_LINES`: 200
- `SPEC_PR`: auto
- `BOT_TAG`: (from bot)

A key or a section that is missing takes the default shown here. A value
from a session's seed wins over this file.
```

## Report

Post the plan, and after an apply each write it made, as one comment on
the issue or PR that asked for setup, as
[rules.md](../rules.md#post-with-gh-subcommands) says. A second run on a
repository this skill set up plans nothing.
