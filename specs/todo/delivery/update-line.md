---
repo: self
category: Delivery
coverage: required
---

# Rank the branch update line and name its holder

When several behind PRs wait for a branch update on one base, Avoozl picks
the next one by the queue cap's rank, not by epic name, and each waiting
PR's row names the PR ahead of it.

```text
main moves; #41 (epic codec) and #38 (epic parser) are green and behind
  #38 has 4 tasks waiting on it, #41 has 1
  -> the gate updates #38: "Waiting for the branch updater on #38."
  -> #41 is queued:      "Waiting for #38 to land or drop out before
                          updating #41."
```

Alice's `example/widget` tracker sets `"workflowBranchUpdates": ["self"]`
and runs epics `codec` and `parser` into `main`. A merge to `main` leaves
#38 and #41 behind with every check green. Today the gate updates #41,
because `codec` sorts before `parser`, and both PRs show "Waiting for the
branch updater". With this spec
the gate updates #38, which more tasks wait on, and #41 shows `queued`
naming #38.

## Requirements

Today the workflow's branch updater (GP9.1 of the avoozl-gate spec) takes
the first candidate on each base in the order the gate read the epics,
which `epicRoots()` sorts by name. Each epic's pass gives every behind
candidate the row "Waiting for the branch updater on" its own PR, so no
row names the PR that holds the line. GP9.1 also says the updater picks
"not from PRs with auto-merge on", while `updateCandidate()` takes them,
and a PR with auto-merge on is the usual case on an `auto` destination.

### Requirement UL1: Rank the line

1. Each update candidate MUST carry its PR's URL and a rank with the
   fields and order MQ21.2 of the merge-queue spec gives: `base-red`,
   then the `(**CI-SPEED**)` tag, then more unlanded tasks waiting on the
   PR's tasks, then the earliest `since`, then the lowest PR number.
2. On each base with no holder, the workflow MUST update the task
   candidate that ranks first across every epic the gate read, and the
   progress PR only when no task candidate is on that base. The order the
   gate read the epics in MUST NOT change the pick.
3. A candidate's `since` MUST be its attempt's `lineAt`. A writing pass
   MUST store `lineAt` the first time the PR's row is `base-update` or
   `queued`, when it is unset, and MUST keep it across new heads, as
   MQ20.5 keeps it for a held PR. A pass that can't write MUST rank an
   unset `lineAt` as the time of the pass.
4. `base-red` MUST use MQ11.1's test against the failing required checks
   on the base head the candidate names.
5. A pass that updates its own line under BU8, on a base that isn't
   handed to the workflow, MUST pick its next PR by the same rank.

### Requirement UL2: Name the holder

1. When the workflow doesn't pick a behind candidate, the gate MUST post
   that PR's `avoozl/gate` with the reason
   `queued: Waiting for <holder> to land or drop out before updating <url>.`,
   where `<holder>` is the URL of the line's holding candidate, or of the
   candidate the workflow picked when none holds.
2. The candidate the workflow picks MUST keep the reason
   `base-update: Waiting for the branch updater on <url>.`.
3. A pass MUST give a behind PR that another PR of its own epic holds or
   outranks the `queued` row with the same text, in its report and in
   `avoozl status --json`. A row MUST NOT name a holder from another
   epic, which only the gate reads.
4. A `queued` reason MUST change only when its holder changes, so the
   gate posts no new status while the line stands still.

### Requirement UL3: Keep auto-merge PRs in the line

1. The workflow MUST take a managed task or progress PR as a candidate
   whether or not auto-merge is on. An up-to-date candidate whose CI
   passed MUST hold the line only while auto-merge is on, as
   `updateCandidate()` does today. GP9.1's text MUST say so.

### Requirement UL4: Bounded calls

1. Ranking MUST add at most one read of the base head's check runs per
   base head per pass or gate run, and only on a base with at least two
   candidates. Every other rank field MUST come from reads the pass
   already makes.

### Requirement UL5: Document the line

1. `docs/gate.md` and `docs/github-workflow.md` MUST describe the rank,
   the `queued` row in workflow mode and auto-merge PRs in the line.
   `docs/keep-ci-moving.md` MUST name the rank in its base update section.

## Design

### D1 What happened

On 2026-12-07, #1545 merged into `mtdowling/avoozl:main` and left #1538
(`shadow-integration`) and #1541 (`merge-queue`) behind and green. The
gate updated #1541, since `merge-queue` sorts first. Its new head ran CI
and held the line, and #1538 waited a full CI and lens cycle. Both rows
read "Waiting for the branch updater", so #1538's status looked like an
update about to happen. On this repository's CI that costs minutes. On a
base whose CI takes an hour it costs an hour per merge, and the status
gives the driver nothing to act on.

### D2 Why the cap's rank

A behind PR's update and a held PR's entry spend the same thing: one CI
run on a base that can afford few. MQ21.2 already says which PR should
spend it, and the gate already ranks capped queue lines across epics with
`byRank()` in `src/queue-cap.ts`. Using it for both lines means one rule
for a person to learn, and a `(**CI-SPEED**)` or `base-red` PR moves up
in either mode. UL1.5 brings the driver's own line to the same rank, so
the workflow and the driver agree on a base that moves between them.

### D3 `since`

`lineAt` already records when an attempt first had a place in a capped
line. Storing it at the first `base-update` or `queued` row gives the
same meaning to the update line: how long the PR has waited for a CI run
it needs. The gate's passes can't write, so the driver's writing passes
set it. Before any has, every candidate ranks with the same time and the
tie falls to the PR number, which keeps the pick stable between runs.

### D4 Where the holder text comes from

Each epic's pass sees only its own PRs, so it can name a holder in its own
epic (UL2.3) and no other. The gate holds every epic's candidates when it
calls `nextBranchUpdates()`, so it rewrites the reasons of the candidates
it passed over. The holder's URL travels on the candidate (UL1.1).

### D5 Auto-merge

`updateCandidate()` lets an up-to-date PR hold the line only while
auto-merge is on, because that PR is about to merge without another pass.
Leaving auto-merge PRs out of the line, as GP9.1's text says, would leave
every `auto` PR behind for good. UL3.1 makes the text match the code and
adds the test the code lacks.

### D6 Calls

| Read or write | Calls |
| --- | --- |
| Base head check runs, for `base-red` | 0 or 1 per base head with two or more candidates |
| `lineAt` | 0 or 1 state write per attempt, with the pass's other writes |
| `avoozl/gate` status | 1 per changed reason, as today |

The `waiting` count and the tag come from the plan, and the PR facts come
from the open PR read the gate already makes.

### D7 Test plan

Each case runs over an isolated fixture: a fake GitHub with two epics
whose PRs target one squash base with `workflowBranchUpdates` set.

| Case | Expected |
| --- | --- |
| Two green behind PRs, the second epic's has more waiting tasks | The second epic's PR is updated, the first is `queued` naming it |
| Same, with the epics renamed | Same pick |
| One PR's task is `(**CI-SPEED**)` | That PR is updated |
| A required check fails on the base head and one PR passed it | That PR is updated |
| Equal ranks, no `lineAt` | Lowest PR number is updated |
| Earlier `lineAt` | That PR is updated, and a new head keeps `lineAt` |
| An up-to-date PR with CI running holds | Every behind PR is `queued` naming it |
| Behind PR with auto-merge on | It is a candidate |
| Up-to-date PR, CI passed, auto-merge off | It doesn't hold |
| Two gate runs, nothing moved | No second status post |
| Progress PR and a task PR behind | Task PR is updated |
| Driver mode, two PRs in one epic | The higher rank is updated, the other is `queued` |
| One candidate on a base | No base head check read |

## Tasks

- [ ] `ul-rank` Rank update candidates across epics [UL1.1, UL1.2, UL1.3, UL1.4, UL1.5, UL3.1, UL4.1] (§D1, §D2, §D3, §D5, §D6, §D7)
  - Over two epics into one base, the gate updates the candidate that
    ranks first by `byRank()`, and renaming the epics doesn't change the
    pick.
  - A writing pass stores `lineAt` at a PR's first `base-update` or
    `queued` row and keeps it across a new head.
  - A behind PR with auto-merge on is a candidate, and GP9.1's text in
    the avoozl-gate spec says so.
  - A base with one candidate makes no base head check read.
- [ ] `ul-holder` Show `queued` with the holder in workflow mode [UL2.1, UL2.2, UL2.3, UL2.4] (§D4, §D7)
  - The gate posts `queued: Waiting for <holder> to land or drop out
    before updating <url>.` on each candidate it passes over, and keeps
    `base-update` on the one it updates.
  - A pass names a holder from its own epic in `status --json` and never
    one from another epic.
  - A second gate run with nothing moved posts no new status.
- [ ] `ul-docs` Document the ranked line [UL5.1] (§D2, §D4)
  - `docs/gate.md`, `docs/github-workflow.md` and `docs/keep-ci-moving.md`
    describe the rank, the `queued` row in workflow mode and auto-merge
    PRs in the line, and `npm test` passes.
