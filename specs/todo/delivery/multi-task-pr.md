---
repo: self
category: Delivery
coverage: required
---

# Land related tasks in one PR

When a ready task is followed by more tasks in the same list, Avoozl
claims them together as a set, gives the set to one worker and lands it
as one PR. Each task keeps its own claim ref, row, checklist line and
landing receipt.

```text
### Phase 2: Parser
- [ ] `p-read`   Read the token table           <- lead, ready
- [ ] `p-report` Report unknown tokens          <- member
- [ ] `p-name`   Name the file in each report   <- member
- [ ] `p-out`    Write reports (**PARALLEL**)   <- a group ends the set
  -> three claim refs, one branch avoozl/parser/p-read, one worker
  -> PR #41 lists p-read, p-report and p-name
  -> one lens review per head, one CI run per head, one queue entry
  -> #41 lands once, and each task verifies from its merge commit
```

Alice's `parser` spec lands in `example/widget`, whose `main` requires a
merge queue. `p-read` is ready, so a pass claims it with `p-report` and
`p-name`, the next two tasks in its phase. One worker commits each task
in order and opens PR #41 into `main`. The adversarial lens rules on
every acceptance line of the three tasks in one review. GitHub's queue
builds one group commit for #41 in place of three, and the pass records
three landings from #41's merge commit.

## Requirements

Today each task gets its own claim, branch, worker and PR. Serial tasks
in one phase then land one after another, and each PR pays for its own
CI run, lens reviews, base updates and queue entry. On a busy queue, such
as Nupp's `core-dev` with its 60-job and 5-macOS-job organization limits,
those runs are the bottleneck. A set lands the same tasks with one of
each.

### Requirement MT1: Pick the members

1. When a writing pass claims a ready leaf, the lead, it MUST add the
   leaves after it as members, one at a time, while the next leaf meets
   MT1.2 and the set holds fewer tasks than the lead's `tasksPerPull`.
2. The leaf after the set's last task MUST join only when all of these
   hold:
   - it is that task's next sibling in the same untagged list: the
     top-level items of one phase, or the children of one group without
     `(**PARALLEL**)`;
   - it has no children and isn't an inclusion;
   - it isn't manual, an authoring task or the `publicationTask`;
   - it has no verified landing, no current claim and no stored attempt
     without a release;
   - it isn't stopped by command, and under `--only` it is selected;
   - every prerequisite other than the set's last task has a verified
     landing;
   - its destination, resolved with its `tasks.<id>` overrides and
     leaving out `tasksPerPull`, and its prompt hooks equal the lead's;
   - its own `tasksPerPull` isn't 1.
3. The first leaf that fails MT1.2 MUST end the set, and no leaf after it
   MAY join. A `(**PARALLEL**)` group's children aren't siblings in an
   untagged list, so each lane MAY form a set of its own.
4. A lead that stacks under SK2 of the stacks spec MAY lead a set. Its
   members MUST meet MT1.2 as for any set.

### Requirement MT2: Size the set

1. A destination's `tasksPerPull` MUST be an integer of at least 1 and
   MUST default to 8. `tasks.<id>.tasksPerPull` MUST override it for that
   task.
2. The lead's value MUST cap its set, the lead included. A value of 1
   turns sets off for that task: it MUST lead a set of only itself and
   MUST NOT join one.
3. A policy with any other `tasksPerPull` value MUST fail to load.

### Requirement MT3: Claim the members

1. The pass MUST claim the lead first under IS5 of the issue-state spec,
   then each member in list order, each with its own claim ref at its own
   next generation. Each member's claim record MUST name the lead's
   branch and start, the lead's task ID as `lead`, and the lead's claim
   generation as `leadGeneration`. Each record MUST hold its own task's
   text digest under IS3.
2. When a member's claim ref create finds another attempt's claim, the
   set MUST end before that member, and the members claimed before it
   MUST stay.
3. Each task a pass claims MUST count toward `maxClaims`, except that the
   set that reaches `maxClaims` MUST still take its members up to
   `tasksPerPull`. After that set, the pass MUST claim no other task.
4. The lead's state MUST record its members' IDs in list order, and each
   member's state MUST record the lead's ID.
5. A set's members MUST be the tasks whose live claim refs name the
   lead's task ID and its current claim generation. A new attempt on the
   same claim, as CS7.5 of the comment-steering spec makes, MUST keep the
   members. A pass MUST NOT add a member after the pass that made the
   lead's claim at that generation, except under MT7.5.
6. The set's branch MUST be the lead's branch under the destination's
   `branch` template.
7. Each member's state MUST hold an `attempt` whose assignment names the
   member's task, generation and claim commit (`claimSha`), with the
   lead's branch, start and attempt ID, plus `lead` set to the lead's
   task ID, and MUST follow the lead's attempt ID when it changes. A pass
   MUST derive a member's row, PR, phase and landing from its lead's
   attempt. It MUST NOT dispatch, repair, update, review, arm or merge
   from a member's attempt, and MUST NOT give it `published`, `armed`,
   `enqueue`, `repairs` or `stackMerge`.
8. A prerequisite in the same set MUST NOT be a waiting task of a member
   under IF1.1 of the inflight-stop spec, and MUST NOT give the member a
   `prerequisites` row. A member MUST be held only for a prerequisite
   outside the set, under MT8.1.

### Requirement MT4: Give the set to one worker

1. The lead's assignment MUST carry `members`, listing each member after
   the lead with its task ID, title, acceptance lines and claim
   generation, in list order. A pass MUST rebuild the titles and
   acceptance lines from the approved plan on each pass and MUST NOT
   store them.
2. Each dispatch, repair and stop request MUST go to the lead's attempt.
   A member MUST get no request of its own.
3. The worker MUST make one commit per task in list order, whose message
   names the task's ID. On a destination where the worker records
   progress, that commit MUST tick the task's box, and the last tick
   MUST move the spec as it does for one task.
4. Before each push, the worker MUST check the claim ref of every task in
   the set, and stop when one is missing or doesn't name the lead and
   its claim generation.
5. The worker MUST meet every acceptance line of every task in the set,
   and each requirement each task cites. It MUST mark the PR ready only
   when every task the body lists is done.
6. The `start` hook and each repair hook MUST come from the lead's
   prompt hooks.

### Requirement MT5: Write the PR

1. The PR title MUST be one short imperative sentence for the whole set,
   as for one task.
2. The body MUST say `Part of` the spec issue and MUST NOT name it with a
   closing keyword.
3. The body MUST list each task of the set in list order as a heading
   line `` ### `ID` Title ``, followed by that task's `Acceptance`
   checklist.
4. A pass MUST read the listed tasks from the body that its open PR read
   already returns. A body with no such heading MUST count as listing
   every task of the set.
5. A writing pass MUST record on the lead's state, as `listed`, the time
   it first read a changed list of tasks from the body.

### Requirement MT6: Review the set once

1. Each lens MUST get one review entry per PR head for the set, with the
   lead as `task`, the lead's title and `acceptance`, and `members`
   listing each member's task ID, title and acceptance lines.
2. The `<text>` part of the entry's `id` MUST hash the title and
   acceptance lines of every task in the set, in list order, lead first.
3. The reviewer MUST rule on each acceptance line by task ID and number,
   such as `` `p-report` 2. pass ``. Any `fail` or unruled line MUST mean
   `changes`.
4. A lens `failure` or a person's requested changes MUST send the whole
   set back to its worker in one repair round. A review MUST NOT drop a
   task from the set.
5. A set's review rounds MUST count on the lead's attempt, against the
   lead's `reviewRounds`, one per round however many tasks its findings
   name. On a set's `review-cap` row, a `/avoozl steer MEMBER` MUST send
   one round with a `members` source that drops that member and the
   later ones under MT7.1, and the row MUST name that ruling. That round
   MUST count as a review round.
6. A lens carry MUST apply to a set's PR as to any task PR. A lens status
   posted before the lead's `listed` time MUST count as missing, even on
   an unchanged head.
7. `avoozl review` MUST find a set's PR by the lead's ID.

### Requirement MT7: Drop tasks that can't finish

1. A worker that can't finish a member MUST revert each commit it made
   for that member and every later member with `git revert`, remove
   their headings from the body, and finish the tasks before it. It MUST
   NOT force push. A worker that can't finish the lead, or can't drop a
   member this way, MUST report a blocker as for one task.
2. When the body lists the lead and an unbroken run of the members after
   it and leaves out the rest, a writing pass MUST release the claim of
   each member it leaves out with reason `dropped`, and remove the member
   from the lead's state. A `dropped` release MUST record no `branch`
   and no `start`. The member's next claim MUST take its own branch under
   the destination's `branch` template from the base head, and the set's
   PR MUST NOT count as its landing.
3. A body that leaves out the lead, skips a member and lists a later one,
   or names a task of the spec outside the set in a heading MUST give the
   lead's row `conflict`, naming the PR and the headings, and the PR MUST
   NOT land.
4. A dropped member MUST wait for the set to land, as its list order
   says, and MAY then lead a set of its own. Its next claim MUST start
   fresh as MT7.2 says. It MUST NOT stack on the set's PR under SK2 of
   the stacks spec.
5. When a member's claim ref is gone or names another lead or generation
   while the lead's claim holds, a writing pass MUST claim the member's
   next generation for the set under MT3.1 if it still meets MT1.2 apart
   from the claim test. Otherwise it MUST send one `members` round as
   MT8.1 does for that member and the later ones. That round MUST NOT
   count as a review round.

### Requirement MT8: Follow revisions and commands

1. When a revision gives a member a prerequisite with no verified landing
   outside the set, a writing pass MUST send the set's worker one repair
   round with one source of kind `members`, naming that member and every
   later member to drop under MT7.1. The set MUST NOT land until MT7.2
   drops them, and the round MUST NOT count as a review round. Until
   then, a writing pass MUST turn auto-merge off on the set's PR as IF3.2
   does, the gate MUST post `pending` as IF3.4 does, and a merge after
   the revision's approval MUST give that member and the later ones
   `conflict` as IF3.5 does, while the tasks above them land. A `members`
   round MUST select the lead's `repair.steer` hook.
2. When a revision gives the lead such a prerequisite, the pass MUST hold
   the whole set as IF1 to IF4 of the inflight-stop spec hold one task.
   The claims after the hold MUST keep the set's members.
3. When a revision changes the own text of a task in the set after the
   set pushed work, the pass MUST revise the whole set as it revises one
   task with pushed work. The new claims MUST keep the set's members.
4. When a revision removes a member, a writing pass MUST release it with
   reason `removed`. When the branch has a commit that names the member,
   the pass MUST first send one `members` round that reverts that
   member's commits and the later members' under MT7.1. The set's other
   tasks MUST keep the PR, and RC4.5 of the refresh-cleanup spec MUST NOT
   apply to it while any task of the set holds a claim.
5. A `/avoozl` command naming any task of the set MUST act on the whole
   set.

### Requirement MT9: Land the set

1. The lead's row MUST be `landing` only when the claim ref of every task
   in the set holds under IS5.4, the body lists exactly the set, no task
   in it is paused, stopped, held or removed, and the usual landing
   conditions hold. Each member's row MUST show the lead's phase and the
   set's PR.
2. A set MUST land as one PR by the destination's `method`.
3. Each task that the merged PR's body lists under MT5.4, read from the
   PR read that verifies the merge, MUST get its own landing receipt from
   the PR's one verified landing, naming the same PR, head and merge
   commit. A member that the merged body leaves out MUST be released with
   reason `dropped` and get no receipt. A pass MUST write the members'
   receipts from the lead's verified proof in the same state write as
   the lead's, and MUST recover a member's landing through the branch its
   claim records, also after that branch is deleted.
4. The gate MUST bind a set's PR to the lead's row.
5. The spec issue checklist MUST show each task's holder and the set's PR
   number on that task's line.
6. On a queue base, a set MUST be one queue entry. MQ11's `unblocks` MUST
   count the unlanded tasks that wait on any task of the set, not
   counting the set's own tasks, and `ci-speed` MUST hold when any task
   in the set has the `(**CI-SPEED**)` tag. The same count MUST rank the
   set under MQ21.2, and a `queue-full` row on the lead under MQ20 MUST
   show on each member's row.
7. A set's PR MUST count as one PR toward SK2.5's limit. A task MAY stack
   on it when it belongs to one of the task's prerequisites, except a
   dropped member under MT7.4, and a stack merge MUST land every task of
   each set it merges.
8. `--only` or `--land` naming any task of a claimed set MUST select, or
   authorize the landing of, the whole set.

### Requirement MT10: Bounded calls

1. A set MUST make no GitHub call per task beyond what its tasks make as
   separate PRs: two calls to claim each task, one claim ref read for
   each before landing, and one ref delete for each on landing or
   release.
2. A pass MUST make each per-PR call once per set: the PR read and its
   check run, status and review reads, lens statuses and reviews, base
   updates, auto-merge, merge, queue requests and Projects writes. A
   member's row MUST reuse its lead's PR read.
3. Reading the set's listed tasks MUST cost no call.

## Design

### D1 Which tasks share a PR

A set is the lead and the leaves that follow it in one untagged list, so
each member waits only for the task above it. List order alone decides,
which needs no task facts and gives a read-only reader the same answer
from the plan and the claim refs. A phase or a group already marks where
the spec's author wants the work above to be whole first, so a group or
a phase's end ends a set. `(**PARALLEL**)` children don't wait for each
other, and joining them would turn parallel work into a serial PR, so
each lane can be its own set and runs beside the others.

The set never judges which files tasks touch. A task names no files a
pass can trust, and guessing from titles would make a set depend on
wording. A task that the spec author wants alone gets
`tasks.<id>.tasksPerPull: 1`.

Every rule that holds a task PR on a person or a different policy ends
the set before that task. A manual task, an authoring task, which needs a
person's sign-off, and a task with its own checks, lenses, reviews,
landing or hooks would each make the whole PR wait on a rule that was
meant for one task. `tasksPerPull` itself is left out of that comparison,
so a lead's own cap doesn't stop its members from joining.

The default of 8 lets the serial leaves of a typical phase share one PR.
A queue base with full CI per group then runs one group in place of
eight, and the lens reads one diff. A spec author who wants smaller PRs
sets `tasksPerPull` lower.

### D2 Claims and member state

Each task keeps its own claim ref. The checklist line, the landing
receipt, the release reasons, a vanished ref and adoption are all keyed
by task, so one ref per task keeps them working. A member's claim record
names the lead's branch and start, so the checks that already read a
claim's branch and start, such as the recovery of a landing whose branch
was deleted, find the set's PR for every member. Each record keeps its
own task's text digest, so that recovery still compares the member's own
text.

```text
refs/avoozl/claims/parser/p-read/1    branch avoozl/parser/p-read
refs/avoozl/claims/parser/p-report/1  branch avoozl/parser/p-read, lead p-read, leadGeneration 1
refs/avoozl/claims/parser/p-name/2    branch avoozl/parser/p-read, lead p-read, leadGeneration 1
```

Members are keyed on the lead's task and claim generation, not its
attempt ID. A stop and resume gives the same claim a new attempt, and the
set must outlive it.

Each member's state holds an attempt, because the claim, release,
checklist and stack code read a task's claim from its attempt. That
attempt is passive: it names the member's own generation and claim
commit with the lead's branch, start and attempt ID, and the pass reads
the member's row, PR and landing from the lead. No request, merge or
lens entry starts from it, so a member is never dispatched or landed on
its own. A prerequisite inside the set isn't a wait for a member, so the
inflight-stop hold, which holds any claimed task with an unlanded
prerequisite, doesn't park every member behind the task above it.

GitHub creates one ref per call, so the claims can't be atomic. The pass
claims in list order instead. The lead's ref decides who holds the set,
and a member taken by another attempt ends the set there. A member can be
taken only through a stacked claim or an adopted PR, since it waits for
the task above it. A pass that stops part way leaves a shorter set, which
is still a valid set, and MT3.5 keeps any later pass from growing it.

`maxClaims` bounds the claim writes in one pass, two POSTs per task.
Counting a set as one claim would let one pass make up to 64 such writes
with the defaults, close to GitHub's secondary limit of 80
content-creating requests a minute. So each task counts, and only the
set that reaches the limit may finish taking its members.

The branch is the lead's branch, so `avoozl review`, adoption and the
gate find the PR by the lead's ID as they do today.

### D3 The worker and the PR body

The worker gets one assignment with `members`, and the PR body lists the
set.

```markdown
Part of example/widget-plans#12

### `p-read` Read the token table

- [x] Each row defines one token kind

### `p-report` Report unknown tokens

- [x] Each unknown token has a line and column
```

This body leaves `p-name` out, so the next pass releases `p-name` with
reason `dropped` and `p-read` and `p-report` land. The body is already in
the open PR read, so it costs no call, and the worker already writes an
`Acceptance` checklist there. A body with no heading lists the whole set,
so a draft PR opened before the first commit needs no edit.

One commit per task, each holding its tick where the worker records
progress, lets a reader and a reverting worker find each task's change. A
squash landing puts every tick in one commit on the base, and a merge
landing keeps each commit.

### D4 One review

```json
{
  "id": "p-read/adversarial/9c1d2e3f4a5b6c7d8e9f0a1b2c3d4e5f6a7b8c9d/3f9a0c1d2e4b",
  "task": "p-read",
  "title": "Read the token table",
  "acceptance": [
    "Each row defines one token kind"
  ],
  "members": [
    {
      "task": "p-report",
      "title": "Report unknown tokens",
      "acceptance": [
        "Each unknown token has a line and column"
      ]
    }
  ]
}
```

The reviewer's body starts with `` `p-read` 1. pass `` and
`` `p-report` 1. pass ``. The lens status is per head, so one verdict
covers the set, and the text hash in `id` changes when a task's text or
the set's task list changes. A drop of a member with no commit edits only
the body, so the head stays. The lead's `listed` time then makes the
earlier status count as missing, and the lens reviews the shorter set.
The gate and a read-only pass read the same stored time, so they agree.

A failed review never splits the set. A later member's commit builds on
the one a reviewer rejected, and landing the rest would need a rebase, a
force push or reverts the reviewer didn't ask for. The worker fixes the
set on the same branch, and the round counts once. One cap covers the
set, so at the cap the driver can drop the failing member and the ones
after it with a steer, in place of accepting its failure or dropping the
whole set.

### D5 Dropping tasks

A set gets shorter only from its end, because each member waits on the
one above it. The worker drops a task it can't finish with `git revert`,
which adds commits and keeps every pushed commit on the branch, then
removes the task's heading. The pass releases what the body leaves out,
and the dropped task waits on the set as its list order says. The
dropped commits stay reachable from the set PR's `refs/pull/N/head`.

A dropped release keeps no branch or start. Otherwise the member's next
claim would resume on the lead's branch and could read the set's merged
PR, whose work for it was reverted, as its own landing.

A drop that is only a body edit doesn't move the head, so a green gate
and auto-merge could still merge it. The pass therefore reads the listed
tasks from the merged PR's own body and gives receipts only to those.

A revision that puts an unlanded prerequisite in front of a member uses
the same drop, with the PR held as the inflight-stop spec holds one
task's PR until the drop lands. Holding the whole set could wait forever:
an inclusion added between two members waits on the member above it,
which can't land while the set is held. A revision that gives the lead a
prerequisite holds the set as one task, since nothing in the set can
land first. A removed member's commits are reverted the same way, so the
removed task's code doesn't land with the rest of the set.

### D6 Landing

The lead's row is the set's row. It is `landing` once every task in the
set could land, and each member's row follows it. The gate binds the PR
to the lead's row, the first row with that PR, so its status covers the
set. On landing, the pass verifies the lead's PR once and copies that
proof into one receipt per listed task in the same state write, so a
member never needs a head or queue record of its own.

On a queue base the set is one entry and one group commit. MQ11's
`unblocks` counts the tasks the whole set unblocks, since a set lands all
its tasks at once, and the queue cap ranks held PRs by the same count. In
a stack a set's PR is one PR, and a task stacks on it as on any
prerequisite's PR, except a member the set dropped.

### D7 Calls

| Call | N tasks as separate PRs | One set of N tasks |
| --- | --- | --- |
| Claim commit and ref create | 2N | 2N |
| Claim ref read before landing | N | N |
| Claim ref delete on landing | N | N |
| Lens start, review and status, with their PR lists, per lens per head | 5N | 5 |
| PR, check run, status and review reads per pass | 5N | 5 |
| Auto-merge, merge or queue request, per head | N | 1 |
| Base update, per base move | up to N | at most 1 |
| Body read for the task list | 0 | 0 |

A dropped task's release costs the one ref delete any release costs. The
open PR read is one query per base, so fewer PRs also shrink its pages.

## Tasks

- [ ] `mt-build` Land related tasks in one PR (**PARALLEL**)
  - [ ] `mt-docs` Document sets [MT1.1, MT1.2, MT1.3, MT2.1, MT4.1, MT4.3, MT4.4, MT4.5, MT5.1, MT5.2, MT5.3, MT6.3, MT6.5, MT7.1, MT8.1] (§D1, §D3, §D5)
    - `docs/github-workflow.md` has a section on sets that gives the
      member rule, `tasksPerPull` and its default, the claims, the PR
      body, the one review, dropping, revisions and landing.
    - `docs/external-runner.md` lists the assignment's `members` field,
      the `members` repair source and the review entry's `members`.
    - The driver skill's Execute one assignment says to commit each task
      in order with its tick, check every claim ref, write the body
      headings, and drop a task with `git revert`. Its Review one lens
      says to rule on each line by task ID and number, and its rulings at
      the review cap include a steer that drops the failing member and
      the ones after it.
    - `docs/task-format.md` says that a leaf is sized as one reviewable
      PR and that the next leaves in its list may share its PR.
  - [ ] `mt-code` Build sets in the pass
    - [ ] `mt-claim` Pick and claim a set [MT1.1, MT1.2, MT1.3, MT1.4, MT2.1, MT2.2, MT2.3, MT3.1, MT3.2, MT3.3, MT3.4, MT3.5, MT3.6, MT3.7, MT3.8, MT4.1, MT4.2, MT4.6, MT5.4, MT5.5, MT10.1] (§D1, §D2, §D7)
      - On a fake GitHub, a ready lead with three eligible siblings and
        `tasksPerPull` 4 gets four claim refs in list order, each member's
        record naming the lead's branch, start, ID and generation and its
        own text digest, and one dispatch whose `members` lists the three.
      - A group, a phase end, a manual task, an authoring task, a task
        with a different resolved destination or hooks, a claimed task
        and a task with `tasksPerPull` 1 each end the set before it, and
        a `(**PARALLEL**)` group's lanes each form their own set. A lead
        with its own `tasksPerPull` override still takes members.
      - A member whose ref create finds another attempt ends the set
        there. Each claimed task counts toward `maxClaims`, the set that
        reaches it finishes, and no other task is claimed after it.
      - A claimed member whose only unlanded prerequisite is in its set
        gets no hold, no stop request, no `prerequisites` row and no
        dispatch of its own, and its row follows the lead's.
      - A stop and resume of the set keeps every member.
      - The pass reads the listed tasks from the open PR read's body, a
        body with no heading lists the whole set, and a changed list
        records the lead's `listed` time.
      - A policy with `tasksPerPull` 0 or `2.5` fails to load, the
        default is 8, and the claim calls per task equal those of a set
        of one.
    - [ ] `mt-after` Review, drop and land sets (**PARALLEL**)
      - [ ] `mt-review` Review a set once [MT6.1, MT6.2, MT6.3, MT6.4, MT6.5, MT6.6, MT6.7] (§D4)
        - A set's PR head gets one entry per lens with the lead as `task`
          and `members` in list order, and its `id` changes when a task's
          text or the task list changes.
        - A failed lens sends one repair round to the lead's attempt and
          uses one of the lead's review rounds. At the cap, a steer
          naming a member sends one `members` round that drops it and the
          later members, counts as a review round, and the row names it.
        - A lens status posted before the lead's `listed` time counts as
          missing on the same head, and a clean base merge carries the
          lens as for one task.
        - `avoozl review` with the lead's ID finds the set's PR.
      - [ ] `mt-finish` Drop tasks and land sets
        - [ ] `mt-drop` Drop tasks and follow revisions [MT7.1, MT7.2, MT7.3, MT7.4, MT7.5, MT8.1, MT8.2, MT8.3, MT8.4, MT8.5] (§D3, §D5)
          - A body that leaves out the last two members releases both
            with reason `dropped` and no branch or start, and the set
            lands the rest.
          - After the set lands from a branch kept or deleted, a dropped
            member's next claim gets `avoozl/<spec>/<member>` at the base
            head, the set's PR gives it no receipt, and it doesn't stack
            on the set's PR.
          - A body that skips a member, leaves out the lead or names a
            task outside the set gives the lead's row `conflict` and no
            landing.
          - A revision with an inclusion before a member gives one
            `members` round naming it and the members after it, which
            uses no review round and selects `repair.steer`. Until the
            drop, auto-merge is off and the gate posts `pending`, and a
            merge then gives those members `conflict` while the tasks
            above them land. One before the lead holds the whole set.
          - A member whose ref vanished is claimed again for the set, and
            the set lands.
          - A revised task revises the whole set. A removed member is
            released `removed`, its commits are reverted by one `members`
            round, and the rest keep the PR. A command naming a member
            stops or steers the set.
        - [ ] `mt-land` Land and verify a set [MT9.1, MT9.2, MT9.3, MT9.4, MT9.5, MT9.6, MT9.7, MT9.8, MT10.2, MT10.3] (§D6, §D7)
          - A set's PR with one member's claim ref gone, or one member
            stopped, doesn't land, and the gate binds it to the lead's
            row.
          - A squash merge gives one receipt per listed task with the
            same merge commit, in the same state write as the lead's,
            deletes every claim ref, and the spec issue checklist shows
            the PR number on each task's line.
          - A set merged after its body dropped `p-name` gives receipts
            to the tasks the body lists and releases `p-name` `dropped`.
          - A set whose branch was deleted after its merge recovers every
            member's landing.
          - On a queue base the set gets one queue request, `unblocks`
            counts the tasks waiting on any of its tasks, not its own
            tasks, the cap ranks the set by that count, and a
            `queue-full` lead shows on each member's row.
          - A task stacks on a set's PR, and a stack merge lands every
            task of the set.
          - `--only` or `--land` naming a member selects or lands the
            whole set.
          - The set makes one PR read, one auto-merge call, one merge or
            queue request and one lens review per head per lens, and each
            member's row reuses the lead's PR read.
