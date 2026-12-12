# No-issue fixes

Part of the [work-loop](SKILL.md) skill. Its names, such as `REPO`,
`BASE` and `SESSION`, mean what the skill says.

A no-issue fix is a PR no spec task covers, for a small fix that meets
the bar in [rules.md](../rules.md#no-issue-fixes). Its head branch
starts with `fix/`, which is what makes it one. The state query's open
PRs carry their `headRefName` and body, so it finds every open fix PR
with no extra call. A fix PR whose body has no `claimed-by` marker is a
person's: no session resumes it or takes it over.

- **Claim.** The claim is the branch `fix/<slug>`, with `slug` a short
  kebab-case name, created with `lease`, as
  [Other create-only refs](SKILL.md#other-create-only-refs) says. When it
  prints `created`, open a draft PR at once:

```sh
sh SCRIPTS/lease REPO BASE fix/SLUG 'Claim fix/SLUG for SESSION'
sh SCRIPTS/post REPO pr-create - pr.md --base BASE --head fix/SLUG --draft \
  --title 'Name the Codex sleep command'
```

- **Body.** Write it from the
  [no-issue PR body](../rules.md#no-issue-pr-body) template.
- **Work.** Follow [Build the phase](SKILL.md#build-the-phase) steps 1
  to 5 and [Land the phase](SKILL.md#land-the-phase), with `fix/<slug>`
  as `HEAD_BRANCH` and `fix-<slug>` in place of `phase-SPEC-PHASE` in
  the worktree's path and local branch, reading the acceptance from the
  plan and ticking its steps in the body. Check the bar before the first
  push and again before you mark the PR ready.
- **Resume.** A fix PR whose `claimed-by` names your session is your own
  work: resume it, as [Resume](SKILL.md#resume) says, before you pick.
  A fix PR counts as one of your [two PRs](SKILL.md#two-prs).
- **Stale and takeover.** A fix PR is stale by the same freshness rule as
  a phase PR, as [Stale claims](SKILL.md#stale-claims) says. A session
  that may open a PR, as [Two PRs](SKILL.md#two-prs) says, takes it over
  before it picks new work, as
  [Take over a stale claim](SKILL.md#take-over-a-stale-claim) says:
  edit `claimed-by`, post the `Taken over by` comment on the PR and push
  to `fix/<slug>` as a fast-forward.
- **Merged.** For a `fix/spec-SPEC` PR, update the spec's open phase
  PR, as the spec-to-prs skill's
  [After a revision](../spec-to-prs/SKILL.md#after-a-revision) says.
  Remove your worktree and pick again.

## A fix that outgrows the bar

A fix that grows past the bar mid-work stops being a fix. Close the fix
PR with one marked comment that says why, and release the claim with
`gh api -X DELETE repos/REPO/git/refs/heads/fix/SLUG`. Then write the
work as a task of a small spec, `specs/todo/CATEGORY/SLUG.md`, and open
it as a spec PR. Its phase PR opens once it merges, and its integrator
may cherry-pick the fix's commits, leaving out the fix's lease commit.
