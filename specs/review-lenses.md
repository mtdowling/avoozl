---
repo: self
category: Delivery
---

# Review lenses

A lens is an agent review with a named focus. A team can require lenses on
task PRs. Each lens reviews the current head in a session other than the
writer's, and its result gates landing like a required check.

```json
{
  "lenses": {
    "conventions": {
      "brief": "review/conventions.md"
    },
    "correctness": {
      "brief": "review/correctness.md"
    }
  },
  "repositories": {
    "sdk": {
      "repository": "example/widget-sdk",
      "base": "main",
      "checks": [
        "test"
      ],
      "lenses": [
        "conventions",
        "correctness"
      ]
    }
  }
}
```

Here a task PR lands once `test` passes, both lenses approve its head and
its human review is done.

## Requirements

Today only GitHub approvals count, and the `avoozl-review` skill posts
comments that never count. A team that wants focused agent reviews of every
head has to run them outside Avoozl, with no record of which head each one
covered or who wrote it.

### Requirement RL1: Configure lenses

1. The tracker policy SHALL accept `lenses`, mapping a lens ID (letters,
   digits and hyphens) to a `brief` path in the tracker.
2. A destination or `tasks.<id>` SHALL accept a `lenses` list. A task's
   list SHALL replace its destination's.
3. Parsing SHALL reject an unknown or malformed lens ID.
4. Each lens SHALL add the required status `avoozl/lens/<id>` to the task's
   checks.
5. Lenses SHALL NOT count toward `reviews` or `reviewRoles`.

### Requirement RL2: Request reviews

1. `avoozl advance --json` SHALL return a `reviews` entry for each lens a
   task still needs on its open, non-draft PR head, once the head's other
   required checks pass.
2. Each entry SHALL give the review `attempt` ID, task, lens, brief text at
   the epic's approved commit, PR URL, head SHA, the writer's login and
   session, and the lens's earlier reviews of the task.
3. A pass SHALL journal each request and return the same attempt until a
   result arrives or the head changes.
4. A request without a result after 20 minutes SHALL show a
   `dispatch-unknown` row naming the lens and head.
5. An external runner SHALL receive operation `review`. A `failed` reply
   SHALL show a `configuration` row.

### Requirement RL3: Report a result

1. `avoozl review TASK --lens ID --head SHA --verdict approve|changes
   --body FILE --session SESSION` SHALL post the body as a comment review
   and set `avoozl/lens/<id>` on the head to `success` or `failure`, linked
   to that review.
2. It SHALL refuse the writer's session, a session that already reported a
   different lens or an earlier head of the task, a stale head and a lens
   the task doesn't need.
3. It SHALL journal the session, verdict, review URL and time.

### Requirement RL4: Verify results

1. A lens SHALL count only when its status is `success` and the journal
   holds a matching result from RL3.
2. On an unattended tracker, only statuses the `runner` created SHALL count.
3. The verified artifact SHALL list each lens's head, verdict, session and
   review URL under `lenses`.
4. Automatic landing SHALL require branch protection to require every lens
   status, and SHALL show `configuration` otherwise.

### Requirement RL5: Repair and wait

1. A `failure` SHALL put the task in `repair` with a `feedback.sources`
   entry of `kind: "lens"` naming the lens, head and review URL.
2. A new head SHALL need a fresh result from every lens.
3. While results are pending, the row SHALL have phase `lens-review`, owner
   `driver` and the pending lenses in its next action.

## Design

### D1 Lenses as statuses

A commit status already flows through `GitHub.pull` (`src/github.ts`): it
binds to the head, shows as missing or failed and feeds repair. The journal
entry is what makes a status count, because a status alone can't show that
someone other than the writer reviewed the head.

### D2 Requests

`runPass` builds `reviews` from the PRs it already observes. Requests wait
for the other checks because a failing check means a new head, which
discards the review. The attempt ID is `<task attempt>/lens/<lens>/<head>`,
so the driver can match a repeated request to a running reviewer.

### D3 Driver and runner

The driver skill gives each entry to a new subagent, never the writer. The
subagent reads the diff, checks the earlier findings, writes its own and
runs `avoozl review`. It never pushes or approves. `externalWorker`
(`src/host.ts`) adds `review` with the same JSON contract.

### D4 Limits

On a laptop, the writer and reviewers share one GitHub login, so only the
recorded sessions show that a different session reviewed each head. Teams
that need stronger proof can keep a human review alongside the lenses.

## Tasks

- [ ] `lens-policy` Parse lens settings and add their statuses to task checks [RL1.1, RL1.2, RL1.3, RL1.4, RL1.5] (§D1)
  - A task verifies only when `test` and both lens statuses succeed.
  - A task-level list replaces the destination's.
  - Unknown and malformed lens IDs fail to parse.
  - A lens success doesn't satisfy `reviews: 1`.
- [ ] `lens-requests` Return and journal review requests from advance [RL2.1, RL2.2, RL2.3, RL2.4, RL5.3] (§D2)
  - Entries appear once the other checks pass, with every RL2.2 field, and
    never for a draft.
  - A repeated pass on the same head returns the same attempt IDs.
  - A request unanswered for 20 minutes shows `dispatch-unknown`.
  - A waiting row shows `lens-review` and the pending lenses.
- [ ] `lens-report` Add the review command [RL3.1, RL3.2, RL3.3]
  - `avoozl review` posts a comment review and a linked status.
  - Each RL3.2 refusal has its own message.
  - The journal holds the result.
- [ ] `lens-verify` Count journaled results and repair from failures [RL4.1, RL4.2, RL4.3, RL4.4, RL5.1, RL5.2] (§D1)
  - A success with no journal entry, or from a non-runner on an unattended
    tracker, doesn't count.
  - A failure sends the task to `repair` with a `lens` source.
  - After a repair push, both lenses run again with the earlier reviews
    listed.
  - The artifact lists both results.
  - Automatic landing without the lens statuses in branch protection shows
    `configuration`.
- [ ] `lens-hosts` Dispatch reviews from the driver and external runners [RL2.5] (§D3, §D4)
  - The runner receives `review` requests in the documented shape.
  - The driver skill hands each entry to a new subagent that isn't the
    writer.
  - `docs/github-workflow.md` and `docs/external-runner.md` cover lens
    policy, results, repair and the D4 limits.
