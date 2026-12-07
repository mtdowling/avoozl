---
repo: self
category: Delivery
---

# Shadow integration

A team can run an epic's task PRs in a shadow repository and land the
finished work in the real repository through one final PR.

```json
{
  "specsPath": "specs",
  "repositories": {
    "sdk": {
      "repository": "example/widget-sdk-next",
      "base": "main",
      "checks": [
        "test"
      ]
    }
  },
  "integrations": {
    "sdk": {
      "repository": "example/widget-sdk",
      "base": "main",
      "checks": [
        "ci"
      ],
      "reviews": 1
    }
  }
}
```

Task PRs stay in `example/widget-sdk-next`, and the spec issue stays in the
tracker. When its tasks have landed, `avoozl advance` opens one PR from its
`main` into `example/widget-sdk:main`, under that repository's checks and
reviews.

An integration in the same repository keeps its branch current with its
final base and can land in rounds.

```json
{
  "repositories": {
    "pe": {
      "repository": "example/widget",
      "base": "widget-integration",
      "checks": [
        "ci"
      ]
    }
  },
  "integrations": {
    "pe": {
      "base": "release",
      "method": "merge",
      "every": 5
    }
  }
}
```

```text
release moves to 9c1e2f0, which widget-integration lacks
  -> pass pushes avoozl-sync/pe/1, a merge of release into widget-integration
  -> sync PR #79 into widget-integration, landed by a merge commit
  -> task PRs into widget-integration build on the new release code
5 tasks verify on widget-integration since the last round
  -> pass pushes avoozl-final/widgets/pe/1 at the frozen head
  -> round PR #80 into release, verified like a task PR's landing
  -> the next round starts with no freeze
```

## Requirements

An epic on an integration branch lands nothing on its final base until
every task has landed. Meanwhile the branch drifts from the final base,
and each task PR into it builds against code the final base has moved
past. Its final PR then has to land the whole epic at once, and a final
base with a merge queue never verifies it.

### Requirement SI1: Name the final repository

1. `integrations.<key>` MUST accept `repository`, defaulting to the
   destination's. The final and source branches MAY share a name when the
   repositories differ.
2. The integration's checks, reviews, landing and `shareTaskText` MUST
   govern the final PR.

### Requirement SI2: Open and update the final PR

1. From a fork, the pass MUST open the final PR from the shadow's base
   branch. From any other repository, it MUST push the shadow's base head to
   `avoozl-final/<epic>/<key>` in the final repository and open the PR from
   there.
2. When the shadow's base moves, the pass MUST bring the PR to its new
   head. GitHub then requires the final checks and reviews again.
3. When GitHub refuses the push or the PR, the pass MUST show a
   `configuration` row with GitHub's message.
4. The PR body MUST name the shadow repository and branch, and MUST list
   task PRs only with `shareTaskText`.

### Requirement SI3: Verify the landing

1. The final PR head MUST contain every task's merge commit.
2. A merge commit that contains the PR head MUST verify. A squash or rebase
   merge MUST verify when the PR head was up to date with the base and the
   merged tree equals the head's tree.
3. Any other merge MUST show a `conflict` row naming both commits.
4. The `waits` row and artifact MUST give the shadow as `source`.

### Requirement SI4: Sync the integration branch

1. When an integration's final repository is its destination's
   repository and the integration branch head doesn't contain the final
   base head, a writing pass MUST build the merge of the final base head
   into the integration head in its cache clone with `git merge --no-ff`,
   push it without force to `avoozl-sync/<key>/<n>`, where `n` counts the
   integration's syncs from 1, and keep one open sync PR from that branch
   into the integration branch, titled
   `Sync <final base> into <integration branch>`. When the merge
   conflicts, the pass MUST push nothing and SI4.5's `conflict` applies.
   An open sync PR MUST keep its head while the final base moves, and the
   next sync MUST start only after it merges.
2. The pass MUST merge the sync PR with `merge_method` `merge` and `sha`
   set to the sync head it pushed, whatever the `method` of the
   destination or the integration. No pass MUST rebase, squash or force
   push the integration branch.
3. The sync PR MUST wait for the destination's checks on its head, and
   MUST get no lens, worker, repair or review round.
4. With the destination's `landing` set to `human`, no pass MUST merge the
   sync PR. Its row MUST be `human-merge`, naming the PR and "merge with a
   merge commit".
5. The pass's `waits` MUST hold one row `sync/<key>` while a sync is under
   way.
   - A merge that conflicts MUST make it `conflict`, owned by the owner,
     naming the integration head and the final base head, and no pass
     MUST push or write again until one of those heads changes.
   - Failed checks on the sync head MUST make it `checks`, naming them,
     and the pass MUST NOT merge the PR.
   - A merge GitHub refuses MUST make it `configuration` with GitHub's
     message.
   - A sync PR merged with a result that doesn't contain its head MUST
     make it `conflict`, naming the merge commit, and no pass MUST open
     another sync PR for that integration until a person reconciles it.
   - A sync PR a person closed without a merge MUST make it `paused`,
     naming the PR, and no pass MUST open another sync PR for that
     integration until a person reopens it.
6. No pass MUST build, open or merge a sync PR while the integration's
   head is frozen for a final PR without `every`, as `advance` freezes it
   once implementation lands.
7. A shadow integration MUST get no sync PR.
8. A pass MUST NOT merge a sync PR while a task PR into the integration
   branch has a row that would be `landing`, or has required checks
   pending on a head that holds the integration head. The `sync/<key>` row
   MUST then be `queued`, naming that PR.

### Requirement SI5: Land an integration in rounds

1. `integrations.<key>.every` MUST be a positive integer when set, and a
   policy with any other value MUST fail to load. Unset, the integration
   MUST keep one final PR after every task lands. A policy MUST fail to
   load when `every` is set on a shadow integration or on an integration
   whose `method` isn't `merge`.
2. With `every` set, when no round of that integration is open or
   unverified, a writing pass MUST start a round once at least `every`
   tasks have verified landings on the integration branch whose merge
   commits aren't in a verified round's head, or once every
   implementation task has a verified landing and one of those landings
   isn't in a verified round's head. The pass MUST freeze the head SI5.3
   gives, push it without force to `avoozl-final/<epic>/<key>/<n>`, where
   `n` counts rounds from 1, and open the final PR from that branch,
   titled `Integrate <epic>, round <n>`.
3. Each commit on the integration branch's first-parent history after the
   last verified round's head MUST belong to a verified landing of one of
   this epic's tasks or be a sync PR's merge commit. The round MUST freeze
   at the newest commit before the first one that doesn't. When that
   leaves fewer tasks than SI5.2 needs, the row MUST be `conflict`, naming
   that commit, and no round MUST start.
4. Claims, task PRs and landings on the integration branch MUST go on
   while a round is open. A task that lands after the freeze MUST join the
   next round.
5. A round's PR MUST verify as SI3 and SI6 say, against its frozen head
   and the tasks whose merge commits that head contains. Its body MUST
   list those task PRs only with `shareTaskText`.
6. A verified round MUST be recorded on the epic's state with its number,
   frozen head and receipt, and the next writing pass MUST drop the
   round's freeze. The integration's final landing, which
   `publicationTask` and the epic's close wait for, MUST be the verified
   round whose head contains every implementation task's merge commit.
7. An integration with `every` MUST freeze, open and verify its rounds on
   its own. The frozen set that `advance` keeps across the other
   integrations MUST NOT include it.
8. A round's PR closed without a merge MUST make the integration's row
   `conflict`, naming the PR. A push GitHub refuses MUST make it
   `configuration` with GitHub's message.

### Requirement SI6: Verify a final PR like a task PR

1. A pass MUST verify a merged final PR, before it judges the PR's open
   head, through the landing verification a task PR gets. On
   `landing: human`, a person's merge MUST verify as that person's
   acceptance, naming the merger and what was unmet. A merged head other
   than the frozen head MUST still give `conflict`, except for a shadow
   under SI3.
2. The descent check of that verification MUST use the claim start of the
   integration's first task, the start the final PR lookup already uses.
   SI3.1 MUST still hold, and a shadow's merge MUST still pass SI3.2.
3. Off a queue base, the pass MUST keep merging the final PR with the
   integration's `method`, which defaults to the destination's. On a
   queue base, the queue's rule sets it, as SI7 says.
4. The final PR's receipt MUST name the merger and what was unmet for a
   person's merge, and the queued commit for a queue merge, as a task
   receipt does.

### Requirement SI7: Land a final PR through a merge queue

1. When an integration's final base is a queue base under MQ1 of the
   merge-queue spec, a pass MUST NOT wait for the final PR's head to hold
   its base, MUST NOT update its branch and MUST NOT merge it with
   `PUT .../merge`. Once the final PR's head is the head SI2 or SI5 gives
   it, and its checks and reviews pass, the pass MUST record that head as
   its landing decision and add the PR as MQ3.1 or MQ3.2 says. With
   `landing: human`, no pass MUST add it.
2. The integration's `method` MUST match the rule under MQ1.3, and an
   integration with `every` MUST be on a queue whose `merge_method` is
   `MERGE`. A `rebase` queue drops the merge commits of a head that holds
   them, as MQ26 of the merge-queue spec found, so it MUST NOT take a
   final PR whose head holds one. In each case the integration's row MUST
   be `policy`, naming the rule and the setting, and the pass MUST NOT add
   the PR.
3. The final PR MUST take one place in MQ21's line, ranked after
   `base-red`, with an `unblocks` count of 0. While it is in the queue,
   the integration's row MUST be `merge-queue`, and where the base
   requires the gate, the gate MUST treat that row as one that lands
   under MQ4.2.
4. A final PR the queue merged MUST verify as MQ7 says, against the head
   the pass recorded, or with the person who added it as its merger on
   `landing: human`. Its receipt MUST name the merge commit and the
   queued commit.

## Design

### D1 History

GitHub's compare API works only within a fork network, so a shadow
integration fetches both repositories' bases into the cache clone that
`withHistory` keeps and answers SI3 with local Git.

### D2 No freeze

A same-repository integration freezes its source heads. A shadow
integration follows its shadow's base instead, like any GitHub PR from a
branch. The final PR's own checks and reviews cover every commit it
contains, including upstream merges into the shadow.

### D3 Sync

A sync PR comes from a merge commit the pass builds and pushes, never
from the final base branch itself. GitHub attaches a `pull_request` run
to the PR's head commit, and Avoozl reads a base's checks from the
latest runs on its head commit. A PR whose head was the final base's tip
would put its result on that tip, so a failed run on the merged code
would read as a red final base and fire `base-red`. A pushed merge
commit is a new commit, so its checks test the merged code and belong to
no other branch. GitHub opens a PR between two branches of one
repository with `POST repos/{repo}/pulls`, and `PUT
repos/{repo}/pulls/{number}/merge` takes `merge_method` and a `sha` the
head must match, answering 409 when the head moved
([pull requests REST](https://docs.github.com/en/rest/pulls/pulls#merge-a-pull-request)).

A merge commit keeps the final base's commits as ancestors of the
integration branch. Task receipts stay valid, since each task's merge
commit is still an ancestor of the integration head. The final PR later
carries only the epic's own changes, since the final base's commits are
already on both sides. A squash or rebase of the sync PR would copy the
final base's changes as new commits, so SI4.4 tells a person to merge
with a merge commit, and SI4.5 stops the syncs when one didn't.

Each sync moves the integration branch, so every task PR into it falls
behind and its checks run again after its update. A sync that lands while
a task PR is about to land pushes that PR behind again before its rerun
ends, and on a busy final base that repeats. SI4.8 lets ready task PRs
land first.

An integration without `every` freezes its head once implementation
lands, so a sync then would only void the freeze. A shadow follows its own
base and gets its upstream from the shadow's owners, as §D2 says.

### D4 Rounds

A round's PR comes from a pushed branch at the frozen head, so the
integration branch keeps taking task landings while the round waits for
its checks and the queue. Each round gets a new branch name, so no push
ever needs force. A round verifies only the tasks its head contains,
and the next round contains the rest.

With `merge`, a round's commits land as they are, and the next sync brings
them back as ancestors. A `squash` lands the round as one new commit. The
next sync then merges that commit into an integration branch where tasks
landed after the freeze may have changed the same lines, and Git reports
a conflict. GitHub warns of this for any branch reused after a squash
merge
([pull request merges](https://docs.github.com/en/pull-requests/reference/pull-request-merges#squashing-and-merging-a-long-running-branch)).
A `rebase` copies each commit with a new SHA
([about merge methods](https://docs.github.com/en/repositories/configuring-branches-and-merges-in-your-repository/configuring-pull-request-merges/about-merge-methods-on-github#rebasing-and-merging-your-commits)),
which gives the same conflicts. MQ26's proof found that a `rebase` queue
also drops a head's merge commits: a head that merged its base in landed
as its one own commit, and a commit that had already landed as a rebased
copy landed no second time. So SI5.1 allows only `merge` with `every`. A queue base sets
the method from its rule, so rounds need a `merge` queue.

A round must land only this epic's verified work. Two epics can share an
integration branch, and a task merge can fail its verification, so
SI5.3 stops the freeze before any commit that no verified landing of the
epic or sync accounts for.

A coordinated release freezes every integration's head together so the
final PRs land one tested set. Rounds land one integration at a time, so
an integration with `every` leaves that set.

### D5 Final PR verification

`integrate()` today tests the PR's open head, through `eligible()`,
before it looks at a merge, and `eligible()` needs a head that holds its
base. A queue base never updates a behind PR, and a person may merge a
behind head on `landing: human`, so both merges read as waiting forever.
SI6 runs the task PR's verification first, so a final PR gets the same
person's merge and queue paths a task PR gets, and the same receipt.
An integration's `method` already defaults to its destination's, and
`integrate()` already merges with it. SI6.3 keeps that.

### D6 Final PRs on a queue base

GitHub's merge endpoint "does not support stacked pull requests or
merging with a merge queue" (same REST page), and a pass updates no
behind PR on a queue base (MQ2 of the merge-queue spec). A final PR there
waits for a head that holds its base, which never comes, and a direct
merge would fail. SI7 gives it the task PR's queue path instead: the
queue builds the head on top of the base, and MQ7 verifies the merge
commit. On a queue base "you no longer get to choose the merge method"
([about merge methods](https://docs.github.com/en/repositories/configuring-branches-and-merges-in-your-repository/configuring-pull-request-merges/about-merge-methods-on-github)),
so the integration's `method` must match the rule, as a destination's
must under MQ1.3.

A final PR's head holds merge commits from SI4's syncs. MQ26's proof
found that a `rebase` queue lands such a head without its merge commits,
as new copies of the head's other commits, so the tasks' merge commits
on the integration branch never reach the base. SI7.2 refuses it.

### D7 Order

`si-sync` comes first, since rounds move the same integration code and
need a current branch. `si-final-verify` comes next, since every later
task verifies through it. `si-queue` reorders the same merged-PR path in
`integrate()`, so it follows `si-final-verify` in this spec. `si-rounds`
builds last on all three.

### D8 Calls

| Read or write | Calls |
| --- | --- |
| Sync PR | 1 PR lookup per integration per pass; per sync, 1 fetch, 1 push, 1 create and 1 merge |
| Round | 1 push and 1 create per round, then the final PR's calls |
| Final PR on a queue base | MQ3's add, MQ6's dequeue and MQ7's reads, once per final PR head |

### D9 Test plan

Each case runs a pass over an isolated fixture with a fake GitHub, as the
existing tests do.

| Case | Expected |
| --- | --- |
| Final base ahead | one sync branch and PR, merged with `merge` at its `sha` once checks pass |
| Sync checks fail | `sync/<key>` `checks`, no merge |
| Open sync PR, final base moved | same PR and head; `avoozl-sync/<key>/2` after it merges |
| Sync merge conflicts in the cache clone | `sync/<key>` `conflict`, no push |
| Task PR landing-ready, sync PR green | no sync merge, `queued` |
| `landing: human` | sync PR open, `human-merge`, no merge |
| Person squashes the sync PR | `sync/<key>` `conflict`, no new sync PR |
| Person closes the sync PR | `sync/<key>` `paused`, no new sync PR |
| Frozen integration without `every` | no sync PR |
| Shadow integration | no sync PR |
| `every: 2`, two tasks verified | round 1 branch and PR at the frozen head |
| Round 1 open, two more tasks verified | no round 2 |
| Task lands during round 1 | round 1 head unchanged, task joins round 2 |
| Unverified task merge on the integration branch | freeze stops before it, or `conflict` |
| Another epic's task merge on the integration branch | freeze stops before it, or `conflict` |
| Round 1 verified | freeze dropped, round recorded |
| Last task verified, one task left out of rounds | final round opens |
| `every` with `squash` or `rebase`, or on a shadow | policy fails to load |
| Final PR merged by a person, head behind | verified, receipt names merger and `base` |
| Final PR merged with a head past the freeze | `conflict` |
| Final PR off a queue base, integration `method: merge` | merged with `merge` |
| Final PR into a queue base, head behind | no update, one add, `merge-queue` row |
| Final PR, integration method differs from the rule | `policy` row, no add |
| `rebase` queue, final head holds a merge commit | `policy` row, no add |
| Queue merges the final PR's recorded head | verified, receipt names both commits |

## Tasks

- [x] `si-policy` Accept a final repository for each integration [SI1.1, SI1.2]
  - `integrations.sdk.repository` parses, and omitting it keeps today's
    behavior.
  - The final PR is verified against the integration's checks and reviews.
- [x] `si-final-pull` Open and update the final PR from a fork or a pushed branch [SI2.1, SI2.2, SI2.3, SI2.4, SI3.4] (§D2)
  - A fork yields a cross-repository PR, and a non-fork yields
    `avoozl-final/<epic>/<key>` and a PR from it.
  - A new commit on the shadow's base moves the PR head.
  - A refused push shows `configuration` with GitHub's message.
  - Task PRs appear in the body only with `shareTaskText`.
- [x] `si-verify` Verify merge, squash and rebase landings [SI3.1, SI3.2, SI3.3] (§D1)
  - A PR head missing a task's merge commit doesn't verify.
  - A merge commit and a squash of an up-to-date head with an equal tree
    verify.
  - A squash with a different tree shows `conflict` naming both commits.
- [x] `si-docs` Document shadow integration [SI1.1, SI2.1]
  - `docs/github-workflow.md` covers shadow setup, the final repository and
    required permissions.
  - The README links that section.
- [x] `si-sync` Sync an integration branch with its final base [SI4.1, SI4.2, SI4.3, SI4.4, SI4.5, SI4.6, SI4.7, SI4.8] (§D3, §D8, §D9)
  - With the final base ahead, a pass pushes `avoozl-sync/<key>/1` at a
    merge of the final base into the integration head, opens one sync PR
    from it, and merges it with `merge_method` `merge` and that head once
    the destination's checks pass, and a second pass opens no other PR.
  - A merge that conflicts in the cache clone gives `sync/<key>`
    `conflict` naming both heads and pushes nothing, and failed checks on
    the sync head give `checks` and no merge.
  - A task PR whose row would be `landing` keeps the sync PR unmerged with
    `queued` naming it.
  - `landing: human` leaves the sync PR open with `human-merge`, a person's
    squash of it gives `conflict`, and a person's close gives `paused`,
    each with no new sync PR.
  - A frozen integration without `every` and a shadow integration get no
    sync PR.
  - `docs/github-workflow.md` describes the sync branch and PR, its merge
    commit, its checks and when it waits.
- [ ] `si-final-verify` Verify a final PR through the task landing rules [SI6.1, SI6.2, SI6.3, SI6.4] (§D5, §D9)
  - A final PR that a person merged on `landing: human` with a behind head
    verifies, and its receipt names the merger and `base` as unmet.
  - A final PR whose head misses a task's merge commit, or whose merged
    head moved past the freeze, still doesn't verify, and a shadow's
    squash with a different tree still shows `conflict`.
  - An integration with `method: merge` over a `squash` destination
    merges its final PR with `merge`.
  - `docs/github-workflow.md` says a final PR verifies as a task PR does
    and that an integration's `method` sets its final PR's merge.
- [ ] `si-queue` Land a final PR through a merge queue [SI7.1, SI7.2, SI7.3, SI7.4] (§D6, §D7, §D8, §D9)
  - A final PR into a queue base whose head misses the base gets no
    update, no direct merge and one queue add from its frozen head, and
    shows `merge-queue` while queued.
  - An integration whose `method` differs from the rule, and a `rebase`
    queue with a final head that holds a merge commit, each give a
    `policy` row naming the setting and no add.
  - A queue merge of the recorded head verifies with a receipt that names
    the merge commit and the queued commit, and on `landing: human` the
    enqueuer is the merger.
  - A full queue holds the final PR in MQ21's line after `base-red` PRs.
  - `docs/github-workflow.md` says how a final PR lands on a queue base.
- [ ] `si-rounds` Land an integration in rounds [SI5.1, SI5.2, SI5.3, SI5.4, SI5.5, SI5.6, SI5.7, SI5.8] (§D4, §D7, §D8, §D9)
  - `integrations.pe.every` 2 parses, 0 and `2.5` fail to load, and
    `every` fails to load on a shadow or with `method` `squash` or
    `rebase`.
  - After two verified task landings, a pass pushes
    `avoozl-final/<epic>/pe/1` at the integration head without force and
    opens `Integrate <epic>, round 1` from it, and a third and fourth
    landing while round 1 is open start no round 2.
  - A task that lands while round 1 is open leaves its head unchanged and
    joins round 2, and a verified round 1 drops the freeze and is
    recorded with its number, head and receipt.
  - A merge on the integration branch with no verified landing of the
    epic stops the freeze before it, or gives `conflict` naming it.
  - The epic's final landing waits for the round whose head holds every
    implementation task's merge commit.
  - `docs/github-workflow.md` gives `every`, the round branch and PR,
    and why only `merge` is allowed.
