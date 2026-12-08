---
name: work-loop
description: Run unattended as one of several agent sessions that work a
  repository's task issues. Each turn reads live GitHub state, claims one
  ready issue with a create-only branch ref, implements it, gets a fresh
  review and turns on auto-merge. Use with /loop or a goal mode.
---

# Work task issues in a loop

Several sessions can run this loop on one repository at once. GitHub holds
all the state: issues, blocked-by links, `task/<n>` branches, PRs, reviews
and statuses. A session keeps nothing between turns except its own name and
its log file.

```sh
gh api graphql -f query='{ viewer { login } }'
```

Set these before the first turn:

- `REPO`: the repository, such as `mtdowling/avoozl`.
- `BASE`: the branch every PR targets, such as `main`.
- `LABEL`: the label of the issues to work, such as `task`.
- `SESSION`: a short name unique to this session, such as `loop-a`.
- `CHECKOUT`: a clone of `REPO`. Make one worktree per task beside it,
  under `WORKTREES`.
- `LOG`: this session's log file, such as
  `~/.minimal-loop/loop-a.jsonl`. Create its folder.
- `MODE`: `judgment` (default) or `deterministic`.
- `ROUNDS`: failing reviews after which a task goes to a person.
  Default 3.

A seed that names one spec, such as "only the `release-notes` spec",
limits the turn's issues to that spec's: the ones whose title starts with
`[release-notes]`, which are the sub-issues of its
[parent issue](../spec-to-issues/SKILL.md#parent-issue).

Read `STALE_HOURS`, `CHUNK_MAX`, `SMALL_PR_LINES` and `BOARD` from the
[settings](../rules.md#settings) on `BASE`:

```sh
git -C CHECKOUT show origin/BASE:AGENTS.md | grep -E '^- `(STALE_HOURS|CHUNK_MAX|SMALL_PR_LINES|BOARD)`:'
```

Read `BASE`'s rules once per session, before the first turn:

```sh
gh api repos/REPO/rules/branches/BASE
```

- **Rebase base.** A `merge_queue` rule whose `merge_method` is `REBASE`,
  or a `pull_request` rule whose `allowed_merge_methods` is only
  `rebase`, makes `BASE` a rebase base. A rebase merge refuses a branch
  whose merge commit resolves a conflict, so a conflict there takes the
  [rebase base path](#drive-a-pr), and a rebase base gets no stacks.
- **Required contexts.** The `context` of each entry in the
  `required_status_checks` rule's `required_status_checks` list. Only
  these make a [red base](#red-base).
- **Merge command.** With a `merge_queue` rule, it is
  `gh pr merge PR --repo REPO --auto`, with no method flag. Otherwise it
  is `gh pr merge PR --repo REPO --auto` with the first method the
  `pull_request` rule's `allowed_merge_methods` allows, in the order
  `--squash`, `--rebase`, `--merge`, or `--squash` when no rule names one.

Follow the repository's AGENTS.md for commits, checks and pushes. Commit as
the repository's normal Git identity with a short imperative message and no
attribution. Name the remote and branch in every push. Never force push,
and never rebase a pushed branch. Follow [rules.md](../rules.md): the
settings, the markers, what counts as blocked, the one comment before you
stop, sorting follow-ups and splitting a big issue.

## Rare paths

Most turns need only this file. Read a reference file beside it when its
trigger holds:

- [destinations.md](destinations.md): an open issue has a
  `<!-- repo: OWNER/NAME -->` marker.
- [stacks.md](stacks.md): an issue that is ready but for its one open
  blocker has a blocker with an open PR, or a PR body says
  `Stacked on #N`.
- [no-issue-fixes.md](no-issue-fixes.md): an open PR's body has
  `<!-- no-issue-fix -->`, or the session finds a small bug.
- [board.md](board.md): `BOARD` is an `OWNER/NUMBER`.
- [child-specs.md](child-specs.md): an issue has a
  `<!-- writes-spec: PATH -->` marker.

## Markers

Write and read every marker as the
[marker table](../rules.md#markers) says: every comment, review and body
this loop writes is a marked one.

The task's PR is the open PR whose body has `task-issue: N`, whatever its
branch: `task/N`, a `task/N-K` branch from a conflict on a rebase base,
or the `fix/<slug>` branch of a no-issue fix that grew into a task. A
destination task's PR is the open PR in its destination whose body has
`task-issue: OWNER/TRACKER#N`, as [Destinations](destinations.md) says. Tidy,
Resume, stale claims and takeover all use it.

## Each turn

1. **Read.** Run the state query below, once, with every page it needs,
   and once for each destination, as [Destinations](destinations.md) says.
   Count every `gh` call you make this turn.
2. **Fix a red base first.** When a required context fails on the newest
   commit of `BASE`, follow [Red base](#red-base) before anything else.
   A red destination base stops only that destination's tasks, as
   [Destinations](destinations.md) says. Other failing checks don't stop
   work.
3. **Tidy**, in this order:
   1. Close each open issue for which a PR whose body has
      `task-issue: <its number>` has merged, with a marked comment
      naming the PR, then close its spec's parent issue when it was the
      last open task, as the [Merged](#drive-a-pr) step says. Close a
      destination issue the same way, as
      [Destinations](destinations.md) says. For an issue with a
      `writes-spec` marker, make the child spec's issues first, as
      [Child specs](child-specs.md) says.
   2. Close each split parent whose `blockedBy` issues are all closed.
   3. Settle each issue with an old PR, as
      [Issues with an old PR](#issues-with-an-old-pr) says.
   4. Log each stale claim, as [Stale claims](#stale-claims) says.
4. **Continue your own work.** When an open PR's body says
   `claimed-by: SESSION`, a task's PR or a
   [no-issue fix](no-issue-fixes.md) PR, resume it, as [Resume](#resume)
   says. Hold the claims of at most one PR in all, fix PRs included.
5. **Pick and claim.** Otherwise, take over a stale fix PR first, as
   [No-issue fixes](no-issue-fixes.md) says. With none, find the ready issues,
   pick one, check its spec and claim it, as below. Take in its siblings, as
   [Sets](#sets) says, or its whole spec, as [One PR per spec](#one-pr-per-spec)
   says. Then work it.
6. **Wait.** When there is nothing to do, sleep, as [Sleep](#sleep) says.
7. **Log** the turn as `turn`, with the numbers from
   `gh api rate_limit`. The state query counts
   against the `graphql` bucket and REST calls against `core`.

Stop when the state query returns no open issue with `LABEL`, and log `done`
with `"reason":"no issues"`. Also stop when every open issue with `LABEL` has
the `hold` label, or its spec's parent issue has it, since only a person
can move any of them,
and no open PR whose body says `claimed-by: SESSION` is a no-issue fix or a red
base fix. Before that stop, post the
[stop comment](../rules.md#comment-before-you-stop) on each open PR whose body
says `claimed-by: SESSION`, then log `done` with
`"reason":"all wait on a person"`.

## Read the state

One GraphQL query returns everything a turn needs. Issues are read by
label, not through search, so a new issue shows at once. Only open issues
are read: the ready rule, Tidy and the stop rule work from open issues
and their `blockedBy` states alone.

```sh
gh api graphql -F owner=OWNER -F name=NAME -F label=LABEL -F base=refs/heads/BASE -F baseName=BASE -f query='
fragment pr on PullRequest {
  number state isDraft baseRefName headRefName headRefOid mergeable mergeStateStatus body mergedAt updatedAt
  autoMergeRequest { enabledAt }
  mergeQueueEntry { state }
  labels(first: 10) { nodes { name } }
  reviews(last: 30) { nodes { body commit { oid } } }
  commits(last: 1) { nodes { commit { committedDate
    statusCheckRollup { contexts(first: 30) { nodes {
      ... on StatusContext { context state targetUrl }
      ... on CheckRun { name conclusion status } } } } } } }
}
query($owner: String!, $name: String!, $label: String!, $base: String!, $baseName: String!, $after: String) {
  repository(owner: $owner, name: $name) {
    issues(labels: [$label], first: 100, states: [OPEN], after: $after) {
      pageInfo { hasNextPage endCursor }
      nodes {
        number title state stateReason body
        labels(first: 20) { nodes { name } }
        parent { number labels(first: 10) { nodes { name } } }
        blockedBy(first: 50) { nodes { number state } }
        comments(last: 30) { nodes { databaseId author { login } body createdAt } }
      }
    }
    base: ref(qualifiedName: $base) {
      target { oid ... on Commit { statusCheckRollup { state contexts(first: 50) { nodes {
        ... on StatusContext { context state }
        ... on CheckRun { name conclusion status } } } } } }
    }
    claims: refs(refPrefix: "refs/heads/task/", first: 100) {
      nodes { name target { oid ... on Commit { committedDate } } }
    }
    pullRequests(baseRefName: $baseName, first: 50, states: [OPEN, MERGED],
        orderBy: { field: UPDATED_AT, direction: DESC }) { nodes { ...pr } }
    stacked: pullRequests(states: [OPEN], first: 100,
        orderBy: { field: UPDATED_AT, direction: DESC }) { nodes { ...pr } }
  }
}'
```

While `issues.pageInfo.hasNextPage` is true, run the query again with
`-f after=END_CURSOR`, the page's `endCursor`, and add its issues to the
turn's list. Count each page as one call.

Only refs named `task/<digits>` are claims. Ignore other `task/` refs,
such as a `task/N-K` branch.

`pullRequests` holds the PRs into `BASE`. A stacked PR's base is its lower
PR's `task/<n>` branch, so read stacked PRs from `stacked`: keep its nodes
whose `baseRefName` starts with `task/`. Both lists carry the same checks,
reviews, labels and `mergeable`, so drive a stacked PR the same way. Look
in both for your own `claimed-by` before you pick. A ref's
`associatedPullRequests` returns nothing for `task/` branches, so don't
read PRs that way.

Shortcut: `stacked` reads the 100 most recently updated open PRs; page it
when the repository has more open PRs than that.

## Find the ready issues

An issue is ready when all of these hold:

- It is open and has `LABEL`.
- It has no `hold` label, and its spec's parent issue, its `parent`,
  has none either.
- Every issue in `blockedBy` is closed. Tidy closes an issue whose PR
  merged, so a landed blocker counts at once.
- Its body has no `old-pr` marker that names an open PR, as
  [Issues with an old PR](#issues-with-an-old-pr) says.
- No ref `task/<its number>` exists, or its claim is stale, as
  [Stale claims](#stale-claims) says. A stale claim is a takeover. A destination
  issue reads its claim in its destination, as [Destinations](destinations.md)
  says.

For an issue with `<!-- spec-pr:one -->`, only blockers outside its spec
count, as [One PR per spec](#one-pr-per-spec) says.

An issue with exactly one open blocker may start stacked on that
blocker's open PR, as [stacks.md](stacks.md) says.

Read the blockers from `blockedBy`, which the state query already
returns. Issue search's `-is:blocked` filter works only in advanced search
(GraphQL type `ISSUE_ADVANCED`, or REST `advanced_search=true`). Ordinary
search ignores it and returns blocked issues too.

## Pick

A stale [no-issue fix](no-issue-fixes.md) PR comes before every issue, in
both modes: take over the one with the oldest freshness time.

In `judgment` mode, choose the issue whose landing helps most. Prefer an
issue that unblocks the most others: count the open issues that wait on
it, directly or through other issues.

In `deterministic` mode, sort by that count, highest first, then by
issue number, and take the first. The spec-to-issues skill creates a
spec's issues in its file order, so the number keeps that order.

Log `pick`, with the candidates and the reason.

### Check the spec

Before you claim an issue whose `spec:PATH` marker names a real spec,
check that the spec still holds. A loose issue, with `spec:none`, skips
this step. Read the spec at `origin/BASE`, and list the specs that landed
since it was last changed:

```sh
since=$(git -C CHECKOUT log -1 --format=%cI origin/BASE -- PATH)
git -C CHECKOUT log --since="$since" --name-only --format= origin/BASE -- specs/ | sort -u
```

1. **First task of a spec.** No task of the spec has landed or is
   claimed yet: every sub-issue of its parent is open, and no
   `task/<n>` ref exists for any of them. Make a consistency and
   coherence pass over the whole spec. Read it against `origin/BASE`
   and every spec the command above lists, and check that each task:
   - is still needed, and no other work already did it,
   - still fits the designs that landed since,
   - has acceptance that can still be met, and
   - doesn't clash with another open spec under `specs/todo/`.
2. **Any later task.** Check only that this task and its acceptance
   still hold after what landed since.

Then act on what you found:

- **Nothing wrong.** Claim the issue, as [Claim](#claim) says.
- **A wording or task fix that keeps the spec's goal.** Don't claim the
  issue. Fix the spec in a spec fix PR, which is your one PR:
  1. Claim `fix/spec-SPEC` and open the PR as a
     [no-issue fix](no-issue-fixes.md) does, with its body, markers, resume and
     takeover rules. Its one area is the spec file, as
     [rules.md](../rules.md#no-issue-fixes) says. Title it `Fix spec SPEC`, with
     one plan line per fix.
  2. Before you request the review, post the graph comment, as the
     spec-to-issues skill's
     [Post the graph](../spec-to-issues/SKILL.md#post-the-graph-on-the-spec-pr)
     step says.
  3. Once it merges, re-sync the spec's issues with the
     [spec-to-issues](../spec-to-issues/SKILL.md#re-sync-after-a-revision)
     skill before you pick again, as the [Merged](#drive-a-pr) step
     says.
- **A task to delete or split, or a change to the spec's goal or
  design.** Don't claim the issue and don't edit the spec. Add `hold`
  to the spec's parent issue, post the
  [stop comment](../rules.md#comment-before-you-stop) on it naming the
  problem and the proposed fix (delete, change or split), log `hold`
  with `"reason":"spec check"`, tell the caller, and pick again. No
  session claims a task of that spec until a person removes `hold`.

Check every issue you would take into a [set](#sets) or a
[one-PR spec](#one-pr-per-spec) the same way, before you take it in. A
member whose check fails stays out of the set. A fix or a `hold` stops
the whole claim.

The list command also prints the spec itself and paths since deleted;
read only the specs that exist at `origin/BASE`. Log `spec-check` for
each check.

## Claim

A claim is the branch `task/<n>`, created through the API, which refuses to
create a ref that exists. Never claim with `git push`: a push accepts any
fast-forward, so two sessions could both succeed.

A stacked claim uses the lower PR's head and branch in place of `BASE`
in these steps, as [Shallow stacks](stacks.md#shallow-stacks) says.

1. Make a lease commit on the base tree, so the PR has a commit:

```sh
base=$(gh api repos/REPO/git/ref/heads/BASE --jq .object.sha)
tree=$(gh api repos/REPO/git/commits/$base --jq .tree.sha)
lease=$(gh api repos/REPO/git/commits -f message="Claim #N for SESSION" \
  -f tree=$tree -f "parents[]=$base" --jq .sha)
```

2. Create the ref. A 422 answer means another session created that ref
   first. This holds for every create-only ref in this skill: `task/<n>`,
   a set or one-PR spec member's `task/<m>`, a `fix/<slug>` and a
   `task/red-SHA7`. Don't retry the same issue and don't push to its
   branch. Log `claim`, drop the issue from this turn's list and pick
   again.

```sh
gh api repos/REPO/git/refs -f ref=refs/heads/task/N -f sha=$lease
```

3. Open a draft PR at once, titled with the issue's title, whose body
   holds the plan:

```sh
gh pr create --repo REPO --base BASE --head task/N --draft \
  --title '[minimal-cut] Delete the Projects sync' --body-file pr.md
```

```markdown
Task #N.

Closes #N

## Plan

- [ ] `specs/todo/skills/minimal-cut.md` `projects-sync` Delete the Projects sync
  - [ ] `src/projects.ts` is gone.
  - [ ] Checks pass.

<!-- task-issue: N -->
<!-- claimed-by: SESSION -->
<!-- minimal-agent -->
```

   The plan lists the issue's task, then each set member's task, by the spec
   path and task ID from its marker (`spec:none` and the task's name for a loose
   issue). Under each task, list its steps: one per acceptance line, plus any
   step the work needs, such as a long CI run. Tick a step in the same turn as
   the push that meets it, with `gh pr edit PR --repo REPO --body-file pr.md`.
   Tick a step about checks when they pass on the head, and tick the task when
   every step under it is ticked. A step that only the merge made true, such as
   checks that passed while auto-merge landed the PR, needs no tick after the
   merge. Steps are nested, so edit the body as text, not with a pattern that
   matches only top-level boxes. [Resume](#resume) reads the plan. An issue with
   a `writes-spec` marker gets no `Closes #N` line, as
   [Child specs](child-specs.md) says.

4. With a `BOARD`, move each issue the body has no `Closes` line for to
   In progress, as [Board](board.md) says.

Log `claim`.

## Work the task

1. Make a worktree at the PR's head branch, `HEAD_BRANCH`, its
   `headRefName`. For a new claim it is `task/N`. For a resumed PR it may
   be a `task/N-K` branch or a grown fix's `fix/<slug>` branch:
   `git -C CHECKOUT fetch origin HEAD_BRANCH && git -C CHECKOUT worktree add WORKTREES/task-N -b task-N origin/HEAD_BRANCH`.
   A no-issue fix, new or resumed, uses `fix-<slug>` in place of
   `task-N`.
2. Read the issue's acceptance list, its `Door:` line and every
   steering comment. Read the spec file
   named in the marker for context; `spec:none` names none. When the
   issue won't fit one PR, split it, as
   [rules.md](../rules.md#split-a-big-issue) says.
3. Apply [Doors](../rules.md#doors). Build only the public surface the
   issue names, at its smallest size: no new export, flag or config key
   unless the issue names it. When the work needs a surface the issue
   doesn't name, stop: post a marked comment on the issue that proposes
   the surface, its smallest shape and why the task needs it. Add
   `hold`, log `door` and push nothing for it. A person revises
   the spec or answers the comment.
4. Make the smallest change that meets every acceptance line. Run the
   checks AGENTS.md names. Sort anything you find outside the acceptance
   as [rules.md](../rules.md#sort-a-follow-up-first) says, and keep it out
   of this PR. You hold one PR's claims at a time, so a small bug that
   rules.md would open as a no-issue fix waits: log `follow-up` and
   open the fix after this PR merges, or file it with the issue writer as
   an issue when it can't wait.
5. Commit and push to the PR's head branch:
   `git push origin HEAD:HEAD_BRANCH`. Run each `git push` as its own
   command, since some harness safety policies refuse a push chained
   with other commands. Push or tick the plan
   at least every `STALE_HOURS / 2` hours while working, so the claim
   stays fresh.
6. Apply the [small-PR floor](#sets). Then mark the PR ready and turn
   on auto-merge with the merge command from `BASE`'s rules. With a
   squash-only pull request rule, it is:

```sh
gh pr ready PR --repo REPO
gh pr merge PR --repo REPO --squash --auto
```

   With a `BOARD`, move each issue the PR works, and the PR, to In
   review right after `gh pr ready`, as [Board](board.md) says.

   When `--auto` errors because the PR is already in clean status, every
   required check has passed: merge it at once with the same command without
   `--auto`. When it errors because the PR is part of a stack, merge it as
   [Native stacks](stacks.md#native-stacks) says. The ruleset guards every one
   of these merges. A writing task whose child spec has a one-way door gets
   `hold` instead of auto-merge, as [Child specs](child-specs.md) says.

7. Request the review, as [Review](#review) says. For a writing task,
   post the child's graph comment first, as
   [Child specs](child-specs.md) says.

Log each push as `push`, with its `kind`.

## Review

Run one review per push, as the [lens-review](../lens-review/SKILL.md)
skill says, as a subagent inside this session, with a fresh context that
gets only the lens-review skill, its brief, the PR's diff, its issues
and the spec. Pass `REPO` and the PR number, and wait for the verdict
before you sleep. Start it with a fresh context:

- **Claude Code:** the `Agent` tool with any agent type but `fork`, since
  a fork copies the session's history.
- **Codex:** `spawn_agent` with `fork_turns` set to `none`, since a
  forked subagent would see the author's work.
- **A separate session:** when the harness has no subagents or refuses
  them, run the review as its own non-interactive session with only that
  context: `claude -p`, `codex exec` or `kiro-cli chat --no-interactive`.
  Give that session the permission to run `gh` and `git` with no
  prompt, through the harness's own flag, so it can post its review and
  status.

Pass the review `remaining automatic repair rounds: N` too. `N` is
`ROUNDS` minus the failing reviews already on this PR, minus one, and
never below 0: the fix rounds left if this review fails, counted as
[Drive a PR](#drive-a-pr) counts them. At 0, a fail sends the task to a
person. Count the failing reviews from their verdict markers:

```sh
gh api --paginate "repos/REPO/pulls/PR/reviews?per_page=100" |
  jq -rs 'add | map(select(.body | test("<!-- review head:[0-9a-f]{40} verdict:fail -->"))) | length'
```

Or leave the request for the caller, when it runs the review for you.
Log a request before its result, with `"verdict":"requested"`.

Auto-merge may be on before the review runs: the ruleset requires the
`review` status, so a missing or failing review holds the merge.

Never review your own work. Don't add review checks to your own prompt
as a self-check: the author would grade its own work.

Post every comment, review and PR body as
[rules.md](../rules.md#post-with-gh-subcommands) says.

The review posts a COMMENT review and the required `review` status on
the head it reviewed, linked to the review. A new push needs a new
review, since statuses belong to one commit.

Log each request and result as `review`, with the kind of push that
caused it.

## Drive a PR

Check your PR at most every 10 minutes, with the state query. Do every
step you can with your own access, as
[rules.md](../rules.md#blocked-means-a-person) says. Each case below that
stops the work posts the one comment that
[rules.md](../rules.md#comment-before-you-stop) asks for.

- **Merged.** The body's `Closes #N` and the `Minimal` workflow close the
  issue. Close it yourself if it is still open, except a writing task,
  which stays open for Tidy, as [Child specs](child-specs.md) says. Log `merge`.
  The merge released every claim the PR held: delete each `task/M` ref
  of a set member or a one-PR spec member, which GitHub leaves behind,
  with `gh api -X DELETE repos/REPO/git/refs/heads/task/M`. A PR that
  landed from a `task/N-K` branch, or a grown fix's `fix/<slug>` branch,
  also leaves its claim `task/N`: delete it the same way. Then read the
  [parent issue](../spec-to-issues/SKILL.md#parent-issue) of each spec
  the PR's markers name, through one of the PR's issues of that spec:

```sh
gh api graphql -F owner=OWNER -F name=NAME -F number=N -f query='
query($owner: String!, $name: String!, $number: Int!) {
  repository(owner: $owner, name: $name) { issue(number: $number) {
    parent { number state subIssuesSummary { total completed } } } }
}'
```

  When `completed` equals `total`, the spec has no open task left. Close
  the parent if it is open, with
  `gh issue close P --repo REPO --reason completed` and a marked comment.
  When that spec is under `specs/todo/`, move it to the same place under
  `specs/done/` with every box ticked, through a
  [no-issue fix](no-issue-fixes.md) on `fix/done-SPEC`. When two sessions
  both see the spec finished, the claim's 422 keeps it to one PR.
  For a `fix/spec-SPEC` PR, run the spec-to-issues re-sync for `SPEC`
  first. Remove your worktree. Then pick again.
- **The review failed on a door.** It added `hold`. Stop working the
  issue until a person answers. Keep the claim. Once a person removes
  `hold`, follow their answer, push if it needs a change, and request the
  review again.
- **The review failed otherwise.** Read it, fix each finding, push
  (`kind: fix`) and request the review again. Count the failing reviews
  with their marker on this PR. When the count reaches `ROUNDS`, add
  `hold` to the issue, post the stop comment on the PR with the open
  findings, log `{"event":"hold","issue":N,"reason":"rounds"}` and stop
  working the issue. Keep the claim.
- **No checks yet.** CI runs can show a few minutes after a push. A head
  with no check runs is waiting, not failed: push nothing and look again
  at your next check.
- **A check failed.** Read the log. When it failed for a reason outside
  the change, such as a runner that died, rerun it once with
  `gh run rerun RUN_ID --repo REPO --failed`. Otherwise fix, push
  (`kind: fix`) and request the review again.
- **Conflict.** Only when `mergeable` is `CONFLICTING`: merge `origin/BASE`
  into the branch, resolve, run the checks, push (`kind: base-merge`) and
  request the review again. A PR that is only behind `BASE` needs nothing:
  the ruleset doesn't require an up-to-date branch. Log `conflict`.
- **Conflict on a rebase base.** A rebase merge refuses a merge commit
  that resolves a conflict, so don't merge `BASE` in. A clean merge of
  `BASE`, with no conflict, stays as above. On a conflict:
  1. Take `K`, the next unused number from 2 for which no
     `task/N-K` branch exists, and make that branch from `origin/BASE`:
     `git -C CHECKOUT worktree add WORKTREES/task-N-K -b task-N-K origin/BASE`.
  2. Cherry-pick your own commits from the PR, in order, leaving out the
     lease commit and every merge commit. Resolve each conflict there and
     run the checks.
  3. Push it with `git push origin HEAD:task/N-K` (`kind: base-merge`),
     open a PR from it with the same title and body, mark it ready, turn
     on auto-merge and request the review.
  4. Close the old PR with a marked comment that names the new one. Keep
     `task/N`: it stays the claim. A `task/N-K` branch is never a claim.

  No rebase and no force push. Log `conflict-branch`.
- **Steering.** For each unmarked comment on the issue with no
  `steer-ack` reply, do what it asks, then reply with a marked comment
  that contains `<!-- steer-ack: COMMENT_ID -->` and what you did.
- **Hold.** While the issue or the PR has `hold`, push nothing. Keep the
  claim and check again later.
- **No `review` status 30 minutes after the request.** The review run
  died or never posted. Check that the head hasn't moved, then run the
  review again in a fresh subagent. Log `review-retry`. After a second
  retry with no status, add `hold` to the issue, post the stop comment
  and log `hold` with `"reason":"review missing"`.
- **A push is refused.** Never force push. Fetch the PR's head branch.
  When the remote head has commits you don't have, another session
  pushed, so read the PR body: when `claimed-by` names another session,
  stop working the issue and pick again. When it names yours, merge the
  remote branch into yours, run the checks and push again. Log `push-refused`.
- **Waiting** for checks or the review: sleep.

## Sets

A set is one PR that builds several ready issues of one group, so small
siblings share one CI run and one review round. A `(**PARALLEL**)` mark, or
no `Depends on:` path between two tasks, allows side-by-side work. It
never forces separate PRs.

- **Group.** An issue's group is the slug in its `<!-- group:SLUG -->`
  marker, and an issue with no such marker belongs to the spec's top
  level. Issues with `spec:none` form no group.
- **Take in.** After you claim your pick, take in each other ready issue
  whose `spec:PATH` marker names the same spec and whose group is the
  same, while the set holds at most `CHUNK_MAX` issues. Take them in the
  order the `deterministic` sort in [Pick](#pick) gives, in either `MODE`.
  A one-PR spec takes the whole spec
  instead, as [One PR per spec](#one-pr-per-spec) says. Take one in by
  creating its ref at your pick's lease commit, the PR's first commit,
  which a later turn reads again:

```sh
lease=$(gh api repos/REPO/pulls/PR/commits --jq '.[0].sha')
gh api repos/REPO/git/refs -f ref=refs/heads/task/M -f sha=$lease
```

  On a 422, leave it out, as [Claim](#claim) says. Log `set`.
- **Body.** Add a `Closes #M` line, a plan entry and a
  `<!-- task-issue: M -->` marker for each member, with no `Closes #M`
  line for a member with a `writes-spec` marker, then
  `gh pr edit PR --repo REPO --body-file pr.md`:

```markdown
Task #N.

Closes #N
Closes #M

## Plan

- [ ] `specs/todo/skills/minimal-cut.md` `projects-sync` Delete the Projects sync
  - [ ] `src/projects.ts` is gone.
- [ ] `specs/todo/skills/minimal-cut.md` `projects-badge` Delete the Projects badge
  - [ ] `docs/badge.svg` is gone.

<!-- task-issue: N -->
<!-- task-issue: M -->
<!-- claimed-by: SESSION -->
<!-- minimal-agent -->
```

- **Claims.** Each member's ref is a claim like any other, so no other
  session takes the issue. A member's freshness and takeover follow the
  PR whose body names it: a stale PR makes every member's claim stale,
  and a takeover adopts the whole PR.
- **Release.** To drop a member before your first push, delete its ref
  and remove its `Closes` line, plan entry and marker from the body:

```sh
gh api -X DELETE repos/REPO/git/refs/heads/task/M
gh pr edit PR --repo REPO --body-file pr.md
```

  Log `release`.
- **Small-PR floor.** Before you mark the PR ready, read its size:

```sh
gh pr view PR --repo REPO --json additions,deletions
```

  When `additions + deletions` is under `SMALL_PR_LINES` and an issue of
  the same spec and group has become ready, take it in as above, build it
  first and read the size again. With no ready sibling, go on: the floor
  never waits on a blocked one.

## One PR per spec

An issue whose body has `<!-- spec-pr:one -->` belongs to a one-PR spec:
the whole spec lands in one PR, with one CI run and one review round. Each
task keeps its own issue.

- **Claim the spec.** After you claim your pick, claim every other open issue
  whose `spec:PATH` marker names the same spec, blocked or not, by creating its
  `task/M` ref at your pick's lease commit, as a set takes a member in. A 422 on
  any of them, as [Claim](#claim) says, means another session holds part of the
  spec. Then release the claim: delete every ref you made, your pick's included,
  close your draft PR with a marked comment, and pick again. The draft PR opens
  first, with your pick's body alone, since the members' refs point at its first
  commit. Add the members to the body once every ref exists.

```sh
gh api -X DELETE repos/REPO/git/refs/heads/task/M
gh pr close PR --repo REPO --comment "$(printf 'Released: another session holds part of the spec.\n<!-- minimal-agent -->')"
```

  Log `spec-claim`.
- **Blockers.** A blocker inside the spec doesn't hold the claim, since
  the PR builds the tasks in dependency order. A blocker outside it does:
  claim the spec only when every such blocker of every member is closed.
- **Body.** The body has a `Closes #M` line, a plan entry and a
  `<!-- task-issue: M -->` marker for every issue of the spec, in
  dependency order, as a set's body does.
- **Draft work.** While the PR is a draft, build the tasks in dependency
  order. Commit each task, run only the focused test command AGENTS.md
  names, or the full checks when it names none, push it as a checkpoint
  and tick its plan entry. The plan tick is the heartbeat: it moves the
  PR's `updatedAt`, so the claim stays fresh with no CI run. Don't
  request the review on a checkpoint. The small-PR floor doesn't apply,
  since the PR already holds the whole spec.
- **Land.** Once every task is done, move the spec from `specs/todo/` to
  the same place under `specs/done/` and tick every box, since this PR
  closes every issue it has. A destination spec's PR doesn't move the
  spec, as [Destinations](destinations.md) says. Then run the full checks,
  mark the PR ready, request the review once on that head and turn on
  auto-merge, as [Work the task](#work-the-task) steps 6 and 7 say.

## Issues with an old PR

The spec-to-issues skill marks the issue of a task that an old PR already
works: its body has the line `Old PR: #P works this task.` and the marker
`<!-- old-pr: P -->`. In Tidy, read each such issue's old PR, one call
per issue per turn:

```sh
gh pr view P --repo REPO --json state,mergeCommit
```

- `OPEN`: the issue waits. Don't claim it.
- `MERGED`: close the issue with a marked comment that names the PR and
  its merge commit: `Landed in #P as SHA.`
- `CLOSED`: edit the issue body to drop the `Old PR:` line and the
  marker, with `gh issue edit N --repo REPO --body-file body.md`. The
  issue is then ready like any other.

Log `held`.

## Resume

A session finds work already started in two cases: its own claim after a
restart, since a restarted session keeps its `SESSION` name, or a stale
claim it takes over. Either way, adopt the task's PR and its head
branch, its `headRefName`: `task/<n>`, a `task/<n>-K` branch, or the
`fix/<slug>` branch of a [no-issue fix](no-issue-fixes.md) that grew into a
task. Never redo a ticked step,
never open a second PR except on a rebase base's conflict, and never
force push.

1. Make the worktree from the PR's head branch, as
   [Work the task](#work-the-task) step 1 says. When a worktree for the
   task already exists, fetch and fast-forward it to that branch.
   Commits there that were never pushed survived the restart: push them
   first. A change that was never committed is gone: redo it.
2. Read the PR's plan, its comments, every comment on the issue, the
   head's checks and `review` status from the state query, and your
   own `LOG`. The log is the only record of a review already requested
   for the head: don't request it again while it runs.
3. Go on from the first unticked step. A check still running on the head
   is not a reason to push again: wait for it. A failed check or review
   goes to [Drive a PR](#drive-a-pr).

Log `resume`.

A task with long checks, such as an hour of CI or a merge queue, must
survive a restart of the session or the machine it runs on. Push before
every wait longer than a few minutes, and tick the plan before you sleep,
so a restart loses at most the work since the last push.

### Take over a stale claim

A ready issue whose claim is stale already has `task/<n>` and a task's
PR.

1. Resume the task's PR as above, on top of its head, keeping its
   commits.
2. Before your first push, edit the PR body to `claimed-by: SESSION`.
   That one PR holds every issue its `task-issue` markers name, so a
   [set](#sets) is taken over whole.
3. Post a marked comment on each of those issues:
   `Taken over by SESSION from OLD after H hours without a push or a plan tick.`
4. Push to the PR's head branch as a fast-forward:
   `git push origin HEAD:HEAD_BRANCH`. When the push is refused,
   another session took over first: log `push-refused` and pick again.

Log `takeover`.

## Stale claims

A claim is fresh from the newer of two times on the task's PR: its head
commit's `committedDate` and its `updatedAt`, which a push or a plan tick
moves. It is stale when that time is older than `STALE_HOURS` and the PR
hasn't merged. A PR with a `mergeQueueEntry` is never stale. No label
records it: every session computes it from the state query. In Tidy, log
`stale` once per stale PR, with each issue its `task-issue` markers name,
or with the PR for a [no-issue fix](no-issue-fixes.md). Never delete a
claim branch: it stays until its holder or a person releases it.

## Red base

When a context that `BASE`'s rules require fails on the newest commit of
`BASE`, read from the base commit's contexts in the state query, the next
landing could build on a broken tree. Other failing checks don't stop
work. Before any other work:

1. Log `red-base` once per SHA.
2. When an open PR titled `Fix BASE at SHA7` exists, wait for it.
3. Otherwise claim the fix with a create-only ref
   `task/red-SHA7`, as in [Claim](#claim), and open a PR with that title.
   A 422 means another session took it, as Claim says.
   Fix the failure, push, request the review as [Review](#review) says
   and turn on auto-merge.
4. Log `green-base` when you first see `BASE`
   green again.

## Sleep

Sleep at most 10 minutes between turns while you wait on checks, the review or
another session's claim. In Claude Code, run `sleep 600` as a background Bash
command with `run_in_background: true`. Take the next turn when the command
ends. If you use a poll loop, wait at least 10 minutes between checks.

Log each sleep with its reason: `sleep`.

## The log

Append one JSON object per line to `LOG`. Give each line `t`, the time in
ISO 8601 UTC, `session` and `event`, then the event's fields. A measuring
session reads these files, so never skip an event, a 422 included.

```json
{
  "t": "2026-01-05T14:03:00Z",
  "session": "loop-a",
  "event": "claim",
  "issue": 101,
  "result": "ok"
}
```

| Event | Fields | When |
|---|---|---|
| `turn` | `api_calls`, `core_left`, `graphql_left` | the end of each turn, with the numbers from `gh api rate_limit` |
| `done` | `reason`: `no issues` or `all wait on a person` | the loop stops |
| `pick` | `mode`, `candidates` (each `issue`, `unblocks`), `chosen`, `reason` | every pick |
| `spec-check` | `issue`, `spec`, `kind`: `first` or `later`, `result`: `ok`, `fix` or `hold`, `problems` | each spec check before a claim |
| `claim` | `issue`, `result`: `ok` or `422` | each `task/<n>` claim |
| `set` | `pr`, `issue`, `result`: `ok` or `422` | each set member taken in |
| `release` | `pr`, `issue` | a set member dropped |
| `spec-claim` | `pr`, `issues`, `result`: `ok` or `422`, and `released` on a 422 | a one-PR spec claim |
| `door` | `issue`, `surface` | the work needs a surface the issue doesn't name |
| `push` | `issue`, `kind`: `work`, `fix`, `base-merge`, `merge-down` or `takeover`, `sha` | each push |
| `push-refused` | `issue`, `claimed_by` | a push is refused |
| `review` | `head`, `push_kind`, `verdict`: `requested`, `pass` or `fail` | each review request, then its result |
| `review-retry` | `head`, `missing_minutes` | no `review` status 30 minutes after the request |
| `hold` | `issue` or `pr`, `reason`: `rounds`, `second stack`, `review missing`, `child spec one-way door`, `lower PR closed` or `spec check` | the loop adds `hold` |
| `merge` | `issue` or `pr`, `pr`, `merged_at` | a PR merged |
| `conflict` | `issue`, `files` | a conflict merge of `BASE` |
| `conflict-branch` | `issue`, `old_pr`, `new_pr`, `branch` | a conflict on a rebase base |
| `held` | `issue`, `old_pr`, `state` | Tidy reads an issue's old PR |
| `resume` | `issue`, `head`, `next_step` | work already started is adopted |
| `takeover` | `issue` or `pr`, `from`, `idle_hours` | a stale claim is taken over |
| `stale` | `issue` or `pr`, `idle_hours` | Tidy finds a stale claim |
| `red-base` | `sha`, `seen` | once per red `BASE` commit |
| `green-base` | `sha` | `BASE` is first seen green again |
| `sleep` | `seconds`, `reason` | each sleep |
| `follow-up` | `issue`, `note` | a small bug waits for the current PR |
| `fix-claim` | `branch`, `result`: `ok` or `422` | a no-issue fix claim |
| `fix-grew` | `pr`, `issue` | a no-issue fix becomes a task |
| `child-spec` | `issue`, `path`, `result`: `created` or `stopped` | Tidy makes a child spec's issues |
| `board` | `issue`, `lane`, `result`: `ok` or `error` | each board write |
| `stack` | `issue`, `on_pr`, `lower_head`, `stack` | a stacked claim |
| `stack-read` | `pr`, `prs` | the stack read after a link, push, merge or retarget |
| `merge-down` | `issue`, `lower_head` | the lower branch is merged in |
| `retarget` | `issue`, `pr`, `rewritten`, `conflict` | the lower PR merged and this PR moved to `BASE` |
| `merge-async` | `issue`, `pr`, `sha`, `uuid` | each asynchronous merge request |
| `merge-async-status` | `issue`, `pr`, `uuid`, `status`, and `message` when `failed` | each read of its status |
