# Merge queue

Part of the [repo-setup](SKILL.md) skill. Its names, such as `REPO`,
`DEFAULT` and `LABEL`, mean what the skill says.

## Queue tests

Run both while the ruleset doesn't require the four contexts yet. Read
the check runs on a group commit with
`gh api repos/REPO/commits/SHA/check-runs --jq '.check_runs[] | [.name, .conclusion] | @tsv'`.

1. A queued PR with all four statuses `success` gets four passing check
   runs, `lens/design`, `lens/code`, `lens/doors` and `spec/graph`, on
   its group commit. The setup PR is this test's PR when it lands
   through the queue.
2. A queued PR with one lens status `pending` gets a failing check run of
   that name on its group commit as soon as the job runs. The job waits
   for a runner like any other, so time the test from the job's start,
   not from the queue entry. Use a test PR that changes no file a reader
   sees, post `pending` for one lens on its head, queue it, read the
   runs, then remove it from the queue and close it.

When either test fails, add no context and stop with a comment that
names the failing run. Undo, after the contexts are in, is to drop them
from the ruleset.

## The trigger guard

Each lens gate job is named for a required context. On any trigger but
`merge_group`, a later edit could post check runs by those names on PR
heads, and a check run by that name could stand in for, or block, the
lens status. This Bash step fails when `lens-gate.yml` names any other
trigger:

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
