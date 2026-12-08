---
name: work-loop
description: Run unattended as one of several agent sessions that work a
  repository's task issues. Each turn reads live GitHub state, claims one
  ready issue with a create-only branch ref, implements it, gets fresh lens
  reviews and turns on auto-merge. Use with /loop or a goal mode.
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
- `ROUNDS`: failing lens reviews after which a task goes to a person.
  Default 3.

A seed that names one spec, such as "only the `release-notes` spec",
limits the turn's issues to that spec's: the ones whose title starts with
`[release-notes]`, which are the sub-issues of its
[parent issue](../spec-to-issues/SKILL.md#parent-issue).

Read four more from the `## Avoozl settings` section of AGENTS.md on
`BASE`. A missing key or section takes the default, and a value from the
session's seed wins over the file:

- `STALE_HOURS`: hours without a push or a plan tick after which a claim
  is stale. Default 6.
- `CHUNK_MAX`: the most issues one [set](#sets) holds. Default 8.
- `SMALL_PR_LINES`: the small-PR floor of a [set](#sets). Default 100.
- `BOARD`: the `OWNER/NUMBER` of the [board](#board) whose cards the
  loop moves. Default `off`. The loop reads `off` and `new` as no board.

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
and never rebase a pushed branch. Follow [rules.md](../rules.md): what
counts as blocked, the one comment before you stop, sorting follow-ups and
splitting a big issue.

## Markers

Every comment, review and PR body this loop or a lens writes contains
`<!-- minimal-agent -->`. A comment on a task ISSUE without that marker is
a person steering the task. Comments on PRs never steer.

| Marker | Where | Meaning |
|---|---|---|
| `<!-- spec:PATH task:ID -->` | issue body | the task the issue holds; `spec:none` when no spec holds it |
| `<!-- order:N -->` | issue body | its place in the spec's file order |
| `<!-- spec-parent:NAME -->` | issue body | the parent issue of spec `NAME`, whose sub-issues are its tasks |
| `<!-- task-issue: N -->` | PR body | an issue the PR works; a set's PR has one per member |
| `<!-- task-issue: OWNER/TRACKER#N -->` | destination PR body | a tracker issue the PR works, as [Destinations](#destinations) says |
| `<!-- repo: OWNER/NAME -->` | issue body | the task's PR opens in the destination `OWNER/NAME` |
| `<!-- claimed-by: SESSION -->` | PR body | the session holding the claim |
| `<!-- lens:NAME head:SHA verdict:V -->` | review | a lens result |
| `<!-- steer-ack: ID -->` | issue comment | steering comment ID handled |
| `<!-- stopped: SESSION head:SHA -->` | issue or PR comment | the one comment a session posts when it stops |
| `<!-- split-of: N part:K -->` | issue body | part `K` of a loose issue `N` too big for one PR |
| `<!-- old-pr: N -->` | issue body | an old PR `N` works the task; no session claims it while `N` is open |
| `<!-- writes-spec: PATH -->` | issue body | the task's PR adds the child spec `PATH`, as [Child specs](#child-specs) says |
| `<!-- needs-spec: NAME -->` | issue body | the task waits on every task of spec `NAME` |
| `<!-- no-issue-fix -->` | PR body | a [no-issue fix](#no-issue-fixes) PR, claimed by its `fix/<slug>` branch |

The task's PR is the open PR whose body has `task-issue: N`, whatever its
branch: `task/N`, a `task/N-K` branch from a conflict on a rebase base,
or the `fix/<slug>` branch of a no-issue fix that grew into a task. A
destination task's PR is the open PR in its destination whose body has
`task-issue: OWNER/TRACKER#N`, as [Destinations](#destinations) says. Tidy,
Resume, stale claims and takeover all use it.

## Each turn

1. **Read.** Run the state query below, once, with every page it needs,
   and once for each destination, as [Destinations](#destinations) says.
   Count every `gh` call you make this turn.
2. **Fix a red base first.** When a required context fails on the newest
   commit of `BASE`, follow [Red base](#red-base) before anything else.
   A red destination base stops only that destination's tasks, as
   [Destinations](#destinations) says. Other failing checks don't stop
   work.
3. **Tidy.** Close each open issue for which a PR whose body has
   `task-issue: <its number>` has merged, with a marked comment naming
   the PR, then close its spec's parent issue when it was the last open
   task, as the [Merged](#drive-a-pr) step says. Close a destination
   issue the same way, as
   [Destinations](#destinations) says. For an issue with a
   `writes-spec` marker, make the child spec's issues first, as
   [Child specs](#child-specs) says. Close each split parent whose
   `blockedBy` issues are all closed. Settle each held issue, as
   [Held issues](#held-issues) says. Label each stale claim, as
   [Stale claims](#stale-claims) says.
4. **Continue your own work.** When an open PR's body says
   `claimed-by: SESSION`, a task's PR or a
   [no-issue fix](#no-issue-fixes) PR, resume it, as [Resume](#resume)
   says. Hold the claims of at most one PR in all, fix PRs included.
5. **Pick and claim.** Otherwise, take over a stale fix PR first, as
   [No-issue fixes](#no-issue-fixes) says. With none, find the ready
   issues, pick one and claim it, as below. Take in its siblings, as [Sets](#sets) says, or
   its whole spec, as [One PR per spec](#one-pr-per-spec) says. Then
   work it.
6. **Wait.** When there is nothing to do, sleep, as [Sleep](#sleep) says.
7. **Log** the turn:
   `{"event":"turn","api_calls":N,"core_left":N,"graphql_left":N}`,
   with the numbers from `gh api rate_limit`. The state query counts
   against the `graphql` bucket and REST calls against `core`.

Stop when the state query returns no open issue with `LABEL`. Log
`{"event":"done"}`.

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
- It has no `hold` and no `needs-human` label.
- Every issue in `blockedBy` is closed. Tidy closes an issue whose PR
  merged, so a landed blocker counts at once.
- Its body has no `old-pr` marker that names an open PR, as
  [Held issues](#held-issues) says.
- No ref `task/<its number>` exists, or the issue has the `stale` label.
  A stale issue is a takeover. A destination issue reads its claim in
  its destination, as [Destinations](#destinations) says.

For an issue with `<!-- spec-pr:one -->`, only blockers outside its spec
count, as [One PR per spec](#one-pr-per-spec) says.

One exception lets a task start before its blocker lands, one level
deep, and never on a rebase base. The issue may start stacked when every rule above holds
except the blocker one, it has exactly one open blocker, and that blocker
has an open PR that:

- is not a draft,
- passes CI on its head,
- passes every required `lens/*` status on its head,
- has no `needs-human` label,
- is not itself stacked: its base is `BASE`,
- works no issue with a `writes-spec` marker, and
- has no PR stacked on it yet: `repos/REPO/stacks?pull_request=LOWER`
  returns no stack (see [Native stacks](#native-stacks)).

Never stack on a PR that is stacked, red, lens-failing, a draft,
labeled `needs-human` or writing a child spec. A task with two or more
open blockers waits for them to close.

Read the blockers from `blockedBy`, which the state query already
returns. Issue search's `-is:blocked` filter works only in advanced search
(GraphQL type `ISSUE_ADVANCED`, or REST `advanced_search=true`). Ordinary
search ignores it and returns blocked issues too.

## Held issues

The spec-to-issues skill holds the issue of a task that an old PR already
works: its body has the line `Old PR: #P works this task.` and the marker
`<!-- old-pr: P -->`. In Tidy, read each held issue's old PR, one call per
held issue per turn:

```sh
gh pr view P --repo REPO --json state,mergeCommit
```

- `OPEN`: the issue stays held. Don't claim it.
- `MERGED`: close the issue with a marked comment that names the PR and
  its merge commit: `Landed in #P as SHA.`
- `CLOSED`: edit the issue body to drop the `Old PR:` line and the
  marker, with `gh issue edit N --repo REPO --body-file body.md`. The
  issue is then ready like any other.

Log `{"event":"held","issue":N,"old_pr":P,"state":"OPEN"}`.

## Pick

A stale [no-issue fix](#no-issue-fixes) PR comes before every issue, in
both modes: take over the one with the oldest freshness time.

In `judgment` mode, choose the issue whose landing helps most. Prefer an
issue that unblocks the most others: count the open issues that wait on
it, directly or through other issues.

In `deterministic` mode, sort by that count, highest first, then by the
`order:` marker, then by issue number, and take the first. An issue
with no `order:` marker, such as one the issue writer made, sorts after
those with one.

Log every pick, with the candidates and the reason:

```json
{
  "event": "pick",
  "mode": "judgment",
  "candidates": [
    {
      "issue": 101,
      "unblocks": 4,
      "order": 2
    }
  ],
  "chosen": 101,
  "reason": "Unblocks four tasks."
}
```

## Claim

A claim is the branch `task/<n>`, created through the API, which refuses to
create a ref that exists. Never claim with `git push`: a push accepts any
fast-forward, so two sessions could both succeed.

A stacked claim uses the lower PR's head and branch in place of `BASE`
in these steps, as [Shallow stacks](#shallow-stacks) says.

1. Make a lease commit on the base tree, so the PR has a commit:

```sh
base=$(gh api repos/REPO/git/ref/heads/BASE --jq .object.sha)
tree=$(gh api repos/REPO/git/commits/$base --jq .tree.sha)
lease=$(gh api repos/REPO/git/commits -f message="Claim #N for SESSION" \
  -f tree=$tree -f "parents[]=$base" --jq .sha)
```

2. Create the ref. A 422 answer means another session holds it. Log it,
   drop the issue from this turn's list and pick again.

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

   The plan lists the issue's task, then each set member's task, by the
   spec path and task ID from its marker (`spec:none` and the task's name for a loose issue). Under each
   task, list its steps: one per acceptance line, plus any step the work
   needs, such as a long CI run. Tick a step in the same turn as the push
   that meets it, with `gh pr edit PR --repo REPO --body-file pr.md`.
   Tick a step about checks when they pass on the head, and tick the task
   when every step under it is ticked. A step that only the merge made
   true, such as checks that passed while auto-merge landed the PR, needs
   no tick after the merge. Steps are nested, so edit the body
   as text, not with a pattern that matches only top-level boxes.
   [Resume](#resume) reads the plan. An issue with a `writes-spec`
   marker gets no `Closes #N` line, as [Child specs](#child-specs) says.

4. With a `BOARD`, move each issue the body has no `Closes` line for to
   In progress, as [Board](#board) says.

Log `{"event":"claim","issue":N,"result":"ok"}` or `"result":"422"`.

## Sets

A set is one PR that builds several ready issues of one group, so small
siblings share one CI run and one lens round. A `(**PARALLEL**)` mark, or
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

  A 422 answer means another session holds it: leave it out. Log
  `{"event":"set","pr":PR,"issue":M,"result":"ok"}` or `"result":"422"`.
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
  PR whose body names it: [Stale claims](#stale-claims) labels every
  member issue of a stale PR, and a takeover adopts the whole PR.
- **Release.** To drop a member before your first push, delete its ref
  and remove its `Closes` line, plan entry and marker from the body:

```sh
gh api -X DELETE repos/REPO/git/refs/heads/task/M
gh pr edit PR --repo REPO --body-file pr.md
```

  Log `{"event":"release","pr":PR,"issue":M}`.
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
the whole spec lands in one PR, with one CI run and one lens round. Each
task keeps its own issue.

- **Claim the spec.** After you claim your pick, claim every other open
  issue whose `spec:PATH` marker names the same spec, blocked or not, by
  creating its `task/M` ref at your pick's lease commit, as a set takes a
  member in. A 422 on any of them means another session holds part of
  the spec. Then release the claim: delete every ref you made, your
  pick's included, close your draft PR with a marked comment, and pick
  again. The draft PR opens first, with your pick's body alone, since
  the members' refs point at its first commit. Add the members to the
  body once every ref exists.

```sh
gh api -X DELETE repos/REPO/git/refs/heads/task/M
gh pr close PR --repo REPO --comment "$(printf 'Released: another session holds part of the spec.\n<!-- minimal-agent -->')"
```

  Log `{"event":"spec-claim","pr":PR,"issues":[N,M],"result":"ok"}`, or
  `"result":"422"` with `"released":[N,M]`.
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
  request lenses on a checkpoint. The small-PR floor doesn't apply,
  since the PR already holds the whole spec.
- **Land.** Once every task is done, move the spec from `specs/todo/` to
  the same place under `specs/done/` and tick every box, since this PR
  closes every issue it has. A destination spec's PR doesn't move the
  spec, as [Destinations](#destinations) says. Then run the full checks,
  mark the PR ready, request the lenses once on that head and turn on
  auto-merge, as [Work the task](#work-the-task) steps 6 and 7 say.

## Child specs

An issue with `<!-- writes-spec: PATH -->` is a writing task: its PR
adds the child spec `PATH`, as the
[spec-to-issues](../spec-to-issues/SKILL.md#child-specs) skill says. A
task that waits on the child, with `<!-- needs-spec: NAME -->`, also
waits on the writing task, so the loop keeps the writing issue open
until the child's issues exist.

- **No close on merge.** No PR body has a `Closes #N` line for a writing
  task, alone or as a set member, and the `Minimal` workflow's close job
  skips it. The [Merged](#drive-a-pr) step leaves it open for Tidy.
- **No stack.** No task stacks on a PR that works a writing task.
- **Build.** Write `PATH` as a list form spec. Before you request the
  lenses on a head, post the child's graph comment and the `spec/graph`
  status on the PR, as the spec-to-issues skill's
  [Post the graph](../spec-to-issues/SKILL.md#post-the-graph-on-the-spec-pr)
  step says.
- **Merge.** When the child's graph lists no one-way door, turn on
  auto-merge as for any task. When it lists one, don't: add
  `needs-human` to the PR, and a person merges it. Log
  `{"event":"needs-human","issue":N,"reason":"child spec one-way door"}`.
- **Tidy.** Before you close a writing task whose PR merged, run the
  spec-to-issues skill's
  [create step](../spec-to-issues/SKILL.md#create-the-issues-after-the-merge)
  for `PATH`, reading the graph comment from that PR. Close the issue
  once the create step's check passes. When the create step stops on a
  difference, leave the issue open, add `needs-human` to it and post the
  stop comment. Log
  `{"event":"child-spec","issue":N,"path":"PATH","result":"created"}`,
  or `"result":"stopped"`.

## Destinations

A spec with a `repo:` front matter key sends its task PRs to another
repository, its destination, while its issues stay in `REPO`, the
tracker. Each of its issues has `<!-- repo: DEST -->`, which names the
destination `DEST`. An issue without that marker is a tracker task, and
the rest of this skill applies to it as written. A leaf with a
`Writes spec:` bullet has no `repo` marker in any spec, so its claim is
`task/N` in `REPO` and its PR opens there. Below, `OWNER/TRACKER` is `REPO`'s
full name, such as `mtdowling/avoozl`.

```sh
gh api "repos/DEST/git/matching-refs/heads/task/OWNER/TRACKER/" --jq '.[].ref'
```

- **Setup.** Before the first turn that works a destination, make a
  clone of it beside `CHECKOUT` when there is none, such as
  `gh repo clone DEST "$(dirname CHECKOUT)/NAME"` for `DEST`'s name
  `NAME`. Read its default branch, `DEST_BASE`, with
  `gh api repos/DEST --jq .default_branch`. Read its rules once per
  session, as for `BASE`, with
  `gh api repos/DEST/rules/branches/DEST_BASE`: its rebase base, its
  required contexts and its merge command, with `--repo DEST`. Take
  `STALE_HOURS`, `CHUNK_MAX`, `SMALL_PR_LINES` and `SPEC_PR` from the
  tracker's AGENTS.md, and the commit, check and push rules and
  `LENS_CHECKS` from the destination's AGENTS.md at `DEST_BASE`.
- **State.** For each destination named by an open issue's `repo`
  marker, run the state query once more with `DEST`'s owner and name and
  `DEST_BASE`, and use only its `base`, `pullRequests` and `stacked`.
  Read its claims with the `matching-refs` call above. Count each call.
  Look in those PRs for your own `claimed-by` too.
- **Claims.** A destination claim is a ref `task/OWNER/TRACKER/<digits>` in
  `DEST`, exactly. A `task/OWNER/TRACKER/N-K` conflict branch is never a
  claim, and `DEST`'s own `task/<digits>` claims belong to its own
  issues: leave them alone. In the ready rule, a destination issue reads
  its claim `task/OWNER/TRACKER/<its number>` in `DEST`, in place of
  `task/<its number>`.
- **Claim and open.** Claim as [Claim](#claim) says, through `DEST`'s
  API: `DEST` for `REPO`, `DEST_BASE` for `BASE` and `task/OWNER/TRACKER/N`
  for `task/N`, so a 422 means another session holds it. The lease
  commit's message is `Claim OWNER/TRACKER#N for SESSION`, since a bare
  `#N` would name the destination's own issue. Open the draft
  PR in `DEST` from that branch. Its body has
  `<!-- task-issue: OWNER/TRACKER#N -->` in place of `task-issue: N`, the
  `claimed-by` and `minimal-agent` markers, and no `Closes #` line. A
  one-PR destination spec claims each member as `task/OWNER/TRACKER/M` in
  `DEST`, at its pick's lease commit. Make the worktree from the
  destination's clone, at `WORKTREES/NAME-task-N` with the local branch
  `NAME-task-N`, and push to `task/OWNER/TRACKER/N`. A conflict on a rebase
  base uses `task/OWNER/TRACKER/N-K`.
- **Sets and stacks.** A set takes in only issues whose `repo` marker
  names the same destination, or that have none when the pick has none.
  A stack stays in one repository: a destination issue stacks only on a
  PR in its destination, and a tracker issue only on a tracker PR.
- **Gate.** The destination's ruleset, CI and `lens/*` statuses gate
  the PR. Run the lenses with `REPO` set to `DEST`, and turn on
  auto-merge with `DEST`'s merge command. When a required context of
  `DEST`'s rules fails on the newest commit of `DEST_BASE`, follow
  [Red base](#red-base) in `DEST` before you work any other task of that
  destination: the fix's claim is `task/red-SHA7` and its PR opens
  there.
- **Tidy and merge.** No `Closes #` line reaches the tracker, so close
  each open tracker issue for which a `DEST` PR whose body has
  `task-issue: OWNER/TRACKER#N` has merged, with a marked comment naming the
  PR as `DEST#PR`. A held issue's old PR is in `DEST`: read it with
  `gh pr view P --repo DEST --json state,mergeCommit`. After the merge,
  delete each member's `task/OWNER/TRACKER/M` ref in `DEST`. A one-PR
  destination spec's PR never moves the spec, since the spec lives in
  the tracker. Once the spec has no open issue, the
  [Merged](#drive-a-pr) step's `fix/done-SPEC` move runs in the tracker.
- **Stale.** A destination PR is stale by the
  [Stale claims](#stale-claims) rule. Label the PR in `DEST` and each
  tracker issue its `task-issue` markers name.

### Sharing

Read `share` from the spec's front matter, at `BASE` in the tracker.
Without `share: true`, task text stays in the tracker: the issue's title,
its acceptance lines and the spec's path and text. Nothing you write in
`DEST` holds it:

- The PR's title is `Task OWNER/TRACKER#N`, for the pick. The plan has one
  entry per task, `OWNER/TRACKER#N`, with one step per acceptance line,
  `Acceptance K` for line `K`, plus `Checks pass.`, then the markers.
- Commit messages, the squash commit and every comment you post in
  `DEST`, the stop comment included, name the task only as `OWNER/TRACKER#N`.

```markdown
Task mtdowling/avoozl#101.

## Plan

- [ ] mtdowling/avoozl#101
  - [ ] Acceptance 1
  - [ ] Acceptance 2
  - [ ] Checks pass.

<!-- task-issue: mtdowling/avoozl#101 -->
<!-- claimed-by: loop-a -->
<!-- minimal-agent -->
```

With `share: true`, write the title, plan and messages as for a tracker
PR, with the `OWNER/TRACKER#N` marker and no `Closes #` line.

## No-issue fixes

A no-issue fix is a PR with no task issue, for a small fix that meets
the bar in [rules.md](../rules.md#no-issue-fixes). Its body has the
`<!-- no-issue-fix -->` marker. The state query's open PRs carry their
bodies, so it finds every open fix PR with no extra call.

- **Claim.** The claim is the branch `fix/<slug>`, with `slug` a short
  kebab-case name, created through the API on a lease commit as
  [Claim](#claim) makes `task/<n>`. A 422 answer means another session
  has the same fix: drop it and pick again. Then open a draft PR at once:

```sh
base=$(gh api repos/REPO/git/ref/heads/BASE --jq .object.sha)
tree=$(gh api repos/REPO/git/commits/$base --jq .tree.sha)
lease=$(gh api repos/REPO/git/commits -f message="Claim fix/SLUG for SESSION" \
  -f tree=$tree -f "parents[]=$base" --jq .sha)
gh api repos/REPO/git/refs -f ref=refs/heads/fix/SLUG -f sha=$lease
gh pr create --repo REPO --base BASE --head fix/SLUG --draft \
  --title 'Log the sleep time' --body-file pr.md
```

  Log `{"event":"fix-claim","branch":"fix/SLUG","result":"ok"}` or
  `"result":"422"`.
- **Body.** It has the parts rules.md names, with no `Closes #` line and
  no `task-issue` marker:

```markdown
No issue: one line in one skill, two-way, and no spec task covers it.

## Plan

- [ ] `spec:none` `sleep-seconds` Log the sleep time
  - [ ] `skill/work-loop/SKILL.md` gives the sleep log line a `seconds` field.
  - [ ] Checks pass.

## Doors

All two-way.

<!-- no-issue-fix -->
<!-- claimed-by: SESSION -->
<!-- minimal-agent -->
```

- **Work.** Follow [Work the task](#work-the-task) steps 1 to 7 with
  `fix/<slug>` as `HEAD_BRANCH` and `fix-<slug>` in place of `task-N` in
  the worktree's path and local branch, reading the acceptance from the
  plan.
  Check the bar before the first push and again before you mark the PR
  ready.
- **Resume.** A fix PR whose `claimed-by` names your session is your own
  work: resume it, as [Resume](#resume) says, before you pick an issue.
  You hold the claims of at most one PR in all.
- **Stale and takeover.** A fix PR is stale by the same freshness rule as
  a task's PR, as [Stale claims](#stale-claims) says, and only the PR
  gets the `stale` label. A session with no work of its own takes it over
  before it picks a new issue, as
  [Take over a stale claim](#take-over-a-stale-claim) says, with the PR
  in place of the issues: edit `claimed-by`, remove `stale` from the PR,
  post the `Taken over by` comment on the PR and push to `fix/<slug>` as
  a fast-forward. Log
  `{"event":"takeover","pr":PR,"from":"OLD","idle_hours":H}`.
- **Grows past the bar.** A fix that grows past the bar mid-work becomes
  a task, as rules.md says:
  1. File issue `N` with the [issue-writer](../issue-writer/SKILL.md)
     skill, with the `hold` label as well, so no other session picks it.
  2. Create `task/N` at the PR's head through the API, then remove
     `hold`:

```sh
gh api repos/REPO/git/refs -f ref=refs/heads/task/N -f sha=HEAD
gh issue edit N --repo REPO --remove-label hold
```

  3. Edit the PR body: drop the `<!-- no-issue-fix -->` marker and the
     `No issue:` line, and add `<!-- task-issue: N -->` and `Closes #N`.

  The PR keeps its `fix/<slug>` branch and is now the task's PR. Resume,
  takeover and every push work on that head branch, not on `task/N`. Log
  `{"event":"fix-grew","pr":PR,"issue":N}`.
- **Merged.** There is no issue to close. Remove your worktree and pick
  again. Log `{"event":"merge","pr":PR,"merged_at":"..."}`.

## Resume

A session finds work already started in two cases: its own claim after a
restart, since a restarted session keeps its `SESSION` name, or a stale
claim it takes over. Either way, adopt the task's PR and its head
branch, its `headRefName`: `task/<n>`, a `task/<n>-K` branch, or the
`fix/<slug>` branch of a [no-issue fix](#no-issue-fixes) that grew into a
task. Never redo a ticked step,
never open a second PR except on a rebase base's conflict, and never
force push.

1. Make the worktree from the PR's head branch, as
   [Work the task](#work-the-task) step 1 says. When a worktree for the
   task already exists, fetch and fast-forward it to that branch.
   Commits there that were never pushed survived the restart: push them
   first. A change that was never committed is gone: redo it.
2. Read the PR's plan, its comments, every comment on the issue, the
   head's checks and `lens/*` statuses from the state query, and your
   own `LOG`. The log is the only record of a lens already requested for
   the head: don't request it again while it is pending.
3. Go on from the first unticked step. A check still running on the head
   is not a reason to push again: wait for it. A failed check or lens
   goes to [Drive a PR](#drive-a-pr).

Log `{"event":"resume","issue":N,"head":"SHA","next_step":"..."}`.

A task with long checks, such as an hour of CI or a merge queue, must
survive a restart of the session or the machine it runs on. Push before
every wait longer than a few minutes, and tick the plan before you sleep,
so a restart loses at most the work since the last push.

### Take over a stale claim

A ready issue with the `stale` label already has `task/<n>` and a task's
PR.

1. Resume the task's PR as above, on top of its head, keeping its
   commits.
2. Before your first push, edit the PR body to `claimed-by: SESSION`, and
   remove the `stale` label from the PR and from each issue its
   `task-issue` markers name, so a [set](#sets) is taken over whole.
3. Post a marked comment on each of those issues:
   `Taken over by SESSION from OLD after H hours without a push or a plan tick.`
4. Push to the PR's head branch as a fast-forward:
   `git push origin HEAD:HEAD_BRANCH`. When the push is refused,
   another session took over first: log it and pick again.

Log `{"event":"takeover","issue":N,"from":"OLD","idle_hours":H}`.

## Work the task

1. Make a worktree at the PR's head branch, `HEAD_BRANCH`, its
   `headRefName`. For a new claim it is `task/N`. For a resumed PR it may
   be a `task/N-K` branch or a grown fix's `fix/<slug>` branch:
   `git -C CHECKOUT fetch origin HEAD_BRANCH && git -C CHECKOUT worktree add WORKTREES/task-N -b task-N origin/HEAD_BRANCH`.
   A no-issue fix, new or resumed, uses `fix-<slug>` in place of
   `task-N`.
2. Read the issue's acceptance list, its `Door:` line, its
   `one-way-door` label and every steering comment. Read the spec file
   named in the marker for context; `spec:none` names none. When the
   issue won't fit one PR, split it, as
   [rules.md](../rules.md#split-a-big-issue) says.
3. Apply [doors.md](../doors.md). Build only the public surface the
   issue names, at its smallest size: no new export, flag or config key
   unless the issue names it. When the work needs a surface the issue
   doesn't name, stop: post a marked comment on the issue with the
   proposal, add `needs-human`, log
   `{"event":"door","issue":N,"surface":"..."}` and push nothing for it.
4. Make the smallest change that meets every acceptance line. Run the
   checks AGENTS.md names. Sort anything you find outside the acceptance
   as [rules.md](../rules.md#sort-a-follow-up-first) says, and keep it out
   of this PR. You hold one PR's claims at a time, so a small bug that
   rules.md would open as a no-issue fix waits: note it in your log and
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
   review right after `gh pr ready`, as [Board](#board) says.

   When `--auto` errors because the PR is already in clean status, every
   required check has passed: merge it at once with the same command
   without `--auto`. When it errors because the PR is
   part of a stack, merge it as [Native stacks](#native-stacks) says. The
   ruleset guards every one of these merges. A writing task whose child
   spec has a one-way door gets `needs-human` instead of auto-merge, as
   [Child specs](#child-specs) says.

7. Request the lenses, as [Lenses](#lenses) says. For a writing task,
   post the child's graph and `spec/graph` status first, as
   [Child specs](#child-specs) says.

Log each push: `{"event":"push","issue":N,"kind":"work","sha":"..."}`.
`kind` is `work`, `fix`, `base-merge`, `merge-down` or `takeover`.

## Lenses

Run each lens the PR needs as a subagent inside this session, with a
fresh context that gets only the [lens-review](../lens-review/SKILL.md)
skill, the lens's brief, the PR's diff, its issue and the spec. Pass
`REPO`, the PR number and the lens name:
`design` when the PR changes a spec, a `.md` file under `specs/`, `code`
for any other file, and `doors` for every PR. Start all the lenses for one push
at once, as parallel subagents, and wait for every verdict before you
sleep. Start each one with a fresh context:

- **Claude Code:** the `Agent` tool with any agent type but `fork`, since
  a fork copies the session's history.
- **Codex:** `spawn_agent` with `fork_turns` set to `none`, since a
  forked subagent would see the author's work.
- **A separate session:** when the harness has no subagents or refuses
  them, run each lens as its own non-interactive session with only that
  context: `claude -p`, `codex exec` or `kiro-cli chat --no-interactive`.
  Give that session the permission to run `gh` and `git` with no
  prompt, through the harness's own flag, so it can post its review and
  status.

Pass each lens `remaining automatic repair rounds: N` too. `N` is
`ROUNDS` minus the failing lens reviews already on this PR, minus one,
and never below 0: the fix rounds left if this review fails, counted as
[Drive a PR](#drive-a-pr) counts them. At 0, a fail sends the task to a
person. Count the failing reviews from their verdict markers:

```sh
gh api --paginate "repos/REPO/pulls/PR/reviews?per_page=100" |
  jq -rs 'add | map(select(.body | test("<!-- lens:[a-z]+ head:[0-9a-f]{40} verdict:fail -->"))) | length'
```

Or leave the request for a parent session that runs the lenses for you.
Log a request before its result, with `"verdict":"requested"`.

Auto-merge may be on before the lenses run: the ruleset requires every
`lens/*` status, so a pending or failing lens holds the merge.

Never review your own work. Don't add lens checks to your own prompt as
a self-check: the author would grade its own work.

Post every comment, review and PR body through `gh` subcommands such as
`gh pr comment`, `gh issue comment`, `gh pr review` and `gh pr create`
with `--body` or `--body-file`. Some harness safety policies refuse
`gh api ... -F body=@FILE`.

Each lens posts a COMMENT review and the required `lens/<name>` status
on the head it reviewed, linked to the review. A new push needs new lens
passes, since statuses belong to one commit.

Log each request and result, with the kind of push that caused it:
`{"event":"lens","lens":"code","head":"...","push_kind":"work","verdict":"pass"}`.

## Drive a PR

Check your PR at most every 10 minutes, with the state query. Do every
step you can with your own access, as
[rules.md](../rules.md#blocked-means-a-person) says. Each case below that
stops the work posts the one comment that
[rules.md](../rules.md#comment-before-you-stop) asks for.

- **Merged.** The body's `Closes #N` and the `Minimal` workflow close the
  issue. Close it yourself if it is still open, except a writing task,
  which stays open for Tidy, as [Child specs](#child-specs) says. Log
  `{"event":"merge","issue":N,"pr":PR,"merged_at":"..."}`.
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
  [no-issue fix](#no-issue-fixes) on `fix/done-SPEC`. When two sessions
  both see the spec finished, the claim's 422 keeps it to one PR.
  Remove your worktree. Then pick again.
- **The doors lens failed.** It added `needs-human`. Stop working the
  issue until a person answers. Keep the claim. Once a person removes
  `needs-human`, follow their answer, push if it needs a change, and run
  the doors lens again.
- **Another lens failed.** Read its review, fix each finding, push
  (`kind: fix`) and request the lenses again. Count the failing reviews
  with your marker head on this PR. When the count reaches `ROUNDS`, add
  `needs-human` to the issue, post the stop comment on the PR with the
  open findings, log it, and stop working the issue. Keep the claim.
- **No checks yet.** CI runs can show a few minutes after a push. A head
  with no check runs is waiting, not failed: push nothing and look again
  at your next check.
- **A check failed.** Read the log. When it failed for a reason outside
  the change, such as a runner that died, rerun it once with
  `gh run rerun RUN_ID --repo REPO --failed`. Otherwise fix, push
  (`kind: fix`) and request the lenses again.
- **Conflict.** Only when `mergeable` is `CONFLICTING`: merge `origin/BASE`
  into the branch, resolve, run the checks, push (`kind: base-merge`) and
  request the lenses again. A PR that is only behind `BASE` needs nothing:
  the ruleset doesn't require an up-to-date branch. Log
  `{"event":"conflict","issue":N,"files":["..."]}`.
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
     on auto-merge and request the lenses.
  4. Close the old PR with a marked comment that names the new one. Keep
     `task/N`: it stays the claim. A `task/N-K` branch is never a claim.

  No rebase and no force push. Log
  `{"event":"conflict-branch","issue":N,"old_pr":OLD,"new_pr":PR,"branch":"task/N-K"}`.
- **Steering.** For each unmarked comment on the issue with no
  `steer-ack` reply, do what it asks, then reply with a marked comment
  that contains `<!-- steer-ack: COMMENT_ID -->` and what you did.
- **Hold.** While the issue has `hold`, push nothing. Keep the claim and
  check again later.
- **Waiting** for checks or lenses: sleep.

## Shallow stacks

A task that may start stacked, as
[Find the ready issues](#find-the-ready-issues) says, builds on its
blocker's open PR, the lower PR. GitHub links the two in a native stack,
under the rules in [Native stacks](#native-stacks).

1. **Claim.** Make the lease commit on the lower PR's head commit instead
   of `BASE`, then create `task/<n>` as usual. Open the draft PR with the
   lower PR's branch as its base, and say `Stacked on #LOWER` in the body.
   Link it to the lower PR, as [Native stacks](#native-stacks) step 1
   says. Log
   `{"event":"stack","issue":N,"on_pr":LOWER,"lower_head":"SHA","stack":S}`.
2. **Work** as usual. The lenses review only this PR's diff against its
   base. Mark it ready, but never merge it while its base is the lower
   branch: no ruleset guards that branch, so the merge would land without
   the ruleset's checks. GitHub refuses auto-merge on a PR in a stack, so
   neither PR gets it.
3. **The lower PR gets a push.** Merge the lower branch into this branch,
   with no rebase and no force push, run the checks, push
   (`kind: merge-down`) and run this PR's lenses again. Log
   `{"event":"merge-down","issue":N,"lower_head":"SHA"}`.
4. **The lower PR merges.** GitHub retargets this PR to `BASE` and
   rewrites its branch itself: it replays this PR's own change on top of
   the lower PR's squash commit and force pushes `task/<n>`. That push is
   GitHub's, not yours, and it keeps the history linear. Check that the
   base is `BASE`, or set it with
   `gh pr edit PR --repo REPO --base BASE`. Reset your local branch to the
   new head with `git fetch origin task/N BASE` and then
   `git checkout -B task-N origin/task/N`. When the new head
   doesn't contain `origin/BASE`, merge `origin/BASE` in, run the checks
   and push (`kind: base-merge`). Run the lenses again on the new head and
   merge it as [Native stacks](#native-stacks) says once it is clean.
   Check that the issue closes after the merge. Log
   `{"event":"retarget","issue":N,"pr":PR,"rewritten":true,"conflict":false}`,
   with `rewritten` false when GitHub left the head alone and `conflict`
   true when your merge had conflicts. A state query that shows your own
   PR into `BASE`, green and lens-passing, and still open, means this step
   was missed: do it now.
5. **The lower PR fails a lens or goes red.** Stop pushing and wait for
   its fix, then merge it down as in step 3. When it closes unmerged, add
   `needs-human` to this task's issue and stop: a person decides.

## Native stacks

GitHub shows a stacked PR and its lower PR as one stack, and retargets
and rewrites the upper PR when the lower one merges. Drive stacks with
`gh api` alone. The `gh stack` extension's 0.3.0 release can't create a
stack here (its request answers 404), and its rebase, sync, push, submit
and merge commands rebase and force push or land PRs without this loop's
checks.

1. Link the two by PR number, bottom first, once the stacked PR is open:

```sh
gh api "repos/REPO/stacks?pull_request=LOWER" --jq length
printf '{"pull_requests":[%s,%s]}' LOWER PR > /tmp/stack-PR.json
gh api -X POST repos/REPO/stacks -H 'X-GitHub-Api-Version: 2026-03-10' --input /tmp/stack-PR.json --jq .number
```

   The create call needs that API version header; without it, GitHub
   answers 404. The ready rule checked that the first command printed
   `0`. When it prints more now, another session stacked on the same
   lower PR first. Don't link: add `needs-human` to the issue, post the
   stop comment naming both PRs, and stop working it.
2. Never commit to, push or merge the lower PR's branch. Update this
   branch only by merging into it and pushing normally. Never force push.
3. Merge a PR in a stack, lower or upper, only when its base is `BASE`
   and `mergeStateStatus` is `CLEAN`, through the asynchronous merge,
   pinned to the head the checks and lenses passed on. GitHub refuses
   auto-merge and the ordinary merge for it:

```sh
gh api -X PUT repos/REPO/pulls/PR/merge-async -H 'X-GitHub-Api-Version: 2026-03-10' \
  -f sha=HEAD -f merge_method=squash --jq .details.uuid
gh api repos/REPO/pulls/PR/merge-async/UUID -H 'X-GitHub-Api-Version: 2026-03-10' --jq .status
```

   Read the status at your next check. `pending` means wait. `merged`
   means it landed. `enqueued` means `BASE` has a merge queue and the PR
   is in it: wait for the PR to merge. `failed` comes with a message:
   when the head moved or a check went red, handle it as
   [Drive a PR](#drive-a-pr) says and request the merge again once the
   PR is clean; otherwise post the stop comment with the message. A push
   between the request and the merge cancels it. The lower PR's session
   merges the lower PR this way as soon as it is clean.

   Log each merge request:
   `{"event":"merge-async","issue":N,"pr":PR,"sha":"...","uuid":"..."}`.
   Log each status read:
   `{"event":"merge-async-status","issue":N,"pr":PR,"uuid":"...","status":"pending"}`.
   When the status is `failed`, add the message as `"message":"..."`.
4. After every link, push, merge or retarget, read the stack with
   `gh api "repos/REPO/stacks?pull_request=PR"` and log what it shows.
   When the stack holds a PR other than the lower one and yours, another
   session linked at the same time: follow step 1's `needs-human` path.

## Board

With `BOARD` set to `OWNER/NUMBER`, the loop moves the cards that no
built-in workflow moves, as repo-setup's
[board](../repo-setup/SKILL.md#the-board) says. Read the board's IDs
once per session:

```sh
gh project view NUMBER --owner OWNER --format json --jq .id
gh project field-list NUMBER --owner OWNER --format json --jq '.fields[] | select(.name == "Status")'
```

The first gives `PROJECT`. The second gives the Status field's `id`,
`FIELD`, and each lane's option `id`. Move an issue or PR at `URL` to
the lane whose option is `OPTION`:

```sh
item=$(gh project item-add NUMBER --owner OWNER --url URL --format json --jq .id)
gh project item-edit --id "$item" --project-id PROJECT --field-id FIELD --single-select-option-id OPTION
```

`item-add` returns the card already on the board, or adds one.

- **Claim.** A PR whose body says `Closes #N` links issue `N`, and the
  board's `Pull request linked to issue` workflow moves its card to In
  progress. A destination PR and a writing task's PR have no `Closes`
  line, so move those issues to In progress after the draft PR opens.
- **Ready.** No workflow fires when a draft becomes ready. Move each
  issue the PR works, and the PR, to In review right after
  `gh pr ready`.

The board only shows state: the issues and PRs hold it. A board write
that fails, such as on a token with no `project` scope, never stops the
turn. Log `{"event":"board","issue":N,"lane":"In review","result":"error"}`
and go on, or `"result":"ok"` when it works.

## Stale claims

A claim is fresh from the newer of two times on the task's PR: its head
commit's `committedDate` and its `updatedAt`, which a push or a plan tick
moves. It is stale when that time is older than `STALE_HOURS` and the PR
hasn't merged. A PR with a `mergeQueueEntry` is never stale. Add the
`stale` label to each issue the PR's `task-issue` markers name and to the
PR, and log
`{"event":"stale","issue":N,"idle_hours":H}`. A
[no-issue fix](#no-issue-fixes) PR has no issue, so only the PR gets the
label; log `{"event":"stale","pr":PR,"idle_hours":H}`. Never delete a claim
branch: it stays until its holder or a person releases it.

## Red base

When a context that `BASE`'s rules require fails on the newest commit of
`BASE`, read from the base commit's contexts in the state query, the next
landing could build on a broken tree. Other failing checks don't stop
work. Before any other work:

1. Log `{"event":"red-base","sha":"...","seen":"..."}` once per SHA.
2. When an open PR titled `Fix BASE at SHA7` exists, wait for it.
3. Otherwise claim the fix with a create-only ref
   `task/red-SHA7`, as in [Claim](#claim), and open a PR with that title.
   Fix the failure, push, request the lenses as [Lenses](#lenses) says
   and turn on auto-merge.
4. Log `{"event":"green-base","sha":"..."}` when you first see `BASE`
   green again.

## Sleep

Sleep at most 10 minutes between turns while you wait on checks, lenses or
another session's claim. In Claude Code, run `sleep 600` as a background Bash
command with `run_in_background: true`. Take the next turn when the command
ends. If you use a poll loop, wait at least 10 minutes between checks.

Log each sleep with its reason:
`{"event":"sleep","seconds":600,"reason":"lens/code pending on #PR"}`.

## The log

Append one JSON object per line to `LOG`. Give each line `t`, the time in
ISO 8601 UTC, and `session`. Log every event the sections above name. A
measuring session reads these files, so never skip a 422, a takeover, a
pick or a sleep. The stack events are `stack`, `merge-down`,
`retarget`, `merge-async` and `merge-async-status`. A restart adds `resume`.
A rebase base adds `conflict-branch`, a held issue adds `held`, a
one-PR spec adds `spec-claim`, a no-issue fix adds `fix-claim` and
`fix-grew`, and a writing task adds `child-spec`.

## Troubleshooting

Handle these cases the same way in every session, so the logs compare.

- **A claim answers 422.** Another session created `task/<n>` first. Don't
  retry the same issue and don't push to its branch. Log
  `{"event":"claim","issue":N,"result":"422"}`, drop the issue from this
  turn's list and pick again.
- **A `lens/*` status stays pending for more than 30 minutes.** The lens
  run died or never posted. Check that the head hasn't moved, then run
  that lens again in a fresh subagent. Log
  `{"event":"lens-retry","lens":"NAME","head":"SHA","pending_minutes":M}`.
  After a second retry with no status, add `needs-human` to the issue and
  log `{"event":"needs-human","issue":N,"reason":"lens pending"}`.
- **A push is refused.** Never force push. Fetch `task/<n>`. When the
  remote head has commits you don't have, another session pushed, so read
  the PR body: when `claimed-by` names another session, stop working the
  issue and pick again. When it names yours, merge the remote branch into
  yours, run the checks and push again. Log
  `{"event":"push-refused","issue":N,"claimed_by":"SESSION"}`.
