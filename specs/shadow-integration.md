---
repo: self
category: Delivery
---

# Shadow integration

A team can run an epic's task PRs in a separate shadow repository and land
the finished work in the real repository through one final PR.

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

Claims, leases and task PRs stay in `example/widget-sdk-next`. Once the epic's
tasks land there, `avoozl advance` freezes its `main` and opens one PR into
`example/widget-sdk:main`. That PR answers to the real repository's checks
and reviews.

## Requirements

Today `integrations.<key>` (`src/policy.ts`) always uses its destination's
repository. `integrate` (`src/integration.ts`) opens the final PR from
`source.base` as a branch in that repository. A final branch in another
repository is rejected.

### Requirement SI1: Name the final repository

1. `integrations.<key>` SHALL accept `repository`. When omitted, it SHALL
   default to `repositories.<key>.repository`.
2. When the repositories differ, the final `base` MAY equal the source
   `base`.
3. The integration's `checks`, `reviews`, `reviewers`, `reviewRoles`,
   `landing` and `shareTaskText` SHALL apply to the final PR in the final
   repository.

### Requirement SI2: Check shared history

1. Before the first claim in a shadow destination, a pass SHALL verify that
   the shadow base contains a commit reachable from the final base.
2. Without shared history, the pass SHALL claim nothing for that
   destination and SHALL report a `configuration` row. The row SHALL name
   both repositories and give the next action `Start
   example/widget-sdk-next:main from example/widget-sdk:main.`

### Requirement SI3: Open the final PR

1. When the shadow repository is a fork of the final repository, the pass
   SHALL open the final PR from `<owner>:<base>` of the shadow.
2. Otherwise the pass SHALL push the frozen head to
   `avoozl-final/<epic>/<key>` in the final repository and open the PR from
   that branch.
3. The pass SHALL move that branch only to a new frozen head under SI5. If
   the push is refused, the pass SHALL report a `configuration` row that
   names the missing permission.
4. The PR body SHALL name the shadow repository, branch and frozen SHA. It
   SHALL list task PR links and titles only when the integration sets
   `shareTaskText`.

### Requirement SI4: Verify the final landing

1. The final PR head SHALL equal the frozen head, and the pass SHALL verify
   its checks and reviews in the final repository.
2. A merge commit that descends from the frozen head SHALL verify the
   landing.
3. A squash or rebase merge SHALL verify the landing when the PR head
   incorporated the final base and the merge commit's tree equals the
   frozen head's tree.
4. Any other merge SHALL produce a `conflict` row naming both commits.
5. The `waits` row and its artifact SHALL give the shadow repository as
   `source` and the final repository as `repository`.

### Requirement SI5: Follow a moving final base

1. When the final base gains commits that the final PR head lacks, the row
   SHALL report `base-update` with the next action `Merge
   example/widget-sdk:main into example/widget-sdk-next:main.`
2. The pass SHALL refreeze when the new shadow head descends from the
   frozen head and each first-parent commit between them merges a commit
   reachable from the final base. It SHALL then update the final PR to the
   new head under SI3.
3. Any other change to the shadow base after the freeze SHALL keep the
   existing `conflict` row.

## Design

### D1 History reads

GitHub's compare API works only within one fork network, so a pass reads
history from Git. `withHistory` already fetches the tracker into a cache
clone. A shadow integration fetches the shadow base and the final base into
that clone as `refs/avoozl/shadow/<key>` and `refs/avoozl/final/<key>`. It
then answers SI2, SI4.3 and SI5.2 with `git merge-base`, `git rev-parse
<commit>^{tree}` and `git rev-list --first-parent`. Same-repository
integrations keep the compare API.

### D2 Final PR source

`integrate` picks the PR head from the fork relationship that
`GET /repos/{owner}/{repo}` reports for the shadow. A fork uses the
cross-repository head. Any other repository uses the pushed
`avoozl-final/<epic>/<key>` ref. `hub.observe` then finds the PR by that
head in the final repository. The journal records the chosen head ref with
the existing `integrationRequests` entry, so a lost reply finds the same PR.

### D3 Refreeze

A refreeze replaces `freeze[key]` and clears `integrationRequests[key]`.
Reviews and checks are bound to the head, so the updated PR needs them
again. Only upstream merges allow a refreeze (SI5.2). Any other new commit
means work outside the verified tasks, and it stays a conflict.

## Tasks

- [ ] `si-policy` Accept a final repository for each integration [SI1.1, SI1.2, SI1.3]
  - `integrations.sdk.repository` parses, and omitting it keeps today's
    behavior.
  - Equal final and source branch names parse only when the repositories
    differ.
  - The final PR's verification uses the integration's checks and reviews.
- [ ] `si-history` Check shared history before claiming in a shadow [SI2.1, SI2.2] (§D1)
  - A shadow whose base descends from the final base gets claims.
  - A shadow with unrelated history gets no claims and a `configuration`
    row with the SI2.2 next action.
- [ ] `si-final-pull` Open the final PR from a fork or a pushed final branch [SI3.1, SI3.2, SI3.3, SI3.4, SI4.5] (§D2)
  - A fork shadow produces a cross-repository PR whose head is the frozen
    SHA.
  - A non-fork shadow produces `avoozl-final/<epic>/<key>` at the frozen SHA
    and a PR from it.
  - A refused push yields a `configuration` row naming the permission.
  - The PR body lists task PRs only with `shareTaskText`.
  - The `waits` row gives `source` and `repository`.
- [ ] `si-verify` Verify merge, squash and rebase landings of the final PR [SI4.1, SI4.2, SI4.3, SI4.4] (§D1)
  - A merge commit that descends from the frozen head verifies.
  - A squash merge of an up-to-date head with an equal tree verifies.
  - A squash merge with a different tree yields `conflict` naming both
    commits.
- [ ] `si-refreeze` Refreeze after an upstream merge into the shadow [SI5.1, SI5.2, SI5.3] (§D3)
  - A final PR behind its base yields `base-update` with the SI5.1 next
    action.
  - After the final base is merged into the shadow base, the next pass
    refreezes and the PR head moves to the new SHA.
  - A new non-merge commit on the shadow base keeps the `conflict` row.
- [ ] `si-docs` Document shadow integration [SI1.1, SI3.2, SI5.1]
  - `docs/github-workflow.md` describes a shadow destination, the final
    repository, the needed permissions and the base update.
  - The README links that section.
