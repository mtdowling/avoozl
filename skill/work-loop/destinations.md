# Destinations

Part of the [work-loop](SKILL.md) skill. Its names, such as `REPO`, `BASE` and
`SESSION`, mean what the skill says.

A spec with a `repo:` front matter key sends its task PRs to another
repository, its destination, while its issues stay in `REPO`, the
tracker. Each of its issues has `<!-- repo: DEST -->`, which names the
destination `DEST`. An issue without that marker is a tracker task, and
the rest of this skill applies to it as written. A leaf with a
`Writes spec:` bullet has no `repo` marker in any spec, so its claim is
`task/N` in `REPO` and its PR opens there. Below, `OWNER/TRACKER` is `REPO`'s
full name, such as `mtdowling/avoozl`.

```sh
gh api "repos/DEST/git/matching-refs/heads/task/OWNER/TRACKER/" --jq '.[].ref'
```

- **Setup.** Before the first turn that works a destination, make a
  clone of it beside `CHECKOUT` when there is none, such as
  `gh repo clone DEST "$(dirname CHECKOUT)/NAME"` for `DEST`'s name
  `NAME`. Read its default branch, `DEST_BASE`, with
  `gh api repos/DEST --jq .default_branch`. Read its rules once per
  session, as for `BASE`, with
  `gh api repos/DEST/rules/branches/DEST_BASE`: its rebase base, its
  required contexts and its merge command, with `--repo DEST`. Take
  `STALE_HOURS`, `CHUNK_MAX`, `SMALL_PR_LINES` and `SPEC_PR` from the
  tracker's AGENTS.md, and the commit, check and push rules and
  `LENS_CHECKS` from the destination's AGENTS.md at `DEST_BASE`.
- **State.** For each destination named by an open issue's `repo`
  marker, run the state query once more with `DEST`'s owner and name and
  `DEST_BASE`, and use only its `base`, `pullRequests` and `stacked`.
  Read its claims with the `matching-refs` call above. Count each call.
  Look in those PRs for your own `claimed-by` too.
- **Claims.** A destination claim is a ref `task/OWNER/TRACKER/<digits>` in
  `DEST`, exactly. A `task/OWNER/TRACKER/N-K` conflict branch is never a
  claim, and `DEST`'s own `task/<digits>` claims belong to its own
  issues: leave them alone. In the ready rule, a destination issue reads
  its claim `task/OWNER/TRACKER/<its number>` in `DEST`, in place of
  `task/<its number>`.
- **Claim and open.** Claim as [Claim](SKILL.md#claim) says, through `DEST`'s
  API: `DEST` for `REPO`, `DEST_BASE` for `BASE` and `task/OWNER/TRACKER/N`
  for `task/N`, so a 422 means another session holds it. The lease
  commit's message is `Claim OWNER/TRACKER#N for SESSION`, since a bare
  `#N` would name the destination's own issue. Open the draft
  PR in `DEST` from that branch. Its body has
  `<!-- task-issue: OWNER/TRACKER#N -->` in place of `task-issue: N`, the
  `claimed-by` and `minimal-agent` markers, and no `Closes #` line. A
  one-PR destination spec claims each member as `task/OWNER/TRACKER/M` in
  `DEST`, at its pick's lease commit. Make the worktree from the
  destination's clone, at `WORKTREES/NAME-task-N` with the local branch
  `NAME-task-N`, and push to `task/OWNER/TRACKER/N`. A conflict on a rebase
  base uses `task/OWNER/TRACKER/N-K`.
- **Sets and stacks.** A set takes in only issues whose `repo` marker
  names the same destination, or that have none when the pick has none.
  A stack stays in one repository: a destination issue stacks only on a
  PR in its destination, and a tracker issue only on a tracker PR.
- **Gate.** The destination's ruleset, CI and `lens/*` statuses gate
  the PR. Run the lenses with `REPO` set to `DEST`, and turn on
  auto-merge with `DEST`'s merge command. When a required context of
  `DEST`'s rules fails on the newest commit of `DEST_BASE`, follow
  [Red base](SKILL.md#red-base) in `DEST` before you work any other task of that
  destination: the fix's claim is `task/red-SHA7` and its PR opens
  there.
- **Tidy and merge.** No `Closes #` line reaches the tracker, so close
  each open tracker issue for which a `DEST` PR whose body has
  `task-issue: OWNER/TRACKER#N` has merged, with a marked comment naming the
  PR as `DEST#PR`. A held issue's old PR is in `DEST`: read it with
  `gh pr view P --repo DEST --json state,mergeCommit`. After the merge,
  delete each member's `task/OWNER/TRACKER/M` ref in `DEST`. A one-PR
  destination spec's PR never moves the spec, since the spec lives in
  the tracker. Once the spec has no open issue, the
  [Merged](SKILL.md#drive-a-pr) step's `fix/done-SPEC` move runs in the tracker.
- **Stale.** A destination PR is stale by the
  [Stale claims](SKILL.md#stale-claims) rule. Label the PR in `DEST` and each
  tracker issue its `task-issue` markers name.

## Sharing

Read `share` from the spec's front matter, at `BASE` in the tracker.
Without `share: true`, task text stays in the tracker: the issue's title,
its acceptance lines and the spec's path and text. Nothing you write in
`DEST` holds it:

- The PR's title is `Task OWNER/TRACKER#N`, for the pick. The plan has one
  entry per task, `OWNER/TRACKER#N`, with one step per acceptance line,
  `Acceptance K` for line `K`, plus `Checks pass.`, then the markers.
- Commit messages, the squash commit and every comment you post in
  `DEST`, the stop comment included, name the task only as `OWNER/TRACKER#N`.

```markdown
Task mtdowling/avoozl#101.

## Plan

- [ ] mtdowling/avoozl#101
  - [ ] Acceptance 1
  - [ ] Acceptance 2
  - [ ] Checks pass.

<!-- task-issue: mtdowling/avoozl#101 -->
<!-- claimed-by: loop-a -->
<!-- minimal-agent -->
```

With `share: true`, write the title, plan and messages as for a tracker
PR, with the `OWNER/TRACKER#N` marker and no `Closes #` line.
