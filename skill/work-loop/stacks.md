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
- passes every required `lens/*` status on its head,
- has no `needs-human` label,
- is not itself stacked: its base is `BASE`,
- works no issue with a `writes-spec` marker, and
- has no PR stacked on it yet: `repos/REPO/stacks?pull_request=LOWER`
  returns no stack (see [Native stacks](#native-stacks)).

Never stack on a PR that is stacked, red, lens-failing, a draft,
labeled `needs-human` or writing a child spec. A task with two or more
open blockers waits for them to close.

## Shallow stacks

A task that may start stacked, as
[When a task may stack](#when-a-task-may-stack) says, builds on its
blocker's open PR, the lower PR. GitHub links the two in a native stack,
under the rules in [Native stacks](#native-stacks).

1. **Claim.** Make the lease commit on the lower PR's head commit instead
   of `BASE`, then create `task/<n>` as usual. Open the draft PR with the
   lower PR's branch as its base, and say `Stacked on #LOWER` in the body.
   Link it to the lower PR, as [Native stacks](#native-stacks) step 1
   says. Log
   `{"event":"stack","issue":N,"on_pr":LOWER,"lower_head":"SHA","stack":S}`.
2. **Work** as usual. The lenses review only this PR's diff against its
   base. Mark it ready, but never merge it while its base is the lower
   branch: no ruleset guards that branch, so the merge would land without
   the ruleset's checks. GitHub refuses auto-merge on a PR in a stack, so
   neither PR gets it.
3. **The lower PR gets a push.** Merge the lower branch into this branch,
   with no rebase and no force push, run the checks, push
   (`kind: merge-down`) and run this PR's lenses again. Log
   `{"event":"merge-down","issue":N,"lower_head":"SHA"}`.
4. **The lower PR merges.** GitHub retargets this PR to `BASE` and
   rewrites its branch itself: it replays this PR's own change on top of
   the lower PR's squash commit and force pushes `task/<n>`. That push is
   GitHub's, not yours, and it keeps the history linear. Check that the
   base is `BASE`, or set it with
   `gh pr edit PR --repo REPO --base BASE`. Reset your local branch to the
   new head with `git fetch origin task/N BASE` and then
   `git checkout -B task-N origin/task/N`. When the new head
   doesn't contain `origin/BASE`, merge `origin/BASE` in, run the checks
   and push (`kind: base-merge`). Run the lenses again on the new head and
   merge it as [Native stacks](#native-stacks) says once it is clean.
   Check that the issue closes after the merge. Log
   `{"event":"retarget","issue":N,"pr":PR,"rewritten":true,"conflict":false}`,
   with `rewritten` false when GitHub left the head alone and `conflict`
   true when your merge had conflicts. A state query that shows your own
   PR into `BASE`, green and lens-passing, and still open, means this step
   was missed: do it now.
5. **The lower PR fails a lens or goes red.** Stop pushing and wait for
   its fix, then merge it down as in step 3. When it closes unmerged, add
   `needs-human` to this task's issue and stop: a person decides.

## Native stacks

GitHub shows a stacked PR and its lower PR as one stack, and retargets
and rewrites the upper PR when the lower one merges. Drive stacks with
`gh api` alone. The `gh stack` extension's 0.3.0 release can't create a
stack here (its request answers 404), and its rebase, sync, push, submit
and merge commands rebase and force push or land PRs without this loop's
checks.

1. Link the two by PR number, bottom first, once the stacked PR is open:

```sh
gh api "repos/REPO/stacks?pull_request=LOWER" --jq length
printf '{"pull_requests":[%s,%s]}' LOWER PR > /tmp/stack-PR.json
gh api -X POST repos/REPO/stacks -H 'X-GitHub-Api-Version: 2026-03-10' --input /tmp/stack-PR.json --jq .number
```

   The create call needs that API version header; without it, GitHub
   answers 404. The ready rule checked that the first command printed
   `0`. When it prints more now, another session stacked on the same
   lower PR first. Don't link: add `needs-human` to the issue, post the
   stop comment naming both PRs, and stop working it.
2. Never commit to, push or merge the lower PR's branch. Update this
   branch only by merging into it and pushing normally. Never force push.
3. Merge a PR in a stack, lower or upper, only when its base is `BASE`
   and `mergeStateStatus` is `CLEAN`, through the asynchronous merge,
   pinned to the head the checks and lenses passed on. GitHub refuses
   auto-merge and the ordinary merge for it:

```sh
gh api -X PUT repos/REPO/pulls/PR/merge-async -H 'X-GitHub-Api-Version: 2026-03-10' \
  -f sha=HEAD -f merge_method=squash --jq .details.uuid
gh api repos/REPO/pulls/PR/merge-async/UUID -H 'X-GitHub-Api-Version: 2026-03-10' --jq .status
```

   Read the status at your next check. `pending` means wait. `merged`
   means it landed. `enqueued` means `BASE` has a merge queue and the PR
   is in it: wait for the PR to merge. `failed` comes with a message:
   when the head moved or a check went red, handle it as
   [Drive a PR](SKILL.md#drive-a-pr) says and request the merge again once the
   PR is clean; otherwise post the stop comment with the message. A push
   between the request and the merge cancels it. The lower PR's session
   merges the lower PR this way as soon as it is clean.

   Log each merge request:
   `{"event":"merge-async","issue":N,"pr":PR,"sha":"...","uuid":"..."}`.
   Log each status read:
   `{"event":"merge-async-status","issue":N,"pr":PR,"uuid":"...","status":"pending"}`.
   When the status is `failed`, add the message as `"message":"..."`.
4. After every link, push, merge or retarget, read the stack with
   `gh api "repos/REPO/stacks?pull_request=PR"` and log what it shows.
   When the stack holds a PR other than the lower one and yours, another
   session linked at the same time: follow step 1's `needs-human` path.
