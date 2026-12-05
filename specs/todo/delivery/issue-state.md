---
repo: self
category: Delivery
---

# Keep epic state on GitHub issues

Avoozl keeps each spec on one GitHub issue. The issue body lists the spec's
tasks as a checklist that Avoozl ticks as tasks land. Comments on the same
issue hold the state, and refs in the tracker hold the claims. A task gets
no issue of its own.
A PR from the task's branch counts as its work.

```markdown
- [x] `union-design` Design the union mapping (#31)
- [ ] `union-fixtures` Generate fixtures, claimed by @alice (#34)
- [ ] `union-release` Publish the release notes
```

Avoozl writes that checklist in spec issue #12. When Bob opens #34 from
`bob/union-fixtures` with `Part of example/widget-plans#12`, Avoozl adopts
it as the work of `union-fixtures`.

## Requirements

Today a pass stores state as JSON commit messages on an `avoozl-run/<epic>`
branch, writing a commit on almost every pass. Every clone of the tracker
downloads that history. Each destination also gets an `avoozl/<spec>/<key>`
claim branch and an `avoozl-lease/<spec>/<key>/<n>` ref for each handoff. A
task's work counts only from its claim branch, and a claim lasts until its
holder runs `avoozl handoff`. A pass also opens one issue per task, so a
20-task spec makes 21 issues and their notifications.

### Requirement IS1: State on the spec issue

1. A pass MUST NOT open an issue for a task. Each spec MUST have exactly one
   tracking issue, its spec issue.
2. A pass MUST keep every task's state in state comments on its spec issue,
   and the epic's state in one comment on the root spec's issue.
3. Task states MUST be packed into state comments in task ID order, each
   comment at most 60,000 characters. A pass MUST start a new state comment
   only when the last one is full. A state that alone would pass 60,000
   characters MUST drop the oldest wait history first. A pass MUST NOT drop
   claims, attempts or verified landings beyond what IS11.2 leaves out of
   a landed task.
4. Each state comment MUST show a short readable summary, with the state in
   an `avoozl:state` HTML comment below it.
5. A pass MUST NOT create or update an `avoozl-run/<epic>` branch or any
   `avoozl-lease/` ref.

### Requirement IS2: Write only real changes

1. A pass MUST edit a state comment only when its stored fields change.
2. Times derived from other fields, such as the next check time, MUST NOT
   be stored.
3. An unattended epic MUST record a heartbeat on the epic comment at most
   once an hour. `avoozl monitor` MUST alert after two hours without one.

### Requirement IS3: Store no free text

1. A state comment or claim commit MUST hold only task IDs, commit SHAs, enum
   values, times, numbers, GitHub logins, URLs into the tracker or a
   destination, and IDs of at most 200 characters.
2. A pass MUST NOT store task text, runner `detail`, error messages, review
   or check text, or file paths. A pass MUST fetch a runner's `detail` with
   `lookup` when it reports status.
3. A write that would store anything else MUST fail before it reaches
   GitHub, and the pass MUST report a `configuration` row naming the field.

### Requirement IS4: Task checklist

1. The spec issue body MUST hold one checklist line per task in file order:
   the task ID, its title from the approved spec, the holder's login while
   claimed, and its PR number once it has one.
2. A pass MUST tick a task's box when its landing is verified, and only
   then. A manual task's box MUST be ticked only by its person's commit, as
   today.
3. A pass MUST edit the body only when a line changes, and MUST keep the
   spec issue's marker line and any text outside the checklist.
4. Unticking a landed task's box on GitHub MUST NOT change its state. The
   next pass MUST tick it again. Unticking its box in the spec file after
   the landing reopens it, and so does an approved revision that changes
   the task text its claim recorded, as the GitHub workflow describes.
5. A writing pass MUST close a spec issue as completed once every task of
   its spec is verified done. When a closed spec issue's spec has a task
   with no verified landing, such as a task an approved revision added or
   an untick reopened, a writing pass MUST reopen the issue, at most once
   per approved spec commit, from the issue the pass already read. A spec
   issue closed as not planned MUST stay closed.

### Requirement IS5: Claim by ref

1. A pass MUST claim a task by creating the ref
   `refs/avoozl/claims/<spec>/<task>/<generation>` in the tracker for the
   task's next generation. The ref MUST point at a new parentless commit
   on Git's empty tree whose message holds the claim record: the task,
   generation, session, attempt, start, task text digest, branch and
   holder login.
2. The claim MUST go to the session whose create call succeeds. A session
   whose create call fails MUST read the ref. A ref at a commit that
   records the session's own attempt holds the claim for it, a ref at any
   other commit means the task is taken, and a missing ref lets it retry.
3. The next generation MUST be one more than the highest generation among
   the task's claim refs and its stored claims. A release MUST record the
   release and its reason on the task's state, then delete the claim ref.
   A deleted claim ref MUST count as released, whoever deleted it. A pass
   that reopens a landed task MUST release its spent claim.
4. Before landing a PR, a pass MUST verify that the PR's claim ref exists
   and points at the claim commit its attempt recorded.
5. `--mine` MUST limit a session to specs whose issue is assigned to its
   login.
6. When an approved revision changes a claimed task's own text, its
   destination is unchanged, and its branch or open PR has a commit past
   its `start`, a writing pass that controls the attempt MUST send its
   running worker one `stop` request with `reason` set to `revised`,
   through the path IF2.1 of the in-flight-stop spec uses, and record when
   it sent it on the task's state. The claim MUST stay current until the
   attempt no longer works, as IF4.1 of that spec defines it. Until then a
   pass MUST NOT dispatch, repair, update the branch of, request lens
   reviews for, or land the task. The pass MUST then release the claim
   with reason `revised` and claim the task again for the new text under
   the usual claim rules. The new claim MUST keep the task's branch, its
   open PR and the old `start`, and set `existingHead` to the branch head,
   as IF4.4 of that spec requires. A pass or worker MUST NOT force push or
   rebase the branch, so every commit pushed under the old claim stays in
   the PR. Lens reviews MUST run again for the new text.
7. A claim whose destination changed MUST keep its claim and wait for a
   person on an `approval` row asking to reconcile the changed assignment
   with its existing claim, with or without pushed work.
8. When a task's landing is verified, a pass MUST record it on the task's
   state, then delete the task's claim ref. A pass MUST delete any claim
   ref whose generation the state records as released or landed.
9. A stored claim with no release whose ref is missing, or points at
   another commit, MUST count as released with reason `vanished`. The
   holder's next pass MUST report the release and that its worker should
   stop. The next claim MUST keep the task's branch and open PR.
10. A pass MUST read a tracker's claim refs with one matching-refs call on
    `refs/avoozl/claims/`. Apart from IS9.5, a pass MUST NOT read claim or
    release comments.

### Requirement IS6: Adopt a task PR

1. A pass MUST adopt an open PR into the task's destination base whose head
   branch is the task's expanded `branch` name for some login, from the
   destination or a repository listed in `publishedHeads`.
2. An unclaimed task MUST be claimed for the PR author with no session. A
   task already claimed by the PR author MUST keep its claim and adopt the
   PR.
3. A pass MUST NOT adopt a PR for a task claimed by another login. It MUST
   show a `conflict` row naming both PRs.
4. When two open PRs match the same task, a pass MUST adopt neither and
   MUST show a `conflict` row listing them.
5. An adopted PR MUST pass the same checks, review and base verification as
   any task PR. Its start MUST be its merge base with the destination base
   at adoption.
6. A task with an adopted PR and no session MUST name the PR author as the
   owner of each repair and base update.
7. A task PR body MUST say `Part of` the spec issue, never `Closes`, so a
   merge doesn't close the spec issue.

### Requirement IS7: Release by reassignment

1. When a login leaves the spec issue's assignees, the next pass MUST
   release every claim that login holds on the spec.
2. Each released task's next claim MUST go to an assignee of the spec issue
   when it has one. The new holder MUST keep the task's open PR and branch.
3. The released session's next pass MUST report that its claim was
   released by reassignment and that its worker should stop.
4. `avoozl handoff` MUST keep its pause, release and resume operations for
   transfers of one task between sessions.

### Requirement IS8: Name branches

1. A destination MAY set `branch`, a template that uses `{spec}`, `{task}`
   and `{login}`. The default MUST be `avoozl/{spec}/{task}`.
2. A template MUST use `{task}`, so each branch names one task.
3. An assignment MUST give the expanded name.
4. `avoozl validate` MUST report `claim.invalid-id` when a template expands
   to a name Git rejects or has no `{task}`.

### Requirement IS9: Migrate

1. When an epic has an `avoozl-run/<epic>` branch and no state comments, a
   pass MUST copy its tasks, claims, attempts and landings into comments,
   keeping only the IS3 fields.
2. A lease generation MUST carry over as the claim generation.
3. When a spec has task issues, a pass MUST copy their state and current
   claims into the spec issue's comments, keeping claim generations, then
   close each task issue as not planned with a comment linking the spec
   issue.
4. After migrating, a pass MUST NOT read the branch, the lease refs or the
   task issues again, and it MUST show the owner the refs that can be
   deleted.
5. A stored claim that names a claim comment and has no claim ref MUST
   get its ref once. A writing pass MUST read that comment by its ID,
   create the ref from its record under IS5.1 and IS5.2, and store the
   claim commit in place of the comment ID. A claim whose comment is gone
   MUST count as `vanished` under IS5.9. Claim and release comments MUST
   stay on the issue.

### Requirement IS10: Link the approved revision

1. The spec issue body MUST link the PR that approved the revision Avoozl
   works from. When that revision has no PR, the body MUST link its commit
   and say it was pushed with no PR.
2. The body MUST link the spec at the approved commit, as a `blob` URL for
   a file spec and a `tree` URL for a folder spec, with the path the spec
   had at that commit.
3. A writing pass MUST rewrite both links when a new approved revision
   arrives, in the same body edit as the checklist, and MUST keep text
   outside the revision region. Finding the links MUST NOT add a GitHub
   call, and the path MUST NOT be stored.

### Requirement IS11: Quiet spec issues

1. A comment a pass posts on a spec issue for a claim or a release MUST
   write a login in code style, never as an @-mention.
2. A landed task's state MUST NOT keep the attempt's ID, session, run,
   start, approval, authors, prerequisites, early start, existing head,
   lease commit, epic or tracker, the per-head event times, the repair
   rounds, retry count, provider wait, restart, update and conflict pairs,
   auto-merge, gate, lens acceptance, publication, stacking and rebuild
   records, the merge record, or the receipt's
   pre-merge `base`. Of the approvals it MUST keep only each spec's
   revision, of the destination only `repository`, `base`, `checks`,
   `lenses`, `reviewers`, `reviews`, `reviewRoles` and `landing`, and of
   its last repair only the key. It MUST keep every other field, among
   them its phase, wait history, receipt, claim, branch and generation.
3. A pass MUST read a landed task stored in the full form as before, and
   its next save MUST write the short form.
4. When a state comment has room for the first task of the spec's next
   state comment, a save MUST move that task into it, and MUST delete a
   state comment left with no tasks.

## Design

### D1 Why comments

A comment is invisible to clones and lives with the tracker, so a private
tracker keeps its state private even when the destination is public. Edits
send no notifications. The state block writes `-` as `\u002d` so it
can't close the HTML comment. The comment and its edit history are visible to
anyone who can read the issue, which is why IS3 checks every write.

### D2 One issue per spec

A task issue gave each task a hand-off point and its own thread, but the
spec issue's assignee already decides which login drives a spec, and talk
about a change happens on its PR. One issue per spec cuts the issues and
their notifications to one per spec and cuts the API calls each pass makes.
The checklist gives the progress view that sub-issues gave. Body and
comment edits send no notifications, so ticking a box is quiet.

Packing task states in ID order keeps each comment's set of tasks stable,
so a change to one task rewrites one comment. A spec with many large states
uses a few comments, never one per task.

### D3 Claims as refs

GitHub's create-reference call fails when the ref already exists, so
creating a claim ref elects one holder for each task and generation with
no reread. The claim commit has no parents and the empty tree, so it adds
no files and shares no history with any branch. Its message carries the
claim record in an `avoozl:claim` block under the IS3 rule. A 422 can also
mean a validation error or rate limiting, so IS5.2 reads the ref before
treating the task as taken.

A release deletes the ref instead of creating the next generation's ref.
Live refs then match live claims, one call lists them, and a finished task
leaves no ref. The state records each claim and release before its ref
goes away, so the next claim still counts past that generation. If a lost
state write let a generation repeat, the landing check still compares the
claim commit, so an old attempt can't pass for the new one. GitHub's
garbage collection removes a deleted ref's commit.

Claim refs live in the tracker, so a private tracker keeps them private.
A default clone fetches only branches and tags, and GitHub's branch and
tag lists don't show `refs/avoozl/`. Branch and tag rulesets don't match
these refs, so any writer can create or delete one, as any writer can post
or delete a comment. A pass trusts every claim ref, since only a writer
can make one, and IS5.9 turns a deleted ref into a visible release.

Reading claims takes one matching-refs call per tracker and no permission
check. A claim takes two calls, creating the commit and the ref. A
release, a landing and the landing check each take one call.

State comments use last-write-wins: a pass rereads the comment just before
it saves and merges per task. A lost write only repeats an observation or
a feedback delivery, and the attempt ID lets a runner ignore the
duplicate.

### D4 Finding task PRs

With no task issue, a PR can't name its task by closing an issue. The head
branch names it instead, through the destination's `branch` template, which
Git already records. The activity poller reads open PRs into each
destination base, so adoption needs no extra sweep. A PR on any other
branch isn't a task PR.

### D5 What stays

Spec issues, the paused label, `avoozl handoff` and verified
landings stay as they are.

### D6 Revised task text

A claim records its task's own text. When an approved revision changes that
text before any work was pushed, a writing pass releases the claim with
reason `revised` and claims the task again on the same branch. Pushed work
needs more care, because the worker may still hold commits it hasn't
pushed. Releasing first would make the worker's check before it pushes
fail, so the pass stops the worker first and releases the claim only once
the attempt no longer works, the way a held task resumes. The new
assignment carries `existingHead`, so the worker revises the work it
already pushed for the new text.

A released claim whose text changed otherwise gets a branch named for its
generation when its kept branch has work. A `revised` release keeps the
original branch instead, because that work was built for the same task.
Lens review IDs include a hash of the title and acceptance (RL2.5 of the
review-lenses spec), so a lens reviews the new text again. A changed
destination puts the work in another repository or base, and only a person
can say whether it moves, so IS5.7 keeps that claim waiting.

### D7 Revision links

A pass already finds the approving PR when it reads the approval, so the
PR number and the merge commit cost no new call. The spec's path comes
from the same Git read. A spec moves from `todo/` to `done/` as its tasks
land, so the link uses the path at the approved commit, which stays valid.
The links sit between `avoozl-revision` markers so a pass can rewrite them
without touching a person's text.

### D8 Prove claim refs live

GitHub's docs describe these calls for branches and tags. A live run on a
scratch namespace checks that they behave the same for `refs/avoozl/`
before any code relies on them.

```sh
REPO=mtdowling/avoozl
REF=avoozl/proof/$(date +%s)/cr-task/1
EMPTY=4b825dc642cb6eb9a060e54bf8d69288fbee4904
A=$(gh api "repos/$REPO/git/commits" -f message=a -f tree=$EMPTY --jq .sha)
B=$(gh api "repos/$REPO/git/commits" -f message=b -f tree=$EMPTY --jq .sha)
gh api "repos/$REPO/git/refs" -f ref="refs/$REF" -f sha="$A" --jq .ref
gh api "repos/$REPO/git/refs" -f ref="refs/$REF" -f sha="$B"
gh api "repos/$REPO/git/ref/$REF" --jq .object.sha
gh api "repos/$REPO/git/matching-refs/${REF%/*}/" --jq '.[].ref'
gh api -X DELETE "repos/$REPO/git/refs/$REF"
gh api "repos/$REPO/git/ref/$REF"
```

| Step          | Expected output                                   |
| ------------- | ------------------------------------------------- |
| First create  | `refs/avoozl/proof/<run>/cr-task/1`               |
| Second create | `Reference already exists (HTTP 422)`, exit 1     |
| Read          | the SHA in `$A`                                   |
| List          | `refs/avoozl/proof/<run>/cr-task/1`               |
| Delete        | no output, exit 0                                 |
| Read again    | `Not Found (HTTP 404)`, exit 1                    |

### D9 Quiet spec issues

GitHub notifies every login a new comment @-mentions, so a spec with 22
claims sent its driver 22 notifications that said nothing new. The claim
block already names the holder, so the text needs no mention.

A landed task's full state held about 4,000 characters, most of it for
the attempt that ran: the approval twice, each prerequisite's receipt, the
repair rounds and per-head event times. A later pass still reads part of
it. The done check reads the landed commit and the gate reads the PR head.
Reopening on a revision reads the claim and the approved
revisions. Health groups landings by destination and counts first-pass
landings by the repair key, integration matches the destination
repository and base, and the driver reads `rows[].artifact.checks` for
build times. IS11.2 keeps those fields and drops the rest, which roughly
halves a landed task's state. Reads don't depend on the form, so a full
state already on an issue reads as before and shortens on its next save.

A state comment passed tasks forward only when it overflowed, so a spec
that split into two comments stayed split after its tasks shrank. A save
now moves tasks back while they fit, and the emptied comment goes.

## Tasks

- [x] `is-quiet` Write only real changes and an hourly heartbeat [IS2.1, IS2.2, IS2.3]
  - Two passes with no GitHub changes in between edit no comment.
  - An unattended epic edits its heartbeat at most once an hour, and
    `monitor` alerts after two hours without one.
- [x] `is-allowlist` Refuse free text in stored state [IS3.1, IS3.2, IS3.3] (§D1)
  - A runner `detail`, an error message and a task title never appear in a
    state or claim comment, and status still shows the runner's `detail`.
  - A write with a disallowed field fails before any GitHub call, and the
    pass reports `configuration` naming the field.
- [x] `is-checklist` Show tasks as a checklist on the spec issue [IS4.1, IS4.2, IS4.3, IS4.4] (§D2)
  - The spec issue body lists every task with its title, holder and PR.
  - A box is ticked when, and only when, the task's landing is verified.
  - Text a person adds outside the checklist survives the next edit.
  - Unticking a landed task's box is reverted on the next pass.
  - A pass with no task change leaves the body alone.
- [x] `is-claims` Claim tasks by comment on the spec issue in place of claim and lease refs [IS5.1, IS5.2, IS5.3, IS5.4, IS5.5] (§D3)
  - Two sessions claiming the same task at once leave one claim comment.
  - Two sessions claiming different tasks of one spec each hold a claim.
  - A release followed by a claim uses the next generation.
  - A PR on a superseded generation doesn't land.
  - `--mine` skips specs whose issue isn't assigned to the session's login.
  - No pass creates an `avoozl-lease/` ref.
- [x] `is-core` Move state onto the spec issue and document it (**PARALLEL**)
  - [x] `is-store` Keep task and epic state on the spec issue [IS1.1, IS1.2, IS1.3, IS1.4, IS1.5] (§D1, §D2)
    - A pass on a fresh epic opens one issue per spec and none per task, and
      no `avoozl-run` branch.
    - A spec's task states share state comments in task ID order, and a
      change to one task edits one comment.
    - Each state comment shows a readable summary and parses back to the same
      state.
    - A state containing `--` stays inside its HTML comment.
    - An oversized task state drops old wait history and keeps claims,
      attempts and landings.
    - No pass calls the sub-issue API.
  - [x] `is-branch` Let each destination name its task branches [IS8.1, IS8.2, IS8.3, IS8.4] (§D4)
    - `"branch": "{login}/{task}"` produces `alice/union-fixtures` in the
      assignment.
    - Omitting `branch` keeps `avoozl/{spec}/{task}`.
    - A template expanding to `a..b`, and one without `{task}`, fail
      `validate` with `claim.invalid-id`.
  - [x] `is-docs` Document spec issues, claims, task PRs and branch names [IS1.1, IS4.1, IS5.1, IS6.1, IS7.1, IS8.1] (§D5)
    - `docs/github-workflow.md` describes the spec issue checklist, the state
      and claim comments, task PRs by branch, release by reassignment and
      `branch`, with no task issues.
    - `docs/external-runner.md` and `README.md` drop task issues, claim
      branches and lease refs.
    - The driver skill tells workers to push to the assigned branch and to
      write `Part of` the spec issue.
- [x] `is-pulls` Adopt task PRs and release claims by reassignment (**PARALLEL**)
  - [x] `is-adopt` Adopt a PR from the task's branch [IS6.1, IS6.2, IS6.3, IS6.4, IS6.5, IS6.6, IS6.7] (§D4)
    - A PR from `bob/union-fixtures` under `"branch": "{login}/{task}"`
      becomes the task's work and lands after normal verification.
    - A PR for a task claimed by another login, and two PRs for one task,
      each show `conflict`.
    - A fork PR counts only from a `publishedHeads` repository.
    - The PR author owns repairs on an adopted PR with no session.
    - Merging a task PR leaves the spec issue open.
  - [x] `is-reassign` Release claims when the spec issue is reassigned [IS7.1, IS7.2, IS7.3, IS7.4]
    - Unassigning a login releases its claims on the next pass.
    - Reassigning to another login moves the claims and keeps the PRs.
    - The old session reports the release and the stop request.
    - `avoozl handoff` still pauses, releases and resumes one task.
- [x] `is-migrate` Move existing epics onto their spec issues [IS9.1, IS9.2, IS9.3, IS9.4]
  - An epic with `avoozl-run/<epic>` and lease refs continues from comments
    with the same claims, generations and landings.
  - A spec with task issues continues from its spec issue with the same
    claims and generations, and its task issues are closed as not planned.
  - Free text from the branch or the task issues doesn't reach the
    comments.
  - Later passes read neither ref nor the task issues, and status lists the
    refs to delete.
- [ ] `is-revise-pushed` Keep pushed work when a revision changes task text [IS5.6, IS5.7] (§D6)
  - A claim with a pushed commit and a revised bullet gets one `stop`.
  - After the stop, the claim moves to the next generation on the same
    branch, and the PR stays open.
  - The next assignment carries `existingHead`.
  - A changed destination still shows the reconcile row.
  - `docs/github-workflow.md` and `docs/external-runner.md` describe the
    `revised` stop and the kept branch.
- [x] `is-links` Link the approving PR and the spec at its commit on the spec issue [IS10.1, IS10.2, IS10.3] (§D7)
  - A new spec issue links its approving PR and the spec's `blob` URL at
    the approved commit.
  - A new approved revision moves both links in one body edit, and a pass
    with no new revision edits nothing.
  - A revision with no PR links its commit, and a folder spec gets a
    `tree` URL.
  - An older one-line revision is replaced, and text a person added is
    kept.
  - `docs/github-workflow.md` shows the revision links.
- [x] `is-reopen` Reopen a closed spec issue when its spec gains a task that isn't done [IS4.5]
  - A spec issue closed with every task done reopens once when an approved
    revision adds a task, and a person's close at that commit stays.
  - A spec issue with every task done stays closed across passes.
  - A spec issue closed as not planned stays closed.
  - Unticking the last landed task reopens it and its spec issue.
  - `docs/github-workflow.md` describes closing and reopening spec issues.
- [x] `is-lean` Claim without mentions and keep landed task state short [IS11.1, IS11.2, IS11.3, IS11.4] (§D9)
  - Claim and release comments name logins in code style with no `@`.
  - A 27-task spec of landed tasks stored in the full form reads back
    unchanged, and its next save writes one state comment shorter than the
    full form.
  - A landed task keeps its claim, landing commit, PR head and check
    receipts, and a second save writes nothing.
  - `docs/github-workflow.md` shows the claim text and the landed short
    form.
- [ ] `cr-proof` Check claim refs live on GitHub (§D3, §D8)
  - `scripts/claim-ref-proof.ts` runs the §D8 steps on a repository named
    by a flag, under `refs/avoozl/proof/<run>/`, and deletes every ref it
    made.
  - On `mtdowling/avoozl`, each step prints its §D8 output, the ref stays
    at the first commit after the refused create, and two creates sent at
    once leave one ref and one 422.
  - While the ref is live, `git ls-remote` lists it and a fresh
    `git clone` doesn't fetch it.
  - The PR body shows each command and its output.
- [ ] `cr-build` Move claims to refs and document them (**PARALLEL**)
  - [ ] `cr-code` Claim by ref and move live claims
    - [ ] `cr-refs` Claim, release and land by claim ref [IS3.1, IS5.1, IS5.2, IS5.3, IS5.4, IS5.8, IS5.9, IS5.10] (§D3)
      - Two sessions claiming one task at once leave one claim ref, and
        the other session treats the task as taken.
      - A retry after a lost response finds its own commit and holds the
        claim, and a 422 with no ref behind it retries.
      - A release deletes the ref, and the next claim takes the next
        generation with no ref left.
      - A landed task's ref, and a leftover ref of a released generation,
        are gone after the next pass.
      - A PR whose claim ref was deleted or moved doesn't land. The
        holder's pass reports `vanished` and the stop, and the next claim
        keeps the branch and the PR.
      - A pass reads claims with one matching-refs call per tracker, and
        posts, reads and deletes no claim or release comment.
    - [ ] `cr-move` Move live claim comments to claim refs once [IS9.5]
      - A spec whose live claims are comments keeps the same holders and
        generations, now as claim refs, after one writing pass.
      - Each moved claim reads its comment once by ID, and later passes
        read no claim comment.
      - A claim whose comment was deleted counts as `vanished`.
      - Claim and release comments stay on the issue.
  - [ ] `cr-docs` Document claim refs [IS5.1, IS5.3, IS5.8, IS5.9] (§D3)
    - `docs/github-workflow.md` describes claim refs, release by deletion,
      deletion on landing, who can delete a ref and `vanished`, with no
      claim comments.
    - `docs/external-runner.md`, `README.md` and the driver skill name
      claim refs in place of claim comments, and the skill's worker checks
      its claim ref before a push.
