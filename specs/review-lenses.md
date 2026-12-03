---
repo: self
category: Delivery
---

# Review lenses

A lens is an agent review with a named focus that reports a required
status check. Avoozl asks the driver to run each lens on a task PR's
current head, and a failing lens goes back to the writer like a failing
check.

```json
{
  "lenses": {
    "conventions": "review/conventions.md",
    "correctness": "review/correctness.md"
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

Here a task PR needs `test`, `avoozl/lens/conventions` and
`avoozl/lens/correctness` to pass on its head. A team that runs a review
agent in CI can list that job under `checks` instead.

## Requirements

Today the `avoozl-review` skill posts comments that never gate a landing,
and nothing tells the driver which heads still need a review.

### Requirement RL1: Configure lenses

1. The tracker policy MUST accept `lenses`, mapping a lens ID to the path
   of its brief in the tracker.
2. A destination or `tasks.<id>` MUST accept a `lenses` list. A task's list
   MUST replace its destination's.
3. Each lens MUST add the required check `avoozl/lens/<id>`.

### Requirement RL2: Request lens reviews

1. `avoozl advance --json` MUST return a `reviews` entry for each lens with
   no status on an open, non-draft task PR head whose other checks passed.
2. Each entry MUST give the ID `<task>/<lens>/<head>`, the brief text, the
   PR URL, the head SHA, and the writer's login and session when it has
   one.
3. A lens with a `pending` status MUST NOT be requested again until the
   status is 30 minutes old.
4. An external runner MUST receive each entry as operation `review`.

### Requirement RL3: Report a lens result

1. `avoozl review TASK --lens ID --head SHA --start` MUST set the lens
   status to `pending`.
2. `avoozl review TASK --lens ID --head SHA --verdict approve|changes --body
   FILE` MUST post the body as a comment review and set the lens status to
   `success` or `failure`, linked to that review.

## Design

### D1 Lenses are checks

A lens result is a commit status, so the existing check handling binds it
to the head, lists it as missing or failed and sends a failure to `repair`
with its link. A new head has no lens statuses, so every lens runs again
without extra rules.

### D2 Independence

The driver skill gives each entry to a new subagent, never the writer, and
the entry names the writer's login and session so the host can check.
Avoozl doesn't try to prove independence. A team that needs proof keeps a
human review in `reviews`.

## Tasks

- [x] `lens-policy` Parse lenses and require their checks [RL1.1, RL1.2, RL1.3] (§D1)
  - A task verifies only when `test` and both lens statuses succeed.
  - A task-level list replaces the destination's.
  - A `failure` lens status sends the task to `repair` with the review link.
- [x] `lens-requests` Return lens review requests from advance [RL2.1, RL2.2, RL2.3, RL2.4]
  - Entries appear once the other checks pass, and never for a draft.
  - A pending status suppresses its entry for 30 minutes.
  - An external runner receives `review` with the entry.
- [ ] `lens-report` Add the review command [RL3.1, RL3.2]
  - `--start` sets `pending`, and `--verdict` posts a comment review and a
    linked `success` or `failure` status.
- [ ] `lens-docs` Document lenses and their dispatch [RL1.1, RL2.1] (§D2)
  - The driver skill hands each entry to a new subagent that isn't the
    writer and that runs `avoozl review`.
  - `docs/github-workflow.md` and `docs/external-runner.md` cover lens
    policy, requests and results.
