---
name: lens-review
description: Review one PR, or one local spec file, in a fresh context. One
  review per push checks a spec and its issue graph, tries to break code,
  and checks public-surface changes. Posts one COMMENT review and the
  review commit status linked to it.
---

# Review a PR

The review checks work it did not write. Run this skill in a fresh
session or subagent, never in the session that wrote the PR.

```sh
gh pr view 42 --repo mtdowling/avoozl --json headRefOid,headRefName,baseRefName,files,body
```

Inputs: `REPO` and the PR number `PR`. Read `HEAD` (`headRefOid`),
`HEAD_BRANCH` (`headRefName`) and `BASE` (`baseRefName`) from that
command. `SCRIPTS` is the
[internal scripts](../rules.md#internal-scripts) folder.

The caller may also pass `remaining automatic repair rounds: N`, the fix
rounds the work loop has left if this review fails, or `unlimited`. With
no such line, take `unlimited`. The count never changes the standard:
apply the same brief and the same evidence bar at any count. Only the
review's round, counted in [step 3](#steps), limits what fails. At `0`, this
is the final automatic review, and a fail ends the loop's repairs and
sends the task to a person.

A stacked PR, whose body says `Stacked on #N` and which GitHub shows in
a stack with that PR, has the lower PR's branch as its `BASE`. Its diff
against `BASE` holds only its own change, so review that diff and leave
the lower PR's change to the lower PR's review. After the lower PR
merges, `BASE` is the default branch again.

The review posts two things on the head it reviewed: one COMMENT review
with its findings, and a `review` commit status whose link is that
review. The review is body-only: it opens no line threads, so a
repository that requires conversation resolution never waits on it.
Name each finding's file and line in the body instead.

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
  section in one of the PR's graph comments whose blobs match the head.
- **Code PR**, when the PR changes any file that is neither a spec nor
  a companion.
- **Doors**, on every PR.

A PR that changes a spec and another file gets all three sections in one
review.

## Destination PRs

A destination PR works a task whose issue lives in another repository,
the tracker. Its body's marker names the tracker issue as
`<!-- task-issue: OWNER/TRACKER#N -->`. Run with `REPO` set to the
destination, the PR's own repository, and post the review and the status
there. Read `BASE` and the addendum in the destination, as for any PR.
Read the tracker side by the marker, with the spec at the tracker's
default branch:

```sh
gh issue view N --repo OWNER/TRACKER --json title,body,labels,comments
gh api repos/OWNER/TRACKER --jq .default_branch
gh api "repos/OWNER/TRACKER/contents/PATH?ref=BRANCH" -H 'Accept: application/vnd.github.raw'
```

`PATH` is the spec path in the issue's `spec:PATH` marker. A review that
adds `hold` adds it to the destination PR and to the tracker issue, with
`gh issue edit N --repo OWNER/TRACKER --add-label hold`. Unless the
spec's front matter has `share: true`, the destination may not see task
text: list each acceptance line by number only, such as `1. pass` or
`2. fail`, and state each finding in terms of the code alone, with no
quote of the issue's title, its acceptance or the spec.

## Steps

1. Review `HEAD` only. Check out a private worktree at it, outside every other
   session's worktree:

```sh
git fetch origin HEAD_BRANCH BASE
git worktree add --detach /tmp/review-PR HEAD
```

   Read `LENS_CHECKS` from the [settings](../rules.md#settings) on `BASE`.

```sh
git show origin/BASE:AGENTS.md | grep -E '^- `LENS_CHECKS`:'
```

   - `run`: run the checks AGENTS.md names in the worktree.
   - `ci`: run no checks. Read the head's CI results instead, with
     `gh pr checks PR --repo REPO`, and a failing check's log with
     `gh run view RUN_ID --repo REPO --log-failed`. Run a focused
     command from AGENTS.md only when you need evidence for a finding.
2. Read what the PR must meet, by the PR's kind. A task issue is one the
   body names with a `<!-- task-issue: N -->` marker, or an
   `OWNER/TRACKER#N` one read from the tracker as
   [Destination PRs](#destination-prs) says, one per member of a set or
   one-PR spec. A steering comment is a comment on the issue without the
   `<!-- minimal-agent -->` marker.

   | PR kind | Acceptance | Doors |
   |---|---|---|
   | Task PR | each task issue's acceptance list and steering comments, for every member | each task issue's `Door:` line |
   | Spec PR | the Spec PR rules in the brief, its companions included | the PR adds no file outside the spec and the companions it names |
   | Writing task | the brief's Spec PR rules, plus the acceptance list of each task issue with a `<!-- writes-spec: PATH -->` marker | that issue's `Door:` line |
   | No-issue fix, with `<!-- no-issue-fix -->` | its plan checklist, one line per plan step | its `## Doors` section |
   | PR with no task issue, such as a fix a person asked for | its body | its `## Doors` section, or none named |

   Every kind also takes the caller's `remaining automatic repair
   rounds: N`, as the [opening section](#review-a-pr) says.

   Then read the addendum, the repository's own review rules, at `BASE`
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
      `## Doors` section.
   2. **Recheck.** When earlier heads of the PR were reviewed, read each
      earlier review, found by the `review head:` marker, and the diff
      from the newest reviewed head to `HEAD`. Run each earlier failing
      case again, and the nearby cases that could fail for the same
      reason.

   This review's round is one more than the earlier reviews on the PR,
   counted by their `review head:` markers, the markers the work loop
   counts. The command below lists them: with none, this is review 1.

```sh
gh api --paginate "repos/REPO/pulls/PR/reviews?per_page=100" |
  jq -rs 'add | map(select(.body | contains("<!-- review head:"))) | .[] | .html_url'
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

4. Write the review body to a file under `/tmp` whose name holds the PR,
   such as `/tmp/review-PR.md`. After the
   [tag](../rules.md#tag-every-post), start with one line per acceptance
   line or rule, `1. pass` or `2. fail: <the case>`, or by number alone
   as [Destination PRs](#destination-prs) says. A line whose gap step 3
   lists under **Minor** reads `3. minor: <the case>`. Then add the doors
   line:
   `All two-way.` when the diff changes no public surface, or one line
   per surface change, as the brief's [Doors](brief.md#doors) section
   says. When you applied an addendum, add one line next with its path
   and the full `BASE` commit you read it at, and leave the line out
   when there is no addendum:

```markdown
Addendum: `.github/review.md` at 0123456789abcdef0123456789abcdef01234567
```

   When the caller passed `remaining automatic repair rounds: 0`, add
   this line next:

```markdown
Final automatic review: a fail sends this task to a person.
```

   List each real finding under **Findings** with its evidence. Group
   findings that share a root cause under it, and put the most severe
   group first. One body and one verdict cover both passes of step 3.
   Put smaller notes under **Minor**. End with the two markers on their
   own lines:

```markdown
<!-- minimal-agent -->
<!-- review head:0123456789abcdef0123456789abcdef01234567 verdict:pass -->
```

   The verdict is `pass` with no real finding and `fail` with one or
   more. The head is the full 40-character SHA you reviewed. The work
   loop counts repair rounds from these markers.
5. Read the PR's head again. When it is still `HEAD`, post the body as a
   COMMENT review at once, then read its URL:

```sh
sh SCRIPTS/post REPO pr-review PR /tmp/review-PR.md
gh api --paginate "repos/REPO/pulls/PR/reviews?per_page=100" |
  jq -rs 'add | map(select(.body | contains("<!-- review head:HEAD"))) | last | .html_url'
```

   `post` runs `gh pr review`, which posts on the PR's current head, so the
   second read is the guard. When the head moved, post nothing and review the
   new head. Post as [rules.md](../rules.md#post-with-gh-subcommands) says.
6. On a fail that the brief's [Doors](brief.md#doors) section names, add
   `hold` to the PR and to each task issue, after posting the review:
   `gh pr edit PR --repo REPO --add-label hold` and
   `gh issue edit N --repo REPO --add-label hold`, with the tracker in
   place of `REPO` for a `task-issue: OWNER/TRACKER#N` marker. A no-issue
   fix has no issue, so add the label to the PR alone. Besides the review
   and the status, this label is the only thing the review writes.
7. Post the status on `HEAD`, linked to the review. For `pass`, `STATE`
   is `success` and `TEXT` is `Passed`. For `fail`, they are `failure`
   and `Findings to fix`:

```sh
gh api repos/REPO/statuses/HEAD -f state=STATE -f context=review \
  -f target_url=REVIEW_URL -f description='TEXT'
```

8. Delete the review body file, then remove the worktree with
   `git worktree remove /tmp/review-PR`.
9. Return the review URL and the verdict to the caller.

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

[brief.md](brief.md) is a plain prompt file. The session reads the brief,
then the addendum from step 2 when there is one, then the PR's diff, its
task issues and the spec, and nothing else. Only `.github/review.md` is
an addendum.
