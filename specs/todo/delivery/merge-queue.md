---
repo: self
category: Delivery
coverage: required
---

# Land task PRs through GitHub's merge queue

When a destination's base requires GitHub's merge queue, Avoozl stops
updating behind PRs and lets the queue test each PR on top of the base
and the PRs ahead of it. The gate checks each queued commit, so the
commit GitHub tests is the commit that lands.

```text
main requires a merge queue (squash, all green)
  PR #41 green on its head -> enters the queue -> group commit G1 = main + #41
  PR #42 green on its head -> enters the queue -> group commit G2 = G1 + #42
  CI and avoozl/gate pass on G1 and G2 -> GitHub moves main to G2
  -> #41 and #42 verify from their merge commits, in one round
```

Alice's `widget` repository is owned by the `example` organization, and
its `main` ruleset has a `merge_queue` rule. Task PRs #41 and #42 pass CI,
lenses and the gate on their own heads while both are behind `main`. No
pass updates either branch. GitHub adds both to the queue, runs CI on each
group commit, and the gate passes each group commit once its PR still
lands. A `/avoozl stop` on #42 before it merges takes it out of the queue,
and #41 still lands.

A pass moves a PR to the front of the queue only when that clearly pays
for the rebuilds it causes, and says why on the PR.

```text
main's required check "test" fails on its head; #41 and #42 wait in the queue
  PR #43 passes "test" on a head that holds main's head
  -> a pass enqueues #43 with jump
  -> #43 comment: "Jumped the main queue: base-red, test fails on 5d1c2e9,
     2 PRs held, 2 entries rebuilt"
  -> #43 lands first, and #41 and #42 rebuild on top of it
```

A pass lets a PR into the queue only while the queue holds fewer entries
than its cap, sized to what the base's CI measured it can build. A PR
over the cap waits outside, where its worker can still push to it.

```text
core-dev's queue builds 2 entries at once; slow queue builds waited
about as long for runners as they ran -> measured cap 1
  #51 in the queue; #52 and #53 pass every check on their heads
  -> #52 and #53 show queue-full, 1 of 1 entries, 1st and 2nd in line
  -> a review on #53 goes to its worker, who pushes a fix; no dequeue
  -> #51 lands -> #52 is let in next
```

## Requirements

Today a base whose rules require up-to-date branches lands N task PRs in
N rounds: BU8 of the base-updates spec updates one behind PR, CI and the
gate run on the new head, GitHub merges it, and the next PR falls behind.
A merge queue tests the combinations itself, so the updates and their
CI runs are waste on a base that has one.

### Requirement MQ1: Read the queue from the base's rules

1. A pass MUST treat a destination base as a queue base when the rules
   Avoozl already reads from `GET repos/{repo}/rules/branches/{base}`
   include a `merge_queue` rule. It MUST add no setting for this, and at
   most one shared rules read per base per pass, which decides how a
   behind PR gets updated.
2. A base with no `merge_queue` rule MUST keep today's landing, including
   BU1, BU6 and BU8 of the base-updates spec. A repository owned by a
   user, such as `mtdowling/avoozl`, MUST land this way.
3. A pass MUST land through a queue only when the rule's
   `grouping_strategy` is `ALLGREEN` and its `merge_method` matches the
   destination's `method`. Otherwise the task's row MUST be `policy`,
   naming the rule and the setting that differs, and the pass MUST NOT
   update, merge or queue the PR.
4. `avoozl setup` MUST note, once per queue base, a rule that fails
   MQ1.3, a required check that is an `avoozl/lens/` context, and each
   GitHub Actions workflow that reports a required check without a
   `merge_group` trigger.

### Requirement MQ2: Make no branch update on a queue base

1. A pass MUST NOT update a task, progress or spec PR into a queue base
   because it is behind. BU1, BU5.3 and BU8 of the base-updates spec MUST
   NOT apply to it, and no PR into a queue base MUST show `queued`.
2. A PR into a queue base that doesn't merge cleanly MUST still go
   through BU2 to BU4 of the base-updates spec.
3. The gate's planned branch updates MUST name no PR into a queue base.

### Requirement MQ3: Add a PR to the queue

1. Where the destination's landing is automatic and the base's rules
   cover it under MQ4.1, a pass MUST record a landing decision by turning
   on auto-merge pinned to the head, as BU6 does, whether or not the head
   holds its base. GitHub then adds the PR to the queue once its required
   checks, including `avoozl/gate`, pass on that head. Where the
   repository doesn't allow auto-merge, the pass MUST add the PR as MQ3.2
   says instead.
2. Where the landing is automatic and the rules don't cover the
   destination, a pass MUST add the PR only once its row is `landing`,
   with `PUT repos/{repo}/pulls/{number}/merge-async`, `merge_action`
   `merge_queue` and `sha` set to the head it checked, and no
   `merge_method`, `commit_title` or `bypass_rules`.
3. A pass MUST NOT set `jump` except for a jump under MQ11, and MUST make
   at most one queue request per head apart from MQ13's jump requests.
4. A pass MUST store a `merge-async` request's UUID and read its result
   on the next pass, as SK5.3 of the stacks spec does. `enqueued` MUST
   NOT count as a landing, and `failed` MUST show GitHub's message on the
   row.
5. With `landing: human`, no pass MUST add a PR to the queue. A person's
   **Merge when ready** adds it.
6. While a PR is in the queue, its row MUST be `merge-queue`, naming its
   position and the entry's state, and the gate MUST treat that row as
   one that lands.

### Requirement MQ4: Require the gate on each queued commit

1. A queue base's rules MUST count as covering the destination, in place
   of GP7.1's strict-check rule, when they require `avoozl/gate` from the
   App, the `merge_queue` rule meets MQ1.3, and the ruleset that holds it
   has no bypass actors.
2. Where the base requires the gate, the gate MUST post `avoozl/gate` on
   each queued commit of an open queue entry: `success` when the entry's
   PR still has a row that lands on the same head it entered with,
   `failure` when it doesn't, and `pending` while an epic can't be read.
3. Before posting `success` on a queued commit, the gate MUST reread the
   queue and post nothing when the entry left it or its PR head moved.
4. The gate MUST find queued commits with one GraphQL read of the base's
   `mergeQueue` entries per queue base per run, alongside its open PR
   reads.
5. The gate's caller MUST reach a queued commit through events that run
   the default branch's workflow. The hop workflow MUST add a
   `merge_group` trigger with types `checks_requested`, no secret and no
   permission, so its completion fires `workflow_run`. GP3.4's filter
   MUST let a `workflow_run` whose `event` is `merge_group` through.
6. The gate MUST NOT check out or run the queued commit's code, as GP6.4
   of the gate spec requires.

### Requirement MQ5: Bind lenses and reviews to the PR head

1. A PR MUST enter the queue only from a head whose required checks,
   lenses and reviews pass, as for any landing. A lens or review on any
   other head MUST NOT count.
2. A queued commit MUST get `success` from the gate only for the PR head
   it was built from. GitHub refuses a push to a queued PR's branch, so a
   pass MUST take the PR out of the queue before it starts a round that
   pushes to it, and the new head MUST pass its own lenses and reviews
   before it enters the queue again.
3. A lens MUST NOT be a required check on a queue base. The gate carries
   lenses into the queue under MQ4.2.

### Requirement MQ6: Take a PR out of the queue

1. A writing pass that controls the attempt MUST remove a queued PR with
   the GraphQL `dequeuePullRequest` mutation whenever BU7.1 of the
   base-updates spec would turn its auto-merge off: a stop, a paused spec,
   a review-cap hold, a held prerequisite, a steering round, a repair
   round, a conflict, or a policy or rules change. It MUST do so before
   the round starts, since GitHub refuses pushes to a queued PR's branch.
2. A pass MUST turn auto-merge off as BU7 does for a PR that waits to
   enter the queue.
3. A pass MUST make no call for a PR that already left the queue, merged
   or closed, and at most one dequeue per PR head apart from a jump's
   dequeue under MQ13.2.
4. When GitHub removes a PR from the queue, the next pass MUST show the
   removal's reason on the row, read from the PR's newest
   `RemovedFromMergeQueueEvent`, and MUST NOT add it again for the same
   head and base head.

### Requirement MQ7: Verify a queue landing from its merge commit

1. A PR merged by the queue MUST get a verified landing only when its
   merge commit is on the base, its head at merge is the head the pass
   recorded for its landing decision, and every required check of the
   destination, and `avoozl/gate` where the base requires it, passed on
   the merge commit or on the queued commit it came from.
2. The landing receipt MUST name the merge commit and the queued commit.
3. Verification MUST NOT require the head to hold its base, for any
   `method`, since the queue tested the head on top of it.
4. On `landing: human`, the person who added the PR to the queue, read
   from its newest `AddedToMergeQueueEvent`, MUST count as the person who
   merged it.
5. Two PRs from one merge MUST each get their own landing.

### Requirement MQ8: Bounded calls

1. Every GitHub read and write MUST go through Avoozl's GitHub layer.
2. A pass and a gate run MUST make at most the calls §D7 lists for the
   queue.

### Requirement MQ9: Prove the queue live

1. A live check MUST create a throwaway public repository in the
   `nupp-lang` organization, turn on a `merge_queue` rule with squash and
   `ALLGREEN`, require a status, run CI on `pull_request` and
   `merge_group`, and archive the repository at the end for the owner to
   delete. It MUST record
   each command, each answer from GitHub, and whether:
   - a behind PR with passing checks enters the queue, with and without a
     strict status check rule;
   - `enablePullRequestAutoMerge` on a PR whose checks are pending adds it
     to the queue once they pass, and ignores `mergeMethod`;
   - `merge-async` with `merge_action` `merge_queue` answers `enqueued`,
     and what it answers for a PR whose required checks fail;
   - a `workflow_run` fires for a run started by `merge_group`, with
     `event`, `head_branch` and `head_sha` naming the queued commit;
   - the hop-style workflow with `merge_group` runs with no secret;
   - a commit status on the queued commit holds and releases the merge;
   - `MergeQueueEntry.headCommit` is the queued commit, and the
     `gh-readonly-queue/{base}/` ref names the PR;
   - a push to a queued PR removes it, and `dequeuePullRequest` removes
     it, with the reason each removal shows;
   - the PR's merge commit equals the queued commit, for one PR and for
     two PRs in one group;
   - `mergedBy` on a queue merge names the person who added it or a bot.
2. When an answer contradicts a requirement here, the proof's PR MUST
   change the requirement and its design in this spec.

### Requirement MQ10: Turn the queue on for Nupp

1. Before `nupp-lang/nupp`'s `core-dev` requires a merge queue, every
   workflow that reports a check named in Nupp's destination `checks`
   MUST run on `merge_group`, merged into `core-dev`.
2. Before it requires a queue, a published Avoozl release with this spec's
   code MUST be the version Nupp's runner uses.
3. The task MUST save the rulesets of `core-dev`, as JSON from
   `GET repos/nupp-lang/nupp/rulesets/{id}`, outside Git, before any
   change. It MUST then add one ruleset on `core-dev` with a
   `merge_queue` rule whose `merge_method` is Nupp's `method` and whose
   `grouping_strategy` is `ALLGREEN`, plus a `required_status_checks`
   rule naming Nupp's `checks`. The owner approved this change, so the
   task MUST NOT ask first.
4. The task's PR MUST give the undo: delete the added ruleset with
   `gh api -X DELETE repos/nupp-lang/nupp/rulesets/{id}`, then restore
   any changed ruleset from the saved JSON.

### Requirement MQ11: Jump only for a reason that pays off

1. A pass MAY jump a PR, asking GitHub to put it at the front of its
   base's queue, only when the PR's row would be `landing` or
   `merge-queue`, its destination's `queueJump` is `auto`, and one of
   these reasons holds:
   - `base-red`: a required check of the destination failed on the base
     head, and the PR's head passed that check and either holds the base
     head or changes a file under `.github/workflows/`;
   - `unblocks`: the tasks that wait on the PR's task, directly or
     through other tasks, and haven't landed number at least the
     destination's `queueJumpUnblocks`;
   - `ci-speed`: the PR's task title ends with `(**CI-SPEED**)`.
2. A pass MUST NOT judge a PR's effect on build time from its diff, its
   files or past runs. Only the task's `(**CI-SPEED**)` tag gives
   `ci-speed`.
3. A pass MUST jump only when at least one queue entry would end up
   behind the PR. For `unblocks`, the waiting tasks MUST also outnumber
   the entries ahead of the PR that GitHub has started to build, which
   are the entries with a `headCommit`. `base-red` and `ci-speed` pay
   for any rebuild, as §D10 explains.
4. A leaf task title MAY end with `(**CI-SPEED**)` after its references.
   `avoozl validate` MUST refuse the tag on a group.
5. `avoozl queue jump <repository>#<number>` MUST jump an open PR into a
   queue base that is no task's PR, such as a CI fix or a spec PR, when
   the driver names it. The command MUST use the destination whose
   repository and base the PR targets, or the one `--destination <key>`
   names when more than one does, and MUST jump only while that
   destination's `queueJump` is `auto`, whatever its `landing`. The
   reason MUST be `base-red` as MQ11.1 defines it, or `unblocks` as
   MQ11.6 says. It MUST take the same `--repo` and `--root` flags as
   `avoozl advance`.
6. With `--unblocks <task>`, the named task MUST have a current claim, no
   verified landing and a `conflict`, `configuration` or `held` row, and
   the PR MUST change its spec's file. The PR's `unblocks` count MUST be
   the count MQ11.1 gives that task's own PR, and MQ11.3 MUST apply to it.
7. The command MUST make MQ12.3's and MQ14's checks, MQ13's calls and
   MQ15.1's comment, which MUST name the PR head, and MUST make at most
   the calls §D7 lists for it. It MUST exit with status 1 and make no
   write when any check refuses, naming the check.

### Requirement MQ12: Limit jumps

1. A queue base MUST have at most one jump in flight: from a jump's
   request until its PR merges or leaves the queue, no pass jumps
   another PR into that queue.
2. When several PRs into one base could jump in a pass, the pass MUST
   pick `base-red` first, then `ci-speed`, then `unblocks` with the most
   waiting tasks, then the lowest PR number.
3. A pass MUST NOT jump a PR whose required checks, and `avoozl/gate`
   where the base requires it, haven't all passed on its head.
4. A pass MUST make at most one jump per PR head, whether GitHub
   accepted it or not, and MUST record it on the attempt.
5. A pass and `avoozl queue jump` MUST count a queue entry whose `jump`
   reads `true` as a jump in flight under MQ12.1.
6. `avoozl queue jump` MUST make at most one jump per PR head: it MUST
   refuse when a jump comment under MQ11.7 already names the PR's head.

### Requirement MQ13: Make the jump

1. For a PR not in the queue, the pass MUST jump with the GraphQL
   `enqueuePullRequest` mutation, `jump` `true` and `expectedHeadOid` set
   to the head it checked, in place of MQ3's add. The pass MUST NOT turn
   on auto-merge for a PR that has a reason under MQ11.1 while MQ12 and
   MQ14 allow it a jump.
2. For a queued PR behind position 1, the pass MUST call
   `dequeuePullRequest` and then that `enqueuePullRequest` in the same
   pass, since GitHub refuses `jump` for a PR already in the queue.
3. When the enqueue fails after MQ13.2's dequeue, the pass MUST add the
   PR back once with `enqueuePullRequest` and no `jump`, and show both of
   GitHub's answers on the row.
4. A jump's dequeue MUST NOT count as MQ6.1's dequeue or as a removal
   under MQ6.4, and the re-added entry MUST get the gate under MQ4.2 like
   any entry.

### Requirement MQ14: Fall back when the login can't jump

1. Before any jump, the pass MUST read the repository's
   `viewerPermission`, at most once per repository per pass. When it
   reads null, as it does for a workflow's `GITHUB_TOKEN`, the pass MUST
   NOT jump. Before a jump's dequeue under MQ13.2, the pass MUST also know
   that its login may jump in that repository: `viewerPermission` reads
   `ADMIN`, or GitHub accepted an earlier jump from that login there.
   Otherwise the pass MUST NOT jump a queued PR.
2. When GitHub refuses a jump because the login lacks the permission,
   the pass MUST add the PR as MQ3 says, record the refusal for that
   login and repository, and show one notice owned by the owner that
   names the login, the repository, the missing permission and
   `queueJump` `off`.
3. After such a refusal, no pass MUST try a jump in that repository again
   until its login changes or `viewerPermission` reads `ADMIN`.

### Requirement MQ15: Show why a PR jumped

1. Each jump GitHub accepts MUST get one PR comment from the bot naming
   the reason and its counts: the failing check, the base head and the
   other landing-ready PRs into the base for `base-red`, the waiting
   tasks for `unblocks`, the tag for `ci-speed`, and for each reason the
   entries it moved ahead of and those GitHub had started to build.
2. The pass's `actions` MUST hold the same reason and counts, and the
   row's next step MUST name the jump while the PR is in the queue.

### Requirement MQ16: Set jumps per destination

1. A destination's `queueJump` MUST be `auto` or `off`, and MUST default
   to `auto`. With `off`, no pass jumps a PR into that destination and
   no pass reads its `viewerPermission`.
2. A destination's `queueJumpUnblocks` MUST be a positive integer, and
   MUST default to 3.

### Requirement MQ17: Prove jumps live

1. A live check MUST use a throwaway public repository in the
   `nupp-lang` organization set up as MQ9.1 says, with at least three
   PRs in the queue and archive the repository at the end, never delete
   it. It MUST record each command, each answer from GitHub, and:
   - where `enqueuePullRequest` with `jump` puts a PR not in the queue,
     and which entries get a new `headCommit` and `merge_group` run;
   - GitHub's answer to `jump` for a PR already in the queue;
   - where `dequeuePullRequest` and then `enqueuePullRequest` with
     `jump` put a queued PR, how long the new position takes to show,
     and whether auto-merge is still on after the dequeue;
   - what `MergeQueueEntry.jump` reads after each jump;
   - GitHub's answer to `jump` with an `expectedHeadOid` that isn't the
     head;
   - GitHub's answer to `jump` from the `GITHUB_TOKEN` of a workflow in
     that repository, and the `viewerPermission` that token reads.
2. When an answer contradicts a requirement here, the proof's PR MUST
   change the requirement and its design in this spec.

### Requirement MQ18: Cap the entries in a queue

1. A destination's `queueCap` MUST be `auto`, `off` or a positive
   integer, and MUST default to `auto`. On a base with no `merge_queue`
   rule it MUST change nothing, including when a pass turns on auto-merge
   or merges.
2. A pass MUST count a queue base's entries as every PR in that base's
   merge queue, whoever added it, plus each PR into that base whose
   `merge-async` request from a pass is still `pending`, plus each open
   PR into that base not in the queue with auto-merge on whose head has
   `avoozl/gate` `success` from the App.
3. The count MUST come from reads a pass already makes: the open PR
   read's `mergeQueueEntry`, or §D7's one entries read per queue base per
   pass when the pass has no batched PR read.
4. With an integer, the cap MUST be that number. With `auto`, it MUST be
   the cap MQ19 measures. With `off`, no PR MUST be held under MQ20.

### Requirement MQ19: Measure the cap

1. When a writing pass diagnoses a `merge-queue` row's queued commit as
   §D15 says and the diagnosis has `minutes`, the pass MUST record a
   build sample for the destination base on the epic's state: the time,
   the queued commit, the number of the base's entries that had a queued
   commit in that diagnosis's queue read, the cap in force, and the
   runner wait and execution minutes of the diagnosis with the largest
   `minutes.elapsed`. A queued commit MUST get one sample, at its first
   diagnosis with `minutes`; a later diagnosis MUST NOT change it. The
   state MUST keep only the newest 10 samples per base.
2. A sample's capacity MUST be its building entries times its execution
   minutes divided by its execution plus runner wait minutes. When its
   runner wait is less than a tenth of its execution plus runner wait,
   its capacity MUST be the larger of its building entries and the cap
   in force when it was recorded, plus 1, and no more than the rule's
   `max_entries_to_build`.
3. With at least 3 samples from the last 24 hours, the `auto` cap MUST be
   the median of their capacities rounded up, no lower than the rule's
   `min_entries_to_merge` or 1, and no higher than its
   `max_entries_to_build`; when the floor exceeds the ceiling, the
   ceiling wins.
4. With fewer such samples on its own state, the `auto` cap MUST be the
   lowest cap measured from 3 or more samples on any epic state the
   reader holds in that run, or the rule's `max_entries_to_build` when
   none has 3.
5. Measuring MUST add no GitHub read beyond those §D15 names.

### Requirement MQ20: Hold a PR out of a full queue

1. When a PR's row on a queue base would be `landing` and MQ21 leaves it
   no room, the row MUST instead be `queue-full`, owned by
   the driver, naming the count, the cap, where the cap came from and
   the PR's place in line. Its text MUST change only when one of those
   changes.
2. No pass MUST send a `merge-async` request or an `enqueuePullRequest`
   for a held PR. Where the base's rules cover the destination under
   MQ4.1, the pass MUST still turn on auto-merge as MQ3.1 says, except
   for a PR MQ13.1 keeps it off for, and the
   gate MUST post `pending` on the head of a PR whose row is
   `queue-full`.
3. A held PR MUST get no PR comment, notice or other write beyond MQ3.1's
   auto-merge call.
4. The cap MUST NOT take a PR out of the queue. A PR in the queue MUST
   keep its `merge-queue` row while the count is above the cap. The gate
   MUST treat a queued entry whose PR's verdict is `queue-full` on the
   head it entered with as landing under MQ4.2.
5. A held PR MUST take review, steering, repair and conflict rounds as a
   PR outside the queue does, with no dequeue. Its attempt MUST keep its
   place in line across new heads.
6. With `landing: human`, a PR that MQ21 leaves no room MUST show
   `queue-full` in place of `human-merge`, owned by the owner, naming the
   same facts as MQ20.1, and no list of PRs ready for the owner to merge
   MUST name it. The pass MUST make no call to stop a person's **Merge
   when ready**.

### Requirement MQ21: Let held PRs in by order

1. Each pass MUST rank its epic's PRs into a queue base that aren't in
   the queue and whose rows would be `landing` or `human-merge`, and let
   in the first of them, as many as the cap minus the count. A PR let in
   MUST get the row it would have had and enter as MQ3 says, or by a
   jump where MQ11 to MQ14 allow one. On a base that requires the gate,
   the gate MUST rank the held PRs of every epic it reads as one line
   and post `success` on at most the cap minus the count of them.
2. The order MUST be a PR that meets MQ11.1's `base-red` test, whatever
   its `queueJump`, first, then `ci-speed`, then
   more waiting tasks as MQ11.1 counts them, then the earliest time the
   attempt's PR first had a row that would land, then the lowest PR
   number.
3. A PR with `base-red` MUST be let in when the queue is full, as one
   entry over the cap, while no other PR let in over the cap is in that
   queue. The pass MUST record the over-cap entry on the attempt and
   clear it when the PR leaves the queue.
4. A stack MUST take one place in line, from its first PR, and MUST be
   let in whole: every PR in it gets `landing` together, or none does.
   While a stack is first in line and doesn't fit, no PR behind it MUST
   be let in, so the queue drains until it fits or is empty.
5. A set's PR under MT9 of the multi-task-pr spec MUST take one place in
   line, ranked by the `unblocks` count MT9.6 gives the set, and a
   `queue-full` row on the set's lead MUST show on each member's row.

### Requirement MQ22: Keep workers working

1. A held PR MUST NOT delay a claim, an assignment, a dispatch or a round
   for any task, its own included. The cap MUST NOT slow task starts.
2. The driver skill MUST say that a `queue-full` row needs no action,
   and that workers keep building, testing locally, answering reviews and
   claiming the next task while their PRs wait. A `queue-full` row alone
   never triggers the driver skill's deep-queue rule, which still applies
   to the Actions queue.

### Requirement MQ23: Prove the cap live

1. A live check MUST use a throwaway public repository in the
   `nupp-lang` organization set up as MQ9.1 says, with
   `max_entries_to_build` 1 for the first three questions and 2 for the
   last, a required commit status from the check, and
   at least three PRs, and archive the repository at the end, never
   delete it. It MUST record each command, each answer from GitHub, and:
   - whether a PR with auto-merge on, its CI passed and the required
     status `pending`, stays out of the queue, and how many seconds after
     the status turns `success` GitHub adds it;
   - what the open PR read's `mergeQueueEntry` reads for an entry GitHub
     hasn't built yet;
   - how many entries have a `headCommit` and how many `merge_group` runs
     are in progress at once with three entries;
   - whether a `merge_group` run keeps running after GitHub removes the
     entry ahead and rebuilds the ref it ran on.
2. When an answer contradicts a requirement here, the proof's PR MUST
   change the requirement and its design in this spec.

### Requirement MQ24: Fold sibling lanes into a train

1. A destination's `queueTrain` MUST be `off` or an integer of at least
   2, and MUST default to `off`. A policy with any other value, or with
   `queueTrain` on a destination whose `method` is `rebase`, MUST fail to
   load. On a base with no `merge_queue` rule, `queueTrain` MUST change
   nothing.
2. Two PRs MUST count as sibling lanes when each PR's lead, its own task
   or its set's lead under MT1 of the multi-task-pr spec, has the same
   nearest `(**PARALLEL**)` ancestor and sits under a different child of
   it.
3. A writing pass MUST build a train when at least `queueTrain` open PRs
   of one epic into one queue base are pairwise sibling lanes, and each
   has a row that would be `landing`, isn't in the queue, has no pending
   `merge-async` request, isn't stacked and isn't a final PR. The train
   MUST take every such PR, in PR number order. No member MUST be in the
   queue when the train PR is added. A member found in the queue breaks
   the train under MQ25.2.
4. The pass MUST build the train head in its cache clone: it MUST start
   from the first member's head and merge each other member's head in
   order with `--no-ff`, changing no member branch. When a merge
   conflicts, the pass MUST build no train from those heads and MUST add
   each member as MQ3 says.
5. The pass MUST turn auto-merge off on each member before it pushes the
   train head. It MUST then push the train head without force to
   `avoozl-train/<spec>/<group>/<n>`, where `n` counts the group's trains
   from 1, and open a PR from it into the base, titled
   `Land <group> lanes: <spec title>`, whose body lists each member PR
   and its tasks.
6. The pass MUST add only the train PR to the queue, as MQ3 says, from
   the head it pushed, once MQ21 lets it in. Each member's row, and each
   set member's row as MQ21.5 says, MUST be `train`, naming the train PR.
   The gate MUST post `pending` on the head of a PR whose row is `train`,
   as MQ20.2 does for `queue-full`, and MUST count a member as landing
   only through MQ25.1.
7. GitHub's required checks and reviews MUST apply to the train PR's own
   head before it enters the queue, and while they don't pass the train's
   row MUST name what is missing. No lens and no review that Avoozl
   requires MUST run on the train head: they count on each member's head
   under MQ5.1.

### Requirement MQ25: Land or break a train

1. The gate MUST post `success` on the train PR's head and on its queued
   commit only while every member's row would land on the head the train
   holds for it.
2. A pass MUST break a train when a member's head moves; a member is
   stopped, paused, steered, held or sent a round; a member is found in
   the queue; a person closes the train PR; a required check fails on the
   train head; or the queue removes the train for any reason but MQ13.2's
   jump. To break it, the pass MUST take a queued train out of the queue
   under MQ6.1, close the train PR when it is open with one comment naming
   the member or event and the reason, and delete the train branch with
   one `DELETE git/refs/heads/<branch>` call. Each member MUST then get
   its own row again, and no pass MUST build a train again from the same
   set of member heads.
3. A train PR the queue merged MUST verify as MQ7 says against the head
   the pass pushed. In one state write, each task of each member PR MUST
   get a landing receipt from that verified landing, naming the train PR,
   its merge commit and queued commit, and the member PR and its head.
   A member that is a set's PR MUST give its tasks receipts as MT9 of the
   multi-task-pr spec says, MQ7's descent check MUST use each member's own
   claim start, and a member's lenses and reviews MUST count from its own
   head. The per-task landing path MUST skip a member PR whose row is
   `train` when GitHub marks it merged, so only the train's verification
   writes its receipts.
4. After the receipts are saved, the pass MUST close each member PR that
   GitHub didn't mark merged, with one comment naming the train PR and
   its merge commit, and delete each member branch and the train branch
   that GitHub didn't delete, with one `DELETE git/refs/heads/<branch>`
   call each.
5. A train MUST count as one entry under MQ18.2 and take one place in
   line under MQ21. Its jump reasons MUST be any member's `base-red` or
   `ci-speed`, and `unblocks` counting the unlanded tasks that wait on
   any member's task, not counting the members' own tasks.
6. With `landing: human`, the pass MUST build the train and no pass MUST
   add it. A person's **Merge when ready** adds it, and a person's merge
   of a member PR breaks the train as MQ25.2 says.
7. The spec issue checklist MUST name the train PR on each member task's
   line.

### Requirement MQ26: Prove integration and train merges live

1. A live check MUST use a throwaway public repository in the
   `nupp-lang` organization set up as MQ9.1 says, and archive the
   repository at the end, never delete it. It MUST record each command,
   each answer from GitHub, and:
   - whether a queue whose `merge_method` is `rebase` lands a PR whose
     head holds a merge of the base into its branch, and which commits
     land on the base;
   - the same for a head that holds commits whose changes already landed
     on the base as rebased copies;
   - for a PR whose head merges the heads of two other open PRs, landed
     through a `squash`, a `rebase` and a `merge` queue in turn, whether
     GitHub marks each of the two PRs merged, what their `mergedBy` and
     `mergeCommit` read, and whether GitHub deletes their branches.
2. When an answer contradicts a requirement here or SI4, SI5 or SI7 of
   the shadow-integration spec, the proof's PR MUST change the
   requirement and its design section.

## Design

### D1 What GitHub's queue does

A merge queue is a branch rule. Once a PR passes its required checks, a
writer adds it, and GitHub builds a temporary branch
`gh-readonly-queue/{base}/pr-{number}-{sha}` holding the latest base, the
PRs ahead of it and this PR. The SHA in its name is the commit the entry
was built on, and the branch points at the queued commit, which is the
entry's `headCommit`. An entry GitHub hasn't built yet is `QUEUED` with
no `headCommit`. GitHub sends a `merge_group` event with type
`checks_requested`, waits for the required checks on that commit, and
merges into the base once they pass. A failed check or a timeout removes
the PR, and GitHub rebuilds the groups behind it. The queue gives what
"require branches to be up to date" gives without updating PR branches
([managing a merge queue](https://docs.github.com/en/repositories/configuring-branches-and-merges-in-your-repository/configuring-pull-request-merges/managing-a-merge-queue)).

Queues exist only in public repositories owned by an organization and in
private ones under GitHub Enterprise Cloud (same page). `mtdowling/avoozl`
is owned by a user, so its `main` has no queue, and a ruleset probe on
2026-12-03 answered 422. Avoozl keeps BU8's one-at-a-time updates there.
Moving the repository to an organization is the owner's call and isn't a
task here. Everything this spec builds is tested on fakes and proven on a
throwaway repository, so it builds without a queue on this repository.

The REST rules read returns a `merge_queue` rule with `merge_method`,
`grouping_strategy`, `max_entries_to_build`, `max_entries_to_merge`,
`min_entries_to_merge`, `min_entries_to_merge_wait_minutes` and
`check_response_timeout_minutes`
([rules for a branch](https://docs.github.com/en/rest/repos/rules)).
Avoozl already reads that list for `gated()` and `strictBase()`, so MQ1
costs no new call. With `ALLGREEN`, every queued commit must pass its
required checks. With `HEADGREEN`, only the group's last commit must, so
a PR whose own queued commit failed, for example because the gate failed
it after a stop, could still land with a later PR. MQ1.3 refuses it.

The queue's merge method wins over the request's. GitHub ignores
`mergeMethod`, `commitHeadline` and `commitBody` when auto-merge lands
through a queue
([pull request mutations](https://docs.github.com/en/graphql/reference/pulls)),
so MQ1.3 asks the destination's `method` to match the rule.

### D2 How a PR enters and leaves

There are three ways in. `enablePullRequestAutoMerge` on a queue base is
**Merge when ready**: GitHub adds the PR once its requirements pass
([merging with a merge queue](https://docs.github.com/en/pull-requests/how-tos/merge-and-close-pull-requests/merging-a-pull-request-with-a-merge-queue)).
The proof found that it still needs the repository's auto-merge setting:
with it off, the mutation answers "Auto merge is not allowed for this
repository", so MQ3.1 falls back to MQ3.2 there.
`enqueuePullRequest` adds it only if it can be added now, with
`expectedHeadOid` and `jump`. `PUT .../merge-async` with `merge_action`
`merge_queue` adds it in the background and answers a UUID, and its
result `enqueued` is final and doesn't change when the PR merges later
([pull requests REST](https://docs.github.com/en/rest/pulls/pulls)).

MQ3.1 keeps BU6's call where the gate is required: the gate on the head
already holds the PR until the pass would land it, so GitHub adds it the
moment the gate goes green, with no pass in between. Where no gate is
required, as on Nupp today, auto-merge would add the PR as soon as CI
passed, ahead of its lenses and holds. MQ3.2 has the pass add it only
from a `landing` row instead, through `merge-async`, the call the stacks
spec already uses for stacked PRs. Its `sha` pins the head. `jump`
rebuilds every group behind it, so this add never sets it, and §D10 says
when a jump pays for that.

`dequeuePullRequest` takes the PR's node ID and removes it, and the
removal's reason reads `manual`. GitHub refuses a push to a queued PR's
branch with `GH006` until the PR leaves the queue, so a push can't remove
it, and MQ6.1 dequeues before any round that pushes. The CLI can't
remove a PR from a queue, so Avoozl uses the mutation. Turning auto-merge
off stops only a PR that hasn't entered yet. The PR's `isInMergeQueue`
and `mergeQueueEntry` fields, with the entry's `position` and `state`
(`QUEUED`, `AWAITING_CHECKS`, `MERGEABLE`, `UNMERGEABLE`, `LOCKED`), come
from one batched GraphQL read per queue base per pass, shared by every
landing-ready PR on that base. A base with no queue gets no such read.
The timeline's `RemovedFromMergeQueueEvent.reason` says why GitHub
removed one.

### D3 The gate on a queued commit

The gate's privileged job runs only from the default branch, through
triggers that run the default branch's workflow file (GP6.3), and the
`avoozl-gate` environment gives the key only to jobs on that branch. A
`merge_group` run uses the queued commit's workflow file, with
`GITHUB_REF` set to the queue ref
([events that trigger workflows](https://docs.github.com/en/actions/reference/workflows-and-actions/events-that-trigger-workflows#merge_group)),
so the caller can't take `merge_group` itself. The hop workflow takes it
instead, as it takes `pull_request` today: no secret, no permission, one
skipped job. Its completion fires `workflow_run` on the default branch,
and CI's completion on the queued commit does too. Each run evaluates
every open PR and every queue entry from current state, so the event only
starts it.

On a queued commit, the gate checks what GitHub can't: that the entry's
PR still lands under the pass, on the same head, with its lenses, reviews,
stops, pauses, steers and holds. CI and other required checks run on the
queued commit itself and GitHub waits for them. The gate checks only the
entry's own PR, since with `ALLGREEN` the PRs ahead of it have their own
queued commits. An entry with no `headCommit` yet gets nothing until a
later run. It doesn't wait for CI, so it answers well inside
`check_response_timeout_minutes`.

The App posts the status, and the rule names the App, so a status from
anyone else doesn't count, as on a PR head. Rereading the queue before
`success` keeps a removed entry from going green late. As on a PR head,
green authorizes that commit and isn't a lock (§D4 of the gate spec): a
stop that arrives after the gate's `success` is enforced by MQ6's dequeue
on the next pass, and loses only when GitHub merged first.

### D4 Lenses and reviews stay on the PR head

A lens reviews the PR's own diff on its head, and a queued commit holds
other PRs' changes too, so a lens there means nothing. A required lens
context would never be posted on a queued commit, and the queue would
time out, so MQ5.3 keeps lenses out of the rules and MQ1.4 notes one
that is there. GitHub checks required reviews on the PR, and the gate
checks Avoozl's own review and sign-off rules through the pass's row.
GitHub refuses a push to a queued PR, so a new head exists only after the
PR leaves the queue, and it needs its own lenses and reviews to enter
again.

### D5 Verify from the merge commit

GitHub merges a passing group into the base, so the base's new commit is
the commit CI and the gate tested. The PR's `mergeCommit` names it, and
MQ9.1 checks that it equals the queued commit. Verification then needs
no up-to-date head: the queue built the combination, and its required
checks passed on it. `verifyLanding()` already falls back to the landed
commit's checks for a head that missed its base. MQ7 adds the gate on
that commit and the recorded head, and drops the rule that a `merge`
destination verifies only a head that held its base.

On `landing: human`, a person's **Merge when ready** is their acceptance.
In the proof, `mergedBy` named the login that added each PR, through
`merge-async`, auto-merge and `enqueuePullRequest` alike, and never a bot,
but every PR there was added by one login. The timeline's
`AddedToMergeQueueEvent.enqueuer` names the person.

### D6 Stacks and base updates

A stacked PR enters the queue with its whole stack below it, in order,
and GitHub removes every PR above one that is removed
([stacked pull requests](https://docs.github.com/en/pull-requests/reference/stacked-pull-requests#merging-through-a-merge-queue)).
SK5.2 of the stacks spec sets `merge_action` from MQ1, and SK5.3 already
treats `enqueued` as no landing, so a stack needs nothing new here. A
stacked PR gets no update under SK4.5 either way.

On a queue base, BU1, BU5.3 and BU8 go quiet, BU2 to BU4 keep resolving
conflicts, BU6 and BU7 become MQ3 and MQ6, and BU9 matters only on bases
without a queue.

### D7 Calls

| Read or write | Calls |
| --- | --- |
| Queue rule | At most 1 shared rules read per base per pass |
| Queue state of a PR | 1 batched `mergeQueueEntry` read per queue base per pass, shared by every landing-ready PR on that base; 0 on a base with no queue |
| Queue entries, in the gate | 1 per queue base per run |
| Gate status on a queued commit | 1 per entry per state |
| Add to the queue | 1 per head |
| `merge-async` result | 1 per pending request |
| Dequeue | 1 per head |
| Removal reason | 1 per PR GitHub removed |
| Enqueuer, on `landing: human` | 1 per merged PR |
| Base head's checks, for `base-red` | 1 per queue base per pass, only while a PR into it could jump |
| Whether a head holds the base head | 1 per `base-red` candidate head and base head |
| `viewerPermission` | At most 1 per repository per pass, only while a PR could jump |
| Jump | 1 `enqueuePullRequest` per head, after at most 1 dequeue, and at most 1 add back |
| Jump comment | 1 per accepted jump |
| Entry count for the cap | 0 new: the open PR read, or the queue state read above |
| Base head's checks and whether a head holds it, for the cap's order | The `base-red` reads above, also while a PR into the base is held under MQ20, shared with a jump's reads in the same pass |
| Build samples for the cap | 0 new reads; 1 state change per slow queued commit, saved with the pass's state |
| Held PR | 0 writes beyond MQ3.1's auto-merge call; 1 state change per attempt for its first ready time |
| `avoozl queue jump` | 1 PR read, holding the base head, 1 comments read, 1 queue entries read, 1 read of the head's required checks, 1 read of whether the base requires `avoozl/gate` and its status on the head where it does, 1 `viewerPermission` read, and with `--unblocks` 1 files read and 1 epic state read, then the queue rule, `base-red` and jump calls above |
| Train build | 1 fetch of the member heads, 1 auto-merge off per member, 1 push, 1 PR create, then 1 add |
| Train break | At most 1 dequeue, 1 comment, 1 close and 1 branch delete per train |
| Train landing | 1 comment and 1 close per member PR GitHub didn't mark merged, and 1 branch delete per branch GitHub didn't delete |

### D8 Order

The proof runs first, since GitHub's answers set several details here.
The code needs the queue rule read first. Adding and removing touch the
same landing code in `src/pass.ts`, so they run in order; the gate and
verification run beside them. Nupp's queue goes on last, after its
workflows run on `merge_group` and after a release carries this code to
its runner, so no Nupp PR waits on a queue nothing feeds. The longest
chain, `mq-proof`, `mq-read`, `mq-land`, `mq-hold`, `mq-release`,
`mq-nupp-on`, is six long for that reason.

Jumps run beside Nupp's queue, after the release, since their proof uses
its own throwaway repository and needs nothing from Nupp. Their proof
runs first, since GitHub's answers on permission and timing set details
of §D11 and §D12. The jump code and its docs then run side by side, so
jumps add three tasks and a chain of two. The next Avoozl
release carries jumps to Nupp's runner with no task of its own, since
nothing waits on it.

The cap comes after jumps and Nupp's queue. Its order reuses the jump
reasons, and its hold changes the same landing code in `src/pass.ts` as
`mq-jump-land`. Its proof runs first, since GitHub's answers on a held
auto-merge and on build counts set details of §D14 and §D15. The hold
then lands before the measurement, which only feeds it a number, and the
docs run beside both. The cap adds four tasks and a chain of three.

### D9 Test plan

Each case runs a pass or a gate run over an isolated fixture with a fake
GitHub, a fake host and a compiled plan, as the existing tests do.

| Case | Expected |
| --- | --- |
| No `merge_queue` rule, PR behind | one update, as today |
| Queue rule, PR behind and clean | no update, no `queued` |
| Queue rule, conflict | one conflict round |
| `HEADGREEN` or method mismatch | `policy` row, no write |
| Gate required, head waits on checks | one auto-merge call |
| No gate, row `landing` | one `merge-async` with `merge_queue` |
| `merge-async` answers `failed` | row shows the message |
| PR in the queue | `merge-queue` row, gate `success` on head |
| Queued commit, PR still lands | gate `success` on the commit |
| Queued commit after a stop | gate `failure` on the commit |
| Stop, pause or steer on a queued PR | one dequeue |
| GitHub removed the PR | reason on the row, no re-add |
| Queue merge of the recorded head | verified, receipt names both commits |
| Queue merge of another head | not verified |
| Human landing, bot merger | enqueuer counts |
| `merge_group` `workflow_run` | caller runs the gate |
| Base red, PR holds base head and passes the check | one jump, `base-red` comment |
| Base red, PR behind base head, no workflow change | no jump |
| Waiting tasks below `queueJumpUnblocks` | no jump |
| Waiting tasks not above entries building ahead | no jump |
| `(**CI-SPEED**)` task, queue not empty | one jump, `ci-speed` comment |
| Empty queue, or PR at position 1 | no jump |
| Second candidate while a jump is in flight | no jump |
| Required check pending on the head | no jump |
| Same head after a jump | no second jump |
| Queued PR, `viewerPermission` `ADMIN` | one dequeue, one jump enqueue |
| Queued PR, no `ADMIN` and no accepted jump | no dequeue |
| `viewerPermission` null | no jump |
| Jump refused for permission | MQ3 add, one notice, no later try |
| Jump enqueue fails after the dequeue | one add back without `jump` |
| `queueJump` `off` | no jump, no permission read |
| `(**CI-SPEED**)` on a group | `avoozl validate` error |
| Queue at its cap, PR would land | `queue-full` row, no queue request |
| Gated base, PR held | auto-merge on, gate `pending` on the head |
| Held PR, second pass with the same count | same row text, no write |
| Entry leaves a full queue | first PR in order gets `landing` and one add |
| Two held PRs, one slot | `base-red`, then `ci-speed`, then waiting tasks, then oldest |
| Queue full, `base-red` PR | let in as one entry over the cap |
| Count above a lowered cap | no dequeue, `merge-queue` rows stay |
| Review on a held PR | round to the worker, no dequeue, place kept |
| Stack larger than the free room | held until the room or an empty queue |
| Stack of 3 first in line, room 1, single PR behind | both held until room 3 or an empty queue |
| `landing: human`, queue full | `queue-full` owned by the owner, not listed as ready to merge, no call |
| Entry added between the gate's PR read and queue read | `success` on its queued commit |
| Gated base, PR at gate `success` with auto-merge on, not yet queued | counted |
| Two epics' held PRs, gated base, one slot | gate `success` on one PR |
| Epic with no samples, another epic measured cap 1 | `auto` cap 1 |
| Jumps `off`, base red, two held PRs | `base-red` PR first |
| Full queue, next task ready | assignment as usual |
| `queueCap` `off` or no queue rule | no hold |
| `queueCap` 2 | cap 2 whatever the samples |
| 3 samples, 2 building, wait equals execution | `auto` cap 1 |
| 3 samples, runner wait under a tenth, cap 1, limit 5 | `auto` cap 2 |
| 2 samples in 24 hours, no other epic measured | `auto` cap `max_entries_to_build` |
| Same queued commit diagnosed twice | one sample, the first one |
| `min_entries_to_merge` 3, `max_entries_to_build` 2 | cap 2 |
| `queue jump` on a CI fix, base red, head changes a workflow | one jump, comment names the head |
| `queue jump` again on the same head | exit 1, no write |
| `queue jump` while an entry reads `jump` `true` | exit 1, no write |
| `queue jump --unblocks` on a spec PR, task `held`, 3 waiting | one `unblocks` jump |
| `queue jump --unblocks`, PR doesn't change the task's spec | exit 1, no write |
| `queue jump --unblocks`, task stopped by a person | exit 1, no write |
| Pass, entry jumped by the command | no pass jump into that queue |
| Two green sibling lane PRs, `queueTrain` 2 | auto-merge off, one train PR, one add, members `train`, gate `pending` on member heads |
| Two lane PRs, `queueTrain` 3 | no train, each added alone |
| Lane heads conflict | no train, each added alone |
| `queueTrain` on a `rebase` destination | policy fails to load |
| Member pushes a new head | train dequeued and closed, members' own rows |
| Member found in the queue | train broken, members' own rows |
| Person closes the train PR | train broken, no new train from the same heads |
| Train head check fails | train closed, members alone |
| Queue removes the train | train closed, members alone |
| Queue merges the train | one receipt per task, member PRs closed |
| `merge` queue marks members merged | receipts only from the train, no receipt from a member PR |
| Full queue, train first in line | one entry for the train |

### D10 When a jump pays off

A jump puts a PR at the front of the queue, and GitHub rebuilds every
in-progress group, because the new order breaks the commit graph
([managing a merge queue](https://docs.github.com/en/repositories/configuring-branches-and-merges-in-your-repository/configuring-pull-request-merges/managing-a-merge-queue#jumping-to-the-top-of-the-queue)).
The rebuilt groups' CI runs are the cost, so a pass jumps only for a
reason it can show, and never from a guess.

- `base-red`: while a required check fails on the base head, every group
  holds that failure, so each group's run fails and GitHub removes its PR.
  The rebuilds a jump causes replace runs that would fail anyway, so a fix
  always pays. A head that holds the red base head and passes the check
  shows the fix on the failing code itself. A head that changes a
  workflow file and passes it covers a failure in CI itself, such as a
  runner label or a missing tool, where the base's code isn't the cause.
  The comment counts the other landing-ready PRs held behind the red
  base, but they don't decide the jump.
- `unblocks`: a task that many tasks wait on holds their claims until it
  lands. The waits come from the plan's order, the same ones the ready
  rule reads. A jump pays when more tasks wait than groups GitHub has
  started to build ahead of the PR, since each such group runs once more.
  An entry with no `headCommit` hasn't started, so passing it costs
  nothing. `queueJumpUnblocks` keeps a task with one or two dependents
  from jumping at all.
- `ci-speed`: a task the spec author tagged `(**CI-SPEED**)` makes CI
  faster. Every group it moves ahead of rebuilds on top of it and runs
  with the faster CI, so its rebuilds pay as they run. Build time from a
  diff is a guess, so the tag, a person's call in a reviewed spec, is the
  only source.

One jump in flight keeps two jumps from rebuilding each other's groups.
A jump that GitHub refused, or one already made, isn't repeated for that
head, so a pass never loops on it.

`queueJump` defaults to `auto` because the owner asked for jumps, and
MQ11 to MQ14 make each one rare and plain: a red base, a task with three
or more waiting tasks, or a tagged task. A team that shares the queue
with people who order it by hand sets `off`. The default of 3 for
`queueJumpUnblocks` passes over the common case of one or two dependents.

### D11 How a jump runs

`enqueuePullRequest` takes `jump` and `expectedHeadOid`
([pull request mutations](https://docs.github.com/en/graphql/reference/pulls#mutation-enqueuepullrequest)),
and its entry has a `jump` field. In the proof, a jump for a PR not in
the queue answered an entry at the back, `QUEUED` with `jump` `true`,
and GitHub moved it to the front about 16 seconds later. A PR that jumps lands behind any
entry that jumped before it. GitHub rebuilt every entry the PR moved
ahead of, and each new queued commit got its own `merge_group` runs. A
jumped entry's `jump` stays `true`, and every other entry reads `false`.

A jump for a PR already in the queue answers "Pull request is already in
the queue". `dequeuePullRequest` and then `enqueuePullRequest` with
`jump` works, and the PR moved to the front about 15 seconds later. So MQ13.2 dequeues
first, and MQ13.3 adds the PR back when the second call fails, so a
failed jump costs the PR its place and nothing more. Auto-merge ends when
GitHub adds a PR: its `autoMergeRequest` reads null once the PR is in the
queue, so after the dequeue nothing adds the PR again but the jump or
MQ13.3's add back. An `expectedHeadOid` that isn't the head answers
"Failed to add PR #N: expected head oid does not match the current head
oid" and adds nothing, so a head that moved costs only MQ12.4's one try.

On a gated base, MQ3.1 turns on auto-merge, and GitHub adds the PR at the
back once the gate is green. A PR that could jump gets no auto-merge, and
the pass enqueues it with `jump` once its checks and the gate pass on its
head. A PR that GitHub added before it could jump, for example because a
task started to wait on it, jumps under MQ13.2.

Avoozl records its own jump dequeue on the attempt, apart from MQ6's
records, so the PR doesn't show `human-merge` and isn't held out of the
queue for that head.

### D12 Who may jump

GitHub lists "Jump to the front of the queue" as a merge queue permission
that a custom repository role may add
([about custom repository roles](https://docs.github.com/en/organizations/managing-user-access-to-your-organizations-repositories/managing-repository-roles/about-custom-repository-roles#merge-queue)).
A custom role may add only permissions its inherited role lacks (same
page), and Maintain is an inherited role, so Write and Maintain don't
hold it. The Admin role holds every permission.

`viewerPermission` names only the base role, so a login with a custom
role that adds the permission reads as `WRITE` or `MAINTAIN`. MQ14 jumps
a queued PR only after `ADMIN` or an earlier accepted jump, since a
refusal there would cost the PR its place. A PR not in the queue risks
nothing, so it may jump on any role, and GitHub's answer settles what the
login may do.

A workflow's `GITHUB_TOKEN`, even with `contents`, `pull-requests` and
`issues` write, reads `viewerPermission` null, and GitHub accepted its
jump. Its entry got no `merge_group` run, since an event that token
causes starts no workflow
([GITHUB_TOKEN](https://docs.github.com/en/actions/concepts/security/github_token#when-github_token-triggers-workflow-runs)),
so it would hold every entry behind it until
`check_response_timeout_minutes`. MQ14.1 therefore makes no jump when
`viewerPermission` reads null. The owner's login read `ADMIN` in the
proof's organization repository. One refusal gives one notice and no retry, and the PR
lands through MQ3 as if jumps were off.

### D13 Why the queue needs a cap

Little's law says the mean number of PRs in a queue equals the rate they
land times the mean time each spends there. CI capacity sets the landing
rate, so more PRs in line only make each wait longer. A queue's
**Build concurrency**, the rule's `max_entries_to_build`, limits the
`merge_group` events GitHub sends at once
([managing a merge queue](https://docs.github.com/en/repositories/configuring-branches-and-merges-in-your-repository/configuring-pull-request-merges/managing-a-merge-queue#managing-a-merge-queue)),
so an entry past that limit waits unbuilt. It still costs its PR: GitHub
refuses a push to a queued PR's branch, so a review round or a steer
must dequeue it first and send it to the back. When an entry ahead
fails, GitHub rebuilds every group behind it (same page, "Failing CI"),
and each rebuilt run is CI time spent again.

GitHub Team allows 60 concurrent jobs on standard hosted runners, 5 of
them macOS
([Actions limits](https://docs.github.com/en/actions/reference/limits#job-concurrency-limits-for-github-hosted-runners)).
On 2026-12-06 at about 21:00 UTC, `nupp-lang/nupp` had all 60 running
(5 macOS, 39 Linux, 16 Windows) and about 170 waiting, about 160 of them
Windows. One full CI run is about 108 jobs, 48 to 57 of them Windows, so
one run alone fills the pool. Five queue runs and two task-branch runs
were building at once, with ruleset 28870237 set to `ALLGREEN`,
`max_entries_to_build` 2, `max_entries_to_merge` 5 and `REBASE`. Queue
runs created at 19:56 hadn't finished an hour later, and each failed
entry restarted the runs behind it. Five queue runs is more than the
build limit of 2 because GitHub doesn't cancel a run on a queue ref it
rebuilt. MQ23's proof on 2026-12-07 showed it with a build limit of 2:
when the first entry failed, the second entry's run on its old ref kept
running to `success` beside its rebuilt run, so 3 queue runs were in
progress at once. The slow-check diagnosis reports such a run as
`rebuilt`.

The cap keeps the queue at the number of entries the runners can build
at full speed, so each entry in it is being built and every other ready
PR waits where its worker can still push.

### D14 Counting and holding

The open PR read already holds each PR's `mergeQueueEntry` and
`autoMergeRequest`, for every open PR of the repository, so the count
needs no read. It includes a person's PR, since that entry takes the
same runners. A `merge-async` request that is still `pending` counts too,
since GitHub may add the PR before the next read shows it. So does a PR
on a gated base with auto-merge on and `avoozl/gate` `success` on its
head: GitHub is about to add it, and the same open PR read holds its
statuses.

Each pass ranks the PRs that would land and gives `landing` to the first
ones that fit. A PR let in on a gated base counts from the moment the
gate posts `success`, so a PR that later ranks higher doesn't take its
slot. If reranking still turns its row to `queue-full` after GitHub
added it, the gate passes its queued commit under MQ20.4, since failing
it would rebuild every group behind it.

On a base with no gate, MQ3.2 adds a PR only from a
`landing` row, so a `queue-full` row is enough to hold it. On a gated
base, MQ3.1 turns on auto-merge while checks run, and GitHub adds the PR
once every required check passes, `avoozl/gate` included. `queue-full`
sits in the gate's waiting kinds, so the gate posts `pending` on the
head and GitHub holds the PR. When room frees, the next gate run posts
`success`, and GitHub adds the PR with no pass in between. The gate
ranks and counts from the same reads as a pass, so it lets in the same
PRs. A person's **Merge when ready** on a held PR also waits for the
gate; a person who wants it in sets `queueCap` to `off` or a larger
number.

On `landing: human`, as on Nupp, a person's **Merge when ready** adds
the PR, and on a base with no gate nothing stops that click. There the
hold is advice to the person: the row is `queue-full` in place of
`human-merge`, owned by the owner, and the PR drops off the list of PRs
ready for the owner to merge. The row turns back to `human-merge` when
room frees.

The row's text names the count, the cap, the cap's source and the PR's
place, for example "Waiting for room in the core-dev merge queue: 1 of 1
entries, cap measured from 4 builds, 2nd in line." It changes only when
one of those changes, so a held PR causes no state write per pass. Its
attempt stores the time it first had a row that would land, once, so it
keeps its place in line. There
is no PR comment: the row, `avoozl status` and the gate's description
show it. A held PR isn't stalled, so it raises no notice, and its
project status is `In review`, like `landing`.

The cap only gates entry. A PR already in the queue stays when the cap
falls, since dequeuing it would rebuild every group behind it and throw
away the runs it already used.

A pass ranks only its own epic's PRs, but the gate reads every epic, in
parallel, from one snapshot. If each epic's verdict let in its own first
PR, a freed slot would let in one PR per epic. So the gate ranks the
held PRs of all the epics it read as one line and posts `success` on
only as many as there is room. What is left is writing passes of two
epics into one base: each can fill a slot once before GitHub shows the
entry, and the next passes then hold every PR until the count falls
below the cap again.

### D15 Measuring the cap

The slow-check diagnosis already reads where each slow queued build
spent its time: once a PR has waited in the queue for 30 minutes plus
one sweep, the pass reads the queued commit's check runs, workflow runs
and the jobs behind each slow check, and splits the path's minutes into
runner wait and execution. Its queue read names the entries that have a
queued commit, which are the ones GitHub is building. A sample keeps
those numbers, so measuring costs no read. A queued commit gets one
sample, at its first diagnosis, so a diagnosis that runs again each
pass doesn't change the state each pass. Where a commit has several slow
checks, the sample takes the slowest one.

If `k` builds share the runners and each spent `execution / (execution
+ runner wait)` of its time running, the runners gave about
`k * execution / (execution + runner wait)` builds' worth of full-speed
work. That is the sample's capacity. On Nupp's numbers, 2 building
entries that waited as long as they ran give a capacity of 1. While the
cap is `c`, at most `c` entries build, so the formula alone never gives
more than `c`. A build whose runner wait was under a tenth of its time
wasn't held back by runners, so its sample allows one entry more than it
had, and the cap climbs one step at a time.

The cap is the median of the samples from the last 24 hours, rounded up.
It never exceeds `max_entries_to_build`, since an entry past it isn't
built, and never goes below `min_entries_to_merge`, since a smaller cap
would make the queue wait out its merge timer. When the rule's
`min_entries_to_merge` is above its `max_entries_to_build`, the ceiling
wins, since entries past it aren't built. With fewer than 3 samples
there is too little data, so the cap falls back as below and the row
says so. A queue whose builds finish within 30 minutes plus
a sweep gets no diagnosis and no sample, which is the case where the
runners keep up.

Samples live on each epic's state, newest 10 per base. Each epic
measures base-wide quantities, the building entries and the runner wait,
so epics that share a base reach about the same cap. An epic with too
few samples uses the lowest cap another epic state in the same run
measured, since the gate holds every epic's state and a runner run reads
each in turn, and `max_entries_to_build` only when none has measured.
Nupp's toolkit is not `unattended`, so only session passes take
samples there, and fewer than 3 in a day is common; the fallback then
applies.
The 24-hour window lets a cap that fell recover within a day once the
queue stops waiting on runners.

`queueCap` set to a number replaces the measurement. `off` holds
nothing, as before this requirement.

### D16 Order, jumps, stacks and holds

The order reuses the jump reasons, since they rank the PRs whose landing
pays most: a fix for a red base, a task tagged to make CI faster, and a
task that many tasks wait on. Every waiting task counts for order, not
only a count of `queueJumpUnblocks`, since letting a PR in rebuilds
nothing. The oldest ready PR goes next, and the PR number breaks ties.
A PR keeps its place across new heads of its attempt, so answering a
review doesn't cost it the line.

A PR let in with a jump reason enters with `jump` when MQ11 to MQ14 allow
it, and otherwise as MQ3 says. MQ13.1 keeps auto-merge off for such a PR
while it is held, so GitHub doesn't add it at the back before a pass can
jump it. While the base is red, every group holds
the failing check and fails anyway, so a `base-red` PR enters even when
the queue is full. One such entry at a time keeps a second fix from
rebuilding the first, and the attempt records it so the pass knows which
entry is over the cap. The order uses MQ11.1's `base-red` test even with
`queueJump` `off`, so the base head's checks and the holds-the-base
compare run while a PR into the base is held, as §D7 lists.

A stack enters whole, and GitHub removes every PR above one it removes
([stacked pull requests](https://docs.github.com/en/pull-requests/reference/stacked-pull-requests#merging-through-a-merge-queue)),
so it needs room for each of its PRs. SK5.1 of the stacks spec sends one
request for the highest PR whose row and every row below it is
`landing`, so a stack gets `landing` whole or not at all, else part of
it would enter. While a stack is first in line and doesn't fit, no PR
behind it enters, so single PRs can't keep taking the room. A stack
larger than the cap enters when the queue is empty, so it still lands.
A set of tasks in one PR is one PR in line, ranked by the tasks the whole
set unblocks, and its members' rows follow the lead's `queue-full` row.

A held PR isn't in the queue, so a stop, a paused spec, a review-cap
hold or a steer needs no dequeue under MQ6.1, and MQ6.2 turns its
auto-merge off as it does for any PR waiting to enter. A PR at
`review-cap` has no row that would land, so it neither counts nor
waits for room. The gate on a queued commit still checks only the
entry's own PR under MQ4.2, and MQ20.4 counts a `queue-full` verdict on
the head it entered with as landing, so the cap never fails a queued
commit.

### D17 What the cap leaves alone

The cap holds only entry into the queue. Claims, assignments, rounds and
task starts go on as before, and workers keep building, committing,
testing on their local VM, answering reviews and claiming the next task.
Slowing task starts would idle workers and leave fewer PRs ready when
room frees, and it wouldn't shorten the queue, which the cap already
bounds. Task-branch CI runs share the same runners, and the driver
skill's queue rule already handles a runner pool that floods.

A base with no `merge_queue` rule gets no cap. BU8 updates one behind
PR per base at a time and the strict-check rule lets only an up-to-date
head merge, so at most one PR per base is in its final CI run. Turning
on auto-merge starts no CI run there, so holding it would save no runner
time and only delay landings. `mtdowling/avoozl` lands this way.

### D18 Jumps the driver names

A pass reads only task rows, so a PR that is no task's PR never jumps,
even when it is the fix the queue is waiting for. On 2026-12-06 Nupp's
CI fixes #244 and #252 changed workflows to repair queue CI, failed in
the queue, and could land only once the ruleset was off. A `base-red`
jump is the case MQ11.1 already prices: every group holds the failing
check, so the rebuilds replace runs that fail anyway.

`avoozl queue jump` lets the driver name such a PR. It has no attempt to
record the jump on, so it reads what GitHub shows instead. A jumped
entry's `jump` stays `true` while it is queued (§D11), so an entry that
reads `true` is a jump in flight for the command and for every pass. The
jump comment names the head, so a second run on that head finds the
comment and stops. The command runs on the driver's explicit request, so
it applies under `landing: human` too, where no pass adds a PR. A team
that orders its queue by hand still sets `queueJump` to `off`.

A spec PR can be what a claimed task waits for, as Nupp's #269 was for
`residual-shipped-handlers`. No pass can tell which spec PR a blocked
task needs, so the driver names the task. The task must be blocked on
its row and the PR must change its spec's file, so the count can't be
borrowed by an unrelated PR. A task a person stopped stays stopped when
the PR lands, so a stop is no reason. The PR gets the count the task's
own PR would get, since the waiting tasks start once both land.

A final integration PR into a queue base lands as SI7 of the
shadow-integration spec says, through the add, line, gate and
verification this spec gives task PRs.

### D19 Trains

GitHub builds every queue entry on its own: "Merge limits do not combine
`merge_group` builds"
([managing a merge queue](https://docs.github.com/en/repositories/configuring-branches-and-merges-in-your-repository/configuring-pull-request-merges/managing-a-merge-queue#managing-a-merge-queue)).
A set ends at a `(**PARALLEL**)` group, so each lane lands as its own PR
and pays its own queue run. On Nupp that is about 55 minutes per lane.

A train is one PR whose head merges the lanes' heads, so the queue builds
it once. `ALLGREEN` still tests each entry, and the train is one entry.
`HEADGREEN` would let an entry whose own run failed land behind a later
green one, and MQ1.3 still refuses it.

The train costs one run of its own. A writer can add a PR only "once a
pull request has passed all required branch protection checks" (same
page), so CI runs on the train head before the queue run. A train of `k`
lanes spends `k` branch runs on the lanes, one on the train and one in
the queue, against `k` branch runs and `k` queue runs alone. It pays from
three lanes up, or from two where the branch checks are cheaper than the
queue's. `queueTrain` is the fewest lanes a train takes, so a team picks
that point, and `off` keeps each lane alone.

Each member's lenses and reviews passed on its own head, and the train
head adds only merges of those heads, so nothing new needs a lens. A
member that changes voids the train, since the train holds its old head.
Closing the train and rebuilding from new heads keeps every train tied
to heads that each passed on their own. A train has no worker, so a
failed check on its head or a removal from the queue can't be repaired.
The pass breaks it instead, and the members land alone.

A member must never enter the queue beside its train. With `squash`, that
would land the member's change twice. So auto-merge goes off before the
train head exists, and the gate holds each member's head at `pending`
while its row is `train`, as it holds a `queue-full` PR.

With `merge`, the members' heads become ancestors of the base, and
GitHub marks a PR merged "if its head branch commits become reachable
from the base branch outside that pull request"
([pull request merges](https://docs.github.com/en/pull-requests/reference/pull-request-merges#indirect-merges)).
MQ26's proof saw this: both members of a `merge` train read merged, with
`mergedBy` `github-merge-queue` and the train head as their
`mergeCommit`. That merge comes from the train, so the per-task landing
path leaves the member alone and the train's verification writes its
receipts. With `squash`, the heads aren't reachable, and in the proof
both members stayed open, so the pass closes each member PR after its
receipts are saved. GitHub deleted the train's own branch on its merge
where the repository asks for that, but no member's branch, merged or
not, so the pass deletes what is left. A `rebase` queue drops the train
head's merge commits and lands a new copy of each member commit, and in
the proof its members stayed open too. A rebase train would land like a
squash one, but it gives a team nothing a squash train doesn't, so
MQ24.1 refuses `rebase`.

### D20 Order for named jumps and trains

These tasks come after the cap. Trains count and rank in the cap's line,
and the named jump reuses the jump code the cap changes. The named jump
needs no proof and runs beside the train chain. Trains wait for MQ26's
proof, since its answers on `rebase` and on member PR states set MQ24
and MQ25. The docs for both come last, in one task, so no two parallel
tasks edit `docs/github-workflow.md`.

## Tasks

- [ ] `mq-proof` Prove the merge queue live on a throwaway repository [MQ9.1, MQ9.2] (§D1, §D2, §D3)
  - `scripts/merge-queue-proof.ts` creates a public repository in
    `nupp-lang` named by a flag, sets it up as MQ9.1 says, runs each
    step, and deletes the repository at the end, also after a failure.
  - The PR body lists each command, GitHub's answer and the scratch
    `main` log, answers each question in MQ9.1, and gives the undo for a
    run that stopped early: `gh repo delete nupp-lang/<name> --yes`.
  - Any answer that contradicts this spec changes the requirement and
    its design section in the same PR.
- [ ] `mq-build` Build queue landing (**PARALLEL**)
  - [ ] `mq-docs` Document queue landing [MQ1.1, MQ1.2, MQ2.1, MQ3.1, MQ3.5, MQ5.3, MQ6.1, MQ7.1] (§D1, §D4, §D6)
    - `docs/github-workflow.md` says when a base counts as a queue base,
      that a user-owned repository has none, and describes the
      `merge-queue` row, adding, removing and verifying a queued PR.
    - `docs/gate-setup.md` lists the hop's `merge_group` trigger, the
      `ALLGREEN` and method rules, and that lenses aren't required checks.
  - [ ] `mq-nupp-ci` Run Nupp's required checks on `merge_group` [MQ1.4, MQ10.1] (§D8)
    - `avoozl setup` names each workflow that reports a required check of
      a queue base and lacks a `merge_group` trigger, once.
    - A PR into `nupp-lang/nupp` `core-dev` adds `merge_group` with type
      `checks_requested` to each workflow that reports a check in Nupp's
      `checks`, and merges with those checks passing. Its URL is in this
      task's PR body.
  - [ ] `mq-code` Land through the queue
    - [ ] `mq-read` Read the queue rule and stop updates on a queue base [MQ1.1, MQ1.2, MQ1.3, MQ2.1, MQ2.2, MQ2.3, MQ8.1] (§D1, §D6, §D9)
      - A base with a `merge_queue` rule is a queue base with at most one
        shared rules read per base per pass, and one without it keeps BU1
        and BU8.
      - A behind clean PR into a queue base gets no update and no
        `queued` row, and a conflicting one gets one conflict round.
      - `HEADGREEN` or a method that differs gives a `policy` row naming
        the setting, and no write.
      - The gate's planned branch updates name no PR into a queue base.
    - [ ] `mq-flow` Add, follow and verify queued PRs (**PARALLEL**)
      - [ ] `mq-path` Add and remove queued PRs
        - [ ] `mq-land` Add a PR to the queue [MQ3.1, MQ3.2, MQ3.3, MQ3.4, MQ3.5, MQ3.6, MQ4.1, MQ5.1, MQ8.2] (§D2, §D7, §D9)
          - With the gate required, a behind head waiting on checks gets
            one auto-merge call and no update.
          - With no gate required, a `landing` row gets one `merge-async`
            with `merge_queue` and its head, and none with `jump`,
            `merge_method` or `bypass_rules`.
          - `enqueued` doesn't land, `failed` shows on the row, and a PR in
            the queue shows `merge-queue` with its position and state.
          - On `landing: human` no pass adds the PR.
        - [ ] `mq-hold` Take a PR out of the queue [MQ5.2, MQ6.1, MQ6.2, MQ6.3, MQ6.4] (§D2, §D4, §D9)
          - A stop, a paused spec, a review-cap hold and a steering round
            each give one dequeue for a queued PR before any push, and a
            second pass gives none.
          - A PR waiting to enter gets auto-merge turned off instead.
          - A PR GitHub removed shows the removal reason and isn't added
            again for the same head and base head.
      - [ ] `mq-gate` Gate each queued commit [MQ4.2, MQ4.3, MQ4.4, MQ4.5, MQ4.6, MQ5.2, MQ5.3] (§D3, §D4, §D7, §D9)
        - A queued commit whose PR still lands on the same head gets
          `success`, and one whose PR was stopped or moved gets `failure`.
        - A removed entry gets no status, and the queue is read once per
          queue base per run.
        - The hop and its template take `merge_group`, and the caller's
          filter runs the gate for a `merge_group` `workflow_run`.
        - No step checks out the queued commit.
      - [ ] `mq-verify` Verify a queue landing [MQ7.1, MQ7.2, MQ7.3, MQ7.4, MQ7.5] (§D5, §D9)
        - A queue merge of the recorded head with checks and the gate on
          the merge commit verifies, and its receipt names both commits.
        - A queue merge of another head, or with a failed check on the
          merge commit, doesn't verify.
        - A `merge` destination's behind head verifies through the queue.
        - On `landing: human` with a bot merger, the enqueuer counts, and
          two PRs from one merge each land.
- [ ] `mq-release` Release Avoozl with queue landing for Nupp's runner [MQ10.2] (§D8)
  - A published Avoozl release holds `mq-read` through `mq-verify`.
  - Nupp's runner reports that release's version, and the PR body quotes
    it.
- [ ] `mq-after` Turn on Nupp's queue and build queue jumps (**PARALLEL**)
  - [ ] `mq-nupp-on` Turn on the merge queue for Nupp's `core-dev` [MQ10.3, MQ10.4] (§D8)
    - The saved ruleset JSON exists outside Git before the change, and the
      PR body names its path.
    - `GET repos/nupp-lang/nupp/rules/branches/core-dev` lists a
      `merge_queue` rule with Nupp's method and `ALLGREEN`, and a required
      check for each of Nupp's `checks`.
    - The next Nupp task PR lands through the queue with no branch update,
      and the PR body links it.
    - The PR body gives the undo:
      `gh api -X DELETE repos/nupp-lang/nupp/rulesets/<id>`, then restore
      any changed ruleset from the saved JSON.
  - [ ] `mq-jump` Prove and build queue jumps
    - [ ] `mq-jump-proof` Prove queue jumps live on a throwaway repository [MQ17.1, MQ17.2] (§D10, §D11, §D12)
      - `scripts/merge-queue-proof.ts --jump` sets up a throwaway public
        repository in `nupp-lang` as MQ9.1 says, queues at least three PRs,
        runs each step in MQ17.1, and archives the repository at the end, also
        after a failure. It never deletes a repository.
      - The PR body lists each command, GitHub's answer and the scratch
        `main` log, and answers each question in MQ17.1.
      - Any answer that contradicts this spec changes the requirement and its
        design section in the same PR.
    - [ ] `mq-jump-build` Build queue jumps (**PARALLEL**)
      - [ ] `mq-jump-land` Jump a PR to the front of the queue [MQ3.3, MQ6.3, MQ8.2, MQ11.1, MQ11.2, MQ11.3, MQ11.4, MQ12.1, MQ12.2, MQ12.3, MQ12.4, MQ13.1, MQ13.2, MQ13.3, MQ13.4, MQ14.1, MQ14.2, MQ14.3, MQ15.1, MQ15.2, MQ16.1, MQ16.2] (§D7, §D9, §D10, §D11, §D12)
        - Each jump case in §D9 passes over a fake GitHub: a red base, enough
          waiting tasks and a `(**CI-SPEED**)` task each give one jump with
          its reason, and every limit case gives none.
        - A queued PR gets one dequeue and one `enqueuePullRequest` with
          `jump` and its head only after `viewerPermission` reads `ADMIN` or a
          jump was accepted, and a failed enqueue gives one add back.
        - A `viewerPermission` that reads null gives no jump.
        - A refused jump gives one notice owned by the owner, an MQ3 add and
          no later jump in that repository.
        - An accepted jump gives one PR comment and one `actions` line with
          the reason and counts.
        - `queueJump` defaults to `auto` and `queueJumpUnblocks` to 3, and
          `off` makes no jump and no permission read.
        - `avoozl validate` refuses `(**CI-SPEED**)` on a group.
      - [ ] `mq-jump-docs` Document queue jumps [MQ11.1, MQ11.4, MQ12.1, MQ14.2, MQ15.1, MQ16.1, MQ16.2] (§D10, §D12)
        - `docs/github-workflow.md` gives each jump reason, the limits, the
          fallback and its notice, the PR comment, and `queueJump` and
          `queueJumpUnblocks` with their defaults.
        - `docs/task-format.md` describes the `(**CI-SPEED**)` tag.
- [ ] `mq-cap` Cap the entries in each merge queue
  - [ ] `mq-cap-proof` Prove a held auto-merge and queue build counts live [MQ23.1, MQ23.2] (§D13, §D14, §D15)
    - `scripts/merge-queue-proof.ts --cap` sets up a throwaway public
      repository in `nupp-lang` as MQ23.1 says, runs each step, and
      archives the repository at the end, also after a failure. It never
      deletes a repository.
    - The PR body lists each command, GitHub's answer and the scratch
      `main` log, and answers each question in MQ23.1 with the seconds
      and counts it measured. The last question runs with
      `max_entries_to_build` 2 and a failing check on the first entry.
    - Any answer that contradicts this spec changes the requirement and
      its design section in the same PR.
  - [ ] `mq-cap-build` Build the queue cap (**PARALLEL**)
    - [ ] `mq-cap-code` Hold and measure
      - [ ] `mq-cap-hold` Hold PRs out of a full queue [MQ8.2, MQ18.1, MQ18.2, MQ18.3, MQ18.4, MQ19.4, MQ20.1, MQ20.2, MQ20.3, MQ20.4, MQ20.5, MQ20.6, MQ21.1, MQ21.2, MQ21.3, MQ21.4, MQ21.5, MQ22.1] (§D7, §D9, §D14, §D16, §D17)
        - Each cap case in §D9 that names no sample passes over a fake
          GitHub with its expected row and calls.
        - A full queue gives `queue-full` rows naming the count, the cap,
          its source and the place in line, no `merge-async` and no
          `enqueuePullRequest`, and a second pass with the same count
          writes nothing.
        - On a gated base a held PR keeps auto-merge on and the gate posts
          `pending` on its head; the first PR in order gets `success` once
          the count falls below the cap.
        - Two held PRs and one free slot let in `base-red`, then
          `ci-speed`, then more waiting tasks, then the oldest; a full
          queue still lets in one `base-red` PR.
        - A held set's PR ranks by the tasks waiting on any of its tasks,
          not its own tasks, and a `queue-full` lead shows on each
          member's row.
        - A lowered cap dequeues nothing, a review on a held PR goes to
          its worker with no dequeue and keeps its place, and the next
          ready task gets its assignment while the queue is full.
        - `queueCap` `off` and a base with no `merge_queue` rule hold
          nothing; `landing: human` at a full queue shows `queue-full`
          owned by the owner and makes no call; `queueCap` 2 caps at 2;
          `auto` with no samples caps at `max_entries_to_build`.
        - A `queue-full` row shows `In review` on the project board.
      - [ ] `mq-cap-measure` Measure the cap from slow queue builds [MQ8.2, MQ19.1, MQ19.2, MQ19.3, MQ19.4, MQ19.5] (§D7, §D9, §D15)
        - A diagnosed `merge-queue` row with `minutes` records one sample
          with its time, queued commit, building entries, runner wait and
          execution; a second diagnosis of that commit leaves it, and
          the state keeps the newest 10 per base.
        - Three samples with 2 building entries and runner wait equal to
          execution give an `auto` cap of 1, and three with runner wait
          under a tenth at cap 1 and limit 5 give 2.
        - Two samples from the last 24 hours, or older samples only, give
          `max_entries_to_build` when no other epic state measured a cap,
          and the lowest measured cap when one did; the cap never falls
          below `min_entries_to_merge` unless that exceeds
          `max_entries_to_build`.
        - The fake GitHub's call log shows no read beyond the existing
          diagnosis reads.
    - [x] `mq-cap-docs` Document the queue cap [MQ18.1, MQ19.3, MQ19.4, MQ20.1, MQ20.4, MQ21.2, MQ22.2] (§D14, §D15, §D16, §D17)
      - `docs/github-workflow.md` gives `queueCap` with its values and
        default, how the `auto` cap is measured and its fallback, the
        `queue-full` row, the order, and that a base with no queue has no
        cap.
      - `skill/avoozl-epic/SKILL.md` says a `queue-full` row needs no
        action and workers keep building, testing locally, answering
        reviews and claiming the next task while their PRs wait.
- [ ] `mq-more` Land named jumps and lane trains
  - [ ] `mq-more-code` Build named jumps and trains (**PARALLEL**)
    - [ ] `mq-named-jump` Jump a PR the driver names [MQ11.5, MQ11.6, MQ11.7, MQ12.5, MQ12.6] (§D7, §D9, §D18)
      - Each `queue jump` case in §D9 passes over a fake GitHub with its
        expected exit status, calls and comment, and the call log shows
        no call beyond the `avoozl queue jump` row in §D7.
      - A CI fix PR that changes a workflow file on a red base jumps under
        `landing: human`, and `queueJump` `off` refuses it with no
        permission read.
      - `--unblocks` counts the named task's waiting tasks and refuses a
        task that isn't blocked, a stopped task, or a PR that doesn't
        change its spec.
      - A pass makes no jump while an entry reads `jump` `true`.
      - `avoozl queue jump --help` lists the command, `--destination`,
        `--unblocks`, `--repo` and `--root`.
    - [ ] `mq-more-queue` Prove and build lane trains
      - [ ] `mq-more-proof` Prove rebase queues and train merges live [MQ26.1, MQ26.2] (§D19)
        - `scripts/merge-queue-proof.ts --trains` sets up a throwaway
          public repository in `nupp-lang` as MQ9.1 says, runs each step
          in MQ26.1, and archives the repository at the end, also after a
          failure. It never deletes a repository.
        - The PR body lists each command, GitHub's answer and the scratch
          `main` log, and answers each question in MQ26.1.
        - Any answer that contradicts this spec or SI4, SI5 or SI7 of the
          shadow-integration spec changes the requirement and its design
          section in the same PR.
      - [ ] `mq-train` Fold sibling lanes into one queue entry [MQ8.2, MQ24.1, MQ24.2, MQ24.3, MQ24.4, MQ24.5, MQ24.6, MQ24.7, MQ25.1, MQ25.2, MQ25.3, MQ25.4, MQ25.5, MQ25.6, MQ25.7] (§D7, §D9, §D19, §D20)
        - Each train case in §D9 passes over a fake GitHub with its
          expected rows and calls.
        - `queueTrain` defaults to `off`, takes `off` or an integer of at
          least 2, and fails to load on a `rebase` destination.
        - Two green sibling lane PRs with `queueTrain` 2 turn auto-merge
          off on both, then give one pushed
          `avoozl-train/<spec>/<group>/1` branch, one train PR and one
          queue add. Each member shows `train`, and the gate posts
          `pending` on each member head.
        - A member's new head, stop or round, a member found in the
          queue, a person's close of the train PR, a failed check on the
          train head and a queue removal each break the train with one
          comment and one branch delete, and no train is built again from
          the same set of heads.
        - A queue merge of the train gives every member task a receipt
          from one verified landing in one state write, with a set
          member's tasks under MT9 and each member's own claim start. A
          member GitHub marks merged gets no receipt from its own PR, and
          each member PR GitHub didn't mark merged is closed.
        - The train PR is named on each task's checklist line, and the
          train is one entry for the cap that ranks by the tasks waiting
          on any member's task.
  - [ ] `mq-more-docs` Document named jumps and trains [MQ11.5, MQ11.6, MQ24.1, MQ25.6] (§D18, §D19)
    - `docs/github-workflow.md` gives `avoozl queue jump`, its reasons and
      its refusals.
    - `docs/github-workflow.md` describes trains, `queueTrain`, when a
      train pays and what breaks one.
    - The driver skill says when to run `avoozl queue jump`.
