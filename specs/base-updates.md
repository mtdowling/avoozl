---
repo: self
category: Delivery
---

# Update task PRs when the base moves

When a task PR falls behind its destination base, Avoozl updates the branch
itself. A merge that Git can't finish goes to one fix round with the
conflicting files, and only a fix that fails or drops the base's lines
reaches the owner.

```text
task PR behind main
  -> merges cleanly:  Avoozl updates the branch, checks run again
  -> Git conflict:    fix round on the same branch, then the line check
  -> fix fails:       conflict row and notice for the owner
```

For `union-fixtures`, PR #34 falls behind `main`. GitHub merges `main` into
`avoozl/union-mapping/union-fixtures` and CI runs on the new head. When
`docs/guide.md` conflicts instead, the worker merges `main`, keeps both
sides' sections and pushes. Avoozl checks that every line `main` added is
still there before it lands the PR.

## Requirements

Today a pass shows a `base-update` row and tells the task's worker to
integrate the destination. Avoozl never updates a branch itself, can't tell
a clean merge from a conflict, and waits on a worker that may have stopped.

### Requirement BU1: Update a clean branch

1. When a task PR's head doesn't contain the current destination base, a
   pass MUST ask GitHub to update the PR branch, giving the head it read as
   the expected head.
2. The update MUST merge the base into the branch. A pass MUST NOT rebase
   or force push a task branch.
3. A pass MUST NOT update a branch while a required check on its current
   head is pending, unless GitHub reports a conflict.
4. A pass MUST request at most one update for each pair of PR head and base
   head.
5. A pass MUST NOT update an adopted PR with no session. Its row MUST name
   the PR author as today.
6. After an update, a pass MUST require the destination's checks, reviews
   and lenses on the new head before landing.

### Requirement BU2: Fix a conflict in one round

1. When GitHub reports that the base doesn't merge cleanly into a task PR,
   a pass MUST send the task's worker one `repair` with a `conflict` source
   naming the PR head, the base head and each conflicting path.
2. The round MUST ask the worker to merge the base into the existing
   branch, resolve every conflict, keep both sides' intent, run the
   destination's checks and push without force.
3. When the task's run is gone, the pass MUST give the round to a new
   assignment on the same branch.
4. A pass MUST send at most one round for each pair of PR head and base
   head.

### Requirement BU3: Keep the base's lines

1. Before landing a head from a conflict round, a pass MUST check each path
   the round named: every line the base added since the merge base MUST be
   in the new head's file.
2. A head that drops such a line MUST NOT land. The pass MUST show a
   `conflict` row naming the path and the number of dropped lines.
3. A pass MUST compute the check from Git objects and store only paths,
   SHAs and counts, as IS3 of the issue-state spec requires.

### Requirement BU4: Escalate a true conflict

1. A pass MUST show a `conflict` row and send a notice when a round's push
   still doesn't merge cleanly, when the worker reports it blocked, or when
   BU3 fails.
2. The row MUST name the PR, the paths, the PR head and the base head.
3. A pass MUST NOT send another round for that PR until its head or the
   base head changes.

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

### D2 A fix round is a repair

A conflict round reuses the `repair` path, its feedback list and its
`repair-failed` handling. Only the source kind is new. The worker resolves
the conflict in its own checkout, so the round needs nothing from the host
beyond what a failed check needs.

### D3 The line check

A Git merge can drop a change without any marker, and a worker resolving a
conflict can drop one by choice. Requiring every line the base added in the
named paths is strict. A correct fix that rewrites a base line goes to the
owner, which is the one decision a person needs to make.

## Tasks

- [ ] `bu-update` Update a clean task branch through GitHub [BU1.1, BU1.2, BU1.3, BU1.4, BU1.5, BU1.6] (§D1)
  - A task PR behind its base gets one update-branch call with its head as
    the expected head, and lands only after checks pass on the new head.
  - A PR with a pending required check isn't updated until the check
    finishes.
  - Two passes with the same PR head and base head make one call.
  - An adopted PR with no session gets no call, and its row names the
    author.
  - No pass rebases or force pushes a task branch.
- [ ] `bu-round` Send one conflict round to the task's worker [BU2.1, BU2.2, BU2.3, BU2.4] (§D2)
  - A conflicting PR sends one `repair` with a `conflict` source listing
    the PR head, the base head and each path.
  - A task whose run is gone gets a new assignment on the same branch.
  - A second pass on the same heads sends no second round.
- [ ] `bu-lines` Refuse a fix that drops the base's lines [BU3.1, BU3.2, BU3.3] (§D3)
  - A fix that keeps both sides lands after checks.
  - A fix that drops one line `main` added shows `conflict` with the path
    and a count of 1, and doesn't land.
  - The stored state holds only paths, SHAs and counts.
- [ ] `bu-escalate` Escalate a conflict the round can't fix [BU4.1, BU4.2, BU4.3]
  - A push that still conflicts, a blocked report and a failed line check
    each show `conflict` with a notice.
  - No further round runs until the PR head or the base head changes.
- [ ] `bu-docs` Document base updates and conflict rounds [BU1.1, BU2.1, BU3.1, BU4.1]
  - `docs/github-workflow.md` describes the automatic update, the conflict
    round, the line check and the `conflict` row.
  - `docs/external-runner.md` describes the `conflict` repair source.
