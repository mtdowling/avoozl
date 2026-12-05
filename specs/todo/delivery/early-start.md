---
repo: self
category: Delivery
coverage: required
---

# Start a dependent task on a prerequisite that waits only on machines

When a task's one unlanded prerequisite has passed its reviews, has no
failed check or lens, and waits only on CI, lenses, the gate, a branch
update or a merge, Avoozl can claim the task early on top of the
prerequisite's PR. It keeps the task's branch current with the
prerequisite, and lands it only after the prerequisite is on the
destination base.

```text
union-cache PR #33 (base main)       approved, waits on CI
  union-fixtures PR #34 (base avoozl/union-mapping/union-cache)
    -> #33 head moves:  merge it into #34's branch
    -> #33 lands:       #34's base becomes main, main merges into #34
    -> #34 lands:       squash, after its own checks and lenses
```

Alice's `union-mapping` repo squashes its task PRs, so early start is on.
PR #33 for `union-cache` is approved and waits on the Windows check, and
its adversarial lens runs once CI passes. A pass
claims `union-fixtures` from #33's head, and its worker opens PR #34 into
#33's branch, so #34 shows only the fixtures. The gate posts `pending` on
#34 with `[pass: early]`. #33 lands by squash, and deleting its branch
moves #34's base to `main`. The next pass merges `main` into #34, which
lands once its checks and lens pass on that head.

## Requirements

Today a pass assigns a task only once every prerequisite has a verified
landing (IF1 of the inflight-stop spec), and every task PR targets its
destination base. Avoozl reads a task PR, its lenses and its gate status
only on that base. A dependent task can't start until its prerequisite's
last CI run, gate pass and merge are done.

### Requirement ES1: Turn early start on

1. A destination MUST accept `earlyStart`, a boolean that defaults to
   `true` when its `method` is `squash`. A `tasks` override MUST set it
   for one task. The pass MUST read it from the dependent task's
   destination.
2. A destination whose `method` is `merge`, or `rebase` while ES9.2
   doesn't allow it, MUST treat early start as off, and `avoozl setup`
   MUST note that once. A policy MUST refuse `earlyStart: true` on such a
   destination.
3. The policy MUST accept `earlyClaims`, an integer of at least 0 that
   defaults to 2. It caps the epic's claims whose PR targets a
   prerequisite's branch. Those claims MUST also count toward
   `maxClaims`.
4. Early start MUST apply to every prerequisite edge in the approved plan,
   including the edges an inclusion adds from a child spec's last tasks
   and to its first tasks.

### Requirement ES2: Decide when a task can start early

1. A task MUST be able to start early only when `earlyStart` is on for it,
   exactly one of its prerequisites lacks a verified landing, and that
   prerequisite's current claim has an open PR into the same repository
   and base.
2. That PR's head MUST be ready, with no draft, no review requesting
   changes, the destination's `reviews` on the head, no failed lens,
   every finished required check passing on the head, and no conflict
   GitHub reports. A lens that is pending or not yet requested MUST NOT
   stop the start. Its row MUST be `checks`, `base-update`, `queued`,
   `landing` or `human-merge`.
3. A task MUST NOT start early when either task is manual or an authoring
   task, the epic or either spec or parent is paused, either task is
   stopped or held, or the
   prerequisite has a steer waiting, an open steering round or a conflict
   round.
4. The prerequisite's PR MUST target its destination base, so no task
   starts early on a task that started early.
5. A pass MUST NOT start an early claim when `earlyClaims` early claims
   already exist.
6. A read-only pass MUST reach the same answer as a writing pass.

### Requirement ES3: Start on the prerequisite's head

1. A writing pass MUST claim the task under the usual claim rules, with
   the prerequisite PR's head as `start`, and create the task branch at
   that head.
2. The assignment MUST carry `early` with the prerequisite's task ID,
   branch, head and PR URL. Its `prerequisites` MUST list the verified
   landings of the other prerequisites.
3. The worker MUST open the task PR with the prerequisite's branch as its
   base, so the PR shows only the task's own commits.
4. A pass MUST bind that PR by its head branch and base, and read its
   checks and lenses on its head as for any task PR.
5. The task's row MUST be `early`, naming the prerequisite's PR. The gate
   MUST post `pending` on the PR's head with the tag `[pass: early]`.

### Requirement ES4: Keep the branch current

1. When the prerequisite's branch head isn't in the task PR's head and
   every required check other than lenses passed on that branch head, a
   pass MUST update the task PR as BU1 of the base-updates spec requires,
   with the prerequisite's branch as the base.
2. A conflict MUST go through BU2 to BU4 of the base-updates spec. A
   conflict that isn't clear-cut MUST show the existing `conflict` row.
3. While a required check on the prerequisite's head has failed, a pass
   MUST NOT update the task PR or stop its worker. The row MUST stay
   `early` and say it waits for the prerequisite's repair.
4. Lens reviews MUST run on the task PR's heads as RL2 of the
   review-lenses spec requires, against the PR's diff with the
   prerequisite's branch.

### Requirement ES5: Land after the prerequisite

1. When the prerequisite has a verified landing, or is no longer a
   prerequisite of the task, and the task PR still targets the
   prerequisite's branch, a writing pass MUST change the PR's base to the
   destination base, once per PR.
2. A task PR whose base became the destination base MUST receive that
   base through BU1 and BU8 of the base-updates spec before landing.
3. From then on the task MUST follow the usual landing rules, including
   checks, reviews and lenses on the new head and the destination's
   `method`.
4. The task's `early` record MUST end once its PR targets the destination
   base, and the claim MUST stop counting toward `earlyClaims`.

### Requirement ES6: Never land early

1. A pass MUST NOT land, verify a landing for, or turn on auto-merge for a
   task PR whose base isn't the destination base. A writing pass MUST turn
   auto-merge off on such a PR.
2. A task PR merged into the prerequisite's branch MUST NOT count as a
   landing. The task's row MUST be `conflict`, naming both PRs, with a
   notice.
3. The gate MUST keep the task PR `pending` until it targets the
   destination base and its row allows landing.

### Requirement ES7: Hold when the prerequisite falls back

1. A pass MUST hold the early task, as IF1 to IF3 of the inflight-stop
   spec require, when its prerequisite gets a review requesting changes,
   a failed lens, a waiting steer, a stop command or a pause, when its PR
   closes unmerged, when its claim is released, or when its task is
   reopened or held.
2. A hold MUST keep the task's claim, branch, commits and PR. A stop
   request MUST carry `reason` `prerequisite` and the prerequisite's ID.
3. The hold MUST end as IF4 of the inflight-stop spec requires, once the
   worker stopped and the prerequisite is eligible again under ES2 or has
   a verified landing. The new claim MUST keep the branch and PR.
4. A task PR that GitHub closed because its base branch was deleted MUST
   leave the branch in place. The next attempt MUST open a PR from the
   same branch.
5. A hold MUST send a notice only when a person must act: the
   prerequisite's PR closed unmerged with no rebuild open, or ES6.2.

### Requirement ES8: Bounded calls

1. Every GitHub read and write MUST go through Avoozl's GitHub layer.
2. A pass MUST add at most one PR read per early task, and none for the
   prerequisite's PR, which its own row reads.
3. A pass MUST make at most one base change per task PR and one update
   request per pair of PR head and prerequisite head.

### Requirement ES9: Rebase destinations

1. A live check on a scratch repository MUST land a prerequisite PR by
   GitHub's rebase merge, then a dependent PR stacked on it as ES3 to ES5
   describe, also by rebase merge. It MUST record whether GitHub accepts
   the dependent's rebase merge, whether the base's commits after the
   prerequisite's carry only the dependent's changes with no repeated or
   empty commits, and whether the base's tree then matches the
   dependent's last head.
2. When every answer in ES9.1 is yes, a `rebase` destination MUST treat
   early start as a `squash` destination does under ES1.1 and ES1.2.
   Otherwise ES1.2 MUST keep it off, and §D2 MUST give the check's
   result.

## Design

### D1 Stack on the prerequisite's PR

The dependent's build overlaps the prerequisite's last CI run, gate pass
and merge. It builds on code that already passed review, and a PR based on
the prerequisite's branch shows only the dependent's own diff.

Only one prerequisite can be open, because a PR has one base. A stack two
deep would retarget twice and multiply the reruns when the bottom moves,
so a task that started early can't carry another early task until its PR
targets the base.

### D2 Squash keeps main linear

The prerequisite lands as one squash commit whose tree is its last head,
which held the base under the strict base rule. The dependent's branch
holds that head's commits, so merging `main` into it makes the same
changes on both sides and merges cleanly. The dependent then lands as its
own squash commit. A `merge` destination would bring the prerequisite's
original commits to `main` beside its squash, so early start never
applies to `merge`.

A `rebase` destination lands the prerequisite as new commits that carry
its patches, so merging `main` into the dependent again makes the same
changes on both sides. The dependent's branch then holds the
prerequisite's original commits and that merge commit. GitHub's rebase
merge replays the commits that `main` lacks, which includes the
prerequisite's originals, and the docs don't say whether a patch already
on `main` replays as an empty commit, a conflict or nothing
([About merge methods](https://docs.github.com/en/repositories/configuring-branches-and-merges-in-your-repository/configuring-pull-request-merges/about-merge-methods-on-github#rebasing-and-merging-your-commits)).
So ES9.1 checks it live before ES9.2 lifts the refusal.

### D3 GitHub moves the base

GitHub's docs say that when a head branch is deleted after its PR merged,
GitHub changes each open PR in the same repository that uses that branch
as its base to the merged PR's base
([Deleting a branch](https://docs.github.com/en/pull-requests/collaborating-with-pull-requests/proposing-changes-to-your-work-with-pull-requests/creating-and-deleting-branches-within-your-repository#deleting-a-branch)).
That needs the repository's automatic branch deletion. When the branch
stays, the pass sets the base with `PATCH pulls/{number}` and `base`
([Update a pull request](https://docs.github.com/en/rest/pulls/pulls#update-a-pull-request)).
Either change fires `pull_request` `edited`, which the gate's hop
workflow already handles. The same docs say that deleting a branch before
its PR merged closes the PRs that use it, which ES7.4 covers.

### D4 Start on no failure, then hold on a failure

A pass asks for a lens only once every other required check passed on
the head, so a start that needed passing lenses could never overlap the
prerequisite's first CI run. ES2.2 needs no failure instead of every
pass: a pending or unrequested lens is the same bet as a pending check.
ES7.1 holds the dependent when that lens fails or asks for changes, so
the bet costs at most the dependent's work so far.

A head move resets its lens statuses, so a strict check on every pass would
drop the dependent whenever the prerequisite takes a branch update. The
pass checks ES2 once, at the claim. After that only a signal that the
prerequisite's code will change holds the dependent: a review or lens
asking for changes, a steer, a stop or a closed PR. A failed check usually
means a small fix, so the dependent keeps building and only its updates
wait.

A destination with `landing: human` can start early too. A person can
merge a stacked PR only into the prerequisite's branch, and ES6.2 turns
that merge into a `conflict` row with no landing. ES6.1 and ES6.3 keep the
pass and the gate from landing it, so a person merges it only after its
base becomes the destination base. The prerequisite's own row waits on
that person as `human-merge`, which ES2.2 allows.

### D5 Reviews run twice

Lens statuses belong to a head, so the worker can fix findings on stacked
heads while the prerequisite waits. The head that merges `main` after the
retarget is new, so its lenses and approvals run again on the same diff,
with earlier verdicts carried as LH1 of the lens-history spec requires.

### D6 On by default, two at a time

Early start shortens an epic wherever tasks squash, so it is on by
default there. It spends CI on every stacked head and again after the
retarget, and a repository whose CI runs only on PRs into `main` gets no
checks on a stacked PR, so such a repository sets `earlyStart` to
`false`. A `merge` destination, and a `rebase` one until ES9.2 allows it,
leaves it off without an error, since it never set it. Two early claims
bound the runs lost when a prerequisite falls back.

### D7 Calls per pass

| Read or write | Calls |
| --- | --- |
| Early task PR | 0 or 1 read |
| Update branch | 1 per head pair |
| Base change | 1 per PR |
| Auto-merge off | 1 per stacked PR with it on |

### D8 Test plan

Each case runs a pass over an isolated fixture with a fake GitHub, a fake
host and a compiled plan, as the existing epic tests do.

| Case | Expected |
| --- | --- |
| Prerequisite approved, waits on CI | early claim, start at its head |
| CI and lens pending, nothing failed | early claim |
| Early claim, then the lens fails | hold, one `stop` |
| Two open, stacked | waits, no claim |
| `landing: human` on both | early claim, stacked row `early` |
| Manual, paused | waits, no claim |
| `earlyClaims` reached | ready, `Claim on the next bounded pass` |
| `earlyStart: true` with `merge` | policy error |
| `merge` with `earlyStart` unset | waits, one setup note |
| Child spec's first task | early on the parent's task |
| Stacked PR | row `early`, gate `pending [pass: early]` |
| Prerequisite head moves, green | one update-branch call |
| Prerequisite check failed | no update, no stop |
| Prerequisite lens asks changes | hold, one `stop` |
| Prerequisite lands, branch deleted | base `main`, then BU1 update |
| Prerequisite lands, branch kept | one base change |
| Stacked PR merged by a person | row `conflict`, no landing |
| Prerequisite PR closed unmerged | hold, notice |
| `earlyStart` unset with `rebase`, ES9.1 passed | early claim |

## Tasks

- [x] `es-work` Start dependent tasks early (**PARALLEL**)
  - [x] `es-docs` Document early start [ES1.1, ES1.2, ES1.3, ES2.1, ES3.3, ES5.1, ES7.1] (§D1, §D2, §D3, §D6)
    - `docs/github-workflow.md` describes `earlyStart` and `earlyClaims`,
      when a task starts early, the stacked PR, the retarget and the hold.
    - `docs/external-runner.md` lists the assignment's `early` field and
      says the worker opens its PR into the prerequisite's branch.
  - [x] `es-code` Build early start
    - [x] `es-eligible` Decide which tasks can start early [ES1.1, ES1.2, ES1.3, ES1.4, ES2.1, ES2.2, ES2.3, ES2.4, ES2.5, ES2.6] (§D1, §D4, §D6, §D8)
      - `earlyStart` defaults to off, a `tasks` override sets it, and
        `earlyStart` on a `merge` destination fails to load.
      - With one unlanded prerequisite whose PR waits only on CI, the
        dependent shows as eligible on a read-only and a writing pass.
      - A pending lens, two unlanded prerequisites, a prerequisite PR
        into another task's branch, `landing: human`, a manual task and a
        paused spec each leave the task waiting on `prerequisites`.
      - A child spec's first task can be eligible on the parent's task.
      - Eligibility stops at `earlyClaims`.
    - [x] `es-start` Claim early and hold the stacked PR [ES3.1, ES3.2, ES3.3, ES3.4, ES3.5, ES6.1, ES6.2, ES6.3, ES8.1, ES8.2] (§D1, §D7, §D8)
      - An eligible task is claimed with `start` at the prerequisite's
        head, and its assignment carries `early`.
      - A PR from the task branch into the prerequisite's branch binds to
        the task, with row `early`, and the gate posts `pending` with
        `[pass: early]`.
      - A stacked PR gets no landing, no auto-merge, and auto-merge off
        when a person turned it on.
      - A stacked PR merged into the prerequisite's branch gives a
        `conflict` row naming both PRs and no landing.
    - [x] `es-after` Follow the prerequisite (**PARALLEL**)
      - [x] `es-follow` Merge the prerequisite's new heads [ES4.1, ES4.2, ES4.3, ES4.4, ES8.3] (§D4, §D5, §D8)
        - A prerequisite head with green checks gives one update-branch
          call on the stacked PR, and a second pass on the same heads
          makes none.
        - A conflict sends one conflict round, and one that isn't
          clear-cut shows `conflict`.
        - A failed check on the prerequisite gives no update and no stop.
        - Lens reviews are requested for the stacked head.
      - [x] `es-land` Retarget and land after the prerequisite [ES5.1, ES5.2, ES5.3, ES5.4, ES8.3] (§D2, §D3, §D5, §D8)
        - After the prerequisite lands and GitHub moved the base, the
          next pass merges `main` into the task branch through BU1.
        - When the prerequisite's branch stays, one base change moves the
          PR to `main`, and a second pass makes none.
        - The task lands by squash after checks and lenses pass on the
          head that holds `main`, and stops counting as early.
      - [x] `es-hold` Hold an early task when its prerequisite falls back [ES7.1, ES7.2, ES7.3, ES7.4, ES7.5] (§D4, §D8)
        - A changes-requested review, a failed lens, a steer, a stop or
          a pause on the prerequisite holds the task with one `stop`.
        - The hold keeps the branch and PR, and ends on a fresh claim
          once the prerequisite is eligible again or lands.
        - A stacked PR GitHub closed leaves its branch, and the next
          attempt opens a PR from it.
        - Only a prerequisite PR closed unmerged with no rebuild sends a
          notice.

- [ ] `es-reach` Start early in more cases (**PARALLEL**)
  - [ ] `es-wider` Start during lenses and on human landing [ES2.2, ES2.3] (§D4, §D8)
    - A prerequisite with `missing: ["test", "avoozl/lens/adversarial"]`
      and nothing failed gives the dependent an early claim on a
      read-only and a writing pass.
    - After that claim, a failed lens on the prerequisite holds the
      dependent with one `stop`.
    - With `landing: human` on both destinations, the dependent gets an
      early claim on a prerequisite whose row is `human-merge`, and the
      stacked PR's row is `early`.
    - A failed lens or a review requesting changes on the prerequisite
      still leaves the dependent waiting on `prerequisites`.
    - `docs/github-workflow.md` says a pending or unrequested lens and
      `landing: human` don't stop an early start.
  - [ ] `es-rebase-work` Allow early start on rebase destinations
    - [ ] `es-rebase-proof` Check a stacked rebase landing live [ES9.1] (§D2)
      - `scripts/rebase-stack-proof.ts` runs the ES9.1 check on a scratch
        repository named by a flag, using the PR flow of ES3 to ES5.
      - The PR body names the scratch repository, shows the base's log
        after each landing and answers each question in ES9.1.
    - [ ] `es-rebase` Lift or keep the squash-only rule [ES1.2, ES9.2] (§D2, §D6, §D8)
      - When the proof answered yes to every question, a `rebase`
        destination defaults `earlyStart` to on, accepts
        `earlyStart: true`, and its dependent gets an early claim.
      - Otherwise the refusal stays, and §D2 gives the proof's result.
      - `docs/github-workflow.md` names the methods early start applies
        to.
