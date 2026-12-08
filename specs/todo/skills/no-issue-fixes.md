---
category: Skills
---

# No-issue fixes

A small fix goes straight to a PR with no task issue. The ruleset's gate,
CI and the `lens/*` and `spec/graph` statuses, never needed an issue;
only the skills assumed one. Issue #1656 was filed just to carry PR #1657,
a one-file AGENTS.md edit, which is the waste this removes.

## Requirements

- R1. `skill/rules.md` SHALL state the exact bar for a no-issue fix: one
  area, only two-way doors, no spec task covers it, and at most 200
  changed lines. Anything else, and every spec task, SHALL keep its
  issue.
- R2. A no-issue fix PR's body SHALL say why it needs no issue, and SHALL
  carry the plan checklist, a `## Doors` section and a body marker. It
  SHALL have no `Closes #` line and no `task-issue` marker.
- R3. The work loop SHALL claim a no-issue fix by its branch, find open
  no-issue fix PRs, resume its own, and take over a stale one, so a
  stopped session's fix PR is never orphaned.
- R4. The lenses SHALL review a no-issue fix the same way, reading its
  acceptance from its plan checklist.
- R5. The issue writer SHALL open a no-issue fix PR for a small fix, and
  file an issue for anything bigger.
- R6. The README and AGENTS.md SHALL describe no-issue fixes.

## Design

### The bar

A fix needs no issue when all of these hold, checked before its first
push and again before it is marked ready:

- One area: every changed file is in one skill folder, or is one
  top-level file, or is one workflow file.
- Only two-way doors, by `skill/doors.md`.
- No spec task covers it: no open task issue names the same work, and no
  spec's `## Tasks` names it.
- At most 200 changed lines, `additions + deletions` of the PR.

A fix that grows past the bar mid-work becomes a task:

1. The session files issue `N` with the issue writer.
2. It creates `task/N` at its PR's head through the API at once, so no
   other session can claim the new issue. On a 422, another session
   claimed it first: the session stops the fix with one comment.
3. It edits the PR body: the `no-issue-fix` marker and the `No issue:`
   line go, and `<!-- task-issue: N -->` and `Closes #N` come in. The PR
   keeps its `fix/<slug>` branch, since a task's PR is the open PR whose
   body names its issue, whatever its branch. Resume, takeover and every
   push work on the PR's head branch, not on `task/N`.

The `Minimal` workflow's close step already passes and writes nothing
for a merged PR with no `task-issue` marker, so it needs no change.

### The PR

- The branch is `fix/<slug>`, `slug` short kebab-case. The session
  creates it through the API on a lease commit, as a task claim is made,
  so a 422 means another session has the same fix: it picks again. The
  branch is the claim.
- The body starts with one line, `No issue: <why it meets the bar>.`,
  then the plan checklist, then `## Doors`, then the markers
  `<!-- no-issue-fix -->`, `<!-- claimed-by: SESSION -->` and
  `<!-- minimal-agent -->`.
- It merges like a task PR, through the ruleset with every required
  lens.

### The work loop

- The state query's open PRs already carry bodies. A PR with the
  `no-issue-fix` marker is a fix PR.
- Continue: a session resumes a fix PR whose `claimed-by` names it,
  before it picks an issue. It holds the claims of at most one PR in all.
- Stale: a fix PR is stale by the same freshness rule as a task PR. It
  gets the `stale` label, and a session with no work of its own takes it
  over the same way, before it picks a new issue.
- Merged: nothing to close. The session removes its worktree.

## Tasks

- [ ] `no-issue-rules` State the no-issue bar in the rules (R1) (R2)
  - `skill/rules.md` has a `## No-issue fixes` section with the four parts of the design's bar, the 200-line limit, the PR body's parts and the steps for a fix that grows past the bar.
  - It says every spec task keeps its issue, and its "Sort a follow-up first" case for a small bug opens a no-issue fix PR when the bar holds.
- [ ] `no-issue-uses` Use no-issue fixes in the skills and docs (**PARALLEL**)
  - [ ] `no-issue-loop` Claim, resume and take over fix PRs in the loop (R2) (R3)
    - Door: one-way: adds the `<!-- no-issue-fix -->` body marker and the `fix/<slug>` claim branch, which every session reads.
    - `skill/work-loop/SKILL.md` lists `<!-- no-issue-fix -->` in its markers table and has a `## No-issue fixes` section: the `fix/<slug>` claim through the API with its 422 rule, the PR body, resume before picking, the stale label and takeover, the steps for a fix that grows past the bar, and no issue to close on merge.
    - Its "Continue your own work" step and its pick order name fix PRs.
    - Its Resume, takeover and "Work the task" steps make the worktree from and push to the PR's head branch, so a grown fix on `fix/<slug>` resumes where it is.
  - [ ] `no-issue-lenses` Review fix PRs from their plan (R4)
    - `skill/lens-review/SKILL.md` step 2 reads a no-issue fix's acceptance from its plan checklist and its doors from its `## Doors` section.
    - `skill/lens-review/briefs/code.md` checks that the fix meets the bar in `skill/rules.md`, and fails one that doesn't.
    - `skill/lens-review/briefs/doors.md` adds `needs-human` to the PR alone on a failed no-issue fix.
  - [ ] `no-issue-writer` Open a PR for a small fix in the issue writer (R5)
    - `skill/issue-writer/SKILL.md`'s size step opens a no-issue fix PR, as `skill/rules.md` says, when the bar holds, and files an issue for anything bigger, any one-way door or anything a spec task covers.
  - [ ] `no-issue-docs` Describe no-issue fixes in the docs (R6)
    - `README.md` describes no-issue fixes, lists `<!-- no-issue-fix -->` in its markers table, and says spec tasks always keep their issue.
    - `AGENTS.md` says a small fix may go straight to a PR with no issue, as `skill/rules.md` says.
