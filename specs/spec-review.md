---
repo: self
category: Delivery
---

# Review generated specs

An authoring task writes a linked spec in its PR, and merging that PR
approves the spec. This spec makes every such PR wait for a person's
review, even when the tracker lands routine work automatically.

```json
{
  "specsPath": "specs",
  "specReviews": 1,
  "specReviewers": [
    "plan-owner"
  ],
  "repositories": {
    "sdk": {
      "repository": "example/widget-sdk",
      "base": "main",
      "checks": [
        "test"
      ],
      "reviews": 0,
      "landing": "auto"
    }
  }
}
```

Here `avoozl advance` lands implementation PRs on green checks, but an
authoring PR lands only when `plan-owner` approves its head or merges it.

## Requirements

Today the authoring task's own `reviews` and `landing` decide whether
anyone reads the spec it writes. With `reviews: 0` or `landing: "auto"`, an
agent-written spec can land and start running unread. A bot account with
write access can also count as the reviewer.

### Requirement SR1: Find authoring tasks

1. `avoozl validate --json` MUST list, as `authors` on each leaf, the specs
   its title links. A leaf with a nonempty `authors` is an authoring task.
2. The task's assignment MUST carry the same `authors`.
3. A link that cites prose rather than a task file MUST NOT count.

### Requirement SR2: Require a human spec review

1. The tracker policy MUST accept `specReviews`, at least 1 (default 1),
   and `specReviewers`, a list of logins (default empty).
2. An authoring task MUST land only with `specReviews` spec reviews, on
   top of the destination's `reviews` and `reviewRoles`.
3. A spec reviewer MUST be a `User` account with write access other than
   the `runner`, and MUST be in `specReviewers` when that list is set.
4. An approval of the merged head from a spec reviewer other than the PR
   author MUST count as one spec review.
5. A spec reviewer who merges the PR MUST count as one spec review, even as
   its author.
6. `tasks.<id>.specReviews` MAY change the count for one task, including to
   0. Other settings MUST NOT lower it.
7. Automatic landing and `--land` MUST wait for the spec reviews, because a
   merge by the runner never counts.
8. An authoring PR merged without its spec reviews MUST show a `conflict`
   row, and the linked spec's tasks MUST keep waiting.

### Requirement SR3: Show the wait

1. While spec reviews are missing, the task's row MUST have phase
   `human-review`, with the `specReviewers` as owner (or `spec reviewers`
   when the list is empty).
2. The next action MUST name the spec and the PR, such as `Review the
   generated spec runtime in https://github.com/...`.
3. The verified artifact MUST list each counted spec review under
   `reviews[]` with `role: "spec"`.

### Requirement SR4: Reject an unusable policy

1. Parsing MUST reject a top-level `specReviews` below 1 with `specReviews
   must be at least 1. Lower it for a single task under tasks.`
2. Parsing MUST reject a `specReviewers` list too short to meet the largest
   spec review count.
3. `avoozl validate` MUST report `policy.spec-reviewers` when a spec
   reviewer is the `runner`.

## Design

### D1 Authoring detection

`specGroupTargets` (`src/spec/order.ts`) resolves title links but ignores
leaves with acceptance bullets. Split out the link resolution so callers
decide what a link means: a group or bulletless leaf includes the spec, and
a leaf with bullets authors it.

### D2 Counting spec reviews

`GitHub.manualSigner` (`src/github.ts`) already accepts a human who merges
a PR or approves its head. Spec reviews use the same rule and count each
eligible login once. Before the merge, `GitHub.pull` counts approvals, so
automatic landing waits. After the merge, it also counts the merger, so a
spec reviewer's own merge verifies. Final integration PRs pass a count of
0. `verified(pull)` in `src/pass.ts` already gates landing and receipts on
`reviewed`, so SR2.7 and SR2.8 follow.

## Tasks

- [ ] `sr-authors` Report the specs each authoring task writes [SR1.1, SR1.2, SR1.3] (§D1)
  - A leaf with an acceptance bullet that links `runtime.md` reports
    `authors: ["runtime"]` in `validate` and in its assignment.
  - A group or bulletless leaf linking the same file reports no `authors`.
  - A link to `runtime/notes.md`, when `runtime/checks.md` holds the tasks,
    reports no `authors`.
- [ ] `sr-policy` Parse and check the spec review settings [SR2.1, SR2.6, SR4.1, SR4.2, SR4.3]
  - Omitted settings resolve to 1 and an empty list.
  - A top-level 0 fails with the SR4.1 message, and a per-task 0 parses.
  - Two required reviews with one listed reviewer fail to parse.
  - `validate` reports `policy.spec-reviewers` for the runner login.
- [ ] `sr-gate` Hold authoring PRs for a human spec review [SR2.2, SR2.3, SR2.4, SR2.5, SR2.7, SR2.8, SR3.1, SR3.2, SR3.3] (§D2)
  - With `reviews: 0` and `landing: "auto"`, `advance --land '*'` leaves an
    authoring PR open until an eligible human approves its head.
  - A spec reviewer who merges the PR without approving it, including its
    author, verifies the landing.
  - Approvals from a bot, the runner, the author, an unlisted login or an
    earlier head do not count.
  - The waiting row shows the SR3 owner and next action.
  - A merge by the runner or an unlisted login without spec reviews shows
    `conflict`, and no child task is assigned.
  - The artifact lists the counted review with `role: "spec"`.
- [ ] `sr-docs` Document spec reviews [SR2.1, SR2.5, SR2.6, SR3.1]
  - `docs/github-workflow.md` covers `specReviews`, `specReviewers` and the
    per-task override.
  - `docs/task-format.md` says an authoring PR needs a human spec review,
    and that a spec reviewer can give it by merging.
  - The driver skill's **Draft a spec** section requests the spec reviewers
    on an authoring PR.
