---
repo: self
category: Delivery
---

# Review generated specs

An authoring task writes a linked spec in its PR, and merging that PR
approves the spec. This spec makes sure a person, not the runner, approves
or merges that PR. GitHub decides who that person is.

```text
# .github/CODEOWNERS
/specs/ @example/plan-owners
```

With this file and **Require review from Code Owners** on the tracker's
specs branch, GitHub asks `@example/plan-owners` to review every authoring
PR. Avoozl lands the PR only after one of them approves or merges it, even
when routine work lands automatically.

## Requirements

Today an authoring PR follows its task's `reviews` and `landing`. With
`reviews: 0` and `landing: "auto"`, the runner can merge an agent-written
spec that no one has read.

### Requirement SR1: Find authoring tasks

1. `avoozl validate --json` MUST list, as `authors` on each leaf, the specs
   its title links. A leaf with a nonempty `authors` is an authoring task.
2. The task's assignment MUST carry the same `authors`.
3. A link that cites prose rather than a task file MUST NOT count.

### Requirement SR2: Require a person

SR2 applies to an authoring task whose target leaves `specReview` at
`human`. SL2 of the spec-review-lenses spec covers one set to `lenses`.

1. An authoring task MUST land only with a human sign-off: an approval of
   the merged head by someone other than the PR author, or a merge. The
   approver or merger MUST be a `User` account other than the `runner`.
2. Automatic landing and `--land` MUST wait for an approval.
3. An authoring PR merged without a sign-off MUST show a `conflict` row,
   and the linked spec's tasks MUST keep waiting.
4. While it waits, the row MUST have phase `human-review`, name the spec
   and PR in its next action and list the PR's requested reviewers as
   owners.

## Design

### D1 Authoring detection

`specGroupTargets` (`src/spec/order.ts`) resolves title links but ignores
leaves with acceptance bullets. Split out the link resolution so a group or
bulletless leaf includes the spec and a leaf with bullets authors it.

### D2 Sign-off

`GitHub.manualSigner` (`src/github.ts`) already accepts a human who merges
a PR or approves its head. An authoring task's landing applies the same
rule. Before the merge, only approvals count, so automatic landing waits.
Who may review comes from GitHub's CODEOWNERS and branch protection, not
from new policy keys.

## Tasks

- [x] `sr-authors` Report the specs each authoring task writes [SR1.1, SR1.2, SR1.3] (§D1)
  - A leaf with an acceptance bullet that links `runtime.md` reports
    `authors: ["runtime"]` in `validate` and in its assignment.
  - A group or bulletless leaf linking the same file reports no `authors`.
  - A link to `runtime/notes.md`, when `runtime/checks.md` holds the tasks,
    reports no `authors`.
- [x] `sr-gate` Hold authoring PRs for a human sign-off [SR2.1, SR2.2, SR2.3, SR2.4] (§D2)
  - With `reviews: 0` and `landing: "auto"`, `advance --land '*'` leaves an
    authoring PR open until a human approves its head.
  - A human merge without an approval, including by the author, verifies.
  - Approvals from a bot, the runner, the author or an earlier head don't
    count, and a runner merge without an approval shows `conflict`.
  - The waiting row names the spec, the PR and its requested reviewers.
- [x] `sr-docs` Document spec sign-off [SR2.1]
  - `docs/task-format.md` says an authoring PR needs a human sign-off.
  - `docs/github-workflow.md` shows the CODEOWNERS setup above.
