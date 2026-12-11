# One PR per spec

Part of the [work-loop](SKILL.md) skill. Its names, such as `REPO`, `BASE` and
`SESSION`, mean what the skill says.

An issue whose body has `<!-- spec-pr:one -->` belongs to a one-PR spec:
the whole spec lands in one PR, with one CI run and one review round. Each
task keeps its own issue.

- **Claim the spec.** After you claim your pick, claim every other open issue
  whose `spec:PATH` marker names the same spec, blocked or not, by making its
  `task/M` ref with `lease` on your pick's lease commit, as a set takes a member
  in. A `taken` on any of them, as
  [Other create-only refs](SKILL.md#other-create-only-refs) says, means
  another session holds part of the spec. Then release the claim: delete every
  ref you made, your pick's included, close your draft PR with a marked comment,
  and pick again. The draft PR opens first, with your pick's body alone, since
  the members' leases build on its first commit. Add the members to the body
  once every ref exists.

```sh
gh api -X DELETE repos/REPO/git/refs/heads/task/M
printf 'Released: another session holds part of the spec.\n' > released.md
sh SCRIPTS/post REPO pr-close PR released.md
```
- **Blockers.** A blocker inside the spec doesn't hold the claim, since
  the PR builds the tasks in dependency order. A blocker outside it does:
  claim the spec only when every such blocker of every member is closed.
- **Body.** The body has a `Closes #M` line, a plan entry and a
  `<!-- task-issue: M -->` marker for every issue of the spec, in
  dependency order, as a set's body does.
- **Draft work.** While the PR is a draft, build the tasks in dependency
  order. Commit each task, run only the focused test command AGENTS.md
  names, or the full checks when it names none, push it as a checkpoint
  and tick its plan entry. The plan tick is the heartbeat: it moves the
  PR's `updatedAt`, so the claim stays fresh with no CI run. Don't
  run a review round on a checkpoint. The small-PR floor doesn't apply,
  since the PR already holds the whole spec.
- **Land.** Once every task is done, move the spec from `specs/todo/` to
  the same place under `specs/done/` and tick every box, since this PR
  closes every issue it has. Then run the review rounds, which run the
  full checks and push the head, mark the PR ready and turn on
  auto-merge, as [Work the task](SKILL.md#work-the-task) steps 6 and 7 say.
