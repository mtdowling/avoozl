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
4. The package MUST ship an adversarial lens brief at
   `templates/lenses/adversarial.md`, and this repo's tracker policy MUST
   run it as lens `adversarial` on its `self` destination.
5. The brief and the driver skill MUST fail a head only on a real finding
   with evidence: an unmet acceptance line, a reproducible bug or a test
   gap that would let a bug land. Style, naming, formatting and taste
   MUST NOT fail a head.

### Requirement RL2: Request lens reviews

1. `avoozl advance --json` MUST return a `reviews` entry for each lens with
   no status on an open, non-draft task PR head whose other checks passed.
2. Each entry MUST give the ID `<task>/<lens>/<head>/<text>`, the task's
   spec and title, its acceptance lines in spec order, the brief text, the
   PR URL, the head SHA, and the writer's login and session when it has
   one.
3. A lens with a `pending` status MUST NOT be requested again until the
   status is 30 minutes old.
4. An external runner MUST receive each entry as operation `review`.
5. `<text>` MUST change when the task's title or any acceptance line
   changes, so a revised task gets a fresh review.
6. `avoozl advance` text output MUST list each entry's acceptance lines
   by number.

### Requirement RL3: Report a lens result

1. `avoozl review TASK --lens ID --head SHA --start` MUST set the lens
   status to `pending`.
2. `avoozl review TASK --lens ID --head SHA --verdict approve|changes --body
   FILE` MUST post the body as a comment review and set the lens status to
   `success` or `failure`, linked to that review.
3. The driver skill MUST have the reviewer rule `pass` or `fail` on every
   acceptance line by number, count a line it doesn't rule on as `fail`,
   and report `changes` when any line fails.

### Requirement RL4: Cap review rounds

1. A destination or `tasks.<id>` MUST accept `reviewRounds`, a whole
   number with default 3. A task's value MUST replace its destination's,
   and 0 MUST turn the cap off.
2. A review round MUST be a repair round sent to the worker whose sources
   include a failed lens or a person's requested changes. A round of only
   failed CI checks, a conflict round and a round of only steers MUST NOT
   count. The count MUST cover every head and PR of the attempt, so a new
   head MUST NOT reset it.
3. A failed lens on a later head MUST get its own round until the cap,
   instead of `repair-failed`.
4. Once an attempt has sent `reviewRounds` review rounds, a pass MUST NOT
   send another for a head that fails a lens or has requested changes.
   The row MUST be `review-cap`, owned by the driver, with the unmet
   findings in `feedback` and a notice. `avoozl/gate` MUST stay pending
   on that head, and the pass MUST turn off the PR's auto-merge.
5. A `steer` handled for the held task MUST send one more round with the
   findings, and that round MUST count.
6. `avoozl review TASK --lens ID --head SHA --verdict accept --body FILE`
   MUST post the body as a comment review and set the lens status to
   `success`, linked to it. It MUST refuse a head whose lens status isn't
   `failure`.
7. The driver skill MUST have the driver rule on a `review-cap` row:
   steer one more round, accept the verdict, split the rest into a spec
   task, or drop the task.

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

### D3 Acceptance lines

Every lens also checks the task's acceptance, so each entry carries the
parsed task's acceptance lines and the reviewer needs no spec read. The
ID ends with 12 hex digits of a SHA-256 of the title and acceptance
lines. A spec revision that changes them yields a new ID on the same
head, which the driver dispatches as a new review. The verdict body
stays free text that Avoozl posts without parsing, so the per-line rule
holds through the skill.

### D4 Adversarial lens

An adversarial reviewer tries to break the head: a case where an
acceptance line fails, behavior that breaks, a test too weak to catch a
bug, or a mishandled edge case. It approves when it finds no real
finding, so it never blocks a landing on taste. Only task PRs run lenses.
A spec or progress PR needs only its destination's checks. `avoozl/gate`
folds lens statuses into its verdict, so the ruleset keeps requiring only
the test checks and `avoozl/gate`.

### D5 Review round cap

The pass counts the attempt's stored repair rounds whose sources hold a
failed lens or a `review` source, so the count needs no new state and
survives a new head or a rebuilt PR. CI failures and conflicts are
mechanical, and a steer is the owner's own input, so none of them spends
the review budget. A held head is a pass row like any other, so the gate
reads it as pending and the pass's usual cleanup turns auto-merge off.

The driver's two moves reuse commands that already exist. A `steer`
already sends a round with the head's findings, so it grants exactly one
more. An accept is a lens verdict, so it lives in `avoozl review` and
shows on GitHub as the lens status and the ruling's comment review.

```json
{
  "repositories": {
    "sdk": {
      "repository": "example/widget-sdk",
      "base": "main",
      "checks": [
        "test"
      ],
      "lenses": [
        "adversarial"
      ],
      "reviewRounds": 3
    }
  },
  "tasks": {
    "union-generator": {
      "reviewRounds": 5
    }
  }
}
```

## Tasks

- [x] `lens-policy` Parse lenses and require their checks [RL1.1, RL1.2, RL1.3] (§D1)
  - A task verifies only when `test` and both lens statuses succeed.
  - A task-level list replaces the destination's.
  - A `failure` lens status sends the task to `repair` with the review link.
- [x] `lens-requests` Return lens review requests from advance [RL2.1, RL2.2, RL2.3, RL2.4]
  - Entries appear once the other checks pass, and never for a draft.
  - A pending status suppresses its entry for 30 minutes.
  - An external runner receives `review` with the entry.
- [x] `lens-report` Add the review command [RL3.1, RL3.2]
  - `--start` sets `pending`, and `--verdict` posts a comment review and a
    linked `success` or `failure` status.
- [x] `lens-docs` Document lenses and their dispatch [RL1.1, RL2.1] (§D2)
  - The driver skill hands each entry to a new subagent that isn't the
    writer and that runs `avoozl review`.
  - `docs/github-workflow.md` and `docs/external-runner.md` cover lens
    policy, requests and results.
- [x] `lens-adversarial` Run an adversarial lens on this repo [RL1.4, RL1.5] (§D4)
  - This repo's policy loads lens `adversarial` and requires
    `avoozl/lens/adversarial` on task PRs.
  - Its review entry carries the brief and the task's acceptance lines.
  - The driver skill and `docs/github-workflow.md` recommend the lens with
    the no-nitpick rule.
- [x] `lens-acceptance` Send acceptance lines to the reviewer [RL2.2, RL2.5, RL2.6, RL3.3] (§D3)
  - An entry carries the task's spec, title and the exact acceptance
    lines from the spec, in order.
  - A changed acceptance line changes the entry ID.
  - The driver skill has the reviewer rule on every line by number, and a
    skipped line counts as `fail`.
- [x] `lens-cap` Hold a task past its review round cap [RL4.1, RL4.2, RL4.3, RL4.4, RL4.5] (§D5)
  - The fourth failed lens under the default cap gets a `review-cap` row
    for the driver and no round, and its gate is pending.
  - CI-only and conflict rounds don't count, a task's value replaces its
    destination's, and 0 turns the cap off.
  - A steer at the cap sends one more round, and the next failed head
    holds again.
- [x] `lens-accept` Accept a failed lens verdict [RL4.6]
  - `--verdict accept` posts the ruling and sets the lens status to
    `success`, and refuses a head with no failed lens status.
- [x] `lens-cap-docs` Document the cap and the driver's ruling [RL4.7]
  - The driver skill handles `review-cap`, and
    `docs/github-workflow.md` describes `reviewRounds` and the ruling.
