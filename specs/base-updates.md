---
repo: self
category: Delivery
---

# Update task PRs when the base moves

When a task PR falls behind its destination base, Avoozl updates the branch
itself. When the base conflicts, an agent resolves it on the same branch
whenever the right resolution is clear, and explains each file on the PR.
Only a conflict whose sides want different outcomes reaches the owner.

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
agent reports blocked and the owner chooses.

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

## Tasks

- [ ] `bu-build` Build base updates, conflict rounds and their docs (**PARALLEL**)
  - [ ] `bu-update` Update a clean task branch through GitHub [BU1.1, BU1.2, BU1.3, BU1.4, BU1.5, BU1.6] (§D1)
    - A task PR behind its base gets one update-branch call with its head as
      the expected head, and lands only after checks pass on the new head.
    - A PR with a pending required check isn't updated until the check
      finishes.
    - Two passes with the same PR head and base head make one call.
    - An adopted PR with no session gets no call, and its row names the
      author.
    - No pass rebases or force pushes a task branch.
  - [ ] `bu-conflicts` Resolve conflicts with an agent
    - [ ] `bu-round` Send one conflict round to the task's worker [BU2.1, BU2.2, BU2.3, BU2.4, BU2.5, BU2.6, BU2.7] (§D2, §D3)
      - A conflicting PR sends one `repair` with a `conflict` source listing
        the PR head, the base head and each path.
      - The round's brief says which resolutions are clear-cut, to report
        blocked otherwise, and to comment how each path was resolved.
      - A task whose run is gone gets a new assignment on the same branch.
      - A second pass on the same heads sends no second round.
    - [ ] `bu-check` Land a resolved head only with its checks and comment [BU3.1, BU3.2, BU3.3, BU3.4] (§D2)
      - A resolved head with passing checks and a resolution comment lands.
      - A head missing the given base head, or with no resolution comment from
        the worker after the push, doesn't land and shows `conflict`.
      - The stored state holds only paths, SHAs and counts.
    - [ ] `bu-escalate` Escalate a conflict that isn't clear-cut [BU4.1, BU4.2, BU4.3]
      - A blocked report, a push that still conflicts and a failed BU3 check
        each show `conflict` with a notice naming the paths.
      - No further round runs until the PR head or the base head changes.
  - [ ] `bu-docs` Document base updates and conflict rounds [BU1.1, BU2.1, BU3.1, BU4.1]
    - `docs/github-workflow.md` describes the automatic update, the conflict
      round, what counts as clear-cut and the `conflict` row.
    - `docs/external-runner.md` describes the `conflict` repair source and
      the resolution comment.
