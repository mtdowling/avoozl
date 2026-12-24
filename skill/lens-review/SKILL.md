---
name: lens-review
description: Review one local commit before its push, one pushed PR,
  one local spec file, or a finished spec's merged work, in a fresh
  context. Runs all applicable lenses together and reviews only the
  changes since the last review on a follow-up. A local review posts
  nothing; a pushed PR's review posts the review commit status, and on
  a fail one COMMENT review linked from it.
---

# Review a PR

Read the [review mode](../rules.md#review-mode) on the target base first.
When reviews are waived, return without reviewing, posting a verdict or
requesting a waiver. Apply this to every review path in this skill.

The review checks work it did not write. Run this skill in a fresh
session or subagent, never in the session that wrote the PR. It runs one
of two ways:

- **Local review**, the default for a PR a session writes. The review
  reads a commit in the author's clone before the push, posts nothing
  and prints its verdict.
- **Pushed PR**, for a PR with no local review, such as a
  person's PR. The review posts its result on GitHub.

```sh
gh pr view 42 --repo mtdowling/avoozl --json headRefOid,headRefName,baseRefName,files,body
```

Inputs: `REPO` and the PR number `PR`. Read `HEAD_BRANCH`
(`headRefName`) and `BASE` (`baseRefName`) from that command, and on a
pushed PR review `HEAD` (`headRefOid`) too. A local review gets these
from the caller instead:

- `HEAD`: the full SHA of the commit to review.
- `CLONE`: the author's worktree, which has `HEAD`.
- `LOG`: the PR's [review log](../work-loop/SKILL.md#review-log), when
  available.

`SCRIPTS` is the [internal scripts](../rules.md#internal-scripts)
folder. The author [verifies repairs](../work-loop/SKILL.md#review)
after a review.

## What the review checks

Use the sections of [brief.md](brief.md) that apply to the
[review diff](#review-diff) or an earlier finding you must recheck:

- **Spec PR**, for changes to a `.md` file under `specs/` or a
  companion file a spec in the PR names, as the brief's
  [Companions](brief.md#companions) rule says. A phase PR's spec
  change, only ticked boxes, the last phase's move to `specs/done/` and
  [check-printed spec fixes](../rules.md#check-printed-spec-fixes), is
  no spec change. A [ride-along spec fix](../rules.md#ride-along-fixes)
  is one. On a phase PR, this section applies only to its ride-along
  spec fixes and to the child spec's file of a `Writes spec:` task.
- **Code PR**, for changes to any other file.
- **One-way doors**, on every PR.
- **Addendum**, when `BASE` has one, as [step 2](#steps) says.

## Lenses

Run all applicable lenses in the same fresh reviewer. Read the review
diff once against the applicable criteria, then return one verdict with
one finding per root cause.

## Review diff

When `LOG` records a second review for `HEAD`, use its pre-revision SHA
as `LAST`. It defines the comparison for that candidate.

Find `LAST`, the most recent independently reviewed or author-verified
head of this PR, when the log supplies no comparison. Use the reviewed
and verified SHAs in `LOG`, the failed pushed reviews from
`sh SCRIPTS/rounds REPO PR`, the `independent-review:` records and local
pass comments. A pushed review's successful `review` status can also
identify a reviewed head in the PR's history, but one whose description
starts `Review skipped by owner` is an
[owner waiver](../work-loop/SKILL.md#owner-waiver) and marks no reviewed
head. Use log order or posting
time to choose the latest. A CI failure alone gives no reviewed head.

Use `git diff LAST HEAD` on a follow-up. Fetch `LAST` if needed. When
there is no previous review or its commit is unavailable, use
`git diff origin/BASE...HEAD` and say which comparison you used.

## Red checks only

For a pushed PR review only. When all of these hold, in order, the
review would only repeat the last one:

1. `rounds` lists an earlier review, and its newest head, `FAILED_HEAD`,
   has the same tree as `HEAD`: `git diff --quiet FAILED_HEAD HEAD`.
2. A required check other than `review` fails on `HEAD`.
3. Every fail in the review at `FAILED_HEAD` is a failing required check.

Then run no lens. Write a short note to `/tmp/red-PR.md` that names each
failing check and its failing step, from
`gh run view RUN_ID --repo REPO --log-failed`, post it, and link the
status to it:

```sh
sh SCRIPTS/post REPO pr-comment PR /tmp/red-PR.md
gh api repos/REPO/statuses/HEAD -f state=failure -f context=review \
  -f target_url=COMMENT_URL -f description='Red check: CHECK'
```

The note has no `review head:` marker, so `rounds` doesn't count it.
Run step 7 and return the note's URL. The author fixes the checks.

## Steps

1. Review `HEAD` only, in a private worktree outside every other
   session's. A pushed PR review fetches the head from GitHub, and keeps
   the time as `STARTED`, from `date -u +%Y-%m-%dT%H:%M:%SZ`; a local
   round makes it from `CLONE`:

```sh
git fetch origin HEAD_BRANCH BASE
git worktree add --detach /tmp/review-PR HEAD
git -C CLONE fetch origin BASE
git -C CLONE worktree add --detach /tmp/review-PR HEAD
```

   When [Red checks only](#red-checks-only) holds, do what it says. Select
   the [review diff](#review-diff). Use the author's required check
   results. Run the fix command for a
   [check-printed spec fix](../rules.md#check-printed-spec-fixes) as
   that section says, and focused commands when a finding needs evidence.
2. Read what the PR must meet, by its kind. A phase PR's head starts
   with `phase/` and its body has `<!-- spec-phase:PATH phase:PHASE -->`.
   Its tasks are the leaves under phase `PHASE` of the spec at `PATH`,
   every leaf for `all`. `PHASE` may name several phases, comma
   separated, as rules.md's [PR scope](../rules.md#pr-scope) says: the
   tasks are then the leaves under each. Read each task's acceptance and
   `Door:` bullet from the spec at `origin/BASE`, never at `HEAD`, so a
   PR can't change what it must meet. The one exception is a task that a
   [ride-along spec fix](../rules.md#ride-along-fixes) rewords or adds:
   check the fix by the brief's Spec PR section and that rule, then read
   that task at `HEAD`. Fail a fix that weakens an acceptance line.
   Read `PR_SCOPE` from `## Avoozl settings` in the `AGENTS.md` at
   `origin/BASE`. Unless it is `spec`, fail a marker that names several
   phases, a `## Fixes` section and any ride-along fix, which belong in
   other PRs. A steering comment is a comment without the
   `<!-- code-agent -->` marker.

   | PR kind | Acceptance | One-way doors |
   |---|---|---|
   | Phase PR | each task's acceptance bullets and the steering comments; at `HEAD` every task is ticked, and the spec's diff only ticks boxes, plus the move to `specs/done/` in the last phase, the lines of a [check-printed spec fix](../rules.md#check-printed-spec-fixes), which the review checks as that section says, and any [ride-along fixes](../rules.md#ride-along-fixes); each line of its `## Fixes` section, checked like a small PR's plan | each task's `Door:` bullet; a ride-along fix opens none |
   | Spec PR | the brief's Spec PR rules, its companions included | the PR adds no file outside the spec and its companions |
   | [Small PR](../rules.md#small-prs), on a head branch that starts with `fix/` | its plan checklist; its size and areas are never a finding | none allowed |
   | Any other PR, such as one a person asked for | its body | its `## One-way doors` section, as [In a PR body](../rules.md#in-a-pr-body) says |

   The addendum is the repository's own review rules. Read it, and each
   file it names, at `BASE`, never from the worktree, and record the
   commit:

```sh
git show "origin/BASE:.github/review.md" 2>/dev/null
git rev-parse origin/BASE
```

3. Review the selected diff against the [brief](brief.md) and the
   requirements from step 2, with [rules.md](../rules.md) read first,
   as the brief says. Apply rules.md and the brief when an addendum rule
   conflicts and list the conflict under **Minor**. Write down findings
   from the diff before reading earlier findings or the writer's
   explanation.

   On a follow-up, recheck open findings from the earlier reviews and
   review log, including nearby cases that could fail for the same
   reason. Read unchanged code or text when it provides context for a
   change or a recheck. Fail on an open finding that still holds or a
   real finding caused by the reviewed changes. List unrelated findings
   under **Minor**. When the full diff was needed because `LAST` is
   unavailable, apply the initial review standard and recheck any
   earlier findings you have.
4. A local review reads no checks, since no CI has run on `HEAD`. A
   pushed PR review reads the head's required checks now, after the
   lenses:

```sh
sh SCRIPTS/checks REPO BASE HEAD STARTED
```

   It prints `pass CHECK`, `skipped CHECK URL`, `fail CHECK URL`,
   `pending CHECK` or `unstarted CHECK` for each required check but
   `review`. While one is `pending`, sleep at most 10 minutes and run it
   again, and never post a verdict. A `skipped` check passes on a draft.
   On a ready PR it never ran the code: rerun it as the `skipped` case
   of [Post a local pass](#post-a-local-pass) says, and post no verdict
   until it runs. An `unstarted` check had no run 30 minutes after
   `STARTED`: post on the code alone, name it in the status as step 6
   says, and on a fail add `Never started: CHECK` to the body. Each
   `fail` is a real finding, with its failing step from
   `gh run view RUN_ID --repo REPO --log-failed` as evidence.

   The verdict is `pass` with no real finding and `fail` with one or
   more. A pushed PR review that passes writes no body. Otherwise write
   the body to `/tmp/review-PR.md`. After the
   [tag](../rules.md#tag-every-post), name the review diff's two commits,
   then write one line per acceptance line or rule checked, `1. pass`,
   `2. fail: <the case>` or `3. minor: <the case>`. When the diff changes
   a public surface, add a `One-way doors:` list, one line per change.
   With an addendum, add `Addendum: .github/review.md at <full BASE SHA>`.

   List each real finding under **Findings**, one line each with a short
   title and its `file:line`, grouped by root cause, most severe first.
   In a pushed PR review, a finding on a line of the diff also gets a
   line comment there; every other finding keeps its evidence in the
   body. Under **Minor**, list each line step 3 put there, then other
   notes worth the author's time. End with two markers, the head being
   the full SHA you reviewed:

```markdown
<!-- code-agent -->
<!-- review head:0123456789abcdef0123456789abcdef01234567 verdict:fail -->
```

   A local review skips steps 5 and 6.
5. On a fail, write the line comments to `/tmp/review-PR.json`, a JSON
   array, or `[]`. Each entry has `path`, `line` (the line at `HEAD`),
   `"side": "RIGHT"` and `body`, with no tag line. A range adds
   `start_line`. A removed line takes `"side": "LEFT"` and its line at
   `BASE`. Read the PR's head again; when it moved, post nothing and
   review the new head. Otherwise post:

```sh
sh SCRIPTS/post REPO pr-review-lines PR /tmp/review-PR.md HEAD /tmp/review-PR.json
```

   When GitHub refuses a line that isn't in the diff, move those
   findings into the body and post again with `[]`.
6. Post the status on `HEAD`. On a pass, read the PR's head again first,
   and review the new head when it moved:

```sh
gh api repos/REPO/statuses/HEAD -f state=success -f context=review \
  -f description='Passed'
gh api repos/REPO/statuses/HEAD -f state=failure -f context=review \
  -f target_url=REVIEW_URL -f description='Findings to fix'
```

   When step 4 stopped waiting for a check, end the description with
   `; never started: CHECK`, or `never started: CHECK +2` for several.
   The review adds no label.
7. A local review prints the body for the caller. Delete the body and
   comments files, then remove the worktree with
   `git worktree remove /tmp/review-PR`, or
   `git -C CLONE worktree remove /tmp/review-PR`.
8. Return the verdict: the review URL on a pushed PR's fail, or the
   printed body for a local review, and any skill problem, as rules.md's
   [Sort a follow-up first](../rules.md#sort-a-follow-up-first) case 4
   says.

## Post a local pass

The author runs this after an independent review, verification of any
repairs, and the push of the verified commit `PASS` at time `PUSHED`.
Use the reviewer's head as `PASS` when it passed and the author made
no changes. Otherwise use the final SHA the author verified.

Write `/tmp/pass-PR.md` with the SHA and verdict of each independent
review, the finding locations and how the author resolved them, and
the verification evidence and final SHA. Include any **Minor** notes
and `Addendum:` line from the review. Use this form:

```markdown
Independent review at 89abcde found an empty-body bug in `post`
(`skill/scripts/internal/post:42`). The author fixed it in 0123456
and reran the original case on that commit. The output included
the tag, and the local checks passed.
```

```sh
sh SCRIPTS/pass REPO BASE PR PASS /tmp/pass-PR.md PUSHED
```

`pass` adds the markers, posts the comment and then the `review` status
linked to it, and prints `posted URL`. Otherwise it posts nothing and
prints why:

- `moved HEAD`: verify the new head before posting its status.
- `skipped CHECK URL`: the ready PR's check skipped, most often because
  its run read the PR as a draft. Rerun it once, as
  [Rerun a check](../rules.md#rerun-a-check) says, with
  `gh run rerun RUN_ID --repo REPO`, `RUN_ID` being the number after
  `/runs/` in `URL`, then run `pass` again once it finishes. When it
  skips again, add `hold` and post the
  [stop comment](../rules.md#comment-before-you-stop) naming it: the
  workflow still gates on the event's draft flag, which a rerun reuses,
  and needs repo-setup's [Drafts wait](../repo-setup/SKILL.md#plan)
  rule.
- `fail CHECK URL`: fix and verify the failing check as
  [Review](../work-loop/SKILL.md#review) says.
- `pending CHECK`: sleep at most 10 minutes and run it again. A check
  with no run 30 minutes after `PUSHED` doesn't hold the pass up: the
  status names it.

## Review a finished spec

When a spec's last phase lands, one more review reads the spec's whole
merged work, to find what shows only across phases. It sets no status
and posts nothing. One fresh reviewer runs it.

Inputs: `REPO`, `BASE`, `PATH`, the spec's path under `specs/todo/`,
and its phase PRs' merge commits, oldest first. `NAME` is the spec's
file name without `.md`, and `DONE` is `PATH` with `specs/todo/` read
as `specs/done/`.

1. With one merge commit, that PR's review read all of it: return
   `skipped: one PR`.
2. In a private worktree at `origin/BASE`, read the spec at `DONE` as
   the last commit, `LAST`, left it, and the combined diff of the files
   the commits touched, from before the oldest, `FIRST`, to `LAST`:

```sh
git fetch origin BASE
git worktree add --detach /tmp/review-spec-NAME origin/BASE
cd /tmp/review-spec-NAME
git show "LAST:DONE"
files=$(for c in SHAS; do git diff --name-only "$c^1" "$c"; done | sort -u)
git diff "FIRST^1" "LAST" -- $files
```

   Shortcut: the combined diff also holds other PRs' changes to those
   files; check a line with `git blame` before you call it the spec's.
3. Review as the brief's [Finished spec](brief.md#finished-spec)
   section says, with each finding's `file:line` at `origin/BASE`.
4. Write `/tmp/review-spec-NAME.md`: `Finished spec review of DONE at
   LAST`, then `R1. pass` or `R2. fail: <the case>` per requirement,
   **Findings** with evidence, and **Minor**, or `No findings.`
5. Remove the worktree and return the body's path.

## Run on a local spec file

To check a spec before it has a PR, review a path by the brief's Spec PR
section, post nothing, and print the body with
`<!-- review head:local verdict:pass -->` or `verdict:fail`. Read the
addendum at `origin/<default branch>`.
