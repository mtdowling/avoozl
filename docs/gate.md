# Gate status

Avoozl's GitHub App posts one commit status, `avoozl/gate`, on the head of
each open PR into a destination base. It is green only when the pass would
land that head. On `mtdowling/avoozl` it is advisory: no ruleset requires
it, and the pass still lands every PR.

```sh
avoozl gate 34 --repo example/widget --json
avoozl gate report --since 2026-12-04T09:00Z --repo example/widget
```

- `avoozl gate PR` evaluates PRs, named as `NUMBER` or `OWNER/REPO#NUMBER`,
  and posts `pending`, `failure` or `success` with a reason that ends in
  `[pass: KIND]`, the decision the pass last recorded for that head.
- `avoozl event EVENT.json` reads `GITHUB_EVENT_NAME`, picks the PRs the
  event can change and evaluates each one.
- `avoozl gate report --since TIME` lists heads the gate approved while
  the pass held them, and heads the pass would land that never went green.

A task PR follows its row in a read-only pass, and a stop, a steer the
pass hasn't delivered or an open steering round keeps it from going green.
Other PRs go green once the destination's `checks` pass. Two open PRs on
one head are both `pending`.

## Check sources

A destination's `checkSources` names who must produce each check. A check
from anyone else doesn't count, for the gate and the pass.

```json
{
  "checks": [
    "test (ubuntu-latest)"
  ],
  "checkSources": {
    "test (ubuntu-latest)": {
      "app": 15368
    }
  }
}
```

Use `{ "creator": "LOGIN" }` for a commit status.

## Workflows and setup

`.github/workflows/avoozl.yml` runs only on events that use the default
branch's copy of the file, and calls `.github/workflows/avoozl-gate.yml`.
`avoozl-hop.yml` turns PR and review events, which run a PR's own copy of a
workflow, into a `workflow_run` event that evaluates every open PR. The job
reads `AVOOZL_APP_KEY` from the `avoozl-gate` environment, which only
`main` may use, and skips until the variable `AVOOZL_APP_ID` exists.

Create the App once with `node scripts/gate-app-setup.ts --repo
OWNER/REPO`. It opens a local page that sends the App manifest to GitHub,
stores the ID and key, and prints the install URL.
