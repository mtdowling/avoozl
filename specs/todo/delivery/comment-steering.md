---
repo: self
category: Delivery
---

# Steer tasks from GitHub comments

A repository writer steers a task by commenting on its PR or its task
issue. Avoozl sends each comment to the task's worker once, as feedback
with a link. A writer stops one task by adding `avoozl:stopped` to its task
issue, and removing the label resumes it.

```text
writer comments on task PR #34 or task issue #31
  -> next pass: one `comment` source per comment, sent to the worker once
  -> PR ready to land: landing waits for that one repair round
writer adds avoozl:stopped to task issue #31
  -> only that task stops: no claim, no landing, worker keeps its branch
```

Alice owns the `union-mapping` epic, and her worker opened PR #34 for
`union-fixtures` under her login. She writes "Reuse the existing decoder"
on the PR. The next pass sends the worker a `repair` whose source has kind
`comment`, name `alice`, the PR head and the comment's URL. The worker
pushes a fix, and the PR lands once checks pass on the new head. When she
later sees the task going the wrong way, she adds `avoozl:stopped` to task
issue #31. The worker stops and keeps its branch, and the rest of the epic
continues.

## Requirements

Today `avoozl:stopped` works only on a spec issue, where it pauses the
whole spec. A writer's `CHANGES_REQUESTED` review on a task PR becomes a
`review` repair source with links to its line comments. A pass ignores PR
conversation comments, task issue comments and `COMMENTED` reviews. It
also skips every review by the PR's author, and each task PR opens under
the owner's login, so the owner can't steer a task through GitHub.

### Requirement CS1: Comment sources

1. For each task with a current, unreleased claim and no verified landing,
   a pass MUST read the conversation comments on its task PR, the PR's
   `COMMENTED` reviews with their line comments, and the comments on its
   task issue.
2. A comment MUST count when its author has write access to the repository
   that holds it, the destination for a PR and the tracker for a task
   issue, and CS2 doesn't exclude it.
3. Each counted comment MUST become one repair source with kind `comment`,
   `name` set to the author's login, `url` set to the comment's GitHub URL,
   and `head` set to the commit it was made on.
4. `head` MUST be the review's `commit_id` for a `COMMENTED` review. For a
   conversation comment or a task issue comment, `head` MUST be the task PR
   head the pass read with it, or the task branch head when the task has
   no PR.
5. A `COMMENTED` review MUST be one source whose `url` links the review and
   whose `comments` list links its line comments, as `review` sources do.
   A line comment of a `CHANGES_REQUESTED` review MUST stay in that
   review's `review` source and MUST NOT become a `comment` source.
6. A `comment` source MUST store only IDs, logins, SHAs and URLs, as IS3
   of the issue-state spec requires. The worker reads the text on GitHub.

### Requirement CS2: Whose comments count

1. A comment by the PR author MUST count when the author has write access.
   This covers the owner when the owner's login opened the task PR.
2. A comment or review by the policy's `runner` login MUST NOT count.
3. A comment whose body starts with Avoozl's bot line, `(from Avoozl bot)`,
   or holds an `<!-- avoozl` marker MUST NOT count. This covers claim,
   release, state and attention comments.
4. An assignment and each repair round MUST tell the worker to start every
   PR or issue comment it posts with the bot line, so its own comments
   never return to it.
5. A pass MUST read each author's write access at most once per pass.

### Requirement CS3: Deliver each comment once

1. A pass MUST send each counted comment to the task's worker at most
   once, across passes, attempts and claims of that task.
2. A pass MUST record delivery by GitHub ID, with issue comments, reviews
   and line comments as separate ID spaces.
3. A comment edited after delivery MUST NOT be sent again.
4. A comment that isn't in the pass's latest read MUST NOT be sent, so a
   comment deleted before delivery is dropped.
5. A comment on a task with a verified landing MUST NOT be sent.

### Requirement CS4: Send comments to the current worker

1. A pass MUST send undelivered `comment` sources in one `repair` round to
   the task's current attempt, while its run is still working, without
   waiting for a new head.
2. When the same pass also finds failed checks or a requested change, the
   `comment` sources MUST go in the same round as those sources.
3. A round that holds only `comment` sources MUST NOT count toward
   `repair-failed`, because no comment repeats.
4. When the task's run is gone, the pass MUST give the round to a new
   assignment on the same branch and claim, as BU2.6 of the base-updates
   spec does.
5. The round MUST ask the worker to push a change for each comment, or to
   reply on the PR, or on the task issue when there's no PR, saying why it
   made none.

### Requirement CS5: Hold landing for one round

1. A pass MUST NOT land a task PR while it has an undelivered counted
   comment, or while the latest `comment` round is open.
2. A `comment` round MUST close when the PR head changes after the round
   was sent, or when the worker's login posts a comment starting with the
   bot line on the PR or task issue after the round was sent.
3. Once the round closes, a pass MUST land the PR under the destination's
   usual rules on its current head. A pass MUST NOT hold it again for the
   same comments.
4. While the hold lasts, the task's row MUST be `repair` and name the PR.

### Requirement CS6: Stop one task

1. `avoozl:stopped` on a task issue MUST stop only that task when the
   label is on the issue and its latest `labeled` event for that label is
   by an actor with write access to the tracker.
2. A pass MUST NOT claim, dispatch, repair, update the branch of, or land a
   stopped task. Its row MUST be `paused` and name the task issue.
3. When a task with a running attempt stops, a pass MUST send its worker
   one `stop` request for that label event: a host request for a remote
   run, and the task's row for a laptop session. It MUST tell the worker to
   stop working and keep its branch and PR.
4. A stopped task MUST keep its claim, branch, PR and recorded attempt.
   Comments made while it's stopped MUST wait and go to the worker after it
   resumes.
5. When the label leaves the task issue, the next pass MUST resume the
   task with a new attempt on the same branch and claim.
6. `avoozl:stopped` on a spec issue MUST keep pausing the whole spec as it
   does today.

### Requirement CS7: Comments carry no commands

1. A pass MUST NOT read commands, settings or decisions from comment text.
   A comment's only effect MUST be its `comment` source.
2. Only the `avoozl:stopped` label MUST stop a task or a spec.

### Requirement CS8: Bounded reads

1. Every read and write MUST go through Avoozl's GitHub layer, with its
   ETag cache, rate-limit deadline and write pacing.
2. A pass MUST make comment reads only for tasks under CS1.1.
3. For each such task, a pass MUST add at most one paged read of the task
   PR's conversation comments, and one paged read of the PR's line
   comments only when a new `COMMENTED` review needs them. It MUST reuse
   the reviews it already reads for the PR and the task issue comments it
   already reads for claims.
4. A pass MUST read a task issue's events only when the issue carries
   `avoozl:stopped` or the task's recorded state says it's stopped.
5. Comment delivery MUST add no GitHub write beyond the state comment edit
   that records it.

## Design

### D1 Which comments

A writer can already block a task with `CHANGES_REQUESTED`, but GitHub
won't let a PR's author request changes, and every task PR opens under the
owner's login. Counting conversation comments, `COMMENTED` reviews and task
issue comments gives the owner a way in, and the write-access check keeps
outsiders out on a public repository. A `COMMENTED` review groups its line
comments, so one source per review matches how `review` sources already
link their discussion.

Avoozl's own comments start with the bot line or carry a marker. The
worker posts under the same login as the owner, so the bot line is the
only thing that tells its replies from the owner's comments. The `runner`
login is excluded because it is the automation's own account.

### D2 Delivery by ID

GitHub gives each new comment, review and line comment a larger ID within
its kind. A pass therefore stores the highest delivered ID of each kind on
the task's state, three numbers in all, and sends every counted comment
above it. An edit keeps its ID, so it isn't sent again. A comment deleted
before a pass sends it is absent from the read. The worker opens each URL
and reads the current text, so Avoozl stores no comment text.

### D3 One round, then land

A comment made while the worker runs arrives as a `repair` on the running
attempt, through the same path, feedback list and host request that checks
and reviews use. A comment on a green PR holds landing for one round so
the worker can act on it. The round ends on a new head or the worker's
reply, which the pass already reads, so the hold needs no new report from
the worker. After that one round the usual checks and reviews decide.

### D4 Stopping one task

The task issue already carries the task's claims, so its label is where a
writer looks to stop it. The same writer check as the spec label applies.
A stop request reuses the host's request path with a new operation name,
and the local host gets it on the task's row. A stopped run has ended, so
resuming starts a new attempt on the same branch and claim, which keeps
the PR and its history.

### D5 Cost

A pass already reads each task PR's reviews in `observe` and each task
issue's comments when it checks the claim. The new reads are the PR's
conversation comments, revalidated with ETags so an unchanged list costs a
304, and the PR's line comments only when a new `COMMENTED` review exists.
A pass with no claimed tasks makes no comment reads.

## Tasks

- [ ] `cs-build` Steer tasks from comments and the task label (**PARALLEL**)
  - [ ] `cs-comments` Deliver comments, then hold and stop on them
    - [ ] `cs-source` Send each writer comment to the worker once as a `comment` source [CS1.1, CS1.2, CS1.3, CS1.4, CS1.5, CS1.6, CS2.1, CS2.2, CS2.3, CS2.4, CS2.5, CS3.1, CS3.2, CS3.3, CS3.4, CS3.5, CS4.1, CS4.2, CS4.3, CS4.4, CS4.5, CS7.1, CS8.1, CS8.2, CS8.3, CS8.5] (§D1, §D2, §D3, §D5)
      - A writer's conversation comment on a task PR, `COMMENTED` review
        with line comments, and task issue comment each produce one
        `comment` source with the author, the head and the URL, and the
        review's source lists its line comment URLs.
      - A comment by the PR author who is a writer counts. A comment by the
        `runner` login, one starting with the bot line, one holding an
        `<!-- avoozl` marker, and one by a login without write access
        don't.
      - A line comment of a `CHANGES_REQUESTED` review appears only in its
        `review` source.
      - A comment on a running attempt reaches that attempt as a `repair`
        with no new head, and shares one round with a failed check found in
        the same pass.
      - A run the host proves gone gets the round as a new assignment on
        the same branch and claim.
      - A comment-only round on two heads doesn't show `repair-failed`.
      - Two passes over the same comments send them once, and a new attempt
        or claim doesn't resend them.
      - A comment edited after delivery isn't sent again, and one deleted
        before the pass that would send it is never sent.
      - An issue comment and a review with the same numeric ID are tracked
        separately.
      - A comment whose text reads like a command changes nothing but its
        source.
      - A pass with no claimed task makes no comment reads, and a claimed
        task with no new `COMMENTED` review makes no line comment read.
      - Delivery adds no GitHub write beyond the state comment edit, and
        the stored state holds only IDs, logins, SHAs and URLs.
    - [ ] `cs-after` Act on delivered comments (**PARALLEL**)
      - [ ] `cs-hold` Hold a ready PR's landing for one comment round [CS5.1, CS5.2, CS5.3, CS5.4] (§D3)
        - A PR with passing checks and reviews and a new writer comment
          doesn't land, and its row is `repair`.
        - The PR lands on the next pass after the worker pushes a new head
          that passes, or after the worker posts a reply starting with the
          bot line.
        - After the round closes, the same comments don't hold the PR
          again.
      - [ ] `cs-stop` Stop and resume one task with its label [CS6.1, CS6.2, CS6.3, CS6.4, CS6.5, CS6.6, CS7.2, CS8.4] (§D4)
        - A writer's `avoozl:stopped` on a task issue pauses that task, and
          the spec's other tasks keep claiming and landing.
        - A stopped task gets no claim, dispatch, repair, branch update or
          landing, and its row is `paused` naming the task issue.
        - A running attempt gets one `stop` request per label event and
          keeps its claim, branch and PR.
        - A comment made while stopped reaches the worker after resume.
        - Removing the label starts a new attempt on the same branch and
          claim.
        - A label added by a login without write access doesn't stop the
          task.
        - A spec issue's label still pauses every task of the spec.
        - A pass reads a task issue's events only when it carries the label
          or the task is recorded as stopped.
  - [ ] `cs-docs` Document comment steering and the task stop [CS1.1, CS2.4, CS5.1, CS6.1, CS6.3] (§D1, §D4)
    - `docs/github-workflow.md` describes which comments reach the worker,
      whose comments count, the one-round hold and `avoozl:stopped` on a
      task issue.
    - `docs/external-runner.md` lists the `comment` source kind, the reply
      that closes a round and the `stop` operation.
