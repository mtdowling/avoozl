# Stacks

Part of the [work-loop](SKILL.md) skill. Its names, such as `REPO`, `BASE` and
`SESSION`, mean what the skill says.

## When a task may stack

A task may start before its blocker lands, one level deep, and never
on a rebase base. The issue may start stacked when every rule of
[Find the ready issues](SKILL.md#find-the-ready-issues) holds except
the blocker one, it has exactly one open blocker, and that blocker
has an open PR that:

- is not a draft,
- passes CI on its head,
- passes the `review` status on its head,
- has no `hold` label,
- is not itself stacked: its base is `BASE`,
- works no issue with a `writes-spec` marker, and
- has no PR stacked on it yet: no open PR in the state query's `prs`
  has the lower PR's branch as its base.

A task with two or more open blockers waits for them to close.

## Shallow stacks

A task that may start stacked, as
[When a task may stack](#when-a-task-may-stack) says, builds on its
blocker's open PR, the lower PR. Never commit to, push or merge the
lower PR's branch, and never force push your own.

1. **Claim.** Make the lease commit on the lower PR's head commit instead
   of `BASE`, then create `task/<n>` as usual. Open the draft PR with the
   lower PR's branch as its base, and say `Stacked on #LOWER` in the body.
   Then read the state again. When another open PR has the lower PR's
   branch as its base, two sessions stacked on it. The PR with the
   lower number keeps the stack. With the higher number, add `hold` to
   the issue, post the stop comment naming both PRs and stop working
   it.
2. **Work** as usual. The review reads only this PR's diff against its
   base. Mark it ready, but never merge it while its base is the lower
   branch: no ruleset guards that branch, so the merge would land without
   the ruleset's checks. Don't turn on auto-merge yet either.
3. **The lower PR gets a push.** Merge the lower branch into this branch,
   with no rebase and no force push, run the checks, push
   and run this PR's review again.
4. **The lower PR merges.** GitHub retargets this PR to `BASE` when it
   deletes the lower branch. Check that the base is `BASE`, or set it
   with `gh pr edit PR --repo REPO --base BASE`. Merge `origin/BASE`
   into this branch, with no rebase and no force push. Resolve each
   conflict by who edited the lines: where this PR edited them, keep
   this PR's change on top of `BASE`'s text, and where it didn't, take
   `BASE`'s text, which holds the lower PR's last push. Then check that
   `git diff origin/BASE...HEAD` shows this PR's own change and nothing
   else. Run the checks and push. Run the
   review again on the new head and turn on auto-merge, as
   [Work the task](SKILL.md#work-the-task) step 6 says. Check that the
   issue closes after the merge. A state query that shows your own PR
   into `BASE`, green and review-passing, and still open, means this
   step was missed: do it now.
5. **The lower PR fails its review or goes red.** Stop pushing and wait for
   its fix, then merge it down as in step 3. When it closes unmerged, add
   `hold` to this task's issue, post the stop comment and stop: a
   person decides.
