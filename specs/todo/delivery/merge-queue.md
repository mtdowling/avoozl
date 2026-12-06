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
3. A pass MUST NOT set `jump`, and MUST make at most one queue request
   per head.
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
   or closed, and at most one dequeue per PR head.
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
rebuilds every group behind it, so Avoozl never sets it.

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
stacked PR above the bottom gets no update under SK4.4 either way.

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

### D8 Order

The proof runs first, since GitHub's answers set several details here.
The code needs the queue rule read first. Adding and removing touch the
same landing code in `src/pass.ts`, so they run in order; the gate and
verification run beside them. Nupp's queue goes on last, after its
workflows run on `merge_group` and after a release carries this code to
its runner, so no Nupp PR waits on a queue nothing feeds. The longest
chain, `mq-proof`, `mq-read`, `mq-land`, `mq-hold`, `mq-release`,
`mq-nupp-on`, is six long for that reason.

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
