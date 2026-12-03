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

## Requirements

Today an integration must use its destination's repository, so the final
PR can't target another repository.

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
