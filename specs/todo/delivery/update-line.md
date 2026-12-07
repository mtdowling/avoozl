---
repo: self
category: Delivery
coverage: required
---

# Rank the branch update line and name its holder

When several behind PRs wait for a branch update on one base, Avoozl picks
the next one by the queue cap's rank, not by epic name, and each waiting
PR's `avoozl/gate` status names the PR ahead of it.

```text
main moves; #41 (epic codec) and #38 (epic parser) are green and behind
  #38 has 4 tasks waiting on it, #41 has 1
  -> the gate updates #38: "Waiting for the branch updater on #38."
  -> #41 is queued:      "Waiting for #38 to land or drop out."
```

Alice's `example/widget` tracker sets `"workflowBranchUpdates": ["self"]`
and runs epics `codec` and `parser` into `main`. A merge to `main` leaves
#38 and #41 behind with every check green. Today the gate updates #41,
because `codec` sorts before `parser`, and both PRs show "Waiting for the
branch updater". With this spec the gate updates #38, which more tasks
wait on, and #41's gate status shows `queued` naming #38.

## Requirements

Today the workflow's branch updater (GP9.1 of the avoozl-gate spec) takes
the first candidate on each base in the order the gate read the epics,
which `epicRoots()` sorts by name. Each epic's pass gives every behind
candidate the row "Waiting for the branch updater on" its own PR, so no
status names the PR that holds the line. `updateCandidate()` also lets an
up-to-date PR with auto-merge on hold the line while it waits on a lens,
a review or a repair, which BU8.2 of the base-updates spec doesn't allow
in driver mode.

### Requirement UL1: Rank the line

1. Each update candidate MUST carry its PR's URL and a rank with the
   fields and order MQ21.2 of the merge-queue spec gives: `base-red`,
   then the `(**CI-SPEED**)` tag, then more unlanded tasks waiting on the
   PR's tasks, then the earliest `since`, then the lowest PR number.
2. On each base with no holder, the workflow MUST update the task
   candidate that ranks first across every epic the gate read, and the
   progress PR only when no task candidate is on that base. The order the
   gate read the epics in MUST NOT change the pick.
3. A candidate's `since` MUST be its attempt's `lineAt`. On a base with no
   merge queue, a writing pass MUST store `lineAt` the first time the
   PR's row is `base-update` or `queued`, when it is unset, and MUST keep
   it across new heads, as MQ20.5 keeps it for a held PR. On a queue base,
   `lineAt` MUST keep the meaning MQ21.2 gives it. A pass that can't
   write MUST rank an unset `lineAt` as the time of the pass.
4. `base-red` MUST use MQ11.1's test against the failing required checks
   on the base head the candidate names.
5. A pass that updates its own line under BU8, on a base that isn't
   handed to the workflow, MUST pick its next PR by the same rank.

### Requirement UL2: Name the holder

1. When the workflow doesn't pick a behind candidate, the gate MUST post
   that PR's `avoozl/gate` with the reason
   `queued: Waiting for #<holder> to land or drop out.`, where `<holder>`
   is the number of the line's holding candidate, or of the candidate the
   workflow picked when none holds. The text MUST depend only on the
   holder, so the gate posts no new status while the line stands still.
2. The candidate the workflow picks MUST keep the reason
   `base-update: Waiting for the branch updater on <url>.`.
3. In workflow mode, a pass MUST keep every candidate's row as
   `base-update: Waiting for the branch updater on <url>.`, in its report
   and in `avoozl status --json`. Only the gate's status MUST name the
   holder.
4. The gate MUST compute the pick before it posts any verdict of the run.

### Requirement UL3: Hold the line only for a PR about to merge

1. The workflow MUST take a managed task or progress PR as a candidate
   whether or not auto-merge is on.
2. An up-to-date candidate whose CI passed MUST hold the line only while
   auto-merge is on and its row waits only on checks or its merge, as
   BU8.2 says: `landing`, `merge-queue`, or `checks` waiting only on the
   destination's CI checks. A row that waits on a lens, a review, a
   repair or a person MUST NOT hold the line.
3. Each caller of `updateCandidate()` MUST pass the row it gives the PR,
   so the candidate carries whether that row waits only on checks or its
   merge.

### Requirement UL4: Bounded calls

1. Ranking MUST add at most one read of the base head's check runs per
   base head per pass, made only when the pass has a candidate on that
   base, and shared with the cap's `base-red` reads in the same pass.
2. Ranking MUST add at most one compare per behind candidate, made only
   when that read shows a failing required check the candidate passed,
   to learn whether it changes a file under `.github/workflows/`.
3. Every other rank field MUST come from reads the pass already makes.

### Requirement UL5: Document the line

1. The "Update a PR behind its base" section of `docs/github-workflow.md`
   MUST describe the rank, the `queued` status in workflow mode and which
   auto-merge PRs hold the line.
2. `docs/gate.md` and `docs/keep-ci-moving.md` MUST name the rank and
   link to that section instead of repeating it.

## Design

### D1 What happened

On 2026-12-07, #1545 merged into `mtdowling/avoozl:main` and left #1538
(`shadow-integration`) and #1541 (`merge-queue`) behind and green. The
gate updated #1541, since `merge-queue` sorts first. Its new head ran CI
and held the line, and #1538 waited for #1541's CI run. Both rows read
"Waiting for the branch updater", so #1538's status looked like an update
about to happen. Once updated, #1538 had auto-merge on and waited on its
lens, so it held `main` for every other behind PR until the lens
finished. On this repository's CI that costs minutes. On a base whose CI
takes an hour it costs an hour per merge, and the status gives the driver
nothing to act on.

### D2 Why the cap's rank

A behind PR's update and a held PR's entry spend the same thing: one CI
run on a base that can afford few. MQ21.2 already says which PR should
spend it, and the gate already ranks capped queue lines across epics with
`byRank()` in `src/queue-cap.ts`. Using it for both lines means one rule
for a person to learn, and a `(**CI-SPEED**)` or `base-red` PR moves up
in either mode. UL1.5 brings the driver's own line to the same rank, so
the workflow and the driver agree on a base that moves between them.

The acceptance lines of `ga-updater` and `bu-line` update "the first in
landing order" of two PRs in one epic. They still hold: those PRs rank
equal, and the tie falls to the PR number, which follows landing order.

A PR with no waiting tasks can be passed over while new PRs with waiting
tasks arrive on its base. Each pass-over costs it one CI run of another
PR, and the number of new arrivals bounds it. Once the PRs ranked ahead
of it land or drop out, it gets the update. This keeps MQ21.2's rule
shared by both lines.

### D3 `since`

On a queue base, `lineAt` records when an attempt first had a row that
would land. On a base with no merge queue, storing it at the first
`base-update` or `queued` row gives the update line the same meaning: how
long the PR has waited for a CI run it needs. Queue bases keep MQ21.2's
time, so a stacked PR that waits for a stack rebase, or a task that needs
`main`, doesn't move earlier in the cap's line. The gate's passes can't
write, so the driver's writing passes set it. Before any has, every
candidate ranks with the same time and the tie falls to the PR number,
which keeps the pick stable between runs.

### D4 Where the holder text comes from

Each epic's pass sees only its own PRs, so it can't know the holder on a
base that other epics share. The gate holds every epic's candidates when
it calls `nextBranchUpdates()`, so it alone names the holder, and it
rewrites the reasons of the candidates it passed over. The holder's
number travels on the candidate (UL1.1). In BU8 driver mode, the pass
owns the whole line and names the holder in its own `queued` row, as
BU8.3 says.

The gate's status keeps 125 characters before its pass tag, so the
`queued` text names the holder by number and leaves out the PR's own
URL, which the status already sits on.

`avoozl event` posts every verdict before it calls `branchUpdates()`, so
the gate computes the pick first (UL2.4). When `applyBranchUpdate()` then
writes no update, because a head or base moved, the `queued` statuses
name a PR that got no update until the next base push or CI result. That
is accepted: the next run computes a new pick from the new heads.

### D5 Auto-merge

An up-to-date PR holds the line only while it is about to merge without
another pass: auto-merge is on and it waits only on checks or its merge.
A PR that waits on a lens, a review round or a repair can wait for hours,
and every behind PR on its base would wait with it. BU8.2 already holds
the driver's line this way. UL3.2 holds the workflow's line the same way,
and UL3.1 keeps auto-merge PRs in the line, since every PR on an `auto`
destination has it on.

### D6 Calls

| Read or write | Calls |
| --- | --- |
| Base head check runs, for `base-red` | 0 or 1 per base head with a candidate, per pass, shared with the cap's reads |
| Compare, for a workflow file change | 0 or 1 per behind candidate that passed a check failing on the base head |
| `lineAt` | 0 or 1 state write per attempt, with the pass's other writes |
| `avoozl/gate` status | 1 per changed reason, as today |

The `waiting` count and the tag come from the plan, and the PR facts come
from the open PR read the gate already makes.

### D7 Test plan

Each case runs over an isolated fixture: a fake GitHub with two epics
whose PRs target one squash base with `workflowBranchUpdates` set.

| Case | Expected |
| --- | --- |
| Two green behind PRs, the second epic's has more waiting tasks | The second epic's PR is updated, the first's gate status is `queued` naming it |
| Same, with the epics renamed | Same pick |
| One PR's task is `(**CI-SPEED**)` | That PR is updated |
| A required check fails on the base head, and one PR passed it and changes a workflow file | That PR is updated |
| A required check fails on the base head, and one PR passed it but changes no workflow file | That PR isn't `base-red` |
| Equal ranks, no `lineAt` | Lowest PR number is updated |
| Earlier `lineAt` | That PR is updated, and a new head keeps `lineAt` |
| A stacked PR on a queue base waits for a stack rebase | `lineAt` stays unset until its row would land |
| A PR with no waiting tasks is passed over, then the PRs ranked ahead land | It is updated |
| An up-to-date PR with CI running holds | Every behind PR's gate status is `queued` naming it |
| Up-to-date PR, auto-merge on, only CI pending | It holds |
| Up-to-date PR, auto-merge on, a lens pending | It doesn't hold |
| Behind PR with auto-merge on | It is a candidate |
| Up-to-date PR, CI passed, auto-merge off | It doesn't hold |
| Workflow mode, a behind PR passed over | Its pass row stays `base-update` |
| Progress PR and a task PR behind | Task PR is updated |
| Driver mode, two PRs in one epic | The higher rank is updated, the other is `queued` |
| Base head checks all pass | No compare call |

## Tasks

- [ ] `ul-rank` Rank update candidates across epics [UL1.1, UL1.2, UL1.3, UL1.4, UL1.5, UL3.1, UL3.2, UL3.3, UL4.1, UL4.2, UL4.3] (§D1, §D2, §D3, §D5, §D6, §D7)
  - Over two epics into one base, the gate updates the candidate that
    ranks first by `byRank()`, and renaming the epics doesn't change the
    pick.
  - On a base with no merge queue, a writing pass stores `lineAt` at a
    PR's first `base-update` or `queued` row and keeps it across a new
    head. On a queue base, a stacked PR keeps `lineAt` unset until its
    row would land.
  - A behind PR with auto-merge on is a candidate. An up-to-date PR with
    auto-merge on holds the line while only CI is pending, and doesn't
    while a lens is pending.
  - A base whose head passes every required check makes no compare call.
- [ ] `ul-holder` Show `queued` with the holder in workflow mode [UL2.1, UL2.2, UL2.3, UL2.4] (§D4, §D7)
  - The gate posts `queued: Waiting for #<holder> to land or drop out.`
    on each candidate it passes over, and keeps `base-update` on the one
    it updates.
  - In workflow mode, a pass keeps `base-update` on every candidate's row
    in `status --json`.
- [ ] `ul-docs` Document the ranked line [UL5.1, UL5.2] (§D2, §D4, §D5)
  - `docs/github-workflow.md` describes the rank, the `queued` status in
    workflow mode and which auto-merge PRs hold the line, and
    `docs/gate.md` and `docs/keep-ci-moving.md` name the rank and link to
    it. `npm test` passes.
