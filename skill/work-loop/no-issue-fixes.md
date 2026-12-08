# No-issue fixes

Part of the [work-loop](SKILL.md) skill. Its names, such as `REPO`, `BASE` and
`SESSION`, mean what the skill says.

A no-issue fix is a PR with no task issue, for a small fix that meets
the bar in [rules.md](../rules.md#no-issue-fixes). Its body has the
`<!-- no-issue-fix -->` marker. The state query's open PRs carry their
bodies, so it finds every open fix PR with no extra call.

- **Claim.** The claim is the branch `fix/<slug>`, with `slug` a short
  kebab-case name, created through the API on a lease commit as
  [Claim](SKILL.md#claim) makes `task/<n>`. A 422 answer means another session
  has the same fix: drop it and pick again. Then open a draft PR at once:

```sh
base=$(gh api repos/REPO/git/ref/heads/BASE --jq .object.sha)
tree=$(gh api repos/REPO/git/commits/$base --jq .tree.sha)
lease=$(gh api repos/REPO/git/commits -f message="Claim fix/SLUG for SESSION" \
  -f tree=$tree -f "parents[]=$base" --jq .sha)
gh api repos/REPO/git/refs -f ref=refs/heads/fix/SLUG -f sha=$lease
gh pr create --repo REPO --base BASE --head fix/SLUG --draft \
  --title 'Log the sleep time' --body-file pr.md
```

  Log `{"event":"fix-claim","branch":"fix/SLUG","result":"ok"}` or
  `"result":"422"`.
- **Body.** It has the parts rules.md names, with no `Closes #` line and
  no `task-issue` marker:

```markdown
No issue: one line in one skill, two-way, and no spec task covers it.

## Plan

- [ ] `spec:none` `sleep-seconds` Log the sleep time
  - [ ] `skill/work-loop/SKILL.md` gives the sleep log line a `seconds` field.
  - [ ] Checks pass.

## Doors

All two-way.

<!-- no-issue-fix -->
<!-- claimed-by: SESSION -->
<!-- minimal-agent -->
```

- **Work.** Follow [Work the task](SKILL.md#work-the-task) steps 1 to 7 with
  `fix/<slug>` as `HEAD_BRANCH` and `fix-<slug>` in place of `task-N` in
  the worktree's path and local branch, reading the acceptance from the
  plan.
  Check the bar before the first push and again before you mark the PR
  ready.
- **Resume.** A fix PR whose `claimed-by` names your session is your own
  work: resume it, as [Resume](SKILL.md#resume) says, before you pick an issue.
  You hold the claims of at most one PR in all.
- **Stale and takeover.** A fix PR is stale by the same freshness rule as
  a task's PR, as [Stale claims](SKILL.md#stale-claims) says, and only the PR
  gets the `stale` label. A session with no work of its own takes it over
  before it picks a new issue, as
  [Take over a stale claim](SKILL.md#take-over-a-stale-claim) says, with the PR
  in place of the issues: edit `claimed-by`, remove `stale` from the PR,
  post the `Taken over by` comment on the PR and push to `fix/<slug>` as
  a fast-forward. Log
  `{"event":"takeover","pr":PR,"from":"OLD","idle_hours":H}`.
- **Grows past the bar.** A fix that grows past the bar mid-work becomes
  a task, as rules.md says:
  1. File issue `N` with the [issue-writer](../issue-writer/SKILL.md)
     skill, with the `hold` label as well, so no other session picks it.
  2. Create `task/N` at the PR's head through the API, then remove
     `hold`:

```sh
gh api repos/REPO/git/refs -f ref=refs/heads/task/N -f sha=HEAD
gh issue edit N --repo REPO --remove-label hold
```

  3. Edit the PR body: drop the `<!-- no-issue-fix -->` marker and the
     `No issue:` line, and add `<!-- task-issue: N -->` and `Closes #N`.

  The PR keeps its `fix/<slug>` branch and is now the task's PR. Resume,
  takeover and every push work on that head branch, not on `task/N`. Log
  `{"event":"fix-grew","pr":PR,"issue":N}`.
- **Merged.** There is no issue to close. Remove your worktree and pick
  again. Log `{"event":"merge","pr":PR,"merged_at":"..."}`.
