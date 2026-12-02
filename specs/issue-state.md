---
repo: self
category: Delivery
---

# Keep epic state on GitHub issues

Avoozl keeps an epic's state in comments on its tracking issues and claims
a task by posting on the task's issue. A PR that links the task issue
counts as its work, from any branch. Reassigning the issue hands the task
to someone else.

```markdown
Claimed by @alice for this task. Work on any branch and link this issue
from the PR with `Closes example/widget-plans#12`.
<!-- avoozl:claim {"generation":1,"session":"alice-union-watch"} -->
```

Avoozl posts that comment on task issue #12 and assigns the issue to
`@alice`. When Bob opens a PR from `bob/union-fixtures` that closes #12,
Avoozl adopts it as the task's work.

## Requirements

Today a pass stores state as JSON commit messages on an `avoozl-run/<epic>`
branch, writing a commit on almost every pass. Every clone of the tracker
downloads that history. Each destination also gets an `avoozl/<spec>/<key>`
claim branch and an `avoozl-lease/<spec>/<key>/<n>` ref for each handoff. A
task's work counts only from its claim branch, and a claim lasts until its
holder runs `avoozl handoff`.

### Requirement IS1: State in issue comments

1. A pass MUST keep each task's state in one comment on the task issue, and
   the epic's state in one comment on the spec's tracking issue.
2. Each state comment MUST show a short readable summary, with the state in
   an `avoozl:state` HTML comment below it.
3. A pass MUST NOT create or update an `avoozl-run/<epic>` branch or any
   `avoozl-lease/` ref.
4. A state comment that would pass 60,000 characters MUST drop the oldest
   wait history first. A pass MUST NOT drop claims, attempts or verified
   landings.

### Requirement IS2: Write only real changes

1. A pass MUST edit a state comment only when its stored fields change.
2. Times derived from other fields, such as the next check time, MUST NOT
   be stored.
3. An unattended epic MUST record a heartbeat on the epic comment at most
   once an hour. `avoozl monitor` MUST alert after two hours without one.

### Requirement IS3: Store no free text

1. A state or claim comment MUST hold only task IDs, commit SHAs, enum
   values, times, numbers, GitHub logins, URLs into the tracker or a
   destination, and IDs of at most 200 characters.
2. A pass MUST NOT store task text, runner `detail`, error messages, review
   or check text, or file paths. A pass MUST fetch a runner's `detail` with
   `lookup` when it reports status.
3. A write that would store anything else MUST fail before it reaches
   GitHub, and the pass MUST report a `configuration` row naming the field.

### Requirement IS4: Claim on the task issue

1. A pass MUST claim a task by posting a claim comment on its issue with the
   next generation number, then rereading the issue's comments.
2. The claim comment with the lowest comment ID for a generation MUST hold
   the claim. Every other session that posted for that generation MUST
   delete its comment and treat the task as taken.
3. On claiming, the pass MUST assign the issue to the holder's login when
   GitHub allows it.
4. A release MUST post a release comment for the current generation. The
   next claim MUST use the next generation.
5. Before landing a PR, a pass MUST verify that the PR's claim is the
   current generation.

### Requirement IS5: Adopt a linked PR

1. A pass MUST adopt an open PR into the task's destination base that
   closes the task issue, from any branch in the destination or in a
   repository listed in `publishedHeads`.
2. An unclaimed task MUST be claimed for the PR author with no session. A
   task already claimed by the PR author MUST keep its claim and adopt the
   PR.
3. A pass MUST NOT adopt a PR for a task claimed by another login. It MUST
   show a `conflict` row naming both PRs.
4. When two open PRs close the same task issue, a pass MUST adopt neither
   and MUST show a `conflict` row listing them.
5. An adopted PR MUST pass the same checks, review and base verification as
   any task PR. Its start MUST be its merge base with the destination base
   at adoption.
6. A task with an adopted PR and no session MUST name the PR author as the
   owner of each repair and base update.

### Requirement IS6: Release by reassignment

1. When the holder's login leaves the task issue's assignees, the next pass
   MUST release the claim.
2. When the issue then has an assignee, the next claim MUST go to that
   login. The new holder MUST keep the task's open PR and branch.
3. The released session's next pass MUST report that its claim was
   released by reassignment and that its worker should stop.
4. `avoozl handoff` MUST keep its pause, release and resume operations for
   transfers between sessions of one login.

### Requirement IS7: Name branches

1. A destination MAY set `branch`, a template that uses `{spec}`, `{task}`,
   `{issue}` and `{login}`. The default MUST be `avoozl/{spec}/{task}`.
2. An assignment MUST suggest the expanded name, and the PR from any branch
   MUST still count under IS5.
3. `avoozl validate` MUST report `claim.invalid-id` when a template expands
   to a name Git rejects.

### Requirement IS8: Migrate

1. When an epic has an `avoozl-run/<epic>` branch and no state comments, a
   pass MUST copy its tasks, claims, attempts and landings into comments,
   keeping only the IS3 fields.
2. A lease generation MUST carry over as the claim generation.
3. After migrating, a pass MUST NOT read the branch or lease refs again,
   and it MUST show the owner the refs that can be deleted.

## Design

### D1 Why comments

A comment is invisible to clones and lives with the tracker, so a private
tracker keeps its state private even when the destination is public. Edits
send no notifications. The state block writes `-` as `\u002d` so it
can't close the HTML comment. The comment and its edit history are visible to
anyone who can read the issue, which is why IS3 checks every write.

### D2 Claims without refs

GitHub has no compare-and-swap for comments, but it gives every new comment
a larger ID. Posting a claim and rereading the comments therefore elects one
holder for each generation, which replaces both the claim branch and the
lease refs. State comments use last-write-wins: a pass rereads the comment
just before it saves and merges per task. A lost write only repeats an
observation or a feedback delivery, and the attempt ID lets a runner ignore
the duplicate.

### D3 Linking

A pass finds linked PRs through the GraphQL field `closingIssuesReferences`,
which covers both `Closes #12` and the cross-repository `Closes
example/widget-plans#12`. The activity poller already reads those PRs, so
adoption needs no extra sweep.

### D4 What stays

Task issues, the `avoozl:stopped` label, `avoozl handoff` and verified
landings stay as they are. The destination keeps only the task PR branches,
which no longer need Avoozl's names.

## Tasks

- [ ] `is-store` Keep task and epic state in issue comments [IS1.1, IS1.2, IS1.3, IS1.4] (§D1)
  - A pass on a fresh epic creates one state comment per task issue and one
    on the spec issue, and no `avoozl-run` branch.
  - Each state comment shows a readable summary and parses back to the same
    state.
  - A state containing `--` stays inside its HTML comment.
  - An oversized task state drops old wait history and keeps claims,
    attempts and landings.
- [ ] `is-quiet` Write only real changes and an hourly heartbeat [IS2.1, IS2.2, IS2.3]
  - Two passes with no GitHub changes in between edit no comment.
  - An unattended epic edits its heartbeat at most once an hour, and
    `monitor` alerts after two hours without one.
- [ ] `is-allowlist` Refuse free text in stored state [IS3.1, IS3.2, IS3.3] (§D1)
  - A runner `detail`, an error message and a task title never appear in a
    state or claim comment, and status still shows the runner's `detail`.
  - A write with a disallowed field fails before any GitHub call, and the
    pass reports `configuration` naming the field.
- [ ] `is-claims` Claim tasks by issue comment in place of claim and lease refs [IS4.1, IS4.2, IS4.3, IS4.4, IS4.5] (§D2)
  - Two sessions claiming the same task at once leave one claim comment,
    and only that session gets the assignment.
  - Claiming assigns the issue to the holder.
  - A release followed by a claim uses the next generation.
  - A PR on a superseded generation doesn't land.
  - No pass creates an `avoozl-lease/` ref.
- [ ] `is-adopt` Adopt a PR that closes the task issue [IS5.1, IS5.2, IS5.3, IS5.4, IS5.5, IS5.6] (§D3)
  - A PR from `bob/union-fixtures` that closes the task issue becomes the
    task's work and lands after normal verification.
  - A PR closing an issue claimed by another login, and two PRs closing one
    issue, each show `conflict`.
  - A fork PR counts only from a `publishedHeads` repository.
  - The PR author owns repairs on an adopted PR with no session.
- [ ] `is-reassign` Release a claim when the task issue is reassigned [IS6.1, IS6.2, IS6.3, IS6.4]
  - Unassigning the holder releases the claim on the next pass.
  - Reassigning to another login moves the claim and keeps the PR.
  - The old session reports the release and the stop request.
  - `avoozl handoff` still pauses, releases and resumes.
- [ ] `is-branch` Let each destination name its task branches [IS7.1, IS7.2, IS7.3]
  - `"branch": "{login}/{task}"` produces `alice/union-fixtures` in the
    assignment.
  - Omitting `branch` keeps `avoozl/{spec}/{task}`.
  - A template expanding to `a..b` fails `validate` with
    `claim.invalid-id`.
- [ ] `is-migrate` Move existing epics off the journal branch and lease refs [IS8.1, IS8.2, IS8.3]
  - An epic with `avoozl-run/<epic>` and lease refs continues from comments
    with the same claims, generations and landings.
  - Free text from the branch doesn't reach the comments.
  - Later passes read neither ref, and status lists the refs to delete.
- [ ] `is-docs` Document issue state, claims, adoption and branch names [IS1.1, IS4.1, IS5.1, IS6.1, IS7.1] (§D4)
  - `docs/github-workflow.md` describes the state comments, claims by
    comment, linked PRs, release by reassignment and `branch`.
  - `docs/external-runner.md` drops claim branches and lease refs from the
    assignment description.
  - The driver skill tells workers that any branch works if the PR closes
    the task issue.
