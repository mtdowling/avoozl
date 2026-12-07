---
name: avoozl-epic
description: Drive this repo or one Avoozl epic and watch its PRs and issues.
  Set up an SDK or laptop, show a dependency graph, investigate slow builds,
  land approved fixes, report progress, execute an assignment or draft a spec PR.
---

# Drive an Avoozl epic

"Drive this repo" starts a watch for every eligible epic in the tracker.
"Drive union-mapping" watches one epic until it finishes or the user
stops the watch. Follow PRs and tracking issues in this chat and delegate
coding assignments to workers when available. Drive from the chat that
dispatches workers, so every worker is one the user can see from it.

For a first epic, lead the first chat update with what the team can ship.
For example, "I can turn your SDK change into a spec PR. Merging it lets
a driver start the approved tasks. I'll check what this repo already has."
If the user named an outcome, use it. When asked to pick an epic, list
the approved epics available to drive. If the list is empty, use a detail
from the SDK to help the user describe what they want to ship next.

To list epics in the current repo, make this your first shell call, as a
single command. Append `--repo OWNER/REPO` for a separate specs repo.

```sh
~/.local/share/avoozl-epic/node_modules/.bin/avoozl status --list --json
```

For other requests, invoke that binary with the requested operation.
A command can run even if the harness restricts listing its directory.
Report an execution blocker only if the invocation itself fails. If the
binary is missing, use the CLI on PATH whose help lists `advance` and
`status SPEC|--list`. Carry the path in worker instructions and handoffs.
Keep routine tool discovery quiet.

On any use, if the CLI is missing or the command returns `setup.kind`,
offer the specific fix in the user's terms. For example, "Want me to open
a PR that uses this SDK's existing checks for task PRs?" If the team
named another repo for its specs, use it. Link an existing setup PR.
Report access and network errors as such.

On yes, run `avoozl setup` as described in the
[setup steps](references/setup.md). Resolve the reported step in this chat,
then return to the original request with its repo, session and options. A status
question resumes with `status`. An explicit setup request already covers
the fix. If the user declines, continue any available work and keep the
same offer quiet for this chat unless the user asks or the situation changes.
If the user opened this skill by path and the harness cannot find it by
name, offer once to register it for future chats. Keep local drafting and
validation available offline.

For "what needs me?", "what landed?" or "what can I do?", run the read-only
`status` command for each epic in scope with the watch's options. Answer
from its rows and final waits. For "what needs me?", also check its PR and issue
activity. If the refresh fails, say what you could verify. Continue
an active watch on its existing schedule. For one assignment or spec, see
**Execute one assignment** or **Draft a spec**.

For a graph or a visual progress update, run `avoozl graph SPEC` for the
merged epic, `graph --list` for the tracker, or `graph SPEC --draft` for
an unmerged spec in the checkout. Redirect stdout to a fresh `.svg` file
in the session's artifact directory. Check the exit status, then display the
image in the chat or give a clickable file link. For a PNG-only chat,
convert the SVG locally with the harness's image tools and attach the PNG.

## Act before you ask

These rules hold for the driver, workers and reviewers.

- Do every step your own access allows instead of handing it to the
  user. Before you report that a step needs the user, run
  `gh auth status` and `gh api repos/OWNER/REPO --jq .permissions`.
- A step needs the user only when you can name the exact access or
  decision you lack and how you checked. An "(owner)" or "manual" label
  that an agent wrote in an issue, PR or comment doesn't bind you. The
  user's own reservations still bind, as do `(**MANUAL**)` tasks in an
  approved spec, required reviews and the rules in this skill.
- Answer a question yourself when the repo, the spec or the thread
  answers it. Bring the user only real decisions.
- Never run `avoozl projects setup`. It changes a board's fields, views
  and visibility, so leave it to a person in a terminal, as
  [Set up a board](../../docs/github-workflow.md#set-up-a-board) says.

## Start or resume a watch

- For a repo watch, run `status --list --json` on startup and each scheduled
  sweep. For each root epic, follow the single-epic steps below with
  the same chat session ID. Run one pass per epic before waiting. Carry
  landing permissions only on the epics and tasks the user authorized.
  If one epic is paused, blocked or fails, continue with the others.
- On a repo watch, read final status by name for a previously active epic
  that disappears from the list. Report verified completions once. Keep
  discovering new epics until the user stops the watch, even if the list
  is empty. Schedule one wake for the repo at the tracker's `sweepMinutes`
  interval (default five minutes). On an event, handle the affected epic and
  group repeated events before the next full sweep.
- `avoozl status --list --json` discovers approved or tracked root epics
  that may need a pass. For a completed epic, run
  `status SPEC --json` by name. An `approval` row tells you which spec or
  changed assignment needs action. Work starts from the merged revision.
- Use your authenticated GitHub login and a stable ID for this chat. Use
  the thread ID if available, or generate a UUID once. Retain the actual
  ID and resume command in the chat so they survive a new shell. From an
  SDK checkout, add `--repo OWNER/TRACKER` for a separate tracker. Carry
  the same options across wakes. Use `--mine` for assigned-only pickup.
- Read status when starting or resuming. On resume, inspect active claims
  with `avoozl handoff SPEC --json`. Match the claim's actor and session
  to this watch. Reconnect to its worker, worktree and PR before starting
  more work. A disconnected worker keeps its claim. For a transfer, pause
  the epic and stop the holder's workers before releasing its claims.
  Resume the epic so the next session can pick them up.
- Introduce the watch with the epic name, any decision due, what has
  landed, who owns the active PRs and which merges the user has delegated.
  Offer the actions that make sense now, in plain language, such as
  "show me the design PR", "land routine work when green" or "pause the
  epic". An offer leaves that choice with the user.
- Time CI when an epic starts and on each sweep, at most every 10
  minutes. Read the last completed runs of the required checks on the
  epic's task PRs in one query. Keep the runs whose `headBranch` is one
  of the epic's task branches.

  ```sh
  gh run list --event pull_request --status completed --limit 50 \
    --json databaseId,headBranch,workflowName,createdAt,startedAt,updatedAt
  ```

  Count only run time, from `startedAt` to `updatedAt`. Queue time, from
  `createdAt` to `startedAt`, doesn't count. When the average of the last
  few runs is over 30 minutes, ask the user once whether to halt the line
  with `avoozl handoff SPEC --pause` and bring CI under 30 minutes first.
  Name the slowest jobs from `gh run view RUN --json jobs` and the likely
  fix: CI config, slow tests or a design problem in the code. Carry an
  accepted fix as in
  [Land the accepted fix](references/build-savings.md#land-the-accepted-fix).
  Don't ask again for that epic unless the average rises again after a fix or
  the user asks. When a speed-up attempt shows CI can't realistically get
  under 30 minutes, because the slow part is inherent, such as the real
  test time, or the tried fixes didn't help, record the measured average
  and the reason in a comment on the epic's tracking issue. Tell the user
  once and stop asking for that repository. Before asking in a later
  epic, search the repository's issues for that comment. Ask again only
  when the average rises clearly above the recorded figure or the user
  asks.
- Watch the queue on the same sweep. Queue time is separate from run
  time. When the run next to land has been queued for more than about 30
  minutes, or more than about an hour of work is queued in total, find
  the cause with one query and count the runs by workflow and branch.

  ```sh
  gh run list --status queued --limit 100 \
    --json databaseId,workflowName,headBranch,headSha,createdAt
  ```

  1. Cancel queued runs for superseded heads of the same PR with
     `gh run cancel RUN`. Only the newest head can land.
  2. Fix what floods the queue as a normal task-style fix: duplicate
     `push` and `pull_request` runs, missing `concurrency` groups or
     triggers on events that can't change a result.
  3. While the queue drains, start no new tasks and push no branch
     updates. Land the PR closest to merging first.
  4. Keep workers busy with local tests, as in the local VM rule under
     [Execute one assignment](#execute-one-assignment).
  5. When the cause is outside the repository, such as a GitHub outage,
     offline self-hosted runners or the account's runner or minutes
     limit, tell the user once.

  Larger or extra runners and paid minutes cost money. Name the option
  and its cost, and never turn it on yourself.
- A `queue-full` row needs no action. Its PR waits for room under the
  [queue cap](../../docs/github-workflow.md#cap-the-entries-in-a-queue),
  and the pass lets it in when room frees. Workers keep building, testing
  locally, answering reviews and claiming the next task while their PRs
  wait, so keep dispatching as usual. A `queue-full` row alone never
  starts the queue rule above, which still applies to the Actions queue.

## Watch PRs and issues

At startup, establish an `activity` cursor for the tracker and each watched
SDK. On each sweep, group the watch's targets by repository. Include the
`trackingIssues` from the epic reports, open task, spec, integration and
progress PRs, and related issues found during the watch. Run one read per
repository, even when a PR head or task phase stays the same. Call the CLI
directly with `--quiet` on scheduled reads.

```sh
avoozl activity --repo example/sdk --issue 7 --pr 18 --cursor "$cursor" \
  --quiet --json
```

Omit `--cursor` on the first read. It returns existing conversations and
sets the starting point for new issues and PRs. On success with empty
stdout, keep the cursor and continue the sweep silently.

Match `openedIssues` and `openedPulls` to the watched epics using their
references, titles, labels and descriptions. On a repo watch, also flag
new spec PRs that need review. Link each relevant opening and explain how
it affects the work. Include its `--issue` or `--pr` number on future
reads. Retain known targets if a pass fails. Keep unrelated openings
quiet.

Put proposed work outside an approved task into the spec, never a loose
issue. This covers a worker's proposed task and any issue or comment
that proposes such work. Add it as a new task in a spec PR, as in
**Draft a spec**, with acceptance bullets and only the prerequisites it
needs. Keep every existing task line and acceptance bullet as it is.
Bring the spec PR to the user, who approves it by merging. When the
scope itself is the user's call, such as a new feature or a change to
approved acceptance, bring them that choice instead. On each sweep, check
the spec issue and its task PRs for linked follow-up issues outside the
spec, and place each one the same way. Comment the spec PR link on the
issue and close the issue once the spec PR merges.

When a worker reports an acceptance bullet it can't meet, with its
evidence and proposed text, open one spec PR that changes only that
bullet and cites the evidence. The person who decides scope merges it.
Tell the worker when it merges.

Read `changes` for new or edited comments, inline replies and reviews.
Send actionable feedback to the worker that owns the task. When the user
owes an answer or review, link the specific discussion and say what needs
their decision. Keep each repo's returned cursor with the session once
its changes have been handled. Retry an incomplete read with the previous
cursor. After `resynced`, use the session's links to avoid repeat notices.

On `retryAt`, defer **all** GitHub calls for this watch until that time,
including event wakes and status retries. Resume with the same cursors.

## Act on each pass

1. Run one `advance SPEC --session ID --json` at a time in the driver.
   Inspect new stall notices in `rows` and `waits` and any
   `performance[].investigate` before repeating a recovery action. Do
   this even when the pass has no assignments. On a newly completed build
   or a worker's report of repeated local work, follow
   [Measure and fix repeated build work](references/build-savings.md).
   Successful builds can spend the same unnecessary time on every run.
   Use the returned `assignments` for task pickup. Dispatch every new
   `attempt` from a pass at once, each to its own worker in its own
   worktree. Give each one a worker session that the user can open, follow
   and message, and that reports back to this chat, such as a separate
   chat or a tracked work item. When the host offers other machines or
   crews, place workers there first and keep this machine for what they
   can't take. Use a hidden helper such as a subagent only when the host
   has no such session, or execute the assignment yourself. When the
   assignment has `prompt`, pass that text to the worker verbatim with the
   assignment, unedited and unsummarized. Keep the
   attempt ID with its worker. A later pass can return the same attempt
   while work is in flight. Check on that worker before dispatching again.
   When a worker reports that it can't push, push for it from its
   worktree with `git push origin HEAD:refs/heads/BRANCH`. First check
   that its claim ref is still current, as the worker would. Open
   the draft PR with `gh pr create --draft` on its first push. Keep
   pushing for that worker until it finishes.
2. For `repair` on a claim this session owns, send the row's `feedback`,
   `phase.head` and `pullUrl` to its worker, with the assignment's
   `prompt` verbatim when it has one. Open each failed check or
   review at its listed `head`. Push the repair to that PR. For
   `base-update` on a claim this
   session owns, have its worker update the existing PR against its
   destination base and rerun checks. This phase can arrive without an
   assignment. Advance again after the worker pushes.
3. For each entry in `reviews`, start a new worker session, chosen as in
   step 1, to follow **Review one lens**. Never give the entry to the task's writer or to the agent named
   by its `writer` login and session. Keep the entry `id` with that
   reviewer. A later pass can return the same `id` while it works. Check
   on that reviewer before dispatching again. A `changes` verdict comes
   back as `repair` for the writer.
   A `review-cap` row means the task used its
   [review rounds](../../docs/github-workflow.md#cap-review-rounds), and
   Avoozl sends its worker nothing more. Never send that worker a fix
   yourself. Read the row's `feedback` and the linked reviews, then rule:
   - For one more round, post `/avoozl steer TASK` on the PR with what to
     fix on the next lines. The next pass sends the round, and the next
     failed head holds again.
   - To accept, write the ruling and the findings it leaves to a file
     outside the checkout, then run
     `avoozl review TASK --lens ID --head SHA --verdict accept --body FILE`
     for each failed lens.
   - To split, open a spec PR that adds a task for the leftover findings,
     then accept with that PR's link in the ruling.
   - To drop the task, open a spec PR that removes it. Its PR then
     follows the removed-task steps below.
   - On a set's row, when the findings fail a member, post
     `/avoozl steer MEMBER` on the PR with the reason on the next lines.
     The next pass sends one `members` round that drops that member and
     the ones after it, so the tasks above them can land. The round
     counts as a review round.
   Tell the user which ruling you made and why. A person's requested
   changes wait for that person.
4. Default to review. For "land this task when green", carry `--land TASK`
   on subsequent passes. For "land all routine work", carry `--land '*'`.
   When the user follows only some tasks, add `--only TASK` for each one.
   That pass claims, dispatches, repairs, reviews, updates and lands only
   those leaves, and still stops and holds the rest. `--only` authorizes
   no landing, and with it `--land '*'` merges no final or progress PR.
   Honor required reviews and manual gates. Keep other work moving while
   a person decides.
5. Read `waits` for final integration and progress PRs. Inspect the existing
   run or PR for `dispatch-unknown`. Honor a `paused` row. After a CLI
   error, read status before retrying with the same session.
   For each entry in `specPulls`, a `conflict` row on a spec PR, start one
   fix worker. It rebuilds the change as one commit on current
   `origin/main`, runs `avoozl validate`, pushes `<branch>-2`, opens a new
   PR with the same title and body, and closes the old PR with a link to
   it. Never merge a spec PR; the owner approves it.
   For a `conflict` entry on a
   [removed task](../../docs/github-workflow.md#clean-up-a-removed-task)
   with work, bring the task, its branch and its PR to the user. Only the
   user decides whether to adopt the work under a new task, close the PR
   or run `handoff SPEC --prune TASK` from their own session. Never delete
   the branch, close the PR or prune the task yourself.
6. When `done` is `true`, report the verified PRs and merge commits for
   that epic. Continue any separate fix the user asked you to land.
   For unfinished work, schedule the next pass at the earliest `phase.until`
   among unfinished rows and final waits. Wake sooner on worker completion,
   a related issue, PR, comment, review or merge when the host delivers events.
   Use the host's timer or wake tool when available. Schedule one wake for
   the next check and continue in the same session. If the host cannot
   wake or wait, give the next check time and exact resume command,
   including the session ID and its options.

## Investigate and recover a slow loop

- Inspect the affected PR, head, check run or bound worker. For a PR
  cycling between CI and base updates, compare the heads and the job
  timestamps. Distinguish time queued from time spent executing. For a
  slow check, read the row's `delay` first: its `kind`, `minutes` and
  `evidence` tell runner contention from a slow build or test step, and
  `rebuilt` names runs left on replaced queue refs. Open its evidence
  links before you propose a change; the advice is a lead. For a
  performance alert, compare `waitWindows.recent` with `previous`, read
  their sample counts, and inspect the PR behind `longestWait`. A long
  wait is a lead. Confirm the cause before acting.
- Take the next action within the approved task. Reconnect to a stalled
  worker on its existing claim, or send a diagnosed repair or base update
  to the owner of that PR. If a healthy job is still running, watch the
  same run. If two PRs you control keep invalidating each other's checks,
  let the first eligible PR land under its policy, then update the second
  once against the new base. For a human gate, bring its owner the decision
  and continue independent work. Preserve other sessions' claims.
- At the next wake, read fresh status. Verify the check finished on the
  intended head, the worker made progress, or the PR landed. Reuse the
  existing attempt and PR. If the same intervention failed or its outcome
  is unknown, inspect its result before taking another action.
- When a worker reports a check that is also red on the base branch,
  start one fix worker for the base, chosen as in step 1 of
  **Act on each pass**, unless one is already on it. Tell the other
  workers it covers. Once the fix lands, have each blocked worker update
  its PR against the new base.
- If the fix belongs in shared CI or falls outside the approved task,
  propose the measured change and carry an accepted fix through its own
  spec, PR and verification. Use the [follow-up steps](references/build-savings.md#land-the-accepted-fix).

## Keep the user informed

- Lead with a decision when one is due. Name its owner, link the PR or spec,
  and explain the choice and what it unblocks. Read the diff or approved
  task for the substance. Distinguish the user's decisions from another
  reviewer's or a worker's action. Say "Nothing needs you" when asked and
  the evidence shows none.
- Share each new PR link. Report a task as landed once its row has a
  verified `artifact`. Link the PR, give the merge SHA and name any work
  it made eligible. Check that the base branch's CI started on the merge
  commit, for example with `gh run list --commit SHA`, and report a
  missing run. Check the other prerequisites before saying a task can
  start. Say a worker started only after confirming pickup.
- For a stall, `repair-failed`, `review-cap`, `conflict` or persistent
  diagnostic, report the evidence, action taken, owner and next check.
  For example, "The fixture PR fell behind main. Its worker updated the
  same PR and CI is running again. Nothing needs you."
- Keep unchanged polls quiet. Update the chat when a PR, verified merge,
  decision, blocker or recovery changes what the user knows or can do.
  On request, give the current picture even if nothing has changed.

## Execute one assignment

- Use the assignment's destination repository, `branch`, claim
  `generation`, `start`, pinned `approval.sha` and prerequisite commits.
  Read the task in the approved spec, then implement and test its
  acceptance criteria.
- Follow the assignment's `prompt` when it has one. It holds the repo's
  [prompt hooks](../../docs/github-workflow.md#add-prompt-hooks) for this
  start or repair. These rules still apply, and the task's acceptance
  still decides what is done.
- Before writing code, push a first commit to the assigned `branch` and
  open the task PR as a draft with `gh pr create --draft` into
  `destination.base`. When the assignment has `stack`, open it into the
  branch that `stack` names instead. The next pass lists
  it on the spec issue, so the work shows and another session can take it
  over. Write `Part of OWNER/TRACKER#N` for the spec issue in the PR
  body, never `Closes`, so the merge leaves the spec issue open. Add a
  short plan checklist to the body, and an `Acceptance` checklist that
  copies each of the task's acceptance bullets and the requirement IDs it
  cites.
- When the assignment has `members`, it is a
  [set](../../docs/github-workflow.md#land-related-tasks-in-one-pr): the
  lead and each member share one branch and one PR. Give the PR one short
  imperative title for the whole set. In the body, list each task in
  list order, lead first, as a heading line `` ### `ID` Title `` followed
  by its `Acceptance` checklist.
- Build a set's tasks in list order and make one commit per task whose
  message names its ID. When you tick boxes, put each task's tick in its
  own commit, and move the spec with the last tick. Meet every acceptance
  bullet of every task, and mark the PR ready only when every task the
  body lists is done.
- When you can't finish a member, drop it and every later member: revert
  each commit you made for them with `git revert`, remove their headings
  from the body and finish the tasks before them. Never force push. Do the
  same on a `members` repair source for the members it names. When you
  can't finish the lead, report a blocker as for one task.
- Push a checkpoint commit about every five minutes while you work, and
  update the plan checklist with it. Never put a skip-CI marker on the
  last commit or in the squash message.
- If your harness refuses `git push`, don't retry it another way. Commit
  in your worktree and give the driver the worktree path, the branch and
  the commit as a blocker. Keep working, and report each new commit the
  same way.
- Rerun a flaky or infrastructure CI failure once. If it fails again,
  find the cause. Never weaken assertions, skip tests, cut coverage or
  change CI just to get a green check.
- A check that is also red on the base branch isn't yours to fix. Give
  the driver the failing check and its run links on both heads as a
  blocker, and keep your PR. The driver starts one fix worker for it.
- Never start a PR or issue comment with `/avoozl`. You post under the
  owner's login, and Avoozl reads such a comment as the owner's
  [command](../../docs/github-workflow.md#steer-a-task-by-comment).
- Never run `avoozl gate setup` with `--require`. Requiring the gate
  changes the repository's rules, so leave it to a person in a terminal.
- On a `comment` repair source, read the input at its `url`. Push a change
  for it, or reply on that comment's thread saying why you made none.
- On a stop request, stop working and keep your branch and PR.
- On a `conflict` repair source, merge `base` into your branch, resolve
  each clear-cut conflict, run the checks and push without force. When
  your PR is in a stack, rebase only your own commits onto `base`
  instead, and push your branch alone with
  `git push origin --atomic --force-with-lease=BRANCH:HEAD BRANCH`, where
  `HEAD` is the source's `head`. Start every round from the PR head it
  names, since a stack rebase moves your branch.
- A pass that stacks tasks needs the `gh stack` extension. When
  `avoozl setup` notes it missing, install it with
  `gh extension install github/gh-stack`.
- When your PR's row is `queue-full`, it waits for room in the merge
  queue and needs no action. Keep building, testing locally and answering
  reviews; a push doesn't cost the PR its place in line.
- On a Mac, run the Linux and Windows tests in a local VM for fast
  feedback instead of waiting on CI for each change. Use UTM for Windows
  and a Linux VM or container for Linux. CI still decides the merge.
- Fix a design problem you find in place when the fix is an obvious
  correction that keeps the design and public interfaces. When it needs a
  design pivot, you may build the pivot first. Once it is proven to fix
  the problem, keep the PR in draft and return it to the driver as a
  choice for the user, with the tradeoffs of each option.
- If the task needs a critical design choice the spec doesn't make,
  stop and give the driver the problem and what it blocks. The driver
  follows [Add a missing design](#add-a-missing-design).
- If ordinary development builds repeatedly run the same expensive step,
  tell the driver what ran, which inputs changed and how long it took.
  Give it a run link or a reproducible local command with timings.
- Before pushing, check that your claim ref still exists in the
  tracker (the assignment's `tracking` repository) and that its commit
  names your attempt. Stop when the ref is missing, its commit names
  another attempt, or the spec changed materially. For a set, check the
  claim ref of every task in it at that task's `generation`, and stop when
  a member's ref is missing or its commit doesn't name the lead and its
  claim generation.

  ```sh
  REF=avoozl/claims/$SPEC/$TASK/$GENERATION
  SHA=$(gh api "repos/$TRACKER/git/ref/$REF" --jq .object.sha)
  gh api "repos/$TRACKER/git/commits/$SHA" --jq .message
  ```

  When the tracker uses worker-recorded progress and the spec lives in
  the destination, tick the task in its task PR.
  In the same commit, `git mv` the spec's files, with no other edit, to
  the path `avoozl validate SPEC` names in `spec.misplaced`:
  `done/<category>/` after its last tick, back to `todo/<category>/`
  while a box is open. When the toolkit policy sets `progress` to `pull`,
  leave progress edits to Avoozl. It ticks the tracking issue as tasks
  land and records the final spec in one PR after the epic lands.
- Meet every acceptance bullet of the task, and each requirement it
  cites, in the task PR. Never move work the acceptance needs to a
  follow-up issue or a later task. If you can't meet a bullet, keep the
  PR in draft and report it to the driver as a blocker, or bring the
  design problem as the design bullets above say. Never mark a partial
  PR ready.
- When a bullet can't be met as written, report a blocker with the
  bullet, the evidence that it can't be met (a command, an output or a
  link), and proposed replacement text that keeps its intent. Keep the PR
  in draft and keep building the other bullets.
- Split off only work outside the acceptance. Give it to the driver as a
  proposed spec task with a title and acceptance bullets, never as an
  issue. The driver places it as in
  [Watch PRs and issues](#watch-prs-and-issues). Put checks only a
  person can do in one `Manual verification` checklist in the PR body.
- Push to the assigned `branch` by name, never another branch. When the
  task is done, mark the PR ready with `gh pr ready`. Avoozl's gate and
  reviews wait while it is a draft. Request the
  configured reviewers. Return the attempt ID, PR URL and head
  commit, or the blocker and decision needed, to whoever dispatched you.
  Leave further calls to `advance` and landing decisions to the driver.

## Review one lens

- Use the entry's `task`, `spec`, `title`, `acceptance`, `lens`, `head`,
  `pullUrl` and `brief`. If you wrote or repaired this task, return the
  entry to the driver unreviewed.
- Mark the review started. Add `--repo OWNER/TRACKER` from an SDK checkout.

  ```sh
  avoozl review TASK --lens ID --head SHA --start
  ```

- Read the PR diff at `head` and review it for the brief's focus.
- When `previous` lists earlier verdicts of this lens, read each linked
  review and the diff from the newest earlier `head` to `head`. Report an
  earlier finding that is still present as a current finding with
  evidence. The history is context only. Still review the whole head
  against the brief and every acceptance line, and never approve a head
  only because the earlier findings look fixed.
- On a head with earlier verdicts, fail only on an earlier finding still
  present, a real finding in code changed since the newest earlier
  `head`, or an acceptance line still unmet. List any other new finding
  under **Minor**.
- Whatever the lens, rule on each line of the entry's `acceptance`
  against the diff and tests at `head`. The lines come from the approved
  spec in order. Compare them with the PR body's `Acceptance` checklist.
  A line fails when no change or test shows it, when it is met only in
  part, or when the PR moves it to a follow-up issue or later task,
  against [Execute one assignment](#execute-one-assignment).
- Write the body file outside the checkout. Start it with one line per
  acceptance line, by number, such as `1. pass` or `2. fail: no test
  covers an empty union`. A line you don't rule on counts as `fail`.
  Then add findings with file and line references.
- When the entry has `members`, it reviews a
  [set](../../docs/github-workflow.md#land-related-tasks-in-one-pr) in
  one PR. Rule on every acceptance line of the lead and of each member,
  by task ID and number, such as `` `p-read` 1. pass `` and
  `` `p-report` 2. fail: no test covers a missing column ``. Any `fail`
  or unruled line means `changes`. Never approve part of a set.
- Report `approve` only when the head meets the brief and every
  acceptance line passes. Any `fail` means `changes`.

  ```sh
  avoozl review TASK --lens ID --head SHA --verdict changes --body FILE
  ```

- If the command says the head moved, stop. The next pass requests the
  new head. Return the entry `id`, the verdict and the review URL to the
  driver. Leave edits, merges and further `advance` calls to others.

When you set up a repo Avoozl drives, recommend an `adversarial` lens
that tries to break each task PR, such as this repo's
[brief](../../templates/lenses/adversarial.md). It fails a head only on a
real finding with evidence: a failed acceptance line, a reproducible bug
or a test gap that would let a bug land. Style, naming, formatting and
taste never fail a head, and go at most in one short `Minor` list.

## Draft a spec

- Write a new spec at `todo/<category>/<name>.md` under the specs path,
  for example `specs/todo/<category>/<name>.md`, with its `category` in
  the front matter. Name the folder with the category in lower case and
  each run of other characters replaced by `-`.
- Write the outcome, stable task IDs and observable acceptance criteria for
  each leaf. List tasks in dependency order.
- Make a task wait only for work it truly needs: code it calls, a format
  it reads or a file it edits after another task. Put every set of tasks
  that don't need each other in a group whose title ends in
  `(**PARALLEL**)`, and nest an ordinary group inside it for a short
  chain. Docs, tests of existing behavior and separate commands usually
  run beside the code. Check the shape with `avoozl validate SPEC --json`:
  `tasks[].requires` lists what each leaf waits for, and `chains` lists the
  longest path from each start. Above three, write the reason in the
  spec's design, or split the chain into a `(**PARALLEL**)` group.
- Use an ordinary task for a design PR reviewed by a person. Configure its
  reviewer and landing policy in the tracker. Use `(**MANUAL**)` only for
  work that needs a person, such as release sign-off. Write any step an
  agent could do as an ordinary task.
- When a spec's requirements are a contract, set `coverage: required` in
  its front matter. Resolve every `task.ref-uncovered` diagnostic before
  opening the spec PR: cite the clause from a task or remove it. See
  [clause coverage](../../docs/task-format.md#require-clause-coverage).
- Put changes to another repository in a linked spec. Run
  `avoozl validate SPEC --json` with the root epic's name, including when
  editing a child, and resolve diagnostics. When opening the
  first spec PR from this chat, follow the
  [Git push and PR steps](references/setup.md#publish-from-this-chat).
  Open the spec PR for the team's normal review and merge. Use the
  [task format](../../docs/task-format.md) and the
  [GitHub workflow](../../docs/github-workflow.md) for syntax and policy.

## Add a missing design

When a running epic needs a critical design choice its spec doesn't
make, draft the design as its own spec and fit it into the running one.
Tasks that need the design wait for it. Other tasks keep going.

```markdown
- [ ] `m-work` Build the mapping (**PARALLEL**)
  - [ ] `m-docs` Document the mapping
    - The guide shows both variants.
  - [ ] `m-cache` Cache the mapping
    - [ ] `m-cache-design` Include the [cache design](cache-design.md)
    - [ ] `m-cache-impl` Implement the cache
      - Repeated reads hit the cache.
```

1. Write the design as a child spec beside the running one, as in
   **Draft a spec**. Its tasks write and check the design.
2. In the same spec PR, add an inclusion for the child just above the
   first task that needs it. An inclusion is a task line with one link
   to the child and no acceptance bullets. When later tasks don't need
   the design, group them beside it in a `(**PARALLEL**)` group, as
   above. Keep every existing task line and acceptance bullet as it is,
   so active claims and landings stay valid.
3. Run `avoozl validate ROOT --json` with the root epic's name. Check in
   `tasks[].requires` that only the tasks needing the design wait on the
   child's tasks.
4. Open the spec PR and bring it to the user with the problem, the
   design and the tasks that will wait. Merging it is the approval.
   Never merge it yourself.
5. Avoozl holds a claimed task that now waits on `prerequisites`. It
   stops the task's worker, which pushes its work to the task branch and
   keeps its PR, and turns off the PR's auto-merge. Once the child's
   tasks land and the worker has stopped, Avoozl claims the task again on
   the same branch and PR. Leave the worker and its PR alone.
