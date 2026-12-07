# The ruleset

A repository ruleset on `exp/minimal` blocks every merge until these
statuses pass on the PR's head. It also requires a PR, allows only squash
merges and refuses force pushes and deletion.

| Status | Posted by |
|---|---|
| `test (ubuntu-latest)`, `test (macos-latest)`, `test (windows-latest)` | the `Test Avoozl` workflow |
| `lens/design` | the design lens, on a spec PR |
| `lens/code` | the code lens, on a PR that changes anything but specs |
| `lens/doors` | the doors lens, on every PR |
| `spec/graph` | the spec-to-issues skill, once the graph comment matches the head |

The `Minimal` workflow (`.github/workflows/minimal.yml`) marks the
statuses a PR doesn't need as passed, so one ruleset fits spec PRs and
code PRs. Everyone with write access is trusted, so the ruleset checks
which statuses passed, not who posted them. Statuses belong to one
commit: a new push needs new lens passes.

The required branch doesn't need to be up to date with `exp/minimal`, so
a PR that is only behind still merges. Auto-merge lands each PR once its
statuses pass.

```sh
gh api repos/mtdowling/avoozl/rulesets --jq '.[] | [.id, .name] | @tsv'
```
