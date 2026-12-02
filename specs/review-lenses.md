---
repo: self
category: Delivery
---

# Review lenses

A team can require agent reviews with a named focus on every task PR. Each
lens reviews the current head in a session other than the writer's and
reports a commit status that gates the landing like any other check.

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

With this policy, a task PR in `example/widget-sdk` lands only after `test`
passes, both lenses approve its head and its human review is satisfied.

## Requirements

Today Avoozl counts GitHub approvals from accounts with write access, and
the `avoozl-review` skill leaves comment-only reviews that never count. A
team that wants every head reviewed for specific concerns by an agent
independent of the writer has to run that outside Avoozl, with no record of
which head each review covered.

### Requirement RL1: Configure lenses

1. The tracker policy SHALL accept `lenses`, a map from a lens ID to an
   object with `brief`, a path relative to the tracker root.
2. A destination and `tasks.<id>` SHALL accept `lenses`, a list of lens IDs.
   A task's list SHALL replace its destination's list.
3. Policy parsing SHALL reject an unknown lens ID and a lens ID outside
   letters, digits and hyphens.
4. Each lens SHALL add the required status context `avoozl/lens/<id>` to
   the task's checks for verification and landing.
5. Lenses SHALL add to the destination's `reviews` and `reviewRoles`. They
   SHALL NOT count as GitHub approvals.

### Requirement RL2: Request lens reviews

1. `avoozl advance --json` SHALL return `reviews`, with one entry for each
   lens a task needs on an open, non-draft PR head whose other required
   checks succeeded and that has no lens result.
2. Each entry SHALL give the review `attempt` ID, task ID, lens ID, brief
   text read from the tracker at the epic's approved commit, PR URL and
   head SHA. It SHALL also give the writer's login and session, and the URLs
   of that lens's earlier reviews of the task.
3. A pass SHALL record each requested review in the epic journal with its
   attempt, task, lens and head, and SHALL return the same attempt until a
   result arrives or the head changes.
4. A requested review with no result after 20 minutes SHALL produce a
   `dispatch-unknown` row naming the lens and head.
5. An external runner SHALL receive operation `review` with the entry under
   `review`, and SHALL reply with the existing result states. A `failed`
   reply to an unknown operation SHALL produce a `configuration` row.

### Requirement RL3: Report a lens result

1. `avoozl review TASK --lens ID --head SHA --verdict approve|changes
   --body FILE --session SESSION` SHALL post a comment-only PR review with
   the body, then set `avoozl/lens/<id>` on the head to `success` or
   `failure` with the review URL as its target.
2. The command SHALL refuse a session equal to the writer's recorded
   session.
3. It SHALL refuse a session that reported another lens on the same head or
   the same lens on an earlier head of the task.
4. It SHALL refuse a head other than the PR's current head and a lens the
   task does not need.
5. It SHALL record the result in the journal with its session, verdict,
   review URL and time.

### Requirement RL4: Verify lens results

1. A lens SHALL count on a head only when its status is `success`, the
   journal holds a matching result and that result's session meets RL3.2
   and RL3.3.
2. For an unattended tracker, a lens status SHALL count only when the
   `runner` login created it.
3. The verified artifact SHALL record each lens with its head, verdict,
   session and review URL under `lenses`.
4. Automatic landing SHALL require the destination's branch protection or
   ruleset to require every lens context. Otherwise the row SHALL report
   `configuration`.

### Requirement RL5: Repair from a lens

1. A `failure` lens status SHALL put the task in `repair` with a
   `feedback.sources` entry of `kind` `lens`, its lens ID, head and review
   URL.
2. A new head SHALL need fresh results from every lens. Its review entries
   SHALL list the earlier reviews so the reviewer can check each prior
   finding.
3. While a task waits for lens results, its row SHALL have phase
   `lens-review` with owner `driver` and the pending lens IDs in its next
   action.

## Design

### D1 Lenses as status contexts

A lens result is a commit status, so the existing check path in
`GitHub.pull` (`src/github.ts`) reads it, binds it to the head, reports it
in `missing` or `failed` and feeds repair. `policy.ts` resolves each task's
lens list and appends `avoozl/lens/<id>` to its checks. The journal record
is what makes a status count. It ties the result to a session that differs
from the writer's, which a commit status cannot show on its own.

### D2 Requests in the pass

`runPass` builds `reviews` next to `assignments` from the open PRs it
already observes. Requests wait for the other required checks because a
failing check produces a new head, which discards any review of the old
one. The attempt ID is `<task attempt>/lens/<lens>/<head>`, so a repeated
pass returns the same ID and the driver can match it to a running reviewer.

### D3 Driver and runner

The driver skill hands each `reviews` entry to a new subagent, never to the
task's writer, and gives it the brief, the PR and the earlier review URLs.
The subagent reads the diff, writes its findings and runs `avoozl review`.
It never pushes or approves. `externalWorker` (`src/host.ts`) adds the
`review` operation with the same JSON contract.

### D4 Independence limits

On a laptop the writer and its reviewers share one GitHub login, so only the
recorded sessions show that a different session reviewed each head. An
unattended tracker narrows the status creator to the runner login (RL4.2).
A team that needs proof beyond its own host can keep a human review in
`reviews` alongside the lenses.

## Tasks

- [ ] `lens-policy` Parse lens settings and add their contexts to task checks [RL1.1, RL1.2, RL1.3, RL1.4, RL1.5] (§D1)
  - A destination with two lenses verifies a task only when `test` and both
    `avoozl/lens/<id>` contexts succeed on the head.
  - A task-level `lenses` list replaces the destination's list.
  - An unknown lens ID and an ID containing `/` fail to parse.
  - A lens success does not satisfy `reviews: 1`.
- [ ] `lens-requests` Return and journal lens review requests from advance [RL2.1, RL2.2, RL2.3, RL2.4, RL5.3] (§D2)
  - `advance --json` returns one `reviews` entry per needed lens once the
    head's other required checks pass, and none for a draft PR.
  - Each entry carries the RL2.2 fields, with the brief read at the
    approved commit.
  - A second pass on the same head returns the same attempt IDs.
  - A request with no result after 20 minutes yields `dispatch-unknown`.
  - A waiting task's row has phase `lens-review` listing the pending lenses.
- [ ] `lens-report` Add the review command that posts and records a lens result [RL3.1, RL3.2, RL3.3, RL3.4, RL3.5]
  - `avoozl review` posts a comment review and a `success` or `failure`
    status linked to it.
  - It refuses the writer's session, a session reused across lenses or
    heads, a stale head and an unneeded lens, each with a distinct message.
  - The journal holds the result with its session, verdict, URL and time.
- [ ] `lens-verify` Count only journaled lens results and repair from failures [RL4.1, RL4.2, RL4.3, RL4.4, RL5.1, RL5.2] (§D1)
  - A `success` status with no journal result, or one set by a login other
    than the runner on an unattended tracker, leaves the lens missing.
  - A `failure` status sends the task to `repair` with a `lens` feedback
    source.
  - After a repair push, the new head needs both lenses again and the
    entries list the earlier review URLs.
  - The verified artifact lists both lens results.
  - Automatic landing without the lens contexts in branch protection
    reports `configuration`.
- [ ] `lens-hosts` Dispatch lens reviews from the driver and external runners [RL2.5] (§D3, §D4)
  - The external runner receives `review` requests in the documented JSON
    shape, and a `failed` reply yields a `configuration` row.
  - The driver skill tells the driver to give each review entry to a new
    subagent that is not the writer and that runs `avoozl review`.
  - `docs/github-workflow.md` and `docs/external-runner.md` describe lens
    policy, results, repair and the D4 limits.
