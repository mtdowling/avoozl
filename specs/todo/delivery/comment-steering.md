---
repo: self
category: Delivery
---

# Steer tasks from GitHub comments

A repository writer steers one task by posting a command comment on the
spec issue or on any task PR of that spec. The first line names the
command and the task. Avoozl acts on each command once.

```text
/avoozl steer union-fixtures
Reuse the existing decoder instead of adding a second one.
```

```text
/avoozl stop union-fixtures
```

```text
/avoozl resume union-fixtures
```

Alice owns the `union-mapping` epic, and her worker opened PR #34 for
`union-fixtures` under her login. She posts the `steer` comment above on
PR #34. The next pass sends the worker a `repair` whose source has kind
`comment`, name `alice`, the PR head and the comment's URL. The worker
pushes a fix, and the PR lands once checks pass on the new head. When she
later sees the task going the wrong way, she posts `/avoozl stop
union-fixtures` on spec issue #12. The worker stops and keeps its branch,
and the rest of the epic continues. `/avoozl resume union-fixtures` starts
it again.

## Requirements

Each spec has one spec issue, whose comments hold task state and claims,
and each task PR says `Part of` that issue, as the issue-state spec
describes. Today `avoozl:stopped` on a spec issue pauses the whole spec. A
writer's `CHANGES_REQUESTED` review on a task PR becomes a `review` repair
source. A pass ignores every other comment, and it skips reviews by the
PR's author. Each task PR opens under the owner's login, so the owner
can't steer a task through GitHub.

### Requirement CS1: Command comments

1. A pass MUST read commands from the conversation comments on the spec
   issue and on each open task PR of the spec. A pass MUST NOT read
   commands from reviews, line comments or merged and closed PRs.
2. A comment MUST be a command when the first line of its body, with
   surrounding spaces removed, starts with `/avoozl` followed by a space or
   the end of the line. Every other comment MUST be ignored.
3. A valid command line MUST be `/avoozl`, one command word and one task ID
   separated by spaces. The command words MUST be `steer`, `stop` and
   `resume`.
4. A `steer` command MUST have at least one non-blank line after the first.
   Those lines are the input. Lines after a `stop` or `resume` command MUST
   be ignored.
5. The task ID MUST name a worker task of the spec that owns the thread,
   written as in the spec's checklist or as the qualified ID `avoozl
   validate` reports. The ID MUST be required on every command, including
   one posted on that task's own PR.

### Requirement CS2: Whose commands count

1. A command MUST count only when its author has write access to the
   repository that holds the thread: the tracker for the spec issue and the
   destination for a task PR.
2. A command by the PR's author MUST count when the author has write
   access. This covers the owner when the owner's login opened the task PR.
3. A comment by the policy's `runner` login MUST NOT count.
4. Avoozl's own comments, which start with its bot line or hold an
   `<!-- avoozl` marker, MUST NOT count.
5. An assignment and each repair round MUST tell the worker never to start
   a PR or issue comment with `/avoozl`.
6. A command by an author without write access MUST be ignored with no
   reply.
7. A pass MUST read each author's write access at most once per pass.

### Requirement CS3: Act once

1. A pass MUST act on each counted command at most once, across passes,
   attempts and claims.
2. A pass MUST record, per thread, the highest comment ID it has handled,
   and MUST handle only comments above it, in ID order.
3. A command edited after it was handled MUST NOT be acted on again.
4. A command deleted before the pass that would handle it MUST NOT be
   acted on.

### Requirement CS4: Refuse a bad command

1. A pass MUST reply once, in the same thread, to a counted command whose
   command word is unknown, whose line has a missing or extra word, whose
   `steer` has no input, or whose task ID names no worker task of the
   spec.
2. A pass MUST reply once to a counted `steer` or `stop` for a task with a
   verified landing.
3. The reply MUST quote the command line, say why Avoozl refused it and
   link the comment. Avoozl MUST take no other action for that command.
4. A `stop` on a stopped task and a `resume` on a running task MUST change
   nothing and get no reply.

### Requirement CS5: Steer a task

1. Each counted `steer` MUST become one repair source with kind `comment`,
   `name` set to the author's login, `url` set to the comment's GitHub URL
   and `head` set to the task PR head the pass read, or the task branch
   head when the task has no PR.
2. A pass MUST send undelivered `comment` sources in one `repair` round to
   the task's current attempt, while its run is still working, without
   waiting for a new head. Sources found in the same pass for failed checks
   or requested changes MUST go in the same round.
3. A `steer` for an unclaimed task MUST wait and go with the task's first
   assignment, with `head` set to its start.
4. When the task's run is gone, the pass MUST give the round to a new
   assignment on the same branch and claim, as BU2.6 of the base-updates
   spec does.
5. A round that holds only `comment` sources MUST NOT count toward
   `repair-failed`.
6. The round MUST ask the worker to push a change for the input, or to
   reply on the comment's thread saying why it made none.
7. A `comment` source MUST store only IDs, logins, SHAs and URLs, as IS3
   of the issue-state spec requires. The worker reads the input on GitHub.

### Requirement CS6: Hold landing for one round

1. A pass MUST NOT land a task PR while it has an undelivered `steer`, or
   while its latest `comment` round is open.
2. A `comment` round MUST close when the PR head changes after the round
   was sent, or when a `lookup` after the round was sent reports that the
   attempt's run ended its turn or is gone.
3. Once the round closes, a pass MUST land the PR under the destination's
   usual rules on its current head, and MUST NOT hold it again for the same
   commands.
4. While the hold lasts, the task's row MUST be `repair` and name the PR.

### Requirement CS7: Stop and resume one task

1. A counted `stop` MUST stop only its task, and a counted `resume` MUST
   undo it.
2. A pass MUST NOT claim, dispatch, repair, update the branch of, or land a
   stopped task. Its row MUST be `paused` and link the `stop` comment.
3. When a task with a running attempt stops, a pass MUST send its worker
   one `stop` request: a host request for a remote run, and the task's row
   for a laptop session. It MUST tell the worker to stop working and keep
   its branch and PR.
4. A stopped task MUST keep its claim, branch, PR and recorded attempt. A
   `steer` handled while it's stopped MUST wait and go to the worker after
   it resumes.
5. After a `resume`, the next pass MUST restart a task that had a running
   attempt with a new attempt on the same branch and claim.
6. `avoozl:stopped` on the spec issue MUST keep pausing the whole spec. A
   task MUST run only when neither the label nor its own `stop` holds it.

### Requirement CS8: Bounded GitHub calls

1. Every read and write MUST go through Avoozl's GitHub layer, with its
   ETag cache, rate-limit deadline and write pacing.
2. A pass MUST reuse the spec issue comments it already reads for state
   and claims, and MUST add no read for the spec issue.
3. A pass MUST add at most one paged read of conversation comments for
   each open task PR, and none for a spec with no open task PR.
4. A pass MUST make at most one write per refused command, its reply. It
   MUST record handled IDs, sources and stops only in the state comment
   edit it already makes.

## Design

### D1 The command line

A fixed `/avoozl` prefix on the first line is quick to type and doesn't
appear in ordinary review talk, so plain comments never steer a task. The
task ID is always required because one spec issue serves every task of
the spec, and a command copied between threads then keeps its meaning.
Only conversation comments are read: a review or line comment is already
feedback through `review` sources, and reading them for commands would
add calls for every review.

The worker posts under the owner's login, so its comments can't be told
from the owner's by author. The rule that worker comments never start with
`/avoozl` is enough, because only that prefix makes a comment a command.
Avoozl's own comments start with its bot line, and the `runner` login is
the automation's own account.

### D2 Handled IDs

GitHub gives each new issue comment a larger ID. A pass stores, for the
spec issue and for each task PR, the highest ID it has handled, and reads
every comment above it. An edit keeps its ID, so it isn't handled again. A
comment deleted before a pass handles it is absent from the read. The marks
for task PRs live on each task's state and the spec issue's mark on the
spec's state, all inside the state comments.

### D3 One round, then land

A `steer` made while the worker runs arrives as a `repair` on the running
attempt, through the same path, feedback list and host request that checks
and reviews use. A `steer` on a green PR holds landing for one round so the
worker can act on it. The round ends on a new head or when the worker
finishes its turn, which the pass learns from `lookup`. The worker posts
its reply before it ends the turn, so the hold needs no new report and no
way to tell the worker's reply from the owner's. After that one round the
usual checks and reviews decide.

### D4 Stopping one task

A stop request reuses the host's request path with a new operation name,
and the local host gets it on the task's row. The stop is stored on the
task's state with the comment's ID, which IS3 allows. A stopped run has
ended, so resuming starts a new attempt on the same branch and claim,
which keeps the PR and its history.

### D5 Calls per pass

| Read or write | Calls per pass |
| --- | --- |
| Spec issue comments | 0 added, already read for state |
| Task PR conversation comments | 1 paged read per open task PR |
| Write access | 1 per new command author |
| Refusal reply | 1 per refused command |
| Handled IDs, sources, stops | 0 added, in the state comment edit |

ETags make an unchanged comment list cost a 304. A spec with no open task
PR adds no read.

## Tasks

- [ ] `cs-build` Steer, stop and resume tasks from command comments (**PARALLEL**)
  - [ ] `cs-commands` Read commands, then steer and stop
    - [x] `cs-read` Read each writer's command once and refuse bad ones [CS1.1, CS1.2, CS1.3, CS1.4, CS1.5, CS2.1, CS2.2, CS2.3, CS2.4, CS2.5, CS2.6, CS2.7, CS3.1, CS3.2, CS3.3, CS3.4, CS4.1, CS4.2, CS4.3, CS4.4, CS8.1, CS8.2, CS8.3, CS8.4] (§D1, §D2, §D5)
      - A writer's `/avoozl steer union-fixtures` on the spec issue and on
        a task PR are each read once, and the command names the task, the
        author and the comment.
      - A comment on task B's PR that names task A applies to task A.
      - A comment without the prefix, a `/avoozlx` line, a review body and
        a line comment are not commands.
      - A command by the PR author who is a writer counts. One by the
        `runner` login, one starting with the bot line and one by a login
        without write access don't, and the last gets no reply.
      - An unknown word, a missing ID, an extra word, a `steer` with no
        input, an unknown task, a manual task and a landed task each get
        one reply quoting the line, and nothing else changes.
      - Two passes over the same comments act once, and an edit after
        handling is ignored.
      - A spec with no open task PR adds no read, and a pass adds one
        comment read per open task PR.
      - Handled IDs are stored in the state comment edit, with no other
        write.
    - [ ] `cs-act` Act on steer, stop and resume (**PARALLEL**)
      - [ ] `cs-steering` Deliver steering, then hold landing for it
        - [x] `cs-steer` Send each `steer` to the task's worker as a `comment` source [CS5.1, CS5.2, CS5.3, CS5.4, CS5.5, CS5.6, CS5.7] (§D3)
          - A `steer` on a running attempt reaches it as a `repair` with
            the author, the head and the URL, without a new head.
          - It shares one round with a failed check found in the same
            pass.
          - A `steer` for an unclaimed task goes with its first
            assignment.
          - A run the host proves gone gets the round as a new assignment
            on the same branch and claim.
          - A comment-only round on two heads doesn't show
            `repair-failed`.
          - The stored source holds only IDs, logins, SHAs and URLs.
        - [ ] `cs-hold` Hold a ready PR's landing for one steering round [CS6.1, CS6.2, CS6.3, CS6.4] (§D3)
          - A PR with passing checks and reviews and a new `steer` doesn't
            land, and its row is `repair`.
          - The PR lands on the next pass after the worker pushes a head
            that passes, or after `lookup` shows the worker ended its turn.
          - After the round closes, the same command doesn't hold the PR
            again.
      - [ ] `cs-stop` Stop and resume one task by command [CS7.1, CS7.2, CS7.3, CS7.4, CS7.5, CS7.6] (§D4)
        - `/avoozl stop union-fixtures` pauses that task, and the spec's
          other tasks keep claiming and landing.
        - A stopped task gets no claim, dispatch, repair, branch update or
          landing, and its row is `paused` linking the command.
        - A running attempt gets one `stop` request and keeps its claim,
          branch and PR.
        - A `steer` handled while stopped reaches the worker after
          `resume`.
        - `resume` starts a new attempt on the same branch and claim.
        - The spec issue's `avoozl:stopped` label still pauses every task,
          and a task resumed by command stays paused while it is on.
  - [ ] `cs-docs` Document command comments [CS1.2, CS1.3, CS2.1, CS2.5, CS4.1, CS6.1, CS7.1] (§D1, §D4)
    - `docs/github-workflow.md` gives the `steer`, `stop` and `resume`
      format, where to post it, whose commands count, the refusal reply,
      the one-round hold and the task stop.
    - `docs/external-runner.md` lists the `comment` source kind and the
      `stop` operation.
    - The driver skill tells workers never to start a comment with
      `/avoozl`.
