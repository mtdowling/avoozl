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
      "base": "pe-integration",
      "checks": [
        "required-ci"
      ]
    }
  },
  "integrations": {
    "pe": {
      "base": "core-dev",
      "every": 5
    }
  }
}
```

```text
core-dev moves to 9c1e2f0, which pe-integration lacks
  -> one sync PR core-dev -> pe-integration, landed by a merge commit
  -> task PRs into pe-integration build on the new core-dev code
5 tasks verify on pe-integration since the last round
  -> pass pushes avoozl-final/pe-compiler/pe/1 at the pe-integration head
  -> round PR #80 into core-dev, verified like a task PR's landing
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
   base head, a writing pass MUST keep one open sync PR whose head is the
   final base branch and whose base is the integration branch, titled
   `Sync <final base> into <integration branch>`. It MUST reuse an open
   sync PR and open at most one per integration.
2. The pass MUST merge the sync PR with `merge_method` `merge` and `sha`
   set to the final base head it read, once GitHub reports that the PR
   merges cleanly, whatever the `method` of the destination or the
   integration. No pass MUST rebase, squash or force push the integration
   branch.
3. The sync PR MUST NOT wait for the destination's checks, lenses or
   reviews, and MUST get no worker, repair or review round.
4. With the destination's `landing` set to `human`, no pass MUST merge the
   sync PR. Its row MUST be `human-merge`, naming the PR.
5. The pass's `waits` MUST hold one row `sync/<key>` while a sync PR is
   open. A sync PR that doesn't merge cleanly MUST make it `conflict`,
   owned by the owner, naming the PR, the integration head and the final
   base head, and no pass MUST write to that PR until one of those heads
   changes. A merge GitHub refuses MUST make it `configuration` with
   GitHub's message.
6. No pass MUST open or merge a sync PR while the integration's head is
   frozen for a final PR without `every`, as `advance` freezes it once
   implementation lands.
7. A shadow integration MUST get no sync PR.

### Requirement SI5: Land an integration in rounds

1. `integrations.<key>.every` MUST be a positive integer when set, and a
   policy with any other value MUST fail to load. Unset, the integration
   MUST keep one final PR after every task lands. A policy MUST fail to
   load when `every` is set on a shadow integration or on an integration
   whose `method` is `rebase`.
2. With `every` set, a writing pass MUST start a round when at least
   `every` tasks have verified landings on the integration branch whose
   merge commits aren't in a verified round's head, or when every
   implementation task has a verified landing and one of those landings
   isn't in a verified round's head. The pass MUST freeze the integration
   head it read, push it without force to `avoozl-final/<epic>/<key>/<n>`,
   where `n` counts rounds from 1, and open the final PR from that branch,
   titled `Integrate <epic>, round <n>`.
3. Claims, task PRs and landings on the integration branch MUST go on
   while a round is open. A task that lands after the freeze MUST join the
   next round.
4. A round's PR MUST verify as SI3 and SI6 say, against its frozen head
   and the tasks whose merge commits that head contains. Its body MUST
   list those task PRs only with `shareTaskText`.
5. A verified round MUST be recorded on the epic's state with its number,
   frozen head and receipt, and the next writing pass MUST drop the
   round's freeze. The integration's final landing, which
   `publicationTask` and the epic's close wait for, MUST be the verified
   round whose head contains every implementation task's merge commit.
6. An integration with `every` MUST freeze, open and verify its rounds on
   its own. The frozen set that `advance` keeps across the other
   integrations MUST NOT include it.
7. A round's PR closed without a merge MUST make the integration's row
   `conflict`, naming the PR. A push GitHub refuses MUST make it
   `configuration` with GitHub's message.

### Requirement SI6: Verify a final PR like a task PR

1. A pass MUST verify a merged final PR, before it judges the PR's open
   head, through the landing verification a task PR gets. On
   `landing: human`, a person's merge MUST verify as that person's
   acceptance, naming the merger and what was unmet. On a queue base it
   MUST verify as MQ24 of the merge-queue spec says.
2. The descent check of that verification MUST use the claim start of the
   integration's first task, the start the final PR lookup already uses.
   SI3.1 MUST still hold, and a shadow's merge MUST still pass SI3.2.
3. Off a queue base, `integrations.<key>.method` MUST set how the pass
   merges the final PR, and it MUST default to the destination's
   `method`. On a queue base, the queue's rule sets it, as MQ24 says.
4. The final PR's receipt MUST name the merger and what was unmet for a
   person's merge, and the queued commit for a queue merge, as a task
   receipt does.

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

A sync PR uses the final base branch itself as its head, so the pass
pushes nothing and the PR follows the final base as it moves. GitHub
opens a PR between two branches of one repository with `POST
repos/{repo}/pulls`, and `PUT repos/{repo}/pulls/{number}/merge` takes
`merge_method` and a `sha` the head must match, answering 409 when the
head moved
([pull requests REST](https://docs.github.com/en/rest/pulls/pulls#merge-a-pull-request)).
The pass reads `mergeable` from the PR read it already makes.

A merge commit keeps the final base's commits as ancestors of the
integration branch. Task receipts stay valid, since each task's merge
commit is still an ancestor of the integration head. The final PR later
carries only the epic's own changes, since the final base's commits are
already on both sides. A squash would copy the final base's changes as a
new commit, and the final PR would then carry them again.

The sync PR waits for no checks. Its head is a commit already on the
final base, so a check GitHub reports for that SHA may be the final
base's own run, and Avoozl can't tell it from a run on the merged code.
The task PRs after the sync run their checks on the merged code, and the
final PR's checks run again on everything it lands. A rule on the
integration branch, such as a required check, still applies, since GitHub
enforces it on the merge.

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
them back as ancestors. With `squash`, the round lands as one new commit,
and the next sync merges it back into the integration branch, where the
same change already sits, so Git merges it cleanly. With `rebase`, GitHub
copies each commit with a new SHA
([about merge methods](https://docs.github.com/en/repositories/configuring-branches-and-merges-in-your-repository/configuring-pull-request-merges/about-merge-methods-on-github#rebasing-and-merging-your-commits)),
and the next round's head would again hold the original commits of
changes that already landed. GitHub doesn't document what a rebase merge
does with them, so SI5.1 refuses `rebase` with `every`. MQ27 of the
merge-queue spec asks GitHub, and its PR changes SI5.1 when the answer
allows it. A queue base sets the method from its rule, so a destination
whose queue uses `rebase`, as Nupp's `core-dev` does, needs a `merge` or
`squash` queue for rounds.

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

The merge endpoint doesn't support a merge queue (same REST page), so
on a queue base the final PR enters the queue as MQ24 says instead of
`integrate()`'s direct merge.

### D6 Order

`si-sync` comes first, since rounds move the same integration code and
need a current branch. `si-final-verify` comes next, since a round's PR
verifies through it. `si-rounds` builds last on both.

### D7 Test plan

Each case runs a pass over an isolated fixture with a fake GitHub, as the
existing tests do.

| Case | Expected |
| --- | --- |
| Final base ahead of the integration branch | one sync PR, merged with `merge` and its `sha` |
| Open sync PR, final base moved | same PR, merged at the new head |
| Sync PR conflicts | `sync/<key>` `conflict`, no write on the next pass |
| `landing: human` | sync PR open, `human-merge`, no merge |
| Frozen integration without `every` | no sync PR |
| Shadow integration | no sync PR |
| `every: 2`, two tasks verified | round 1 branch and PR at the frozen head |
| Task lands during round 1 | round 1 head unchanged, task joins round 2 |
| Round 1 verified | freeze dropped, round recorded |
| Last task verified, one task left out of rounds | final round opens |
| `every` with `rebase` or on a shadow | policy fails to load |
| Final PR merged by a person, head behind | verified, receipt names merger and `base` |
| Final PR merged by the queue | verified through MQ24 |
| Final PR off a queue base, integration `method: merge` | merged with `merge` |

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
- [ ] `si-sync` Sync an integration branch with its final base [SI4.1, SI4.2, SI4.3, SI4.4, SI4.5, SI4.6, SI4.7] (§D3, §D7)
  - With the final base ahead, a pass opens one sync PR from the final
    base branch into the integration branch and merges it with
    `merge_method` `merge` and the head it read, and a second pass opens
    no other PR.
  - A sync PR that conflicts gives `sync/<key>` `conflict` naming the PR
    and both heads, and the next pass with the same heads writes nothing.
  - `landing: human` leaves the sync PR open with `human-merge`, and a
    frozen integration without `every` and a shadow integration get no
    sync PR.
  - `docs/github-workflow.md` describes the sync PR, its merge commit and
    why it waits for no checks.
- [ ] `si-final-verify` Verify a final PR through the task landing rules [SI6.1, SI6.2, SI6.3, SI6.4] (§D5, §D7)
  - A final PR that a person merged on `landing: human` with a behind head
    verifies, and its receipt names the merger and `base` as unmet.
  - A final PR whose head misses a task's merge commit still doesn't
    verify, and a shadow's squash with a different tree still shows
    `conflict`.
  - An integration with `method: merge` over a `squash` destination
    merges its final PR with `merge`.
  - `docs/github-workflow.md` says a final PR verifies as a task PR does
    and that an integration can set its own `method`.
- [ ] `si-rounds` Land an integration in rounds [SI5.1, SI5.2, SI5.3, SI5.4, SI5.5, SI5.6, SI5.7] (§D4, §D6, §D7)
  - `integrations.pe.every` 2 parses, 0 and `2.5` fail to load, and
    `every` fails to load on a shadow or with `method: rebase`.
  - After two verified task landings, a pass pushes
    `avoozl-final/<epic>/pe/1` at the integration head without force and
    opens `Integrate <epic>, round 1` from it.
  - A task that lands while round 1 is open leaves its head unchanged and
    joins round 2, and a verified round 1 drops the freeze and is
    recorded with its number, head and receipt.
  - The epic's final landing waits for the round whose head holds every
    implementation task's merge commit.
  - `docs/github-workflow.md` gives `every`, the round branch and PR,
    and why `rebase` is refused.
