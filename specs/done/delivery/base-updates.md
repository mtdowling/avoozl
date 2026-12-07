---
repo: self
category: Delivery
---

# Update task and spec PRs when the base moves

When a task PR falls behind its destination base, Avoozl updates the branch
itself. When the base conflicts, an agent resolves it on the same branch
whenever the right resolution is clear, and explains each file on the PR.
Only a conflict whose sides want different outcomes reaches the owner.
An open spec PR is updated the same way, and its conflict goes to the
driver. Task PRs into one base are updated one at a time, and GitHub
merges each one the moment its checks pass. On a base that a person
merges into and that doesn't require up-to-date branches, a clean PR whose
checks pass is left as it is for that person's merge.

```text
task PR behind main
  -> merges cleanly:  Avoozl updates the branch, checks run again
  -> conflicts:       agent resolves, explains each file, checks run again
  -> not clear-cut:   agent reports blocked, owner gets a conflict row
```

For `union-fixtures`, PR #34 falls behind `main`. GitHub merges `main` into
`avoozl/union-mapping/union-fixtures` and CI runs on the new head. When
`docs/guide.md` conflicts because both sides added a section in the same
place, the agent keeps both sections, pushes, and comments how it resolved
the file. When both sides change the same default to different values, the
agent reports blocked and the owner chooses. When spec PR #36 from
`spec/union-limits` falls behind, GitHub merges `main` into it too. When it
conflicts, the pass shows a `conflict` row and the driver rebuilds it.

## Requirements

Today a pass shows a `base-update` row and tells the task's worker to
integrate the destination. Avoozl never updates a branch itself, can't tell
a clean merge from a conflict, and waits on a worker that may have stopped.
An open spec PR that falls behind or conflicts gets no row at all.

### Requirement BU1: Update a clean branch

1. When a task PR's head doesn't contain the current destination base, a
   pass MUST ask GitHub to update the PR branch, giving the head it read as
   the expected head.
2. The update MUST merge the base into the branch. A pass MUST NOT rebase
   or force push a task branch, except a stack's rebase and its conflict
   rounds under SK4 of the stacks spec.
3. A pass MUST NOT update a branch while a required check on its current
   head is pending, unless GitHub reports a conflict.
4. A pass MUST request at most one update for each pair of PR head and base
   head.
5. A pass MUST NOT update an adopted PR with no session. Its row MUST name
   the PR author as today.
6. After an update, a pass MUST require the destination's checks, reviews
   and lenses on the new head before landing. A lens approval MAY carry to
   the new head as BU10 allows.

### Requirement BU2: Resolve a conflict with an agent

1. When GitHub reports that the base doesn't merge cleanly into a task PR,
   a pass MUST send the task's worker one `repair` with a `conflict` source
   naming the PR head, the base head and each conflicting path.
2. The round MUST ask the worker to merge the base into the existing
   branch, resolve every conflict it judges clear-cut, run the
   destination's checks and push without force.
3. A resolution MUST count as clear-cut when it keeps the intent of both
   sides: both changes kept, one side's change reapplied to code the other
   side moved or renamed, or a change the other side already made in
   another way.
4. When any path needs a choice between outcomes the two sides want, the
   worker MUST push nothing and report blocked, naming those paths.
5. After pushing, the worker MUST post one PR comment that names each
   resolved path and says how it resolved it, including any base line it
   dropped and why.
6. When the task's run is gone, the pass MUST give the round to a new
   assignment on the same branch.
7. A pass MUST send at most one round for each pair of PR head and base
   head.

### Requirement BU3: Check the resolution

1. A head from a conflict round MUST pass the destination's checks, reviews
   and lenses, as any task PR head does.
2. Before landing it, a pass MUST verify that the head contains the base
   head it was given and that the worker's resolution comment is on the PR
   from the worker's login, after the push.
3. A head that fails either check MUST NOT land, and MUST go to BU4.
4. A pass MUST store only paths, SHAs and counts, as IS3 of the issue-state
   spec requires. The resolution text stays on the PR.

### Requirement BU4: Escalate a conflict that isn't clear-cut

1. A pass MUST show a `conflict` row and send a notice when the worker
   reports blocked, when a round's push still doesn't merge cleanly, or
   when BU3 fails.
2. The row MUST name the PR, the paths, the PR head and the base head.
3. A pass MUST NOT send another round for that PR until its head or the
   base head changes.

### Requirement BU5: Keep spec PRs current

1. A spec PR MUST be an open PR into the policy's `specsBranch` from a
   `spec/` branch of the tracker repository whose changed files all sit
   under the policy's `specsPath`.
2. A pass MUST handle a spec PR that changes a file of one of its epic's
   specs, or whose changed files are all new.
3. When a spec PR's head doesn't contain the current base, a pass MUST
   update it as BU1.1 to BU1.4 require, using the destination for the
   tracker repository and `specsBranch` for its checks.
4. When GitHub reports that the base doesn't merge cleanly into a spec PR,
   a pass MUST make no update, show a `conflict` row with a notice naming
   the PR, its paths, its head and the base head, and list the PR in its
   output for the driver.
5. A pass MUST NOT merge, approve or close a spec PR, except that it
   merges one as SL4 of the spec-review-lenses spec allows. Otherwise
   approval stays the owner's.

### Requirement BU6: Let GitHub merge a PR that waits on checks

1. When a task PR or the progress PR holds its base and meets every
   landing condition except required checks still running on its head, a
   writing pass that may land it MUST turn on GitHub auto-merge with that
   head as the expected head and the destination's merge method.
2. A pass MUST turn on auto-merge only when the base branch's rules
   require every check the destination requires and at least as many
   approvals, dismissed on a push, as it requires, the destination names no
   `reviewers` or `reviewRoles`, and the base meets automatic landing's
   strict-check rule. When the rules can't be read or don't cover the
   destination, the pass merges the PR itself once its checks pass.
3. A pass MUST NOT turn on auto-merge for an authoring task's PR.
4. A pass MUST turn on auto-merge at most once for each head, and MUST NOT
   turn it on again for a head where a person turned it off.
5. A PR that GitHub merged MUST pass the same landing verification as one
   the pass merged.
6. Every auto-merge call MUST go through Avoozl's GitHub layer, as CS8.1 of
   the comment-steering spec requires.

### Requirement BU7: Turn auto-merge off

1. A writing pass that controls the attempt MUST turn auto-merge off on a
   PR it no longer lands: a stopped or paused spec, a repair round of any
   source, a conflict, a human gate, a change of policy or rules, or a new
   head that doesn't meet BU6.1.
2. Auto-merge MUST stay on while GitHub merges the base into the branch of
   a PR that still meets BU6.2.
3. A pass MUST make no call for a PR that merged, closed or already has
   auto-merge off.

### Requirement BU8: Update one PR at a time

1. For each destination base, a pass MUST request at most one update, for
   the behind PR that ranks first by UL1 of the update-line spec.
2. A pass MUST NOT request an update while another PR into that base has
   an update under way or waits only on checks or its merge.
3. Each other behind PR MUST show `queued`, naming the PR it waits for.
4. The progress PR MUST come after every task PR into its base.
5. When the recorded progress PR closed unmerged, or none is recorded, and
   one open PR from an `avoozl-progress/<epic>/` branch targets the base,
   a pass MUST treat that PR as the epic's progress PR. The closed PR MUST
   NOT hold a wait, and the pass MUST NOT open another.
6. When a claim branch's task PR closed unmerged, a pass MUST look for a
   PR into the base from `<claim branch>-<n>` whose head extends the
   claim's start. A merged one MUST count as the task's landing, verified
   like any merged task PR. Otherwise one open one MUST be the task's PR
   and get updates and auto-merge. Two or more MUST leave the task in
   `conflict`, naming them, and a PR from an earlier claim MUST NOT count.
   A conflict round sent for the closed PR MUST NOT hold the rebuild.
7. When the recorded progress PR closed unmerged and no open PR from an
   `avoozl-progress/<epic>/` branch targets the base, a pass MUST drop the
   closed PR. A writing pass MUST then open one progress PR for the ticks
   still missing on the base, and none when nothing is missing.

### Requirement BU9: Leave a clean head for a person's merge

1. On a destination with `landing: human` and a `method` of `squash` or
   `rebase`, when no rule on the base requires a branch to be up to date
   before merging, a pass MUST NOT update a task PR that is behind its
   base, merges cleanly and meets every other condition of a `human-merge`
   row: its required checks and lenses pass on its head, its reviews and
   sign-off hold, and no change request, unresolved conflict or closing
   keyword stands.
2. A pass MUST NOT offer such a PR to the workflow's branch updater, and
   the PR MUST NOT hold its base's line under BU8. The next behind PR by
   that rank MUST get the line's update.
3. The PR's row MUST be `human-merge`, naming the PR, its head and the
   base head it misses, and saying that the person's merge accepts the
   missing base.
4. A pass MUST treat the base as requiring up-to-date branches when its
   classic protection requires strict status checks, when an active
   ruleset on it has a strict required status checks rule, or when it
   can't read either. Who may bypass the rule MUST NOT matter.
5. A PR that doesn't merge cleanly MUST still go through BU2 to BU4, and a
   PR with a failed, pending or missing required check or lens MUST still
   be handled as BU1 requires.
6. The progress PR, spec PRs and every other PR that isn't a task PR MUST
   keep BU1 and BU5.

### Requirement BU10: Carry a lens approval over a clean base merge

1. Before a pass returns a review entry for a lens on a task PR head,
   when that lens's newest verdict on an earlier head of the PR is
   `success`, the pass MUST check whether the new head holds the same
   change as the reviewed head.
2. The change MUST count as the same only when, compared with the PR's
   current base head, the new head keeps every commit of the reviewed
   head, every commit it adds has two or more parents, no conflict round
   of the attempt started from the reviewed head or an added commit,
   neither compare lists fewer commits or files than the PR holds, and
   both list the same paths, statuses and patches with hunk line numbers
   dropped. The base is the destination base, or the prerequisite's
   branch for a stacked PR.
3. When it does, a writing pass MUST post the lens status `success` on
   the new head, linked to the carried review, with the description
   `Carried from <head>: only clean base merges since.` naming the head
   that was reviewed, and MUST NOT return a review entry for the lens. A
   read-only pass MUST post nothing and return no entry for it.
4. A carried verdict MUST appear in the lens history with `carried`
   naming the reviewed head, and a verdict carried from a carried one MUST
   name the head of the first review. A carried verdict MUST NOT count as
   a review round.
5. A `failure` verdict MUST NOT carry. A new head that fails BU10.2 MUST
   get a fresh review as before.
6. When a merged task PR's landed commit lacks a lens status and the
   lens passed on the PR head by merge time, landing verification MUST
   count that lens for the landed commit when the landed commit is one
   commit with one parent, and its compare with that parent and the
   head's compare with the same parent hold the same change by BU10.2's
   file and patch match. The evidence MUST name the head the lens passed
   on. A landed commit that fails this match MUST still need the lens on
   itself.

## Design

### D1 GitHub's update

GitHub's `PUT pulls/{number}/update-branch` merges the base into a PR
branch on the server. It takes `expected_head_sha` and answers 422 when the
head has moved. A pass reads a conflict from the PR's `mergeable` field,
which is `false` when the base doesn't merge cleanly. The update needs no
clone and no agent, so a clean update costs one API call. The merge commit
it adds leaves main when the PR lands by squash.

Waiting for pending checks keeps a busy base from cancelling CI on every
pass. A head with a conflict can't land anyway, so it updates at once.

### D2 The agent decides

Git marks a conflict when two changes touch nearby lines, which says
nothing about whether they disagree. Most conflicts in a busy repository
are two additions in one place or one side editing code the other moved,
and an agent resolves those as well as a person. The owner is needed only
when the sides want different outcomes, so the agent makes that call and
says so by reporting blocked.

The checks, reviews and lenses that gate any head gate the resolution too.
The PR comment lets a reviewer, or the owner later, see what changed in
each file without diffing the merge.

### D3 A fix round is a repair

A conflict round reuses the `repair` path, its feedback list and its
`repair-failed` handling. Only the source kind is new. The worker resolves
the conflict in its own checkout, so the round needs nothing from the host
beyond what a failed check needs.

### D4 Spec PRs have no worker

A spec PR has no claim and no worker attempt, so a pass can't send it a
round. The driver reads the `specPulls` list in the pass output and starts
its own fix chat, which rebuilds the change on the current base and opens a
new PR. Each epic's pass looks only at the spec PRs that touch its specs,
so a conflict reaches one tracking issue. A new spec touches no epic, so
every pass shows it. The pass stores each spec PR's update pairs by PR
number and drops PRs that closed.

### D5 GitHub merges without waiting for a pass

A pass that merges a PR itself waits for the next pass after its checks
pass, and each merge puts every other PR behind a strict base. GraphQL's
`enablePullRequestAutoMerge` lets GitHub merge the moment the checks pass.
GitHub's merge queue would serialize the merges too, but rulesets refuse
it on a repository a user owns.

GitHub compares `expectedHeadOid` only when auto-merge is turned on, and
keeps it on when a writer pushes. The base's rules are what hold a later
head to the checks and approvals, so auto-merge waits for rules that cover
the destination. Avoozl still verifies the landed PR.

A pass reads the rules from `rules/branches/{base}` and classic
protection, once for each destination. The pull request's `auto_merge`
field shows whether auto-merge is on, so turning it off costs a call only
when it is.

### D6 One line for each base

Updating every behind PR at once reruns CI on PRs that fall behind again
as soon as one lands. A pass collects the behind PRs and, after reading
every task, updates the one that ranks first in each line that nothing
holds. A PR holds its line while its update is under way, and while it
waits only on checks or its merge. Rows keep their task order.

The driver rebuilds a conflicting progress PR on a new branch and closes
the old one. The pass then follows the open PR from the epic's progress
branches, so the rebuilt PR gets updates and auto-merge like any progress
PR. With no open one, the closed PR is finished, and the next writing
pass opens a new progress PR for any tick still missing, such as a task
that landed after a hand-built progress PR merged.

A conflicting task PR gets the same rebuild, on `<claim branch>-2`, `-3`
and so on. The pass probes those branches in order, stopping at the
first with no PR, and keeps only PRs that build on the claim's start.

### D7 A person's merge already accepts the base

On `landing: human`, Avoozl never merges a task PR. A person's merge
verifies even when the head missed the latest base, and the receipt lists
`base` among what was unmet. Updating a clean PR whose checks pass only
reruns CI for a state that merge doesn't need, and on a busy base each
landing puts every waiting PR behind again. The workflow's branch updater
picks from the candidates the pass offers, so leaving the PR out of them
stops that update too. A PR left this way holds no line, so the PRs
behind it still get their turn.

A strict rule on the base makes GitHub refuse to merge a behind PR, so
BU1 stays there. Automatic landing checks whether a strict rule binds
everyone, since a pinned merge must not land an untested combination.
BU9 checks whether a strict rule exists at all, since a person who can't
bypass it would find the merge blocked. Rules a pass can't read count as
strict, so the update stays the fallback.

`method: merge` keeps BU1. When the merge isn't a person's acceptance,
for example when the runner merged it, Avoozl verifies a merge
destination only from a head that holds its base, because the head's own
commits land unchanged. A squash or rebase landing falls back to the
checks on the landed commit.

GitHub's update adds a merge commit to the PR branch, and GitHub's
documentation doesn't say how its rebase merge treats that commit. A PR
that BU9 leaves alone never gets one, so a person's rebase merge applies
only the task's own commits. On a strict base, BU1 still updates a rebase
destination's PRs as it does today.

### D8 A clean merge keeps the reviewed change

A lens verdict binds one head, and every base update makes a new head. A
lens review takes 15 to 20 minutes, so on a busy base each update voided
the review before it finished and the PR never landed, while it held its
base's line under BU8. A merge of the base that needed no resolution
leaves the PR's own change as it was, which is what the lens reviewed.

Two compares against the current base head show it. GitHub's three-dot
compare diffs each head against its merge base with the base, so the files
and patches are the PR's own change at that head. Equal patches mean the
reviewer would see the same diff again. Hunk line numbers are dropped
because base lines added above a change move them, while the context
lines stay in the comparison, so a base edit next to the change still
voids the verdict. Any extra edit in a merge commit, a conflict resolution
and a new commit change the patches, and a force-moved head loses a
reviewed commit. The conflict-round check voids a resolved merge even if
its patches matched. The check costs two API calls, only on a head that
would otherwise start a review, and needs no clone.

The carried status keeps the same lens context, so the gate and the
pass's own checks read it as any lens status, while CI and the gate still
run on the new head. Carrying from the newest verdict makes a chain of
updates carry one step at a time, and the description keeps the first
reviewed head.

A base whose rule doesn't require up-to-date branches lets a PR merge
while behind it. A squash landing then makes a commit no lens reviewed,
and `avoozl review` posts only to an open PR's head, so the landing could
never verify. The squash commit's diff against its parent is the change
that landed, and the same patch match shows it is the change the lens
reviewed on the head. The landed commit's other required checks still
run on it.

## Tasks

- [x] `bu-update` Update a clean task branch through GitHub [BU1.1, BU1.2, BU1.3, BU1.4, BU1.5, BU1.6] (§D1)
  - A task PR behind its base gets one update-branch call with its head as
    the expected head, and lands only after checks pass on the new head.
  - A PR with a pending required check isn't updated until the check
    finishes.
  - Two passes with the same PR head and base head make one call.
  - An adopted PR with no session gets no call, and its row names the
    author.
  - No pass rebases or force pushes a task branch.
- [x] `bu-round` Send one conflict round to the task's worker [BU2.1, BU2.2, BU2.3, BU2.4, BU2.5, BU2.6, BU2.7] (§D2, §D3)
  - A conflicting PR sends one `repair` with a `conflict` source listing
    the PR head, the base head and each path.
  - The round's brief says which resolutions are clear-cut, to report
    blocked otherwise, and to comment how each path was resolved.
  - A task whose run is gone gets a new assignment on the same branch.
  - A second pass on the same heads sends no second round.
- [x] `bu-check` Land a resolved head only with its checks and comment [BU3.1, BU3.2, BU3.3, BU3.4] (§D2)
  - A resolved head with passing checks and a resolution comment lands.
  - A head missing the given base head, or with no resolution comment from
    the worker after the push, doesn't land and shows `conflict`.
  - The stored state holds only paths, SHAs and counts.
- [x] `bu-build` Escalate conflicts and document base updates (**PARALLEL**)
  - [x] `bu-escalate` Escalate a conflict that isn't clear-cut [BU4.1, BU4.2, BU4.3]
    - A blocked report, a push that still conflicts and a failed BU3 check
      each show `conflict` with a notice naming the paths.
    - No further round runs until the PR head or the base head changes.
  - [x] `bu-docs` Document base updates and conflict rounds [BU1.1, BU2.1, BU3.1, BU4.1]
    - `docs/github-workflow.md` describes the automatic update, the conflict
      round, what counts as clear-cut and the `conflict` row.
    - `docs/external-runner.md` describes the `conflict` repair source and
      the resolution comment.
- [x] `bu-spec` Keep open spec PRs current [BU5.1, BU5.2, BU5.3, BU5.4, BU5.5] (§D1, §D4)
  - A spec PR behind its base gets one update-branch call with its head as
    the expected head, and a second pass on the same heads makes none.
  - A conflicting spec PR shows a `conflict` row and a notice naming the
    PR and its paths, appears in the pass output, and gets no write.
  - A pass with `--land '*'` never merges a spec PR.
- [x] `bu-auto` Let GitHub merge a PR that waits only on checks [BU6.1, BU6.2, BU6.3, BU6.4, BU6.5, BU6.6, BU7.1, BU7.2, BU7.3] (§D5)
  - An up-to-date task PR waiting only on `test` gets one auto-merge call
    with its head, and a second pass makes none.
  - The pass verifies and records the landing after GitHub merges it, and
    makes no merge call of its own.
  - Unreadable rules, rules missing a required check, and a policy with
    more reviews or named reviewers than the rules require each get no
    call, and the pass merges the PR once its checks pass.
  - A review round, a steer and the paused label each turn
    auto-merge off. An update of the branch keeps it on.
  - A head where a person turned auto-merge off doesn't get it again.
- [x] `bu-line` Update one behind PR for each base at a time [BU8.1, BU8.2, BU8.3, BU8.4] (§D6)
  - With two task PRs behind `main`, the first in landing order gets the
    update and the second shows `queued` naming it.
  - The second is updated on the pass after the first merges, or after it
    fails a check.
  - The progress PR waits while a task PR holds its line.
- [x] `bu-human` Leave a clean head for a person's merge [BU9.1, BU9.2, BU9.3, BU9.4, BU9.5, BU9.6] (§D7)
  - On a `landing: human` squash destination with no strict rule, a task
    PR that is behind, merges cleanly and passes its checks, lenses and
    reviews shows `human-merge` naming its head and the missed base head.
    The pass makes no update-branch call and offers no workflow update.
  - A second behind PR into the same base that still needs an update gets
    it in that pass, not `queued`.
  - The same PR gets one update when classic protection or a ruleset
    requires strict checks, including one that admins may bypass, and when
    the rules can't be read.
  - A `method: merge` destination, the progress PR and a spec PR still get
    updates.
  - A conflicting PR still gets one conflict round, and a PR with a
    pending or failed required check gets no `human-merge` row.
  - The gate posts `success` on the behind head, and a person's merge of it
    verifies with `base` unmet.
  - `docs/github-workflow.md` says when a pass leaves a behind PR for a
    person's merge.
- [x] `bu-carry` Carry a lens approval over a clean base merge [BU1.6, BU10.1, BU10.2, BU10.3, BU10.4, BU10.5] (§D8)
  - A head that only merged the base, with the same patches at moved line
    numbers, gets a `success` lens status linked to the earlier review and
    naming the reviewed head, and no review entry.
  - Three base merges in a row each carry, and each status names the
    first reviewed head.
  - A changed patch, a new commit of the PR's own, a force-moved head, a
    merge after a conflict round, a cut-short compare and a `changes`
    verdict each get a fresh review and no carried status.
  - A read-only pass posts nothing.
  - A review entry after a carry lists the carried verdict with `carried`
    naming the first reviewed head, and `advance` text says so.
  - The new head's row waits for its own CI after the lens carries, and
    the gate stays pending.
  - `docs/github-workflow.md` describes the carry and its check.
