# Local integration

Use one coordinating clone and its linked worktrees. Run the scripts from
the root of a worktree, with the same `REPO`, `BASE` and `SCRIPTS` as the
[work loop](SKILL.md).

```sh
sh SCRIPTS/local-status REPO BASE
```

## Setup

Use Git 2.38 or newer, Python 3.9 or newer on a POSIX host, and the usual
Avoozl tools. Start with a shadow run. For local landing, have the owner
choose the policy on the trusted base. Put these lines in `AGENTS.md`.

```markdown
## Avoozl settings

- `INTEGRATION_MODE`: local
- `LOCAL_VALIDATE`: scripts/validate-local
- `LOCAL_BATCH_MAX`: 1
```

Use a tracked executable path. The integrator copies the executable from
the base and runs it outside the candidate with the checkout as its
working directory. Use paths relative to that directory. It passes the
base and candidate commit IDs as the first two arguments.

```sh
#!/bin/sh
set -eu
git diff --check "$1" "$2"
npm test
```

Require every platform the change needs. Exit 0 for a pass, 2 for
unavailable infrastructure, and another nonzero code for a failure.
Keep build output ignored. The integrator rejects a dirty checkout or
a changed HEAD. The validator can use a repository-managed cache outside
the checkout. It receives a temporary home, a limited environment and
a separate Git directory with no remote. Only run trusted code here.
Processes with the same OS identity can still access the host. Use an
isolated runner for untrusted inputs.

```sh
sh SCRIPTS/local-integrate REPO BASE --check
```

Check the push identity, rules and a dry-run push. A dry run cannot
prove server-side acceptance. Use one GitHub.com origin for reads and
writes. If a rule requires a queue, PR or hosted checks, leave it intact
and report the conflict to the owner. Never request a bypass. Use the
existing GitHub path until local landing is allowed.

## Shadow validation

Leave GitHub responsible for landing. Find an open ready PR in `state`,
choose its exact PR or merge-group workflow run and run the validator.
Only shadow mode accepts an absolute path to an operator-supplied file.

```sh
sh SCRIPTS/state REPO BASE
sh SCRIPTS/local-integrate REPO BASE --shadow PR RUN scripts/validate-local
sh SCRIPTS/local-status REPO BASE --compare
```

For one platform add `--job JOB_ID` to compare against that exact job
and measure its wait for a runner. Without it, the comparison covers
the workflow and the wait measures only the delay until workflow start.
Read the candidate, attempt, exit code, log and elapsed seconds. Repeat
`--compare` after the hosted run finishes. A null comparison means that
the results are incomplete or inconclusive. Compare like coverage. For a
partial pilot, inspect the corresponding jobs before drawing conclusions
from a workflow result. No shadow command pushes, comments, posts a
status or enters the landing queue.

## Submit a verified head

Follow the normal claim, dependency and hold rules. Push the verified
checkpoint to its draft PR. Keep auto-merge off. In the default
[review mode](../rules.md#review-mode), use the
[pass script](../scripts/internal/pass) for that exact head.
With `REVIEW_MODE: waived`, enqueue without a
review status. The queue records the mode from the base, checks it again
when building a batch and blocks stale entries if the mode changed.
Re-enqueue under the new policy. Both modes require validation and
honor GitHub review decisions. A validator result grants no review pass.

```sh
sh SCRIPTS/local-enqueue REPO BASE PR PASS SESSION
```

Here `PASS` is the full verified head SHA. Continue to the next eligible
phase. Treat pending work as waiting. Keep the claim fresh. A new head
needs fresh evidence and a new entry. Only same-repository phase and
fix branches qualify.

## Integrate and recover

At each turn run the integrator as a separate job when work is waiting.
Keep building while it runs. A second integrator that finds the lock
busy leaves the first one in charge.

```sh
sh SCRIPTS/local-integrate REPO BASE
sh SCRIPTS/local-status REPO BASE
```

One invocation takes the waiting entries in order. It builds up to the
batch limit as separate squash commits, validates their tip and checks
the PRs and trunk again. It pushes only that tip by fast-forward.
The next batch picks up arrivals immediately. Run another turn for an
entry still pending after two base changes or for interrupted work.

- Read `log` on a failed entry. Fix it on the worker branch. A failed
  batch splits in half. For `conflict`, the change passed separately
  and failed after a sibling landed. Have the integrator resolve it.
- For `unavailable`, the validator already retried once. Restore capacity
  and enqueue again. For `blocked`, resolve the recorded reason first.
- After interruption run the integrator again. It checks the remote for
  an interrupted push before retrying. It repeats incomplete validation.
  The kernel releases the lock when the process exits.
- A `landed` entry gives the squash commit. Follow the work loop's merged
  step even if GitHub displays the PR as closed. The integrator closes
  the matching PR with the commit link. The ticked spec on trunk releases
  the phase for `ready`. Keep the source branch for recovery. Include local
  commits in the finished-spec review when required. Resolve any
  `tracking_errors` before leaving local mode. For opt-in tracking without Actions, run
  `sh SCRIPTS/status --publish REPO BASE` after landing.

Entries, receipts and logs live under `avoozl/integration` in the shared
Git directory. Keep the coordinating clone through recovery. Drain the
queue, reconcile landed PRs and have the owner restore GitHub protections
before switching to `github`. GitHub mode ignores local files.
