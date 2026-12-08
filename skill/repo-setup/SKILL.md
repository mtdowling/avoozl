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

The folder holds the two workflow files the skill copies:
[minimal.yml](minimal.yml), the same file as this repository's
`.github/workflows/minimal.yml`, and [lens-gate.yml](lens-gate.yml).
Follow [Doors](../rules.md#doors): every ruleset and workflow write is a
one-way door. Every comment this skill posts starts with the
[tag](../rules.md#tag-every-post).

## Rare paths

Read a reference file beside this one when its trigger holds:

- [board.md](board.md): the settings section's `BOARD` is not `off`. It
  holds step 2, the board.
- [queue.md](queue.md): the default branch's rules have a `merge_queue`
  rule. It holds the queue tests and the trigger guard.

## Plan

Read the live state and print each write the apply steps would make, one
line each, marked `one-way` or `two-way`. Write nothing. When no write is
left, print `No writes planned.` Plan and Apply share one order of
steps, so step N of each covers the same writes.

First read the default branch's rules once:

```sh
gh api repos/REPO/rules/branches/DEFAULT
```

A rule of type `merge_queue` makes `REPO` a queue repository. Its
`parameters.merge_method` is the queue's method.

1. **Labels.** Read them with
   `gh label list --repo REPO --limit 500 --json name`. Plan a two-way
   write for each of `LABEL` and `hold` that is missing. When the
   retired labels `needs-human`, `stale` or `one-way-door` exist, plan a
   one-way write that saves the issues and PRs carrying them outside Git,
   adds `hold` to each one with `needs-human`, then deletes the three.

2. **Board.** When `BOARD` is not `off`, plan it as
   [board.md](board.md#plan-the-board) says.

3. **Setup PR.** Compare each file at `DEFAULT` with its source by blob
   SHA:

```sh
gh api "repos/REPO/contents/.github/workflows/minimal.yml?ref=DEFAULT" --jq .sha
git hash-object skill/repo-setup/minimal.yml
```

   Plan a one-way write when `.github/workflows/minimal.yml` is missing
   or differs. On a queue repository, do the same for
   `.github/workflows/lens-gate.yml` against `lens-gate.yml`, and plan
   the [trigger guard](queue.md#the-trigger-guard) on a CI job that the
   ruleset requires on every PR. When no such job exists, add a plan
   line that says a person must add the guard. Read `AGENTS.md` at
   `DEFAULT`:

```sh
gh api "repos/REPO/contents/AGENTS.md?ref=DEFAULT" -H 'Accept: application/vnd.github.raw'
```

   Plan a two-way write when it is missing, has no `## Avoozl settings`
   section, or the section lacks a key of the
   [section below](#the-settings-section). Keep the values a section
   already has, except `BOARD: new`, which [board.md](board.md)
   replaces.

   The setup PR also carries the repository-wide review rules,
   `.github/review.md`, and the CI workflows the caller names, so they
   land before the first epic. A spec PR never carries them.

   When the section's `SPEC_PR` is `auto`, or any spec carries a
   `PRs: one` line, the repository lands some specs as one PR. When its
   CI doesn't yet skip draft PRs and run on `ready_for_review`, add a
   plan line that says it must, or each checkpoint push of a one-PR spec
   pays a CI run.

4. **Old PRs.** Nothing posts `review` on a PR until a session reviews
   it. When step 5 adds the `review` context, plan a review run for each
   open PR into `DEFAULT` whose head lacks a `review` status.

5. **Ruleset.** Find the active branch ruleset whose `conditions`
   include `DEFAULT` or `~DEFAULT_BRANCH`:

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
     `review`. On a queue repository, plan `review` as its own write,
     after the [queue tests](queue.md#queue-tests).

   Extra rules and extra contexts stay, with one exception: plan the
   removal of the retired contexts `lens/design`, `lens/code`,
   `lens/doors` and `spec/graph`, which nothing posts any more, in the
   same write that adds `review`.

   Narrowing `allowed_merge_methods` and adding contexts change the rules
   for PRs already open. List the open PRs into `DEFAULT`:

```sh
gh pr list --repo REPO --base DEFAULT --state open --limit 500 --json number,headRefOid
```

   When any is open, mark those two writes `waits for open PRs`, with the
   PR numbers. When they share one ruleset write with other rules, that
   whole write waits.

## Apply

Apply the plan in the same order. Before each one-way write, stop and ask
a person for a yes that names the write, unless `APPROVED` is yes. Skip
every write the plan didn't list.

1. **Labels.** Create each missing one:
   `gh label create NAME --repo REPO --color 0E8A16`. For each retired
   label `OLD`, `needs-human`, `stale` and `one-way-door`, save its issues
   and its PRs to their own files outside Git, so no save overwrites
   another:

```sh
gh issue list --repo REPO --state all --label OLD --limit 1000 --json number,title,state,url > /tmp/repo-setup-SLUG-OLD-issues.json
gh pr list --repo REPO --state all --label OLD --limit 1000 --json number,title,state,url > /tmp/repo-setup-SLUG-OLD-prs.json
```

   `SLUG` is `REPO` with its `/` turned into `-`, such as
   `mtdowling-avoozl`, so the path names no missing folder. When a save
   fails, stop and delete nothing. Then add `hold` to each issue and PR in
   the two `needs-human` files, with
   `gh issue edit N --repo REPO --add-label hold` or
   `gh pr edit N --repo REPO --add-label hold`. Last, delete the three:
   `gh label delete OLD --repo REPO --yes`. Undo is to create each label
   again and add it back to the issues and PRs its files list.
2. **Board.** Make or fix the board, as
   [board.md](board.md#apply-the-board) says.
3. **Setup PR.** Make one branch from `DEFAULT`, such as
   `repo-setup/minimal`, that copies `minimal.yml` to
   `.github/workflows/minimal.yml`, on a queue repository copies
   `lens-gate.yml` to `.github/workflows/lens-gate.yml` and adds the
   [trigger guard](queue.md#the-trigger-guard) to the CI job the plan
   named, and adds the settings section to `AGENTS.md`. When step 2 made
   or found a board, the setup PR writes `BOARD: OWNER/NUMBER`, in place
   of a `BOARD: new` line when there is one. Open one PR into `DEFAULT`
   and land it by the work loop's PR rules: CI and the review pass, then
   it merges with the ruleset's method.
4. **Old PRs.** Run this step right before the write that adds
   `review`. For each open PR into `DEFAULT` whose head lacks a `review`
   status, run the [lens-review](../lens-review/SKILL.md) skill on it in
   a fresh context.

```sh
gh api "repos/REPO/commits/HEAD/status?per_page=100" --jq '[.statuses[].context]'
```

5. **Ruleset.** Apply a write marked `waits for open PRs` only once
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
   [queue tests](queue.md#queue-tests) pass and step 4 has run.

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
- `BOARD`: off
- `BOT_TAG`: (from bot)

A key or a section that is missing takes the default shown here. A value
from a session's seed wins over this file.
```

## Report

Post the plan, and after an apply each write it made, as one comment on
the issue or PR that asked for setup, with `<!-- minimal-agent -->` in
it. A second run on a repository this skill set up
plans nothing.
