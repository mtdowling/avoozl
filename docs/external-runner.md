# External runner

A team that already hosts coding agents can use its own service to run the
workers, keep their sessions and ask people for decisions. From a checkout,
the service runs one pass on a GitHub event and schedules a periodic sweep.

```sh
avoozl advance --runner /opt/team/runner --repo example/sdk-plans --json
```

Set `unattended` to `true` and `runner` to the service's GitHub login in the
[tracker policy](github-workflow.md). The command above discovers eligible
root epics and returns a JSON array of reports. Add a spec name after
`advance` to drive one epic and receive a single report. A runner pass
exits with status 1 for plan diagnostics, an active notice or a flagged
performance investigation. Read stdout even on that exit. A sweep can
include an `error` for one epic alongside reports for others. The host
supplies credentials and controls its own event delivery and schedule.
On a new stall or performance alert, inspect the bound run or PR, take
the recovery action its owner can perform, and verify it on the next
pass. See [Recover a stalled epic](github-workflow.md#recover-a-stalled-epic).
Use `sweepMinutes` for the expected interval (default 5 minutes). Run `avoozl
monitor SPEC --repo OWNER/TRACKER` from an independent monitor. An
unattended pass records a heartbeat on the epic's state comment at most once
an hour. `monitor` exits with status 2 when an active unattended epic has
gone two hours without a heartbeat or has no heartbeat or start time to
measure.

## Poll PR and issue activity

Run `avoozl activity` once per watched repository on each sweep. Pass its
open PR numbers and the spec issue numbers from `trackingIssues`.

```sh
avoozl activity --repo example/sdk --issue 7 --pr 18 --json
```

The first read returns current discussions and establishes a baseline for
new issues and PRs. Pass the returned `cursor` as `--cursor` after handling
the results. Match `openedIssues` and `openedPulls` to the watched epics.
Include related issue and PR numbers on the next sweep to follow their
discussions. Reuse the old cursor to replay changes after a failed delivery.

Add `--quiet` to scheduled reads. An unchanged poll exits successfully
with empty stdout. Keep the previous cursor in that case. The first read,
cursor updates, and resyncs still print the report. Errors go to stderr.

The CLI revalidates cached REST pages with GitHub's ETags. It keeps
responses and cursor snapshots in the host user's `avoozl` cache under
`XDG_CACHE_HOME` (default `~/.cache`). A rate-limit response reports a UTC
`retryAt`. Schedule the next sweep at or after that time. Processes sharing
that cache honor the same deadline, including on event wakes.

## Handle one request

Install the executable outside the worker's checkout. Avoozl invokes it
once per operation, writes one JSON request to stdin and reads one JSON
object from stdout. Respond within 60 seconds. Send logs to stderr. An
accepted dispatch can reply immediately with the durable run ID.

```json
{
  "state": "accepted",
  "id": "run-42"
}
```

The request contains `version` (currently `1`), `operation` and
`assignment`. The assignment identifies the epic, task, acceptance criteria,
approved spec commit (`approval.sha`), prerequisite artifacts, destination,
task `branch`, claim `generation`, start commit and stable `attempt` ID.
Later requests may include `run`, the ID returned on acceptance.

A lead's assignment for a
[set of tasks in one PR](github-workflow.md#land-related-tasks-in-one-pr)
carries `members`: each member after the lead with its `task` ID,
`title`, `acceptance` lines and claim `generation`, in list order. Every
request for the set goes to the lead's assignment, and a member gets no
request of its own. Have the run make one commit per task in list order,
naming the task's ID, and list each task in the PR body as a heading
line `` ### `ID` Title `` followed by its `Acceptance` checklist. Before
each push, have it check the claim ref of every task in the set as below,
and stop when one is missing or doesn't name the lead and its claim
generation.

The claim is the ref `refs/avoozl/claims/<spec>/<task>/<generation>` in
the tracker named by `assignment.tracking`, as described in
[Claim a task by ref](github-workflow.md#claim-a-task-by-ref). Before
each push, have the run check that the ref still exists and that its
commit's message names `assignment.attempt`. A missing ref, or one at
another attempt's commit, means the claim was released. Have the run stop
without pushing and say so in `detail`.

A `dispatch` or `repair` assignment carries `prompt` when one of the
tracker's [prompt hooks](github-workflow.md#add-prompt-hooks) applies to
it. `assignment.prompt` holds the approved hook text for that request's
events, joined by a blank line. Add it to the run's instructions for that
request. A pass rebuilds it from the current tracker, so use the text in
each request rather than a stored copy. Other operations carry no
`prompt`, and an assignment with no hook omits it.

A task that
[stacks](github-workflow.md#stack-a-task-on-its-prerequisites-pr) on its
prerequisite's PR carries `stack` with that PR's task ID, branch, head
and PR URL. Its start commit is that head, and `prerequisites` lists only
the other prerequisites' verified landings. Have the run open its PR with
the `stack` branch as the base, not the destination base, so the PR shows
only the task's own commits. Avoozl links the PR into the stack, rebases
it when the PR below moves, and GitHub retargets it after the PR below
merges. A request with no `stack` opens its PR into the destination base.

Stacking needs the `gh stack` extension on the machine that runs the
pass. Install it once.

```sh
gh extension install github/gh-stack
```

- `dispatch` starts or finds one run for `assignment.attempt`. Retain that
  mapping so the next pass can recover a lost reply.
- `lookup` finds the existing run by `run`, or by `assignment.attempt` if
  its ID has yet to reach Avoozl. Report the current wait or destination PR.
  A run whose harness refuses `git push` commits in its worktree and
  returns `wait: "human"` with the branch and commit in `detail`, so the
  driver can push for it.
- `repair` updates the existing PR and run. `feedback` carries the failed
  `head`, the `finding` and the repair `attempt` ID. Each entry in
  `feedback.sources` gives the `kind` (`check`, `review`, `conflict`,
  `comment` or `members`), `name`, affected `head` and GitHub `url`.
  Reviews with inline comments also carry their discussion URLs in
  `comments`. A review can refer to an earlier commit. Keep the assignment, run and PR when applying
  a repair. A task past its
  [review round cap](github-workflow.md#cap-review-rounds) gets no further
  `repair` for a failed lens or requested changes until the driver rules.
- A `repair` source whose `kind` is `comment` is a writer's
  [steer command](github-workflow.md#steer-a-task-by-comment). Its `name`
  is the author's login, `head` the PR or branch head and `url` the
  comment. Have the run read the input at `url`, then push a change for it
  or reply on that thread saying why it made none. The round can arrive
  while the run is still working. Avoozl holds landing until the PR head
  changes or `lookup` returns `wait: "human"` or `not-started` because the
  run ended its turn or is gone.
- A `repair` whose source `kind` is `conflict` is a
  [conflict round](github-workflow.md#update-a-pr-behind-its-base). Its
  `name` is the base branch, `head` the PR head, `base` the base head that
  doesn't merge cleanly, `paths` the files both sides changed and `url`
  the PR. `feedback.finding` holds the brief. Have the run merge the base
  into the existing branch, resolve each clear-cut conflict, run the
  checks and push without force. For a PR in a stack, `base` is the head
  of the branch below, and the run rebases only the task's own commits
  onto it in place of the merge. It then pushes its branch alone, by
  name, with `--atomic` and `--force-with-lease=<branch>:<head>`, where
  `<head>` is the round's `head`. It then posts one PR comment from the
  writer's login that names each resolved path and says how it resolved
  it, including any base line it dropped and why. Avoozl lands the head
  only after that comment. When a path needs a choice between outcomes,
  push nothing and have `lookup` return `wait: "human"` with a `detail`
  naming the paths. Avoozl then shows a `conflict` row for the owner.
  Reply `not-started` when the run is gone. Avoozl then dispatches the
  round as a new assignment on the same branch, with `existingHead` set to
  the PR head.
- `stop` asks the bound run to stop working on a task. It carries the
  `assignment`, the `run`, a `reason` and, for a hold, the IDs of the
  waiting tasks. `reason` is `command` for a task a writer
  [stopped by command](github-workflow.md#steer-a-task-by-comment),
  `prerequisite` for a task
  [held](github-workflow.md#hold-a-task-that-gains-a-prerequisite)
  because a revision gave it a prerequisite that hasn't landed, or for a
  [stacked task](github-workflow.md#hold-a-stacked-task) whose PR below
  closed unmerged or lost its claim,
  `removed` for a task a merged revision
  [removed](github-workflow.md#clean-up-a-removed-task), and `revised`
  for a task whose own text a merged revision
  [changed after the run pushed work](github-workflow.md#revise-a-task-with-pushed-work).
  Have the run commit its work, push it to the assigned branch by name
  without force, then end its work and keep its branch and PR. When it
  can't push, say why in `detail`. Avoozl sends it once per stop, hold,
  removal or revision and shows the reply's `detail` on the task's
  `paused`, `prerequisites` or `claim` row. A removed task gets no new
  attempt. After a resume, once a hold's waiting tasks land and the run
  has stopped, or once a revised task's run has stopped, Avoozl
  dispatches a new attempt on the same branch with `existingHead` set to
  the branch head. A `revised` attempt carries the new title and
  acceptance, and its PR stays open.
- A `repair` source whose `kind` is `members` drops tasks from a set. It
  names a member and every later member to drop, after a revision gave
  that member a prerequisite outside the set or removed it, after the
  member lost a claim the set can't take again, or after the driver's
  `steer` at the review cap. Have the
  run revert each commit it made for those members with `git revert`,
  remove their headings from the PR body, finish the tasks before them
  and push without force. Avoozl then
  [releases the dropped members](github-workflow.md#drop-a-task-from-a-set).
- `publish-branch` and `open-pull` perform the requested publication step
  for the bound run. Report the destination PR when available.
- `review` asks for one [lens review](github-workflow.md#review-with-lenses)
  of the task PR. `review` carries the same entry as the report's
  `reviews`: `id`, `task`, `spec`, `title`, `acceptance`, `lens`,
  `brief`, `pullUrl`, `head` and the `writer` login and session or run
  ID. For a set's PR, `task`, `title` and `acceptance` are the lead's,
  and `members` lists each member's `task`, `title` and `acceptance` in
  list order. Have the reviewer rule on each line by task ID and number.
  `run` names the writer's run. Start a new agent that isn't the
  writer. Give it the brief and the acceptance lines, and have it
  run `avoozl review TASK --lens ID --head SHA --start`, then report its
  result with `--verdict approve|changes --body FILE`. Return `accepted`
  once the review is running. Avoozl requests the same `id` again only
  after 30 minutes without a final lens status.

Return `accepted` with the same nonempty `id` for the same run. Include
`wait` (`running` or `human`), an actionable `detail`, or `pullUrl` when
available. Avoozl stores the ID in a state comment on the tracker, so keep
it to 200 characters on one line. It never stores `detail`. It calls
`lookup` again when it reports status and can repeat the detail in a tracker
notice. Keep internal diagnostics and private links in the host's logs or
notifications. Return `failed` for a known failure, `unknown` when the
outcome is ambiguous, and `not-started` only when the host can prove it.
After a lost dispatch, a confirmed non-start permits one retry after ten
minutes. An ambiguous result preserves the claim for lookup.

For a staged workflow, an accepted lookup can set `publication` to
`publish-branch` or `open-pull`. Set the destination's `publication` to
`auto` and list allowed source repositories in `publishedHeads` to let
Avoozl request those operations. For a fork PR, report its upstream GitHub
`pullUrl` and include the fork in `publishedHeads`. Avoozl verifies the
source, destination, ancestry and eventual merge. Each epic's report has
the same task rows and waits that a laptop session reads. The host
decides where to show the PR or ask for a human decision.

For repeated build costs, the host can read successful check timings from
those rows, show the team a measured proposal and drive an accepted fix
through the same spec and task PRs. See the
[driver's measurement and landing steps](../skill/avoozl-epic/references/build-savings.md).

Programs that embed the toolkit can import `compile`, `runPass` and
`externalWorker` from `avoozl`. The package exports the `Assignment`,
`Worker` and `HostResult` types for TypeScript integrations.
