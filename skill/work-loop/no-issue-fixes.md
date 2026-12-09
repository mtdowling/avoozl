# No-issue fixes

Part of the [work-loop](SKILL.md) skill. Its names, such as `REPO`,
`BASE` and `SESSION`, mean what the skill says.

A no-issue fix is a PR with no task issue, for a small fix that meets
the bar in [rules.md](../rules.md#no-issue-fixes). Its head branch
starts with `fix/`, which is what makes it one. The state query's open
PRs carry their `headRefName` and body, so it finds every open fix PR
with no extra call. A fix PR whose body has no `claimed-by` marker is a
person's: no session resumes it or takes it over.

- **Claim.** The claim is the branch `fix/<slug>`, with `slug` a short
  kebab-case name, created through the API on a lease commit, with a
  422 handled as [Other create-only refs](SKILL.md#other-create-only-refs)
  says. Then open a draft PR at once:

```sh
base=$(gh api repos/REPO/git/ref/heads/BASE --jq .object.sha)
tree=$(gh api repos/REPO/git/commits/$base --jq .tree.sha)
lease=$(gh api repos/REPO/git/commits -f message="Claim fix/SLUG for SESSION" \
  -f tree=$tree -f "parents[]=$base" --jq .sha)
gh api repos/REPO/git/refs -f ref=refs/heads/fix/SLUG -f sha=$lease
sh SCRIPTS/post REPO pr-create - pr.md --base BASE --head fix/SLUG --draft \
  --title 'Name the Codex sleep command'
```

- **Body.** Write it from the
  [no-issue PR body](../rules.md#no-issue-pr-body) template.
- **Work.** Follow [Work the task](SKILL.md#work-the-task) steps 1 to 7
  with `fix/<slug>` as `HEAD_BRANCH` and `fix-<slug>` in place of
  `task-N` in the worktree's path and local branch, reading the
  acceptance from the plan. Check the bar before the first push and
  again before you mark the PR ready.
- **Resume.** A fix PR whose `claimed-by` names your session is your own
  work: resume it, as [Resume](SKILL.md#resume) says, before you pick an
  issue. A fix PR counts as one of your [two PRs](SKILL.md#two-prs).
- **Stale and takeover.** A fix PR is stale by the same freshness rule as
  a task's PR, as [Stale claims](SKILL.md#stale-claims) says. A session
  that may open a PR, as [Two PRs](SKILL.md#two-prs) says, takes
  it over before it picks a new issue, as
  [Take over a stale claim](SKILL.md#take-over-a-stale-claim) says, with
  the PR in place of the issues: edit `claimed-by`, post the
  `Taken over by` comment on the PR and push to
  `fix/<slug>` as a fast-forward.
- **Merged.** There is no issue to close. For a `fix/spec-SPEC` PR, run
  the spec-to-issues re-sync for `SPEC`, as the work loop's
  [Check the spec](SKILL.md#check-the-spec) says. Remove your worktree and pick
  again.

## A fix that outgrows the bar

A fix that grows past the bar mid-work stops being a fix:

1. File issue `N` with the [issue-writer](../issue-writer/SKILL.md)
   skill.
2. Close the fix PR with one marked comment that names `#N`, and
   release the claim with
   `gh api -X DELETE repos/REPO/git/refs/heads/fix/SLUG`.
3. Claim `N` as [Claim](SKILL.md#claim) says. Cherry-pick your commits
   from the fix onto `task/N`, leaving out the fix's lease commit, and
   push. When another session claimed `N` first, pick again.

A task's PR then always has `task/N` as its head.
