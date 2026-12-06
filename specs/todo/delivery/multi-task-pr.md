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
   - its destination, resolved with its `tasks.<id>` overrides, and its
     prompt hooks equal the lead's;
   - its own `tasksPerPull` isn't 1.
3. The first leaf that fails MT1.2 MUST end the set, and no leaf after it
   MAY join. A `(**PARALLEL**)` group's children aren't siblings in an
   untagged list, so each lane MAY form a set of its own.
4. A lead that stacks under SK2 of the stacks spec MAY lead a set. Its
   members MUST meet MT1.2 as for any set.

### Requirement MT2: Size the set

1. A destination's `tasksPerPull` MUST be an integer of at least 1 and
   MUST default to 4. `tasks.<id>.tasksPerPull` MUST override it for that
   task.
2. The lead's value MUST cap its set, the lead included. A value of 1
   turns sets off for that task: it MUST lead a set of only itself and
   MUST NOT join one.
3. A policy with any other `tasksPerPull` value MUST fail to load.

### Requirement MT3: Claim the members

1. The pass MUST claim the lead first under IS5 of the issue-state spec,
   then each member in list order, each with its own claim ref at its own
   next generation. Each member's claim record MUST name the lead's
   branch, attempt ID and start, and the lead's task ID as `lead`.
2. When a member's claim ref create finds another attempt's claim, the
   set MUST end before that member, and the members claimed before it
   MUST stay.
3. A set MUST count as one claim toward `maxClaims`.
4. The lead's state MUST record its members' IDs in list order, and each
   member's state MUST record the lead's ID.
5. A set's members MUST be the tasks whose live claim refs record the
   lead's attempt. A pass MUST NOT add a member to a set after the pass
   that claimed its lead.
6. The set's branch MUST be the lead's branch under the destination's
   `branch` template.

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
   the set, and stop when one is missing or names another attempt.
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
   name.
6. A lens carry MUST apply to a set's PR as to any task PR. A lens status
   posted before the set's task list last changed MUST count as missing,
   even on an unchanged head.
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
   from the lead's state.
3. A body that leaves out the lead, skips a member and lists a later one,
   or names a task of the spec outside the set in a heading MUST give the
   lead's row `conflict`, naming the PR and the headings, and the PR MUST
   NOT land.
4. A dropped member MUST wait for the set to land, as its list order
   says, and MAY then lead a set of its own.

### Requirement MT8: Follow revisions and commands

1. When a revision gives a member a prerequisite with no verified landing
   outside the set, a writing pass MUST send the set's worker one repair
   round with one source of kind `members`, naming that member and every
   later member to drop under MT7.1. The set MUST NOT land until MT7.2
   drops them, and the round MUST NOT count as a review round.
2. When a revision gives the lead such a prerequisite, the pass MUST hold
   the whole set as IF1 to IF4 of the inflight-stop spec hold one task.
   The claims after the hold MUST keep the set's members.
3. When a revision changes the own text of a task in the set after the
   set pushed work, the pass MUST revise the whole set as it revises one
   task with pushed work. The new claims MUST keep the set's members.
4. When a revision removes a member and the set's branch has no commit
   past its start, a writing pass MUST release that member with reason
   `removed` and keep the rest of the set. When the branch has work, the
   pass MUST treat the set as RC4 of the refresh-cleanup spec treats a
   removed task with work, naming the member. After
   `avoozl handoff SPEC --prune MEMBER`, the next writing pass MUST
   dispatch a new attempt on the same branch for the rest of the set.
5. A `/avoozl` command naming any task of the set MUST act on the whole
   set.

### Requirement MT9: Land the set

1. The lead's row MUST be `landing` only when the claim ref of every task
   in the set holds under IS5.4, the body lists exactly the set, no task
   in it is paused, stopped, held or removed, and the usual landing
   conditions hold. Each member's row MUST show the lead's phase and the
   set's PR.
2. A set MUST land as one PR by the destination's `method`.
3. Each task in the set MUST get its own landing receipt from the PR's
   one verified landing, naming the same PR, head and merge commit. A
   pass MUST verify a member's landing through the branch its claim
   records, also after that branch is deleted.
4. The gate MUST bind a set's PR to the lead's row.
5. The spec issue checklist MUST show each task's holder and the set's PR
   number on that task's line.
6. On a queue base, a set MUST be one queue entry. MQ11's `unblocks` MUST
   count the unlanded tasks that wait on any task of the set, not
   counting the set's own tasks, and `ci-speed` MUST hold when any task
   in the set has the `(**CI-SPEED**)` tag.
7. A set's PR MUST count as one PR toward SK2.5's limit. A task MAY stack
   on it when it belongs to one of the task's prerequisites, and a stack
   merge MUST land every task of each set it merges.
8. `--land` naming any task of the set MUST authorize the set's landing.

### Requirement MT10: Bounded calls

1. A set MUST make no GitHub call per task beyond what its tasks make as
   separate PRs: two calls to claim each task, one claim ref read for
   each before landing, and one ref delete for each on landing or
   release.
2. A pass MUST make each per-PR call once per set: lens statuses and
   reviews, base updates, auto-merge, merge, queue requests and Projects
   writes.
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
meant for one task.

The default of 4 makes a medium PR out of what would be up to four small
ones. A queue base with full CI per group then runs one group in place of
four, and the lens reviewer reads one diff. Each leaf is already sized
as one reviewable PR, so a cap of 4 keeps a set's diff to what one
reviewer can rule on line by line.

### D2 Claims

Each task keeps its own claim ref. The checklist line, the landing
receipt, the release reasons, a vanished ref and adoption are all keyed
by task, so one ref per task keeps them working. A member's claim record
names the lead's branch, attempt and start, so the checks that already
read a claim's branch and start, such as the recovery of a landing whose
branch was deleted, find the set's PR for every member.

```text
refs/avoozl/claims/parser/p-read/1    attempt 6b8e567d, branch avoozl/parser/p-read
refs/avoozl/claims/parser/p-report/1  attempt 6b8e567d, branch avoozl/parser/p-read, lead p-read
refs/avoozl/claims/parser/p-name/2    attempt 6b8e567d, branch avoozl/parser/p-read, lead p-read
```

GitHub creates one ref per call, so the claims can't be atomic. The pass
claims in list order instead. The lead's ref decides who holds the set,
and a member taken by another attempt ends the set there. A member can be
taken only through a stacked claim or an adopted PR, since it waits for
the task above it. A pass that stops part way leaves a shorter set, which
is still a valid set, and MT3.5 keeps any later pass from growing it.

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
the set's task list changes. A drop by a body edit leaves the head as it
was, so MT6.6 counts the earlier status as missing and the lens reviews
the shorter set.

A failed review never splits the set. A later member's commit builds on
the one a reviewer rejected, and landing the rest would need a rebase, a
force push or reverts the reviewer didn't ask for. The worker fixes the
set on the same branch, and the round counts once.

### D5 Dropping tasks

A set gets shorter only from its end, because each member waits on the
one above it. The worker drops a task it can't finish with `git revert`,
which adds commits and keeps every pushed commit on the branch, then
removes the task's heading. The pass releases what the body leaves out,
and the dropped task waits on the set as its list order says. The
dropped work stays in the branch's history for the task's next worker.

A revision that puts an unlanded prerequisite in front of a member uses
the same drop. Holding the whole set could wait forever: an inclusion
added between two members waits on the member above it, which can't land
while the set is held. A revision that gives the lead a prerequisite
holds the set as one task, since nothing in the set can land first.

### D6 Landing

The lead's row is the set's row. It is `landing` once every task in the
set could land, and each member's row follows it. The gate binds the PR
to the lead's row, the first row with that PR, so its status covers the
set. On landing, the pass writes one receipt per task from the one
verified landing and deletes each claim ref.

On a queue base the set is one entry and one group commit. MQ11's
`unblocks` counts the tasks the whole set unblocks, since a set lands all
its tasks at once. In a stack a set's PR is one PR, and a task stacks on
it as on any prerequisite's PR.

### D7 Calls

| Call | N tasks as separate PRs | One set of N tasks |
| --- | --- | --- |
| Claim commit and ref create | 2N | 2N |
| Claim ref read before landing | N | N |
| Claim ref delete on landing | N | N |
| Lens start, review and status, per lens per head | 3N | 3 |
| Auto-merge, merge or queue request, per head | N | 1 |
| Base update, per base move | up to N | at most 1 |
| Body read for the task list | 0 | 0 |

A dropped task's release costs the one ref delete any release costs. The
open PR read is one query per base, so fewer PRs also shrink its pages.

## Tasks

- [ ] `mt-build` Land related tasks in one PR (**PARALLEL**)
  - [ ] `mt-docs` Document sets [MT1.1, MT1.2, MT1.3, MT2.1, MT4.1, MT4.3, MT4.4, MT4.5, MT5.1, MT5.2, MT5.3, MT6.3, MT7.1, MT8.1] (§D1, §D3, §D5)
    - `docs/github-workflow.md` has a section on sets that gives the
      member rule, `tasksPerPull` and its default, the claims, the PR
      body, the one review, dropping, revisions and landing.
    - `docs/external-runner.md` lists the assignment's `members` field,
      the `members` repair source and the review entry's `members`.
    - The driver skill's Execute one assignment says to commit each task
      in order with its tick, check every claim ref, write the body
      headings, and drop a task with `git revert`. Its Review one lens
      says to rule on each line by task ID and number.
    - `docs/task-format.md` says that a leaf is sized as one reviewable
      PR and that the next leaves in its list may share its PR.
  - [ ] `mt-code` Build sets in the pass
    - [ ] `mt-claim` Pick and claim a set [MT1.1, MT1.2, MT1.3, MT1.4, MT2.1, MT2.2, MT2.3, MT3.1, MT3.2, MT3.3, MT3.4, MT3.5, MT3.6, MT4.1, MT4.2, MT4.6, MT10.1] (§D1, §D2, §D7)
      - On a fake GitHub, a ready lead with three eligible siblings and
        `tasksPerPull` 4 gets four claim refs in list order, each member's
        record naming the lead's branch, attempt, start and ID, and one
        dispatch whose `members` lists the three.
      - A group, a phase end, a manual task, an authoring task, a task
        with a different resolved destination or hooks, a claimed task
        and a task with `tasksPerPull` 1 each end the set before it, and
        a `(**PARALLEL**)` group's lanes each form their own set.
      - A member whose ref create finds another attempt ends the set
        there, and the set counts once toward `maxClaims`.
      - A policy with `tasksPerPull` 0 or `2.5` fails to load, and the
        claim calls per task equal those of a set of one.
    - [ ] `mt-after` Review, drop and land sets (**PARALLEL**)
      - [ ] `mt-review` Review a set once [MT6.1, MT6.2, MT6.3, MT6.4, MT6.5, MT6.6, MT6.7] (§D4)
        - A set's PR head gets one entry per lens with the lead as `task`
          and `members` in list order, and its `id` changes when a task's
          text or the task list changes.
        - A failed lens sends one repair round to the lead's attempt and
          uses one of the lead's review rounds.
        - A lens status posted before a drop counts as missing on the
          same head, and a clean base merge carries the lens as for one
          task.
        - `avoozl review` with the lead's ID finds the set's PR.
      - [ ] `mt-drop` Drop tasks and follow revisions [MT5.4, MT7.1, MT7.2, MT7.3, MT7.4, MT8.1, MT8.2, MT8.3, MT8.4, MT8.5] (§D3, §D5)
        - A body that leaves out the last two members releases both with
          reason `dropped`, and the set lands the rest. A body with no
          heading lists the whole set.
        - A body that skips a member, leaves out the lead or names a task
          outside the set gives the lead's row `conflict` and no landing.
        - A revision with an inclusion before a member gives one `members`
          round naming it and the members after it, which uses no review
          round. One before the lead holds the whole set.
        - A revised task revises the whole set, a removed member with no
          work is released and the rest stay, and a command naming a
          member stops or steers the set.
      - [ ] `mt-land` Land and verify a set [MT9.1, MT9.2, MT9.3, MT9.4, MT9.5, MT9.6, MT9.7, MT9.8, MT10.2, MT10.3] (§D6, §D7)
        - A set's PR with one member's claim ref gone, or one member
          stopped, doesn't land, and the gate binds it to the lead's row.
        - A squash merge gives one receipt per task with the same merge
          commit, deletes every claim ref, and the spec issue checklist
          shows the PR number on each task's line.
        - A set whose branch was deleted after its merge recovers every
          member's landing.
        - On a queue base the set gets one queue request, and `unblocks`
          counts the tasks waiting on any of its tasks, not its own tasks.
        - A task stacks on a set's PR, and a stack merge lands every task
          of the set.
        - The set makes one auto-merge call, one merge or queue request
          and one lens review per head per lens.
