---
name: lens-review
description: Review one local commit before its push, one pushed PR,
  one local spec file, or a finished spec's merged change, in a fresh
  context. Picks a risk tier, checks a spec and its issue graph, tries
  to break code, and checks public-surface changes. A local round posts
  nothing; a pushed PR's review posts the review commit status, and on
  a fail one COMMENT review linked from it.
---

# Review a PR

The review checks work it did not write. Run this skill in a fresh
session or subagent, never in the session that wrote the PR. It runs one
of two ways:

- **Local round**, the default for a PR a session writes. The review
  reads a commit in the author's clone before the author pushes it, and
  posts nothing. It prints its verdict for the author, who fixes each
  finding and starts a new fresh review, as the work loop's
  [Review](../work-loop/SKILL.md#review) section says. GitHub sees only
  the last round's result, which the author posts once CI passes, as
  [Post a local pass](#post-a-local-pass) says.
- **Pushed PR**, for a PR whose head no author is running local rounds
  on: a person's PR, another session's
  [stalled](../work-loop/SKILL.md#stalled-reviews) PR, or an open PR
  when repo-setup adds the `review` context. Nobody would read a local
  verdict on those, so the review posts its result on GitHub.

```sh
gh pr view 42 --repo mtdowling/avoozl --json headRefOid,headRefName,baseRefName,files,body
```

Inputs: `REPO` and the PR number `PR`. Read `HEAD_BRANCH`
(`headRefName`) and `BASE` (`baseRefName`) from that command. A pushed
PR review reads `HEAD` (`headRefOid`) there too. A local round gets
these from the caller instead:

- `HEAD`: the full SHA of the commit to review.
- `CLONE`: the author's worktree, which has `HEAD`.
- `LOG`: the PR's [round log](../work-loop/SKILL.md#round-log), which
  holds the earlier local rounds, or none on the first.

`SCRIPTS` is the [internal scripts](../rules.md#internal-scripts)
folder.

The caller may also pass `remaining automatic repair rounds: N`, the fix
rounds the work loop has left if this review fails, or `unlimited`. With
no such line, take `unlimited`. The count never changes the standard:
apply the same brief and the same evidence bar at any count. Only the
review's round, counted in [step 3](#steps), limits what fails. At `0`, this
is the final automatic review, and a fail ends the loop's repairs and
sends the task to a person.

A stacked PR, whose body says `Stacked on #N`, has the lower PR's
branch as its `BASE`. Its diff
against `BASE` holds only its own change, so review that diff and leave
the lower PR's change to the lower PR's review. After the lower PR
merges, `BASE` is the default branch again.

A pushed PR review posts a `review` commit status on the head it
reviewed. A pass posts nothing else. A fail also posts one COMMENT
review on that head, and the status links to it. Its body is the
summary, and each finding on a line of the PR's diff is a line comment
on that line. The work loop replies on each thread and resolves it, so
a repository that requires conversation resolution waits only until the
repair.

The ruleset on the default branch requires `review` on every PR. Everyone
with write access is trusted, so nothing checks who posted a status. The
fresh context is for review quality.

## What the review checks

One review covers the whole PR, by the sections of
[brief.md](brief.md) that apply:

- **Spec PR**, when the PR changes a spec, a `.md` file under `specs/`,
  or a companion file a spec in the PR names, as the brief's
  [Companions](brief.md#companions) rule says.
  This includes the graph check: each spec under `specs/todo/` needs a
  section in one of the PR's graph comments that `graph-check` matches
  at the head.
- **Code PR**, when the PR changes any file that is neither a spec nor
  a companion.
- **One-way doors**, on every PR.
- **Addendum**, when `BASE` has one, as [step 2](#steps) says.

A PR that changes a spec and another file gets every section in one
review.

## Risk tier

Each review, a local round or a pushed PR, picks a tier for the head
it reviews, `high` or `low`, in [step 1](#steps). The tier sets how
the [lenses](#lenses) run, never what passes: the bar, the evidence and
the round rules are the same for both. The reviewer picks it, never the
author, from these facts at `HEAD`. The PR is `high` when any one
holds:

| Rule | How to check it |
|---|---|
| Spec | The Spec PR section of [What the review checks](#what-the-review-checks) applies. |
| One-way door | A task issue the body names has a `Door: one-way` line, the body has a `## One-way doors` section, or the brief's [One-way doors](brief.md#one-way-doors) step 1 lists a surface change. |
| CI or release | The diff changes a CI workflow, such as a file under `.github/workflows/`, a release or publish step, a version pin, such as a lockfile, a toolchain file or an action's `@` ref, or a seed or bootstrap file a later build starts from. |
| Security | The diff changes code that handles credentials, tokens, sign-in, permissions, signing, a sandbox or a safety policy, or that parses input from outside a trust boundary. |
| Size | The diff changes more than [`SMALL_PR_LINES`](../rules.md#settings) lines, read as below. |
| Addendum | An addendum rule names the change as high risk, such as a path only that repository knows is risky. |

Every other PR is `low`, such as code inside an approved design, tests
and docs. When a rule is in doubt, pick `high`. Count the lines on the
whole PR diff, a set's or a one-PR spec's included. A changed binary
file has no line count, so it prints `binary`, which is over the size:

```sh
git diff --numstat origin/BASE...HEAD |
  awk '$1 == "-" { b = 1 } { n += $1 + $2 } END { print b ? "binary" : n + 0 }'
```

The review body names the tier and the first rule that set it, as
[step 4](#steps) says. Each round picks again on its own head, so a fix
that grows the diff past `SMALL_PR_LINES` makes the next round `high`.

## Lenses

Each section that applies is a lens. The session that runs this skill is
the coordinator, a fresh context that saw none of the work. It runs
step 1, then runs the lenses by the [tier](#risk-tier):

- **High: split.** Start one fresh-context subagent per lens that
  applies, all at once, and wait for them all. The lenses run side by
  side, which saves wall time, and each lens reads only what its
  section needs.
- **Low: one combined lens** in the coordinator, with no subagent. It
  reads the diff once against the brief's
  [Code PR](brief.md#code-pr) section: correctness, tests and fit with
  each task's acceptance and its spec. With an addendum, it applies the
  addendum's rules in the same pass and returns the `Addendum:` line.
  The one-way doors lens needs no run: the tier pick already listed the
  PR's surface changes and found none. When the pass finds a fact a
  `high` rule names, the review is `high`: run every lens that applies
  as a split before the verdict, and name the rule in the body.

A split lens gets only this skill, the brief's opening and its own
section (the addendum lens gets the addendum), the diff, the task
issues, the spec, the worktree path, the review's round, counted as
step 3 says, and the caller's `remaining automatic repair rounds`. Each
lens, split or combined, runs steps 2 and 3 for its lens alone, posts
nothing, and returns its acceptance or rule lines, its doors lines, its
findings with evidence, its **Minor** notes, and for the addendum lens
the `Addendum:` line. The coordinator then runs steps 4 to 8: it merges
the lenses' results into one body, keeps one finding for each root
cause, and prints one verdict for a local round, or posts one review
and one status for a pushed PR.

Start each split lens as the work loop's
[Review](../work-loop/SKILL.md#review) section starts a review. When
this session can't start a subagent, such as a subagent itself, start
each lens as a separate session in the background, such as `claude -p`,
and read what each prints. A harness with neither runs a `high`
review's lenses in the coordinator, one after another, and writes each
lens's independent pass down before the next lens starts.

## Red checks only

This rule is for a pushed PR review; a local round has no CI to read. A
pushed PR review would only repeat the last one when all of these hold.
Check them in this order, and stop at the first that fails:

1. `rounds`, as [step 3](#steps) runs it, lists an earlier review, and
   its newest head, `LAST`, has the same tree as `HEAD`:
   `git diff --quiet LAST HEAD`.
2. A required check other than `review` fails on `HEAD`, read as
   [step 4](#steps) reads them.
3. Every fail in the review at `LAST` is a failing required check.

Then run no lens and post no review. Write a short note to
`/tmp/red-PR.md` that names each failing check and its failing step,
read with `gh run view RUN_ID --repo REPO --log-failed`. Post it, and
link the status to the URL `post` prints. Name the checks in the
description as step 6 names them:

```sh
sh SCRIPTS/post REPO pr-comment PR /tmp/red-PR.md
gh api repos/REPO/statuses/HEAD -f state=failure -f context=review \
  -f target_url=COMMENT_URL -f description='Red check: CHECK'
```

The note has no `review head:` marker, so `rounds` doesn't count it.
The note is no verdict, so it waits for no pending check. Delete the
note, run step 7 and return the note's URL to the caller. The author
fixes the checks.

## Steps

1. Review `HEAD` only. Check out a private worktree at it, outside every other
   session's worktree. A pushed PR review fetches the head from GitHub:

```sh
git fetch origin HEAD_BRANCH BASE
git worktree add --detach /tmp/review-PR HEAD
```

   A local round makes the worktree from the author's clone, which has
   `HEAD` before any push:

```sh
git -C CLONE fetch origin BASE
git -C CLONE worktree add --detach /tmp/review-PR HEAD
```

   When [Red checks only](#red-checks-only) holds, do what it says
   instead of steps 2 to 6. Read `LENS_CHECKS` from the
   [settings](../rules.md#settings) on `BASE`.

```sh
git show origin/BASE:AGENTS.md | grep -E '^- `LENS_CHECKS`:'
```

   - `run`: the coordinator runs the checks AGENTS.md names in the
     worktree while the lenses run. Each failing check is a real
     finding.
   - `ci`: run no checks. A pushed PR review starts at once, without
     waiting for CI, and reads the head's CI results last, in
     [step 4](#steps). A lens runs a focused command from AGENTS.md only
     when it needs evidence for a finding.

   Then pick the [tier](#risk-tier). The coordinator reads the `Door:`
   line of each task issue the body names, the body's
   `## One-way doors` section and the addendum, as step 2 reads it,
   and lists the diff's public surface changes as the brief's
   [One-way doors](brief.md#one-way-doors) step 1 says. It hands that
   list to the one-way doors lens of a `high` review.
2. Each lens runs this step and step 3 for its own section, as
   [Lenses](#lenses) says.
   Read what the PR must meet, by the PR's kind. A task issue is one the
   body names with a `<!-- task-issue: N -->` marker, one per member of
   a set or one-PR spec. A steering comment is a comment on the issue
   without the
   `<!-- minimal-agent -->` marker.

   | PR kind | Acceptance | One-way doors |
   |---|---|---|
   | Task PR | each task issue's acceptance list and steering comments, for every member | each task issue's `Door:` line, when it has one |
   | Spec PR | the Spec PR rules in the brief, its companions included | the PR adds no file outside the spec and the companions it names |
   | Writing task | the brief's Spec PR rules, plus the acceptance list of each task issue with a `<!-- writes-spec: PATH -->` marker | that issue's `Door:` line, when it has one |
   | No-issue fix, on a head branch that starts with `fix/` | its plan checklist, one line per plan step | none allowed |
   | PR with no task issue, such as a fix a person asked for | its body | its `## One-way doors` section, when it has one |

   Every kind also takes the caller's `remaining automatic repair
   rounds: N`, as the [opening section](#review-a-pr) says.

   The addendum lens, or a `low` review's combined lens, applies the
   addendum, the repository's own review rules. The coordinator reads
   it in step 1 too, but only for a rule that names a change as high
   risk. Read it at `BASE`
   with `git show`, never from the worktree at `HEAD`, so a PR can't
   change the rules that review it. A missing file means no addendum.
   Record the `BASE` commit you read it at:

```sh
git show "origin/BASE:.github/review.md" 2>/dev/null
git rev-parse origin/BASE
```

   Read the addendum right after the brief. When it names files to
   read, such as an architecture document, read each one at `BASE` too,
   with `git show "origin/BASE:PATH"`, never from the worktree.
3. Review, as the [brief](brief.md) says. Apply each addendum rule as a
   brief rule: a real finding fails the review. An addendum only adds
   rules. When one conflicts with the brief, such as a rule that would
   relax a brief rule, follow the brief and list the conflict under
   **Minor**. Review in two passes, in this order:
   1. **Independent pass.** Review the full diff,
      `git diff origin/BASE...HEAD`, against what step 2 read. Write
      down your findings and the cases you checked in your draft before
      you read any earlier review, any PR comment or the writer's
      explanation in the PR body. From the body, read only what step 2
      names: its markers, a no-issue fix's plan checklist and its
      `## One-way doors` section.
   2. **Recheck.** When earlier heads of the PR were reviewed, read each
      earlier review, found by the `review head:` marker, and the diff
      from the newest reviewed head to `HEAD`. A local round also reads
      each earlier round in `LOG`. Run each earlier failing case again,
      and the nearby cases that could fail for the same reason.

   This review's round is one more than the earlier failing reviews on
   the PR, the count the work loop reads too. On GitHub they are the
   reviews with a `review head:SHA verdict:fail` marker. `rounds` prints
   their count on its first line, then each one's head SHA and URL,
   oldest first. A local round adds the failing rounds in `LOG`, as the
   [round log](../work-loop/SKILL.md#round-log) counts them. With a
   count of 0, this is review 1.

```sh
sh SCRIPTS/rounds REPO PR
```

   With earlier reviews, fail the head only on one of these, each shown
   with the same evidence as any finding:

   - an earlier finding still present,
   - a real finding in text or code changed since the newest reviewed
     head,
   - an acceptance line or brief rule still unmet: on review 2, any such
     line or rule; from review 3 on, only a gap an earlier review named,
     or one in text or code changed since the newest reviewed head, or
   - a regression: something that works at `origin/BASE` and breaks at
     `HEAD`, even in text or code no recent push touched.

   List any other new finding under **Minor**, an unmet line or rule
   that review 3 or later may not fail on included. Review 1 has no
   earlier review, so every real finding fails it.

4. A local round reads no checks here, since no CI has run on `HEAD`
   yet and [Post a local pass](#post-a-local-pass) waits for it, and
   goes on to the verdict below. A pushed PR review with
   `LENS_CHECKS: ci` reads the head's required checks now, after the
   lenses. The required contexts are those of the
   `required_status_checks` rule on `BASE`. Read them once, then the
   checks with one call each time:

```sh
gh api repos/REPO/rules/branches/BASE \
  --jq '.[] | select(.type == "required_status_checks") | .parameters.required_status_checks[].context'
gh pr checks PR --repo REPO --required --json name,state,link
```

   Read the rows, not the exit code, and leave out the `review` context,
   which is this review's own. A required context with no row yet is
   pending. While another required check is pending, sleep at most 10
   minutes, then make the call again. Never post a verdict while one is
   pending, with one exception. A check that never started is one that,
   30 minutes after this review started, still has no row or a `state`
   of `QUEUED`, `WAITING`, `REQUESTED` or `EXPECTED`. Its run never
   queued, its runner never came or nothing ever reported, so stop
   waiting for it and post the verdict on the code alone. The ruleset
   still blocks the merge until it passes. Name it in the status, as
   step 6 says, and on a fail add the line `Never started: CHECK` to the
   body right after the acceptance lines, with several checks joined by
   commas. Each failing required check is a
   real finding at any round: read its log with
   `gh run view RUN_ID --repo REPO --log-failed` and give the failing
   step as its evidence.

   The verdict is `pass` with no real finding and `fail` with one or more. A
   pushed PR review that passes writes no review body and goes to step 6: a
   pass posts only the status. A local round writes the body on either
   verdict, since the author's [round log](../work-loop/SKILL.md#round-log)
   keeps each round. Write the review body to a file under `/tmp` whose name
   holds the PR, such as `/tmp/review-PR.md`. After the
   [tag](../rules.md#tag-every-post), write the [tier](#risk-tier) line,
   `Risk: high: <the rule and the file or fact that set it>` or
   `Risk: low`. Then write one line per acceptance line
   or rule, `1. pass` or `2. fail: <the case>`. A line whose gap step 3 lists
   under **Minor** reads `3. minor: <the case>`. When the diff changes a
   public surface, add a `One-way doors:` list next, one line per surface
   change, as the brief's [One-way doors](brief.md#one-way-doors) section
   says. Leave the list out when it changes none. When you applied an
   addendum, add one line next with its path and the full `BASE` commit you
   read it at, and leave the line out when there is no addendum:

```markdown
Addendum: `.github/review.md` at 0123456789abcdef0123456789abcdef01234567
```

   When the caller passed `remaining automatic repair rounds: 0`, add
   this line next:

```markdown
Final automatic review: a fail sends this task to a person.
```

   List each real finding under **Findings**, one line each with a short
   title and its `file:line`. Group findings that share a root cause
   under it, and put the most severe group first. In a pushed PR review,
   a finding whose evidence is on a line of `git diff origin/BASE...HEAD`,
   an added line or a context line in one of its hunks, also gets a line
   comment there that states the finding and its evidence. Any other
   finding, such as a regression in an untouched file, a missing file or
   a gap across a spec, and every finding of a local round, keeps its
   evidence in the body. One body and one verdict cover
   both passes of step 3. Under **Minor**, list every unmet line or rule
   step 3 put there, then only the other notes worth the author's time,
   the most useful first. End with the two markers on their own lines:

```markdown
<!-- minimal-agent -->
<!-- review head:0123456789abcdef0123456789abcdef01234567 verdict:fail -->
```

   The head is the full 40-character SHA you reviewed, and the verdict is
   `pass` or `fail`. The work loop counts repair rounds from these
   markers, and a local pass binds the `review` status to that SHA. A
   local round skips steps 5 and 6 and posts nothing.
5. On a fail, write the line comments to a JSON array in a file beside
   the body, such as `/tmp/review-PR.json`, or `[]` when there are none.
   Each entry has `path`, `line` (the line in the file at `HEAD`),
   `"side": "RIGHT"` and `body`, the finding and its evidence with no
   tag line. A range adds `start_line`. A finding on a removed line
   takes `"side": "LEFT"` and the line number at `BASE`:

```json
[
  {
    "path": "skill/scripts/internal/post",
    "line": 42,
    "side": "RIGHT",
    "body": "`tag_bodies` drops the tag when ..."
  }
]
```

   Read the PR's head again. When it is still `HEAD`, post the review at
   once. `post` prints its URL:

```sh
sh SCRIPTS/post REPO pr-review-lines PR /tmp/review-PR.md HEAD \
  /tmp/review-PR.json
```

   `post` pins the review to `HEAD` with `commit_id`, so it lands on the
   head you reviewed even when a push races it. GitHub still accepts a
   head that is no longer the PR's, so the read is the guard: when the
   head moved, post nothing and review the new head. When GitHub refuses
   the review because a comment's line is not in the diff, move each
   line comment's finding and evidence into the body and post again
   with `[]`. Post as [rules.md](../rules.md#post-with-gh-subcommands)
   says.
6. Post the status on `HEAD`. On a pass, read the PR's head again
   first, and review the new head instead when it moved. A one-way door failure
   is a finding like any other: the review adds no label. The status is
   the only thing a pass writes, and the review and the status are the
   only things a fail writes. Either may also post a `Harness:` issue or
   comment, as rules.md's
   [Sort a follow-up first](../rules.md#sort-a-follow-up-first) case 4
   says.

```sh
gh api repos/REPO/statuses/HEAD -f state=success -f context=review \
  -f description='Passed'
gh api repos/REPO/statuses/HEAD -f state=failure -f context=review \
  -f target_url=REVIEW_URL -f description='Findings to fix'
```

   Run the first command for `pass` and the second for `fail`. When
   step 4 stopped waiting for a check, end the description with
   `; never started: CHECK`, such as
   `Passed; never started: test (windows-latest)`. With several, name
   the first and count the rest, such as `never started: lint +2`.
7. A local round prints the review body for the caller first. Delete the
   review body and comments files, when there are any, then remove the
   worktree with `git worktree remove /tmp/review-PR`, or
   `git -C CLONE worktree remove /tmp/review-PR` for a local round.
8. Return the verdict to the caller, the review URL on a pushed PR's
   fail or the printed body for a local round, and any
   `- Harness problems:` line from case 4.

## Post a local pass

The author's session runs this section once the last local round
passed and the author pushed that commit, as the work loop's
[Review](../work-loop/SKILL.md#review) section says. It judges nothing:
it puts the fresh reviewer's verdict and the round log on GitHub, bound
to the SHA the reviewer passed. `PASS` is that SHA, from the pass
round's `review head:` marker.

1. Read the PR's head. When it isn't `PASS`, post nothing: the new head
   needs its own local rounds.
2. Read the required checks on `PASS` as [step 4](#steps) reads them,
   counting its 30 minutes from the push. Never post while one is
   pending, except one that never started, which step 4 defines. When
   one fails, post nothing: the failure is a round, as the work loop's
   [Review](../work-loop/SKILL.md#review) section says.
3. Write the approval comment to `/tmp/pass-PR.md`. It lists every
   round in the round log, oldest first: its head, its tier when a
   reviewer ran it, as a `CI failed` round has none, its verdict, each
   finding's title and `file:line`, and the commit that fixed it. Add
   the pass round's **Minor** notes and its `Addendum:` line when it
   has them, then the two markers:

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
   then the status on `PASS` linked to the URL `post` prints. Name a
   check that never started in the description, as step 6 does:

```sh
sh SCRIPTS/post REPO pr-comment PR /tmp/pass-PR.md
gh api repos/REPO/statuses/PASS -f state=success -f context=review \
  -f target_url=COMMENT_URL -f description='Passed'
```

The status belongs to `PASS` alone, so a later push leaves the new head
with no `review` status, and the merge waits for its own rounds and its
own post. Delete `/tmp/pass-PR.md`.

## Review a finished spec

Each task review saw one PR. When a spec's last task lands, one more
review reads the spec's whole merged change, to find what shows only
across PRs, as the work loop's [Drive a PR](../work-loop/SKILL.md#drive-a-pr)
Merged step says. It never blocks a merge: it sets no status and posts
nothing. One fresh reviewer runs it, with no lens split and no tier.

Inputs: `REPO`, `BASE`, `SPEC`, the spec's path under `specs/todo/`,
and `P`, the number of its
[parent issue](../spec-to-issues/SKILL.md#parent-issue).

1. List the spec's task issues, the sub-issues of `P`, whose
   acceptance the brief reads. Then list the merge commit of each
   merged PR whose body names one of them with a `task-issue` marker,
   one per line. Every task's PR has that marker, a writing task's too,
   which has no `Closes #N` line. A set's PR names several issues and
   is listed once:

```sh
gh api --paginate "repos/REPO/issues/P/sub_issues?per_page=100" \
  --jq '.[].number' > /tmp/spec-issues-P
for n in $(cat /tmp/spec-issues-P); do
  gh pr list --repo REPO --state merged --limit 100 \
    --search "\"task-issue: $n\" in:body" --json mergeCommit \
    --jq '.[].mergeCommit.oid'
done | sort -u > /tmp/spec-shas-P
```

   With one commit, the spec landed in one PR and that PR's review read
   all of it. With none, such as a spec of `(**MANUAL**)` tasks alone,
   no PR landed it. Either way, delete `/tmp/spec-issues-P` and
   `/tmp/spec-shas-P`, return `skipped: one PR` or `skipped: no PR`,
   and stop.
2. Check out a private worktree at `origin/BASE`, then read the spec as
   the last of those commits left it, each commit with `git show`, and
   the combined diff of the files they touched, from before the oldest
   to the newest. Each commit's files come from a diff against its
   first parent, so a PR merged with a merge commit lists them all:

```sh
git fetch origin BASE
git worktree add --detach /tmp/review-spec-P origin/BASE
cd /tmp/review-spec-P
shas=$(cat /tmp/spec-shas-P)
first=$(git rev-list --no-walk $shas | tail -n 1)
last=$(git rev-list --no-walk $shas | head -n 1)
files=$(for c in $shas; do git diff --name-only "$c^1" "$c"; done | sort -u)
git show "$last:SPEC"
git diff "$first^1" "$last" -- $files
```

   Shortcut: the combined diff also holds other PRs' changes to those
   files between the two commits. Check a line with `git blame` before
   you call it the spec's. Diff each commit alone if that misleads
   often. Shortcut: `$files` splits on spaces, so a path with a space
   drops out of the diff; diff that path alone, quoted, when the file
   list has one.
3. Review as the brief's [Finished spec](brief.md#finished-spec) section
   says, with each finding's `file:line` at `origin/BASE`, but a line
   of the spec at `SPEC` in the newest commit, `LAST`, since the done
   move may land first.
4. Write the body to `/tmp/review-spec-P.md`: a first line
   `Finished spec review of SPEC at LAST`, with `LAST` the newest
   commit's full SHA, then **Findings**, one line each with a short
   title, its `file:line` and its evidence, then **Minor**. With no
   finding, write `No findings.` under the first line.
5. Remove the worktree with `git worktree remove /tmp/review-spec-P`,
   delete `/tmp/spec-issues-P` and `/tmp/spec-shas-P`, and return the
   body's path to the caller.

## Run on a local spec file

To check a spec before it has a PR, or to score probes, review a path,
such as `specs/todo/skills/probe.md`, by the brief's Spec PR section.
Skip the graph rules that need a PR comment, post nothing, and print the
review body with the marker `<!-- review head:local verdict:pass -->` or
`verdict:fail`. With no PR there is no `BASE`, so read the addendum at
`origin/<default branch>`, the files it names too, and print the
`Addendum:` line with that commit, as a PR review would:

```sh
git show "origin/main:.github/review.md" 2>/dev/null
git rev-parse origin/main
```

## The brief

[brief.md](brief.md) is a plain prompt file. Each lens reads the brief's
opening and its own section, or the addendum from step 2, then the PR's
diff, its task issues and the spec, and nothing else. Only
`.github/review.md` is an addendum.
