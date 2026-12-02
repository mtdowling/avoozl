---
repo: self
category: Delivery
---

# Review generated specs

A task that writes a linked spec lands it in its own PR, and merging that PR
approves the spec. Every such PR SHALL earn a human review, whatever the
tracker's routine review and landing settings.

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

With this policy, `avoozl advance` lands routine implementation PRs on green
checks. A PR from an authoring task still waits for `plan-owner` to approve
its head.

## Requirements

Today `Source.approval` (`src/source.ts`) approves a spec revision when any
PR merges it into `specsBranch`. The child's tasks wait for the authoring
task's verified landing, which applies that task's `reviews` and `landing`.
A tracker that sets `reviews: 0` or `landing: "auto"` for routine work
therefore lets an agent-written spec land and run with no person reading
it. A counted review can also come from a bot account with write access.

### Requirement SR1: Find authoring tasks

1. `avoozl validate --json` SHALL report `authors` on each leaf: the names
   of the specs its title links. A leaf with a nonempty `authors` list is an
   authoring task.
2. An authoring task's assignment SHALL include the same `authors` list.
3. `validate` SHALL derive `authors` from the same link resolution that
   decides inclusion, so a link to prose (such as `runtime/notes.md` beside
   `runtime/checks.md`) does not make a leaf an authoring task.

### Requirement SR2: Require a human spec review

1. The tracker policy SHALL accept `specReviews`, a whole number of at least
   1 (default 1), and `specReviewers`, a list of logins (default empty).
2. A verified landing of an authoring task SHALL need at least
   `specReviews` approvals of the merged head, in addition to the
   destination's `reviews` and `reviewRoles`.
3. A counted spec review SHALL come from a GitHub account of type `User`
   with write access to the destination. It SHALL come from someone other
   than the PR author and the policy's `runner` login. With `specReviewers`
   set, only those logins SHALL count.
4. `tasks.<id>.specReviews` MAY set a different count for one task,
   including 0. No other setting SHALL lower the count.
5. Automatic landing SHALL merge an authoring task's PR only after its spec
   reviews are satisfied. `--land` SHALL NOT bypass them.
6. An authoring PR merged without its spec reviews SHALL produce the
   existing `conflict` row, and the linked spec's tasks SHALL keep waiting.

### Requirement SR3: Show the spec review wait

1. While an authoring task's PR awaits spec reviews, its status row SHALL
   have phase `human-review`. Its owner SHALL be the `specReviewers` logins,
   or `spec reviewers` when the list is empty.
2. Its next action SHALL name the linked spec and the PR, such as
   `Review the generated spec runtime in https://github.com/...`.
3. The verified artifact SHALL record each counted spec review under
   `reviews[]` with `role: "spec"`.

### Requirement SR4: Reject an unusable policy

1. Policy parsing SHALL reject `specReviews` below 1 at the top level, with
   the message `specReviews must be at least 1. Lower it for a single task
   under tasks.`
2. Policy parsing SHALL reject a `specReviewers` list shorter than the
   largest spec review count it must satisfy, like the existing `Too few
   eligible reviewers.` check.
3. `avoozl validate` SHALL report `policy.spec-reviewers` when a
   `specReviewers` login equals the `runner` login.

## Design

### D1 Authoring detection

`specGroupTargets` (`src/spec/order.ts`) already resolves title links but
returns nothing for a leaf with acceptance bullets. Split it so one function
resolves link targets and its callers decide what they mean. A group or a
bulletless leaf includes the target. A leaf with bullets authors it.
`parse.ts` stores the result on the leaf as `authors`, and `validate` and the
assignment copy it.

### D2 Spec review counting

`GitHub.pull` (`src/github.ts`) builds the `eligible` approval list for a
destination. Add a second filter for spec reviews: type `User`, not the
runner, and in `specReviewers` when set. `PullFact.reviewed` then also
requires `specEligible.length >= count` when the task authors a spec. The
count comes from `tasks.<id>.specReviews ?? policy.specReviews`. The
destination object passed to `pull` carries the count, so the integration
path, which has no authoring tasks, passes 0.

### D3 Landing and status

`verified(pull)` in `src/pass.ts` already gates automatic landing and
receipts on `pull.reviewed`, so SR2.5 and SR2.6 follow from D2. The
`human-review` row reads its owner from the destination today. For an
authoring task it reads `specReviewers` instead and names the spec from
`authors`.

## Tasks

- [ ] `sr-authors` Report the specs each authoring task writes [SR1.1, SR1.2, SR1.3] (§D1)
  - `avoozl validate --json` lists `authors: ["runtime"]` on a leaf that
    links `runtime.md` and has an acceptance bullet.
  - A group and a bulletless leaf that link the same file report no
    `authors`.
  - A leaf linking `runtime/notes.md` while `runtime/checks.md` holds the
    tasks reports no `authors`.
  - An authoring task's assignment JSON carries the same `authors` list.
- [ ] `sr-policy` Parse and check the spec review settings [SR2.1, SR2.4, SR4.1, SR4.2, SR4.3]
  - A policy without `specReviews` resolves to 1 and an empty
    `specReviewers`.
  - `specReviews: 0` at the top level fails with the SR4.1 message.
  - `tasks.<id>.specReviews: 0` parses.
  - Two required spec reviews with one listed reviewer fail to parse.
  - `validate` reports `policy.spec-reviewers` for a reviewer that equals
    `runner`.
- [ ] `sr-gate` Hold authoring PRs for a human spec review [SR2.2, SR2.3, SR2.5, SR2.6, SR3.1, SR3.2, SR3.3] (§D2, §D3)
  - With `reviews: 0` and `landing: "auto"`, `advance --land '*'` leaves an
    authoring PR open until an eligible human approves its head.
  - Approvals from a `Bot` account, the runner login, the PR author and a
    reviewer outside `specReviewers` do not count.
  - An approval of an earlier head does not count.
  - The waiting row has phase `human-review`, the SR3.1 owner and the SR3.2
    next action.
  - An authoring PR merged without spec reviews yields a `conflict` row and
    its child tasks stay unassigned.
  - The verified artifact lists the counted review with `role: "spec"`.
- [ ] `sr-docs` Document spec reviews [SR2.1, SR2.4, SR3.1]
  - `docs/github-workflow.md` describes `specReviews`, `specReviewers` and
    the per-task override under the tracker policy.
  - `docs/task-format.md` says an authoring task's PR needs a human spec
    review and links the policy section.
  - The driver skill's **Draft a spec** section tells the driver to request
    the spec reviewers on an authoring PR.
