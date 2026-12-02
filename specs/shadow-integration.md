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

Claims, leases and task PRs stay in `example/widget-sdk-next`. When its
tasks have landed, `avoozl advance` freezes its `main` and opens one PR
into `example/widget-sdk:main`, under that repository's checks and reviews.

## Requirements

Today an integration must use its destination's repository, and the final
PR comes from a branch in that repository.

### Requirement SI1: Name the final repository

1. `integrations.<key>` SHALL accept `repository`, defaulting to the
   destination's.
2. When the repositories differ, the final and source branches MAY share a
   name.
3. The integration's checks, reviews, landing and `shareTaskText` SHALL
   govern the final PR.

### Requirement SI2: Check shared history

1. Before the first claim in a shadow, a pass SHALL verify that the shadow
   base contains a commit from the final base.
2. Otherwise it SHALL claim nothing there and show a `configuration` row
   naming both repositories, such as `Start example/widget-sdk-next:main
   from example/widget-sdk:main.`

### Requirement SI3: Open the final PR

1. From a fork, the pass SHALL open the PR from `<owner>:<base>`.
2. From any other repository, it SHALL push the frozen head to
   `avoozl-final/<epic>/<key>` in the final repository and open the PR from
   there. It SHALL move that branch only on a refreeze (SI5).
3. A refused push SHALL show a `configuration` row naming the missing
   permission.
4. The PR body SHALL name the shadow repository, branch and frozen SHA, and
   SHALL list task PRs only with `shareTaskText`.

### Requirement SI4: Verify the landing

1. The final PR head SHALL equal the frozen head.
2. A merge commit descending from the frozen head SHALL verify.
3. A squash or rebase merge SHALL verify when the PR head was up to date
   with the base and the merged tree equals the frozen tree.
4. Any other merge SHALL show a `conflict` row naming both commits.
5. The `waits` row and artifact SHALL give the shadow as `source` and the
   final repository as `repository`.

### Requirement SI5: Follow a moving base

1. When the final base moves ahead of the PR, the row SHALL show
   `base-update`, such as `Merge example/widget-sdk:main into
   example/widget-sdk-next:main.`
2. The pass SHALL refreeze and update the PR when every new first-parent
   commit on the shadow base merges in commits from the final base.
3. Any other new commit on the shadow base SHALL keep the `conflict` row.

## Design

### D1 History reads

GitHub's compare API works only within a fork network, so the pass uses
Git. `withHistory` already keeps a cache clone. A shadow integration
fetches both bases into it and answers SI2, SI4.3 and SI5.2 with `git
merge-base`, tree comparison and `git rev-list --first-parent`.
Same-repository integrations keep the compare API.

### D2 PR source

`integrate` (`src/integration.ts`) asks GitHub whether the shadow is a fork
of the final repository and picks the PR head from that. The journal
records the head ref with `integrationRequests`, so a lost reply finds the
same PR.

### D3 Refreeze

A refreeze replaces the frozen head and clears the open request. Checks and
reviews bind to the head, so the updated PR earns them again. Only upstream
merges allow it, because any other new commit is work no task verified.

## Tasks

- [ ] `si-policy` Accept a final repository for each integration [SI1.1, SI1.2, SI1.3]
  - `integrations.sdk.repository` parses, and omitting it keeps today's
    behavior.
  - Matching branch names parse only across repositories.
  - The final PR is verified against the integration's checks and reviews.
- [ ] `si-history` Check shared history before claiming in a shadow [SI2.1, SI2.2] (§D1)
  - A shadow descended from the final base gets claims.
  - An unrelated shadow gets none and shows the SI2.2 row.
- [ ] `si-final-pull` Open the final PR from a fork or a pushed branch [SI3.1, SI3.2, SI3.3, SI3.4, SI4.5] (§D2)
  - A fork yields a cross-repository PR at the frozen SHA.
  - A non-fork yields `avoozl-final/<epic>/<key>` and a PR from it.
  - A refused push shows `configuration`.
  - Task PRs appear in the body only with `shareTaskText`.
  - The `waits` row gives `source` and `repository`.
- [ ] `si-verify` Verify merge, squash and rebase landings [SI4.1, SI4.2, SI4.3, SI4.4] (§D1)
  - A descending merge commit verifies.
  - A squash of an up-to-date head with an equal tree verifies.
  - A squash with a different tree shows `conflict` naming both commits.
- [ ] `si-refreeze` Refreeze after an upstream merge into the shadow [SI5.1, SI5.2, SI5.3] (§D3)
  - A PR behind its base shows the SI5.1 row.
  - After the upstream merge, the next pass moves the PR to the new head.
  - A non-merge commit on the shadow base keeps `conflict`.
- [ ] `si-docs` Document shadow integration [SI1.1, SI3.2, SI5.1]
  - `docs/github-workflow.md` covers shadow setup, the final repository,
    required permissions and base updates.
  - The README links that section.
