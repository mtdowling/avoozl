---
repo: self
category: Delivery
---

# Refresh spec issues and clean up removed tasks

Avoozl keeps each spec issue's checklist current with the approved spec,
paused or not, and it releases the claims of tasks a revision removed. Work
pushed for a removed task stays on its branch and PR until a person decides.

```sh
avoozl handoff union-mapping --refresh --session "$SESSION_ID"
avoozl handoff union-mapping --prune --session "$SESSION_ID"
avoozl handoff union-mapping --prune union-cache --session "$SESSION_ID"
```

Alice pauses `union-mapping` and merges a revision that renames
`union-fixtures` to `union-samples` and removes `union-cache`. The first
command rewrites the checklist on spec issue #12 to the new task IDs and
writes nothing else. The second releases the claim on `union-fixtures`,
whose branch has no commits, and drops its stored state. `union-cache` has
PR #34 open, so the second command keeps it and lists it. The third
releases `union-cache` by name and leaves PR #34 and its branch as they
are.

## Requirements

Today a pass rewrites the checklist (IS4 of the issue-state spec) only
when it may write, and a paused epic's pass writes nothing, so a revision
merged during a pause leaves the old task IDs on the spec issue. No
command runs the checklist step alone. A pass, `handoff` and the claim
reader also look only at task IDs in the approved plan. A claim or a
stored task state for a task a revision removed is never read again, and
`handoff --release` can't release it.

### Requirement RC1: Refresh the checklist

1. Every writing pass MUST rewrite each spec issue's checklist from the
   approved plan and the stored landings, holders and PRs, including on a
   paused epic. A paused pass MUST make no other write.
2. `avoozl handoff SPEC --refresh` MUST rewrite the checklists of every
   spec issue in the epic `SPEC` names, on a paused or running epic, and
   write nothing else.
3. A refresh MUST NOT claim, release, dispatch, stop, repair, update a
   branch, change a PR, post or edit a comment, change a label, or close
   or reopen an issue.
4. A refresh MUST keep IS4's rules: it edits a body only when a line
   changes, keeps the marker line and the text outside the checklist, and
   skips an issue with the `avoozl:stopped` label.
5. A checklist line MUST show a holder only for a current claim on that
   task ID. A removed task's claim MUST NOT show on any line.
6. `--refresh` MUST require a session with write access to the tracker or
   the configured runner identity, as the other `handoff` writes do. It
   MUST report the issues it edited.

### Requirement RC2: Find removed tasks

1. A task MUST count as removed when a spec still in the epic has a stored
   task state or an unreleased claim comment for its ID, and the approved
   plan has no task with that ID.
2. A removed task MUST count as having work when its stored attempt's
   branch has a commit past the attempt's `start`, or an open PR has that
   branch as its head.
3. `avoozl handoff SPEC --json` MUST list each removed task with its spec,
   claim generation and holder, branch, PR URL, and whether it has work.
4. A pass MUST report a removed task with work as a `conflict` entry in
   `waits`, with a notice naming the task, its branch and its PR. It MUST
   report a removed task with no work only in `actions` when it releases
   it.
5. A removed task with a verified landing MUST stay as stored and MUST NOT
   be listed, released or reported.

### Requirement RC3: Release removed tasks with no work

1. A writing pass on a running epic MUST release the claim of each removed
   task with no work, with reason `removed`, and drop its stored task
   state.
2. A `removed` release MUST count from any writer, as a `revised` one
   does.
3. When the removed task's attempt has a running remote run, the pass MUST
   send the host one `stop` request with `reason` set to `removed`. For a
   laptop session's attempt, the pass MUST add an action telling that
   session to stop its worker.
4. `avoozl handoff SPEC --prune` MUST do the same on a paused or running
   epic, with the access `--refresh` needs, and leave the epic's pause as
   it was.

### Requirement RC4: Keep the work of removed tasks

1. A pass MUST NOT release, prune, close, delete or force push anything
   for a removed task with work, and MUST NOT delete its branch.
2. A writing pass that controls the attempt MUST send one `stop` request
   with `reason` set to `removed`, and MUST turn auto-merge off on the
   open PR once. It MUST NOT mark the PR draft or close it.
3. `avoozl handoff SPEC --prune TASK...` MUST release each named removed
   task, with or without work, and drop its stored task state. It MUST
   leave the branch, its commits and the PR as they are. It MUST refuse a
   name that the plan still has or that isn't removed.
4. `--prune TASK` MUST require a session with write access, and MUST
   refuse the runner identity, so only a person's session releases work.
5. After a prune, the gate MUST treat the PR as one no task holds, and a
   pass MUST NOT report it again.

### Requirement RC5: Bounded calls

1. Every GitHub read and write MUST go through Avoozl's GitHub layer.
2. A pass MUST find removed tasks from the spec issue comments and the
   state it already reads, and add at most one branch read and one PR read
   per removed task with an attempt.
3. A refresh MUST make at most one body edit per spec issue and no other
   write.

## Design

### D1 Why a paused pass refreshes

A pause stops work, and the checklist is a view of work, not work. A body
edit sends no notification and changes no claim, so it can't disturb a
handoff in progress. Doing it on every writing pass means a runner that
walks the tracker keeps every paused epic's checklist current on its own,
and `--refresh` gives a person or a laptop session the same edit now, on
one epic, without a pass that could dispatch.

### D2 Why refresh writes no state

State comments store task IDs, SHAs and enum values, never task text
(IS3 of the issue-state spec). A revision therefore makes no stored field
stale except the entries of removed tasks, and those belong to the
release in RC3, which posts a comment. Keeping refresh to body edits
makes it safe on any epic and at any time.

### D3 Removed means gone from the plan

Avoozl has no rename. A renamed task is a removed task plus a new one, and
the new one starts unclaimed at generation 1. The old claim holds nothing
the plan can use, so a claim with no work is released on sight, the same
way a pass releases a `revised` claim with no pushed work. Any writer may
post the release, because the merged revision already
approved the removal.

### D4 Work waits for a person

Commits on a removed task's branch may be the start of its replacement, or
work the revision meant to drop. Only a person can tell. Avoozl stops the
worker, turns auto-merge off so the PR can't merge unseen, and shows one
`conflict` entry. The person can adopt the work by hand under the new task,
close the PR, or run `--prune TASK`, which ends Avoozl's interest and
leaves the branch and PR for GitHub's normal flow. Nothing Avoozl does
here deletes a commit.

### D5 Calls per pass

| Read or write | Calls |
| --- | --- |
| Spec issue comments | 0 added, already read for claims |
| Removed task branch and PR | 0 to 2 reads each |
| Release comment | 1 per removed task with no work |
| Host `stop` | 1 per removed task with a run |
| Auto-merge off | 1 per removed task's PR with it on |
| Checklist | 0 or 1 body edit per spec issue |

### D6 Test plan

Each case runs over an isolated fixture: a fake GitHub, a fake host and a
compiled plan, as the existing epic tests do. The fixture claims tasks,
then approves a revision that renames one and removes another.

| Case | Expected |
| --- | --- |
| Paused pass after a rename | body has new ID, nothing else written |
| `--refresh` on a running epic | body edits only, no assignment |
| `--refresh` twice | second edits nothing |
| Stopped spec issue | body left alone |
| Renamed task's old claim | no holder on any line |
| Removed, no work, running epic | `removed` release, state dropped |
| Removed, no work, remote run | 1 `stop` with `removed` |
| `--prune` on a paused epic | releases, epic stays paused |
| Removed with an open PR | `conflict` wait, auto-merge off |
| Second pass on the same PR | no new `stop` or write |
| `--prune TASK` with work | released, branch and PR unchanged |
| `--prune TASK` by the runner | refused |
| `--prune` of a plan task | refused |
| Removed task with a landing | not listed or touched |
| `removed` release by another writer | counts |

## Tasks

- [ ] `rc-build` Refresh checklists and clean up removed tasks (**PARALLEL**)
  - [ ] `rc-refresh` Refresh spec issue checklists on paused and running epics [RC1.1, RC1.2, RC1.3, RC1.4, RC1.5, RC1.6, RC5.1, RC5.3] (§D1, §D2, §D6)
    - A writing pass on a paused epic after a rename rewrites the
      checklist to the new ID and makes no other GitHub write.
    - `handoff SPEC --refresh` on a running epic edits only spec issue
      bodies and makes no assignment, claim or comment.
    - A second refresh edits nothing, and a stopped spec issue is left
      alone.
    - A renamed task's old claim shows no holder on any line.
    - A `--refresh` with no session and not the runner is refused.
  - [ ] `rc-removed` Release removed tasks and keep their work
    - [ ] `rc-find` Find removed tasks and list them [RC2.1, RC2.2, RC2.3, RC2.4, RC2.5, RC5.2] (§D3, §D5, §D6)
      - `handoff SPEC --json` lists a removed task's spec, claim, branch,
        PR and whether it has work.
      - A pass reports a removed task with an open PR as a `conflict`
        wait naming the task, branch and PR.
      - A removed task with a verified landing isn't listed or reported.
      - A pass adds no comment read for removed tasks.
    - [ ] `rc-release` Release removed tasks with no work and keep the rest [RC3.1, RC3.2, RC3.3, RC3.4, RC4.1, RC4.2, RC4.3, RC4.4, RC4.5] (§D3, §D4, §D6)
      - A writing pass on a running epic posts a `removed` release for a
        removed task with no work and drops its stored state.
      - A removed task with a running remote run gets one `stop` with
        `reason` `removed`.
      - `handoff SPEC --prune` does the same on a paused epic and leaves
        it paused.
      - A removed task with an open PR keeps its claim, branch and PR,
        gets auto-merge turned off once and gets no second `stop`.
      - `--prune TASK` releases a removed task with work and leaves its
        branch head and PR unchanged. The gate then treats the PR as one
        no task holds.
      - `--prune TASK` by the runner identity, or for a plan task, is
        refused.
      - A `removed` release posted by another writer counts.
  - [ ] `rc-docs` Document refresh and removed tasks [RC1.1, RC1.2, RC2.4, RC3.1, RC4.3] (§D1, §D4)
    - `docs/github-workflow.md` says a paused pass keeps the checklist
      current, shows `--refresh` and `--prune`, and says what happens to a
      removed task's claim, branch and PR.
    - `docs/external-runner.md` lists `removed` as a `stop` reason.
    - The driver skill tells the driver to bring a removed task with work
      to the user and never to delete its branch.
