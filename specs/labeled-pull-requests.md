---
repo: avoozl
category: GitHub
---

# Labeled pull requests

## Requirements

### Introduction

A writer hands someone else's open pull request to Avoozl by adding the
execution label and assigning Avoozl's login. Avoozl adopts it as task
`pr-<number>` and lands it in that same pull request.
[Workflow v1](../docs/github-workflow.md#11-labeled-issues) section 11 holds
the labeled issue rules this mirrors.

#### Done when

- A writer-labeled fork pull request assigned to Avoozl alone lands in the same pull request, with its author as the squash commit's author and no `Co-authored-by` line for the owner.
- An author's push, an edit, a removed label or a close after the label stops the task, and Avoozl never closes the pull request.

#### Words

| Word | Meaning |
| --- | --- |
| Execution label | A label in `labels.execute` that hands an issue or pull request to this runner |
| Authorized head | The commit the pull request's head branch held at the authorizing `labeled` event |
| Run surface | The files that decide what runs on this machine or in CI (§D2) |

#### Requirement LP1: Execution label

1. `labels.execute` SHALL list the execution labels, with the limits of `labels.require`, and has no default.
2. Labeled issues and labeled pull requests SHALL qualify by `labels.execute` and `labels.exclude`; `labels.require` SHALL filter spec issues only.
3. **Settings › Repository setup** SHALL edit `labels.execute`.
4. The avoozl repository's `.avoozl.json` SHALL set `labels.execute` to `["avoozl:fix"]` and leave `labels.require` unset.

#### Requirement LP2: Authorization

1. A pull request SHALL qualify only when it is open, targets the base branch, is not from a claim branch, carries every execution label from a writer and no excluded label, and is assigned to Avoozl's login alone.
2. The newest execution label event SHALL authorize the title, body and authorized head at that moment.
3. A removed label, a rename, a body edit, or a push to the head branch other than Avoozl's own fast-forward SHALL end authorization until a writer relabels.
4. An unclear label event, edit time or push history SHALL refuse the pull request with its reason (§D1).
5. A body over 4,000 characters SHALL hold the task with a decision.

#### Requirement LP3: Task

1. The task's ID and spec name SHALL be `pr-<number>`, its title the pull request's title cut to 200 characters.
2. Its done bullets SHALL be the body (or the title when empty), then "The repository's checks pass on the exact head that lands."
3. The task SHALL pin the title, body and authorized head, and run when the loop runs issues.

#### Requirement LP4: Work on the pull request's branch

1. The claim branch SHALL be `avoozl/pr-<number>/pr-<number>`, created at the authorized head, which is the lease's start commit.
2. Every lease commit SHALL record `Pull #<number> label event <id> head <sha>`.
3. Avoozl SHALL reach the head branch only by fast-forwarding it to a commit already on the claim branch while it holds the lease, never by force push or rebase.
4. A base conflict SHALL be fixed by merging the base into the claim branch, with one notes comment on the pull request.

#### Requirement LP5: Branch Avoozl cannot push to

1. When a needed push is refused, the task SHALL hold with one Needs you row naming the reason and the two ways on: the author allows maintainer edits, or a person lands it as it is.
2. Avoozl SHALL open no replacement pull request.
3. A head that needs no change SHALL land with no push to the head branch.

#### Requirement LP6: Untrusted code

1. Before any worker, reviewer, check, prepare command or worktree helper runs a head holding commits Avoozl did not write, the run gate (§D2) SHALL pass.
2. Such a head's checks SHALL run in `sandbox` isolation only, with no push, GitHub or provider credentials.
3. The pull request's text and code SHALL reach briefs only as quoted data, and the briefs SHALL say the head holds an outside author's commits.

#### Requirement LP7: Fork CI

1. Required checks SHALL count only from runs on the exact head that lands.
2. Avoozl SHALL approve a held workflow run only under §D2, and show any other held run in Needs you.
3. Avoozl SHALL never dispatch or re-run a workflow on the head.

#### Requirement LP8: Review

1. The review diff SHALL run from the merge base to the head, so it holds the author's commits.
2. A first review round SHALL run on the authorized head before the worker starts.

#### Requirement LP9: Landing

1. The task SHALL land by the repository's landing setting in the same pull request, alone, never in a merge batch.
2. Right before merging, arming auto-merge or pushing the base, Avoozl SHALL re-check LP2, the head and the lease's label event, and hold on a failure.
3. Avoozl SHALL never mark someone else's draft ready.
4. A squash SHALL use the message in §D3.
5. In `direct` mode Avoozl SHALL fast-forward the head branch before the base, so GitHub marks the pull request merged.

#### Requirement LP10: Release

1. A removed label, a close or an ended authorization SHALL stop the worker, release the lease, and delete the claim branch and its leases.
2. A merged pull request SHALL make the task done, whoever merged it.
3. Avoozl SHALL never close, reopen, edit or unlabel a pull request it did not open.
4. If GitHub does not mark a `direct` landing merged, Avoozl SHALL comment the landed commit once and leave the pull request open.

#### Requirement LP11: Workflow v1 and its kit

1. Section 11 of `docs/github-workflow.md` SHALL be titled "Labeled issues and pull requests" and hold the pull request rules as 11.5 onward.
2. No other section or rule SHALL change its number.
3. Every new rule SHALL have a kit case, or a Kit coverage row saying what the kit leaves out.

#### Requirement LP12: Proof

1. A manual proof on a scratch repository with a fork and a second login SHALL show LP2, LP4, LP5, LP6, LP9 and LP10, with a receipt under `docs/evidence/`.

## Design

### D1. Authorization (LP2)

Each pass reads the repository's issue list once; its pull requests go to
the labeled pull request reader instead of being skipped. For each open one
assigned to Avoozl alone, Avoozl reads its fields in one GraphQL query per
repository, its issue events, and the head branch's push history from
`GET /repos/{head}/activity?ref=refs/heads/{branch}`. GraphQL gives no push
times, so the activity list is the only source of the authorized head: the
`after` commit of the newest push at or before the label event.

Edits come from GraphQL `lastEditedAt`, as for labeled issues; a reply that
leaves it out refuses. Checks run in this order:

| Check | Reason |
| --- | --- |
| Not open | `it is closed` |
| Base is not the repository's base branch | `its base is <base>` |
| Head ref starts with `avoozl/` | `it is a claim branch's pull request` |
| Not assigned to the login alone | `it is not assigned to <login> alone` |
| Labels fail (LP1.2) | the label reason |
| Label event with no ID or time | `its label event is unclear` |
| `renamed`, or `lastEditedAt`, after the event | `its text changed after the label` |
| `lastEditedAt` missing from the reply | `GitHub did not say whether it was edited` |
| No push at or before the event, or the read failed | `its push history is unclear` |
| A later push by another login, a force push, a branch deletion, or an `after` not on the claim branch | `its head changed after the label` |
| Current head neither the authorized head nor on the claim branch | `its head changed after the label` |

A push Avoozl's own fast-forward lost to a moved remote re-reads this table.
The same checks run again before landing (LP9.2).

shortcut: one activity read of 100 entries per pull request per pass; page
it when a head branch takes more than 100 pushes.

### D2. Run gate (LP6, LP7)

The gate runs before anything executes a head with commits Avoozl did not
write. It passes when all three hold:

1. The pull request's title, body and diff from the merge base pass the
   content rules.
2. The diff touches no run surface path, or a person pressed **Run anyway**
   for this exact head. A new head holds again.
3. The repository's `isolation.run` is `sandbox` and the machine has a
   sandbox.

A hold is one Needs you row naming the files or the reason, for example
"Pull request #41 changes files that decide what runs: `package.json`. Read
them, then press **Run anyway** for `0a1b2c3d4e5f`." The tick sends one
decision notice when it holds, naming the pull request, its author, head and
reason and the `avoozl run-anyway` command. A hold still waiting after
`delivery.runGateRemindMinutes` (default 60) gets one more notice, and its
row shows Overdue. `avoozl status` lists each hold with the minutes it has
waited. A new head is a new hold and starts over.

The run surface is fixed:

- `.github/workflows/**` and `.github/actions/**`
- `.avoozl.json`, `scripts/worktree`, and every path a `checks` or
  `isolation.prepare` argv names
- `package.json`, `package-lock.json`, `npm-shrinkwrap.json`, `.npmrc`,
  `pnpm-lock.yaml`, `yarn.lock`, `.yarnrc.yml`
- `.gitattributes`, `.gitmodules`, `.githooks/**`, `.husky/**`

A workflow run GitHub holds for a maintainer (`action_required`) is approved
with `POST /repos/{o}/{r}/actions/runs/{id}/approve` only when its head is
the authorized head or on the claim branch, the gate passed for that head,
and the diff touches nothing under `.github/`. The approve call is a
low-risk job in the credentials job table. Any other held run is a Needs
you row with its link.

### D3. Landing (LP9)

Avoozl writes the squash message itself: the title `<pull request title>
(#<number>)`, and a body of one `Co-authored-by` line for each other commit
author who is neither the pull request's author nor Avoozl's git identity,
empty when there is none. GitHub adds its own `Co-authored-by` lines only
to its default message, so an explicit message names no co-author for the
owner. GitHub records the pull request's author as the squash commit's
author, as `81c2f93b2` on main shows; its default message there added the
owner as a co-author. A `merge` keeps each commit's author.

## Tasks

Tasks run in list order, and each phase waits for the one above it. Tests
use isolated temporary workspaces, real git with a bare remote, and a fake
GitHub API. Task IDs start with `lpr-`.

### Phase 1: Workflow rules

- [x] `lpr-1.1` Write the labeled pull request rules into Workflow v1 [LP11.1, LP11.2]
  - Section 11 of `docs/github-workflow.md` is "Labeled issues and pull requests", and rules 11.5 onward state LP2, LP4, LP5, LP6.1, LP7, LP8.1, LP9 and LP10 in RFC 2119 words
  - Rule 11.1, Terms, 9.1, 9.2, 12.1, 18 and 20.8 name the execution label and labeled pull requests, and Optional parts has a Labeled pull requests row
  - No other section or rule changes its number, and the `#11-labeled-issues` links and the scenarios page use the new anchor
  - `docs/glossary.md` defines the three Words

### Phase 2: Execution label

- [x] `lpr-2.1` Add `labels.execute` [LP1.1, LP1.2, LP1.3]
  - The schema, the label readers and **Settings › Repository setup** meet LP1.1 to LP1.3
  - `labeled-issues` and `labeled-issue-close` use `labels.execute` and pass
  - `docs/github.md` names `labels.execute`

### Phase 3: Reading and claiming

- [x] `lpr-3.1` Read labeled pull requests [LP2, LP3] (§D1)
  - Each refusal of the §D1 table has its own test
  - A qualifying pull request becomes the LP3 task and links the pull request in the drawer
- [x] `lpr-3.2` Claim at the authorized head [LP4.1, LP4.2]
  - A fork pull request's claim starts at the authorized head
  - `avoozl rebuild` restores the task from the lease line

### Phase 4: Running untrusted code

- [x] `lpr-4.1` Gate every run [LP6] (§D2)
  - Each gate condition holds with its Needs you row, and no process starts on a held head
  - **Run anyway** passes one head only
- [x] `lpr-4.2` Approve fork CI only for gated heads [LP7] (§D2)
  - The approve job is low-risk, and a test finds no dispatch or re-run call
- [x] `lpr-4.3` Review the author's commits [LP6.3, LP8]
  - A test finds the review range starts at the merge base and holds the author's commit

### Phase 5: Pushing, landing and release

- [x] `lpr-5.1` Push to the pull request's branch and land it [LP4.3, LP4.4, LP5, LP9] (§D3)
  - Tests cover a fast-forward, a refused push, a head that needs no push, a conflict, a failed re-check, a draft and `direct` mode
  - The squash message matches §D3
- [x] `lpr-5.2` Release the claim and turn it on here [LP1.4, LP10]
  - Each LP10 case has a test, and the fake GitHub records no write to the pull request on release
  - The avoozl repository's `.avoozl.json` meets LP1.4

### Phase 6: Workflow kit

- [x] `lpr-6.1` Add the labeled pull request cases [LP11.3]
  - Kit cases cover authorization, head pushes, the run gate, review range, landing and release, and pass through Avoozl's adapter
  - `workflow-kit/README.md` names the new case fields, the new rules link their scenarios, and `npm run kit:docs` regenerates the scenarios page

### Phase 7: Proof

- [x] `lpr-p1` Proof: an outside pull request lands through its label [LP12] (**MANUAL**)
  - Built: #1038 (23035749d) landed through its label, merged by Avoozl after 3-OS CI with its author as commit author and no co-author line; #1036 (19463c512) landed the same way by hand with its author kept
  - Setup: a scratch repository in `pr` landing with `auto` and `squash`, required CI and `labels.execute`; a second login forks it and opens three pull requests: one with a failing test, one changing `package.json`, one with maintainer edits off that needs a fix
  - Action: a writer labels and assigns all three; the author pushes to the first after the claim; the writer relabels it; the writer unlabels the third
  - Expected: the first lands in the same pull request with the author as commit author and no co-author line for the writer, after stopping on the late push; the second holds on `package.json` with no check run; the third holds, opens no pull request, and its unlabel deletes the claim and writes nothing to it
  - Expected result observed; receipt under `docs/evidence/`, screenshots checked and not kept in git
