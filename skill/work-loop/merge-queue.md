# The merge queue dropped it

Part of the [work-loop](SKILL.md) skill. Its names, such as `REPO`, `BASE` and
`SESSION`, mean what the skill says.

You turned on auto-merge, and now your PR is open with no
`autoMergeRequest` and no `mergeQueueEntry`. Find the newest
`merge_group` run for it that didn't succeed, then read its errors with
one call:

```sh
gh run list --repo REPO --event merge_group --limit 100 \
  --json databaseId,headBranch,conclusion \
  --jq '[.[] | select((.headBranch | startswith("gh-readonly-queue/BASE/pr-PR-")) and .conclusion != "success")][0].databaseId'
gh run view RUN_ID --repo REPO --log-failed | grep -F '##[error]'
```

The drop is infrastructure when a failed job's errors are
`The runner has received a shutdown signal`,
`The operation was canceled.` or a lost runner, and no job failed on
its own build or test error. A job that only gathers the others'
results fails with them and doesn't count. Re-queue once per head:
when none of your marked comments on the PR names this head as
re-queued, run the merge command again at once and post a marked
comment, `Re-queued HEAD after an infrastructure drop: RUN_URL`. A
second drop at the same head, or any other failure, is a failed
check: fix it as [Drive a PR](SKILL.md#drive-a-pr) says, or the claim
goes stale after `STALE_HOURS`.
A person's PR with no `claimed-by` marker is never yours to re-queue.
