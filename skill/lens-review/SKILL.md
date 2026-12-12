---
name: lens-review
description: Review one local commit before its push, one pushed PR,
  one local spec file, or a finished spec's merged work, in a fresh
  context. Picks a risk tier, lints a spec, tries to break code, and
  checks public-surface changes. A local round posts nothing; a pushed
  PR's review posts the review commit status, and on a fail one COMMENT
  review linked from it.
---

# Review a PR

The review checks work it did not write. Run this skill in a fresh
session or subagent, never in the session that wrote the PR. It runs one
of two ways:

- **Local round**, the default for a PR a session writes. The review
  reads a commit in the author's clone before the push and posts
  nothing. It prints its verdict for the author, who fixes each finding
  and starts a new fresh review, as the work loop's
  [Review](../work-loop/SKILL.md#review) section says. The author posts
  the last round's pass once CI passes, as
  [Post a local pass](#post-a-local-pass) says.
- **Pushed PR**, for a PR no author runs local rounds on, such as a
  person's PR, or an open PR when repo-setup adds the `review` context.
  The review posts its result on GitHub.

```sh
gh pr view 42 --repo mtdowling/avoozl --json headRefOid,headRefName,baseRefName,files,body
```

Inputs: `REPO` and the PR number `PR`. Read `HEAD_BRANCH`
(`headRefName`) and `BASE` (`baseRefName`) from that command, and on a
pushed PR review `HEAD` (`headRefOid`) too. A local round gets these
from the caller instead:

- `HEAD`: the full SHA of the commit to review.
- `CLONE`: the author's worktree, which has `HEAD`.
- `LOG`: the PR's [round log](../work-loop/SKILL.md#round-log), or none
  on the first round.

`SCRIPTS` is the [internal scripts](../rules.md#internal-scripts)
folder. The caller may pass `remaining automatic repair rounds: N`, or
`unlimited`, the default. The count never changes the standard. At `0`,
a fail sends the PR to a person.

The ruleset requires `review` on every PR. Everyone with write access is
trusted, so nothing checks who posted a status. The fresh context is for
review quality.

## What the review checks

One review covers the whole PR, by the sections of
[brief.md](brief.md) that apply:

- **Spec PR**, when the PR changes a `.md` file under `specs/`, or a
  companion file a spec in the PR names, as the brief's
  [Companions](brief.md#companions) rule says. A phase PR's own spec
  change, only ticked boxes plus the last phase's move to `specs/done/`,
  is no spec change. On a phase PR with a `Writes spec:` task, this
  section applies to the child spec's file alone.
- **Code PR**, when the PR changes any other file.
- **One-way doors**, on every PR.
- **Addendum**, when `BASE` has one, as [step 2](#steps) says.

## Risk tier

Each review picks a tier for the head it reviews, `high` or `low`, in
[step 1](#steps). The tier sets how the [lenses](#lenses) run, never
what passes. The reviewer picks it, never the author. The PR is `high`
when any one holds:

| Rule | How to check it |
|---|---|
| Spec | The Spec PR section applies. |
| One-way door | A task the PR must meet has a `Door: one-way` bullet in the spec at `origin/BASE`, the body has a `## One-way doors` section, or the brief's [One-way doors](brief.md#one-way-doors) step 1 lists a surface change. |
| CI or release | The diff changes a CI workflow, a release or publish step, a version pin, such as a lockfile, a toolchain file or an action's `@` ref, or a seed or bootstrap file a later build starts from. |
| Security | The diff changes code that handles credentials, tokens, sign-in, permissions, signing, a sandbox or a safety policy, or that parses input from outside a trust boundary. |
| Size | The diff changes more than [200](../rules.md#fixed-values) lines, as below. |
| Addendum | An addendum rule names the change as high risk. |

Every other PR is `low`, such as code inside an approved design, tests
and docs. When a rule is in doubt, pick `high`. A changed binary file
prints `binary`, which is over the size:

```sh
git diff --numstat origin/BASE...HEAD |
  awk '$1 == "-" { b = 1 } { n += $1 + $2 } END { print b ? "binary" : n + 0 }'
```

The review body names the tier and the first rule that set it. Each
round picks again on its own head.

## Lenses

Each section that applies is a lens. The session that runs this skill is
the coordinator. It runs step 1, then runs the lenses by the tier:

- **High: split.** Start one fresh-context subagent per lens, all at
  once, as the work loop's [Review](../work-loop/SKILL.md#review)
  step 2 starts a review, and wait for them all. A harness with no
  subagents and no separate sessions runs them one after another in the
  coordinator, writing each lens's independent pass down before the
  next.
- **Low: one combined lens** in the coordinator. It reads the diff once
  against the brief's [Code PR](brief.md#code-pr) section and the
  addendum. When it finds a fact a `high` rule names, the review is
  `high`: run the split before the verdict.

A split lens gets this skill, the brief's opening and its own section,
the diff, the PR's steering comments, the spec, the worktree path and
the round. Each lens runs steps 2 and 3 for itself, posts nothing, and
returns its acceptance or rule lines, its doors lines, its findings with
evidence and its **Minor** notes. The coordinator runs steps 4 to 8: it
merges the results into one body, keeps one finding per root cause, and
prints one verdict for a local round, or posts one review and one
status for a pushed PR.

## Red checks only

For a pushed PR review only. When all of these hold, in order, the
review would only repeat the last one:

1. `rounds` lists an earlier review, and its newest head, `LAST`, has
   the same tree as `HEAD`: `git diff --quiet LAST HEAD`.
2. A required check other than `review` fails on `HEAD`.
3. Every fail in the review at `LAST` is a failing required check.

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
   session's. A pushed PR review fetches the head from GitHub; a local
   round makes it from `CLONE`:

```sh
git fetch origin HEAD_BRANCH BASE
git worktree add --detach /tmp/review-PR HEAD
git -C CLONE fetch origin BASE
git -C CLONE worktree add --detach /tmp/review-PR HEAD
```

   When [Red checks only](#red-checks-only) holds, do what it says. Run
   no checks: the author ran them, as rules.md's
   [fixed values](../rules.md#fixed-values) say. A lens runs a focused
   command only for a finding's evidence. Then pick the
   [tier](#risk-tier), and list the diff's public surface changes, as
   the brief's [One-way doors](brief.md#one-way-doors) step 1 says, for
   the one-way doors lens.
2. Read what the PR must meet, by its kind. A phase PR's head starts
   with `phase/` and its body has `<!-- spec-phase:PATH phase:PHASE -->`.
   Its tasks are the leaves under phase `PHASE` of the spec at `PATH`,
   every leaf for `all`. Read each task's acceptance and `Door:` bullet
   from the spec at `origin/BASE`, never at `HEAD`, so a PR can't change
   what it must meet. A steering comment is a comment without the
   `<!-- minimal-agent -->` marker.

   | PR kind | Acceptance | One-way doors |
   |---|---|---|
   | Phase PR | each task's acceptance bullets and the steering comments; at `HEAD` every task is ticked, and the spec's diff only ticks boxes, plus the move to `specs/done/` in the last phase | each task's `Door:` bullet |
   | Phase PR with a `Writes spec:` task | the above, plus the brief's Spec PR rules for the child spec | the above |
   | Spec PR | the brief's Spec PR rules, its companions included | the PR adds no file outside the spec and its companions |
   | [Small PR](../rules.md#small-prs), on a head branch that starts with `fix/` | its plan checklist, and the small PR bar | none allowed |
   | Any other PR, such as one a person asked for | its body | its `## One-way doors` section |

   The addendum is the repository's own review rules. Read it, and each
   file it names, at `BASE`, never from the worktree, and record the
   commit:

```sh
git show "origin/BASE:.github/review.md" 2>/dev/null
git rev-parse origin/BASE
```

3. Review, as the [brief](brief.md) says. An addendum rule is a brief
   rule; when one conflicts with the brief, follow the brief and list
   the conflict under **Minor**. Review in two passes:
   1. **Independent pass.** Review the full diff,
      `git diff origin/BASE...HEAD`, against what step 2 read. Write
      down your findings before you read any earlier review, any PR
      comment or the writer's explanation in the body.
   2. **Recheck.** Read each earlier review, found by its `review head:`
      marker, each earlier round in `LOG`, and the diff from the newest
      reviewed head to `HEAD`. Run each earlier failing case again, and
      the nearby cases that could fail for the same reason.

   This review's round is one more than the earlier failing reviews:
   the count `sh SCRIPTS/rounds REPO PR` prints on its first line, plus
   the failing rounds in `LOG`. Review 1 fails on every real finding.
   With earlier reviews, fail only on:

   - an earlier finding still present,
   - a real finding in text or code changed since the newest reviewed
     head,
   - an acceptance line or rule still unmet: on review 2, any; from
     review 3 on, only one an earlier review named, or in changed text
     or code, or
   - a regression: something that works at `origin/BASE` and breaks at
     `HEAD`.

   List any other new finding under **Minor**.
4. A local round reads no checks, since no CI has run on `HEAD`. A
   pushed PR review reads the head's required checks now, after the
   lenses:

```sh
gh api repos/REPO/rules/branches/BASE \
  --jq '.[] | select(.type == "required_status_checks") | .parameters.required_status_checks[].context'
gh pr checks PR --repo REPO --required --json name,state,link
```

   Leave out `review`. A required context with no row is pending. While
   one is pending, sleep at most 10 minutes and read again. Never post a
   verdict while one is pending, unless it never started: 30 minutes
   after this review started it still has no row or a `QUEUED`,
   `WAITING`, `REQUESTED` or `EXPECTED` state. Then post on the code
   alone, name it in the status as step 6 says, and on a fail add
   `Never started: CHECK` to the body. Each failing required check is a
   real finding, with its failing step from
   `gh run view RUN_ID --repo REPO --log-failed` as evidence.

   The verdict is `pass` with no real finding and `fail` with one or
   more. A pushed PR review that passes writes no body. Otherwise write
   the body to `/tmp/review-PR.md`. After the
   [tag](../rules.md#tag-every-post), write the tier line,
   `Risk: high: <the rule and the file or fact>` or `Risk: low`, then
   one line per acceptance line or rule, `1. pass`, `2. fail: <the
   case>` or `3. minor: <the case>`. When the diff changes a public
   surface, add a `One-way doors:` list, one line per change. With an
   addendum, add `Addendum: .github/review.md at <full BASE SHA>`. At
   `remaining automatic repair rounds: 0`, add
   `Final automatic review: a fail sends this PR to a person.`

   List each real finding under **Findings**, one line each with a short
   title and its `file:line`, grouped by root cause, most severe first.
   In a pushed PR review, a finding on a line of the diff also gets a
   line comment there; every other finding keeps its evidence in the
   body. Under **Minor**, list each line step 3 put there, then other
   notes worth the author's time. End with two markers, the head being
   the full SHA you reviewed:

```markdown
<!-- minimal-agent -->
<!-- review head:0123456789abcdef0123456789abcdef01234567 verdict:fail -->
```

   A local round skips steps 5 and 6.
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
7. A local round prints the body for the caller. Delete the body and
   comments files, then remove the worktree with
   `git worktree remove /tmp/review-PR`, or
   `git -C CLONE worktree remove /tmp/review-PR`.
8. Return the verdict: the review URL on a pushed PR's fail, or the
   printed body for a local round, and any skill problem, as rules.md's
   [Sort a follow-up first](../rules.md#sort-a-follow-up-first) case 4
   says.

## Post a local pass

The author runs this once the last local round passed and the author
pushed that commit. It puts the fresh reviewer's verdict and the round
log on GitHub, bound to `PASS`, the SHA in the pass round's
`review head:` marker.

1. Read the PR's head. When it isn't `PASS`, post nothing: the new head
   needs its own rounds.
2. Read the required checks on `PASS` as [step 4](#steps) does,
   counting its 30 minutes from the push. When one fails, post nothing:
   the failure is a round.
3. Write `/tmp/pass-PR.md`: every round in the round log, oldest first,
   with its head, its tier, its verdict, each finding's title and
   `file:line`, and the commit that fixed it, then the pass round's
   **Minor** notes and `Addendum:` line, and the two markers:

```markdown
Review passed on 0123456 after 2 rounds.

1. 89abcde, low: fail
   - `post` drops the tag on an empty body (`skill/scripts/internal/post:42`).
     Fixed in 4567def; searched every `post` kind for the same case.
2. 0123456, low: pass

<!-- minimal-agent -->
<!-- review head:0123456789abcdef0123456789abcdef01234567 verdict:pass -->
```

4. Read the PR's head again. When it is still `PASS`, post the comment,
   then the status linked to it, naming a check that never started as
   step 6 does:

```sh
sh SCRIPTS/post REPO pr-comment PR /tmp/pass-PR.md
gh api repos/REPO/statuses/PASS -f state=success -f context=review \
  -f target_url=COMMENT_URL -f description='Passed'
```

## Review a finished spec

When a spec's last phase lands, one more review reads the spec's whole
merged work, to find what shows only across phases. It sets no status
and posts nothing. One fresh reviewer runs it, with no lens split.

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

## The brief

[brief.md](brief.md) is a plain prompt file. Each lens reads its opening
and its own section, or the addendum, then the diff, its steering
comments and the spec. Only `.github/review.md` is an addendum.
