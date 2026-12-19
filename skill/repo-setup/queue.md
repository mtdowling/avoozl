# Merge queue

Part of the [repo-setup](SKILL.md) skill. Its names, such as `REPO`,
`DEFAULT` and `CHECKS`, mean what the skill says.

## Queue tests

Run both while the ruleset doesn't require `review` yet. Read the check runs on
a group commit with:

```sh
gh api repos/REPO/commits/SHA/check-runs \
  --jq '.check_runs[] | [.name, .conclusion] | @tsv'
```

1. A queued PR whose `review` status is `success` gets a passing `review` check
   run on its group commit. The setup PR is this test's PR when it lands through
   the queue. When the plan turned the queue on, the setup PR landed in step 2,
   before step 4 turned it on: the test's PR is then the first PR that lands
   through the queue after it, and the `review` write waits for it.
2. A queued PR whose `review` status is `pending` gets a failing
   `review` check run on its group commit as soon as the job runs. The job waits
   for a runner like any other, so time the test from the job's start,
   not from the queue entry. Use a test PR that changes no file a reader
   sees, post a `pending` `review` status on its head, queue it, read the
   runs, then remove it from the queue and close it.

When either test fails, add no context and stop with a comment that
names the failing run. Undo, after the context is in, is to drop it from
the ruleset.

## The trigger guard

The gate job is named for the required `review` context. On any trigger but
`merge_group`, a later edit could post check runs by that name on PR heads, and
a check run by that name could stand in for, or block, the review status. This
Bash step fails when `lens-gate.yml` names any other trigger:

```sh
f=.github/workflows/lens-gate.yml
triggers=$(awk '/^on:/ { on = 1; sub(/^on:[ \t]*/, ""); sub(/[ \t]*#.*/, ""); if ($0 != "") print $0 ":"; next }
  on && /^[^ #]/ { on = 0 }
  on && /^  [^ #]/ { print $1 }' "$f")
if [ "$triggers" != "merge_group:" ]; then
  echo "$f: lens-gate.yml may run on merge_group only, not: $triggers"
  exit 1
fi
```
