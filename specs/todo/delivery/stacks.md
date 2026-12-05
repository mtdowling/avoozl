---
repo: self
category: Delivery
coverage: required
---

# Stack a dependent task's PR on its prerequisite's PR

When a task's prerequisite has an open PR, Avoozl claims the task on that
PR's head and links the two PRs as a GitHub stack. It rebases the task's
own branch when the PR below moves, and lands a stack from the bottom up
with GitHub's stack merge.

```text
union-cache    PR #33 (base main)                         <- bottom
union-fixtures PR #34 (base avoozl/union-mapping/union-cache)
union-docs     PR #35 (base avoozl/union-mapping/union-fixtures)  <- top
  -> #33 gets a fix:   #34 rebases onto #33, then #35 onto #34
  -> #33 and #34 pass: one stack merge lands #33 and #34, two squashes
  -> GitHub rebases #35 onto main, and #35 lands on its own later
```

Alice's `union-mapping` repo squashes its task PRs. PR #33 for
`union-cache` is open and waits for review. A pass claims
`union-fixtures` from #33's head, and its worker opens PR #34 into #33's
branch, so #34 shows only the fixtures. The pass links #33 and #34 as a
stack. CI and the gate run on #34 as if it targeted `main`. When #33 and
#34 both pass, the pass asks GitHub to merge the stack up to #34.

## Requirements

Today a dependent task can start before its prerequisite lands only
through early start: one level deep, only once the prerequisite waits on
machines alone, with Avoozl's own retarget, merge updates and holds on
the stacked PR. GitHub now links such PRs as a stack, runs checks and
rules on every PR in it against the stack's base, rebases the rest of the
stack when its bottom merges, and merges a stack all or nothing.

### Requirement SK1: Stack where GitHub and the destination allow it

1. A destination MUST stack task PRs only when its `method` is `squash`,
   its `landing` isn't `human`, `GET repos/{repo}/stacks` answered 200 in
   that run, and the base's branch rules, from the rules read Avoozl
   already makes, include `non_fast_forward`. A 404 MUST turn stacking
   off for that destination for the run. `avoozl setup` MUST note a
   `squash` destination without `non_fast_forward` once.
2. A run MUST make the stacks read at most once per destination, and only
   when a task in that destination could stack under SK2.
3. Where stacking is off, a task MUST wait for every prerequisite's
   verified landing, as today.

### Requirement SK2: Decide when a task stacks

1. A task MUST stack when stacking is on for its destination, at least
   one prerequisite lacks a verified landing, the open PRs of those
   prerequisites form one chain in the task's repository whose bottom
   targets the task's destination base, and the chain's top PR belongs to
   one of those prerequisites.
2. The top PR MUST be open and not a draft, with no review requesting
   changes. Pending or failed checks and lenses MUST NOT stop the start.
3. A task MUST NOT stack when it or a prerequisite in the chain is manual
   or an authoring task, or when either is paused, stopped or held.
4. A task MUST NOT stack on a PR whose `stack` field shows a PR above
   it, since a stack is one linear chain.
5. A task MUST NOT stack on a chain that already holds three PRs.
6. A stacked claim MUST count toward `maxClaims` like any claim.
7. A read-only pass MUST reach the same answer as a writing pass.

### Requirement SK3: Open and link the stacked PR

1. A writing pass MUST claim the task under the usual claim rules, with
   the top PR's head as `start`, and create the task branch at that head.
2. The assignment MUST carry `stack` with the top PR's task ID, branch,
   head and PR URL. Its `prerequisites` MUST list the verified landings of
   the other prerequisites.
3. The worker MUST open the task PR with the top PR's branch as its base.
4. A writing pass MUST link the new PR above the top PR, with
   `POST repos/{repo}/stacks` and both PR numbers when the top PR is in no
   stack, else with `POST repos/{repo}/stacks/{number}/add` and the new
   PR's number. It MUST make that call once per PR, and read membership
   from the stack fields of the PR reads it already makes.
5. A pass MUST bind the PR by its head branch and base, and read its
   checks, reviews and lenses on its head as for any task PR, against the
   stack's base.
6. While a PR below it lacks a landing, the task's row MUST be `stacked`,
   naming that PR. The gate MUST evaluate a stacked PR as a task PR into
   the stack's base, and post `success` once its own checks, reviews and
   lenses pass, since GitHub requires every PR below it to pass too.

### Requirement SK4: Keep the stack linear

1. When the head of the PR below isn't in a stacked PR's head, and every
   required check other than lenses passed on that head, a pass MUST send
   the task's worker one rebase round per pair of PR head and head below:
   a `repair` whose one source has kind `conflict`, the head below as
   `base`, and no `paths`.
2. The round MUST rebase only the task's own commits onto the head below
   and push only the task's branch, by name, with
   `--force-with-lease=<branch>:<recorded head>` and `--atomic`. This
   push MUST be the only force push Avoozl makes or asks for.
3. A rebase that stops on a conflict MUST go through BU2 to BU4 of the
   base-updates spec, with the rebase in place of the merge.
4. BU1 and BU8 of the base-updates spec MUST NOT update a PR above the
   bottom of a stack. The bottom PR keeps them.
5. A pass MUST NOT send a rebase round when GitHub rebased the stack after
   its bottom merged.
6. After a rebase round's push, or GitHub's rebase under SK4.5, a writing
   pass MUST record as the attempt's `start` the head the branch was
   rebased onto, read from GitHub and never from the worker. Every check
   that a head descends from the claim start MUST use it.

### Requirement SK5: Land a stack from the bottom up

1. A pass MUST land a PR in a stack with
   `PUT repos/{repo}/pulls/{number}/merge-async`, `merge_method` `squash`
   and `sha` set to its head. Where the base's strict rules require
   `avoozl/gate` from the App, it MUST pick the highest PR whose row, and
   the row of every unlanded PR below it, allows landing under the usual
   rules. Elsewhere it MUST name only the bottom PR. It MUST send one
   request per stack per set of heads.
2. The request MUST set `merge_action` `direct_merge`, except on a queue
   base under MQ1 of the merge-queue spec, where it MUST set
   `merge_queue` and no `merge_method`. It MUST NOT set `bypass_rules`.
3. A pass MUST store the request's UUID and read its result on the next
   pass with `GET .../merge-async/{uuid}`. A 409 MUST store the UUID it
   returns. A 404 on the result MUST read the PRs' merge state instead.
   `failed` MUST show the message on the row of the PR the request named,
   and the next request MUST wait for a new head in the chain. `enqueued`
   MUST NOT count as a landing.
4. Each merged PR MUST get its own verified landing from its own squash
   commit. Verification MUST accept, as that commit's first parent, the
   squash commit of the PR below it in the same merge.
5. A stacked PR's head MUST count as holding its base when it contains
   the head of the PR below, and the bottom PR's when it contains the
   destination base.
6. A pass MUST NOT turn on auto-merge for a PR above the bottom of a
   stack, and MUST turn on auto-merge for a bottom PR only where the
   SK9.1 proof found that GitHub merges it.
7. A task PR merged into a branch other than the stack's base MUST NOT
   count as a landing. Its row MUST be `conflict`, naming the PR.

### Requirement SK6: Handle a PR that falls back mid-stack

1. A review requesting changes, a failed check or a failed lens on a PR
   in a stack MUST NOT hold or stop the tasks above it. PRs below it MUST
   still land under SK5.1.
2. A pass MUST NOT hold a stacked task for a prerequisite whose open PR
   is below the task's PR in its stack.
3. When a PR in a stack closes unmerged, its claim is released, or its
   task is reopened or removed, a pass MUST hold the tasks above it as
   IF1 to IF3 of the inflight-stop spec require, keeping their branches
   and PRs.
4. A writing pass MUST then unstack that stack with
   `POST repos/{repo}/stacks/{number}/unstack`, once, and link the open
   PRs below the closed one again under SK3.4.
5. When the hold ends, the new claim MUST keep the branch and PR, rebase
   onto the prerequisite's new top PR or the destination base under SK4,
   and change the PR's base with `PATCH repos/{repo}/pulls/{number}`
   once.

### Requirement SK7: Commands, reviews and claims on a stacked task

1. Stop, resume, steer, pause and repair rounds MUST act on a stacked
   task and its own PR as on any task. A command on a task below MUST NOT
   stop it. An approval GitHub keeps across a rebase MUST count when its
   PR's diff is unchanged, under SK7.4's compare.
2. A stacked task's review rounds MUST count against its own
   `reviewRounds` cap, as RL4 of the review-lenses spec requires. A
   rebase round MUST NOT count as a review round.
3. Lens reviews MUST run on each stacked head against its diff with the
   branch below, with earlier verdicts carried as LH1 of the lens-history
   spec requires.
4. A lens `success` MUST carry to a rebased stacked head when the compare
   of the branch below with each head lists the same paths, statuses and
   patches, as BU10 of the base-updates spec checks, without its ancestry
   and two-parent conditions.
5. The claim, its generation and its release MUST follow the usual claim
   rules. A claim released while its task stacks MUST leave its PR open.

### Requirement SK8: Bounded calls

1. Every GitHub read and write MUST go through Avoozl's GitHub layer.
2. A pass MUST add no PR read for stacking, and at most the calls §D6
   lists.

### Requirement SK9: Prove stacks live

1. A live check on a scratch repository MUST open three stacked PRs with
   `gh stack`, push a commit to the bottom, rebase with `gh stack rebase`,
   push, and merge with `gh stack merge --squash`. It MUST record the
   commands, each answer from GitHub, and whether: CI and a required
   status run on the middle PR; a merge update of the bottom from `main`
   keeps the stack mergeable; a rule that requires up-to-date branches
   blocks a stacked PR; `PUT .../merge` refuses a stacked PR; GitHub's
   auto-merge merges a bottom PR; an approval survives a same-diff rebase
   pushed with `--force-with-lease` under dismissal of stale approvals;
   `main` gets one squash commit per PR, in order; and a bottom-only
   `merge-async` rebases and retargets the PRs above.
2. When SK9.1 finds that a required rule blocks stacked PRs, SK1.1 MUST
   also turn stacking off for a base with that rule, and §D1 MUST give the
   result.

### Requirement SK10: Remove early start

1. A policy with `earlyStart` or `earlyClaims` MUST fail to load as an
   unknown key, and `avoozl setup` MUST give no early-start note.
2. The `early` assignment field, the `stacked` attempt record, the
   `early` row, the gate's `[pass: early]` tag, the retarget after a
   prerequisite lands, the base deletion read and every ES clause cited
   in code and tests MUST be gone.
3. The early-start spec, its docs sections and its tests MUST be deleted.
   Its tasks MUST NOT reopen or keep a live claim.
4. The open PRs of the dropped early-start tasks, #1436 for `es-wider`
   and #1438 for `es-rebase-proof`, MUST be closed unmerged with their
   branches deleted once this spec is approved. Their claims MUST then be
   released with `avoozl handoff early-start --prune`.

## Design

### D1 GitHub carries the stack

A stack moves the work early start did onto GitHub: the stack base's
rules and CI apply to every PR in it, the bottom's merge rebases and
retargets the rest, and a merge request lands a contiguous run from the
bottom or nothing. Avoozl keeps only what GitHub can't know: which task
may stack, when a branch needs a rebase, and when a run of PRs may land.

### D2 Start once the prerequisite's PR is ready for review

A dependent may start as soon as its prerequisite's worker has opened a
ready PR. A rebase absorbs every later change to it, so a failed check or
lens costs the dependent a rebase and its CI run, and SK6.1 keeps it
working. SK7.4 carries a lens verdict and SK7.1 an approval across a
rebase that leaves the PR's own diff unchanged, using the compare BU10
already makes for clean base merges. A
draft or a review requesting changes means the code below may still
change shape, so the dependent waits. Early start's machine-only rule
existed because its merge updates and retarget were costly to redo.

### D3 One stack per chain, three deep

A PR has one base and a stack is linear, so a task stacks only on the
top of a chain that holds all its unlanded prerequisites. A task with two
unlanded prerequisites in different chains waits for one of them to
land. When two ready tasks could stack on the same top, the pass's usual
claim order picks one, and the other waits. Each level multiplies the
rebases when the bottom moves, so a chain holds at most three PRs.

### D4 Rebase one branch at a time

A rebase rewrites a branch, so only the task that owns it rewrites it,
and `--force-with-lease` with its recorded head refuses to overwrite a
push it didn't see. `gh stack rebase` and `gh stack push` rewrite and push
every branch in the local stack, and Avoozl's task worktrees share one Git
directory and one gh-stack catalog, so the worker rebases with
`git rebase --onto` instead. The bottom PR keeps merge updates from the
base, which never force push. SK9.1 checks that a stack stays mergeable
with them.

### D5 Landing order

GitHub merges a stacked PR only with every PR below it, and only through
the asynchronous merge API. Its result arrives later, so the pass stores
the UUID and reads it once on the next pass. The gate passes a stacked PR
on its own merits, because a pending gate on an upper PR would keep it out
of every group merge. GitHub checks the PRs below at merge time. A base
with a merge queue takes the group in order, possibly in separate merge
groups, and each PR's landing is verified once it merges.

### D6 Calls per pass

| Read or write | Calls |
| --- | --- |
| Stacks list | 0 or 1 per destination per run |
| Link | 1 per new stacked PR |
| Merge request | 1 per stack per set of heads |
| Merge result | 1 per pending request |
| Unstack | 1 per stack with a closed PR |
| Base change | 1 per PR after a hold |
| Stack membership | 0, from PR reads |

### D7 Remove early start

The early-start spec keeps only its landed tasks, with their own text,
so they stay done. Its dropped tasks `es-wider`, `es-rebase-proof` and
`es-rebase` become removed tasks. The driver closes open PRs #1436 and
#1438 unmerged and deletes their branches when this spec is approved, so
the removed-task rule finds no work on them. `st-remove` then releases
the claims with a plain `avoozl handoff early-start --prune`, and deletes
the spec with the code, so nothing reopens or rebuilds it.

The chain `st-proof`, `st-remove`, `st-stack`, `st-after` is four long.
Early start is deleted only once the live proof passes, so a failed proof
leaves it in place. `st-remove` and `st-stack` both edit `src/pass.ts`, so
they run in order.

### D8 Test plan

Each case runs a pass over an isolated fixture with a fake GitHub, a fake
host and a compiled plan, as the existing epic tests do.

| Case | Expected |
| --- | --- |
| Prerequisite PR open, CI pending | stacked claim at its head |
| Prerequisite PR draft or changes requested | waits |
| Stacks list 404, or `merge` method | waits |
| Two unlanded prerequisites, two chains | waits |
| Top PR already has a stacked PR | waits |
| Chain of three | waits |
| New stacked PR | one link call, row `stacked` |
| Stacked PR passes its own checks | gate `success` |
| PR below moves, green | one rebase round |
| Rebase conflict | conflict round |
| Bottom and middle pass | one `merge-async` on the middle |
| Merge result `failed` | row shows the message |
| Two squash commits | two verified landings |
| PR below gets changes requested | no hold, no stop |
| PR below closes unmerged | hold, one unstack |
| Base without `non_fast_forward` | waits, one setup note |
| No gate required, bottom and middle pass | `merge-async` on the bottom |
| Same-diff rebase | lens and approval carried |
| `earlyStart` in a policy | policy error |

## Tasks

- [ ] `st-proof` Prove stacks live on a scratch repository [SK9.1] (§D4, §D5)
  - `scripts/stack-proof.ts` runs the SK9.1 check on a scratch repository
    named by a flag, with `gh stack` installed by the script's own
    instructions.
  - The PR body lists each command, GitHub's answer and the scratch
    repository's `main` log, and answers each question in SK9.1.
- [ ] `st-work` Replace early start with stacks (**PARALLEL**)
  - [ ] `st-docs` Document stacks [SK1.1, SK1.3, SK2.1, SK2.2, SK3.3, SK4.2, SK5.1, SK6.1, SK10.3] (§D1, §D2, §D3, §D4)
    - `docs/github-workflow.md` describes when a task stacks, the stacked
      PR, the rebase round, the stack merge and the hold, and has no
      early-start section.
    - `docs/external-runner.md` and the driver skill list the
      assignment's `stack` field, the PR base, and the rebase push.
  - [ ] `st-code` Build stacks in the pass
    - [ ] `st-remove` Remove early start [SK10.1, SK10.2, SK10.3, SK10.4] (§D7, §D8)
      - A policy with `earlyStart` or `earlyClaims` fails to load, and
        `git grep -n -E "earlyStart|earlyClaims|ES[0-9]"` in `src`, `test`,
        `docs` and `skill` finds nothing.
      - `es-wider`, `es-rebase-proof` and `es-rebase` have no live claim,
        PRs #1436 and #1438 are closed with their branches gone, and the
        early-start spec is gone.
      - On a fixture with the landed early-start state, a pass reopens no
        task and `avoozl status --list` doesn't list `early-start`.
    - [ ] `st-stack` Claim and link stacked tasks [SK1.1, SK1.2, SK1.3, SK2.1, SK2.2, SK2.3, SK2.4, SK2.5, SK2.6, SK2.7, SK3.1, SK3.2, SK3.3, SK3.4, SK3.5, SK3.6, SK8.1, SK8.2, SK9.2] (§D1, §D2, §D3, §D6, §D8)
      - With one prerequisite PR open and ready, the dependent is claimed
        at its head on a writing pass and shows as stacking on a
        read-only pass. Its assignment carries `stack`.
      - A draft, a review requesting changes, a stacks 404, a `merge`
        method, `landing: human`, two chains, a top whose `stack` shows a
        PR above and a chain of three each leave the task waiting.
      - A base without `non_fast_forward` leaves the task waiting, and
        `avoozl setup` notes it once. A run reads the stacks list once.
      - The new PR gets one `stacks` or `stacks/{number}/add` call, row
        `stacked`, and gate `success` once its own checks pass.
    - [ ] `st-after` Follow and land the stack (**PARALLEL**)
      - [ ] `st-rebase` Rebase a stacked PR when the PR below moves [SK4.1, SK4.2, SK4.3, SK4.4, SK4.5, SK4.6] (§D4, §D8)
        - A new green head below gives one `repair` with a `conflict`
          source, the head below as `base` and no `paths`, and a second
          pass on the same heads gives none.
        - The round's push names the branch with `--force-with-lease` and
          `--atomic`, and no other branch.
        - A head rebased onto a new head below lands and verifies, and a
          head rebased onto any other commit doesn't.
        - A conflict sends a conflict round, and a stacked PR gets no
          update-branch call.
      - [ ] `st-land` Land a stack with the stack merge [SK5.1, SK5.2, SK5.3, SK5.4, SK5.5, SK5.6, SK5.7] (§D5, §D6, §D8)
        - With the gate required and the bottom and middle ready, one
          `merge-async` names the middle PR's head with `squash` and
          `direct_merge`, and the next pass reads its result once.
          Without the gate, it names only the bottom PR.
        - A 409 stores its UUID, a 404 result reads the merge state, two
          squash commits give two verified landings, and `failed` shows on
          the row.
        - No pass merges a stacked PR with `PUT .../merge`, sets
          `bypass_rules`, or turns on auto-merge above the bottom.
      - [ ] `st-hold` Keep working through a fallback mid-stack [SK6.1, SK6.2, SK6.3, SK6.4, SK6.5, SK7.1, SK7.2, SK7.3, SK7.4, SK7.5] (§D2, §D8)
        - A review requesting changes on the PR below neither holds nor
          stops the task above, and the PR below still lands.
        - A PR below that closes unmerged holds the tasks above with one
          `stop` each and one unstack call.
        - After the hold, one base change and one rebase move the PR,
          `stop` and `steer` on the task act on its own PR, and a rebase
          round doesn't count toward `reviewRounds`.
        - A rebase that leaves the PR's own diff unchanged carries its
          lens `success` and its approval to the new head, and one that
          changes it gets a fresh lens review.
