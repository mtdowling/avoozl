# Delivery

Delivery is how an approved task becomes landed code: a worker writes it, Avoozl
checks it, and Avoozl lands it. Avoozl calls delivery Autopilot in the app.

```sh
avoozl repository configure code --workspace ~/plans \
  --json '{
  "root": "/path/to/code",
  "baseBranch": "main",
  "worktreeRoot": "/path/to/worktrees",
  "checks": {
    "test": [
      "npm",
      "test"
    ],
    "diff": [
      "git",
      "diff",
      "--check"
    ]
  }
}'
```

That registers the checkout the work changes, its base branch, a folder for
worktrees, and its checks. Checkout paths are per machine, so they stay out of
`.avoozl.json`. See
[Repository checks and isolation](checks.md)
for checks, their environment, and the sandbox they run in.

## Turning Autopilot on

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="https://github.com/mtdowling/avoozl/releases/download/docs-screenshots/settings-autopilot-desktop-dark.png">
  <img alt="Settings, Autopilot tab: who delivers and who merges" src="https://github.com/mtdowling/avoozl/releases/download/docs-screenshots/settings-autopilot-desktop-light.png" width="800">
</picture>

Autopilot runs on a machine when two things are set: a `delivery` block in
the workspace's `.avoozl.json`, and a `loop` in this machine's
`~/.config/avoozl/config.json` (see [The server loop](#the-server-loop)):

```json
{
  "delivery": {}
}
```

**Settings › Autopilot** sets both. Under **Who delivers** it picks **Off: you
deliver** (you take and land tasks yourself) or **Autopilot: Avoozl
delivers** (the tick starts and lands them), and asks once before either
change. `avoozl autopilot on|off|status` and the `plans_autopilot` MCP
tool flip the same switch; the tick never does. Picking Autopilot writes the `delivery` block when it is missing and
writes `loop` to this machine's config, `{"run": ["specs"]}` unless you set
the page's **Run** and **Every** fields first. Picking Off removes `loop` from
this machine's config and keeps the `delivery` block, so other machines keep
running. The page's other settings, such as who merges, show and save while
Autopilot is off.

When tasks are ready and this machine has no `loop`, **Needs you** says
"Autopilot is off on this machine, so ready tasks wait." and offers
**Settings › Autopilot** or `avoozl next --claim`.

A runner starts a spec's tasks only when the spec issue, and every parent
spec's issue, is assigned to its own login alone. A spec with no issue runs
here. See [Spec issues and assignment](github-workflow.md#8-spec-issues-and-assignment)
for the rule.

A workspace whose `.avoozl.json` says `"runner": "crew-mode"` starts
nothing until a person chooses **Let the tick run it** in **Needs you**.

### The server loop

The tick starts and lands work only on a machine whose own config turns the
loop on. Settings › Autopilot writes `loop` in `~/.config/avoozl/config.json`,
or you can write it by hand; `.avoozl.json` may not set it:

```json
{
  "version": 1,
  "loop": {
    "run": [
      "specs",
      "issues"
    ],
    "every": "1m"
  }
}
```

`run` lists the kinds of work the loop takes: `specs` (every spec's tasks),
`epics` (only the specs `loop.epics` names and the specs they link) and
`issues` (labeled issues). `every` is the least time between two passes. With
no `loop`, the tick still reads and caches, and `avoozl next`, `avoozl land`,
`avoozl graph` and every page read answer, but it starts and lands nothing.

### Lanes

A lane is one long-lived agent session that takes task after task. A
machine runs `lanes.local` worker lanes (default 3) and `lanes.reviewers`
reviewer lanes (default: as many as `lanes.local`, at most 8), set in
`~/.config/avoozl/config.json`. A `lanes`
block in `.avoozl.json` counts only when the machine file sets none:

```json
{
  "version": 1,
  "lanes": {
    "local": 2,
    "reviewers": 1
  }
}
```

A task starts only on a free lane of its role. Each lane session carries a
fixed header, such as `avoozl lane · my-workspace · worker 2` or
`avoozl lane · my-workspace · reviewer`. A task that is deferred or archived
gives up its lane on the next tick, and so does a line fix task, which is
deferred when its stop closes. In Kiro Crew every lane chat of a
workspace sits in the sidebar folder **Avoozl › my-workspace**, with no
project directory: each brief names its worktree. Each tick keeps a lane
chat's title and trust mode, so a lane never waits on a tool approval.

A process harness such as Claude Code or Codex keeps each lane's sessions in
`~/.avoozl/lanes/my-workspace/worker-2/` when its harness definition names
its home variable. That folder, not your own `~/.claude` or `~/.codex`, holds
the lane's transcripts:

```json
{
  "home": "CLAUDE_CONFIG_DIR",
  "label": [
    "--name",
    "{lane_header}"
  ],
  "sessions": "projects"
}
```

`label` names each session with the lane's header; a harness without one
gets the header as its prompt's first line. A review round resumes its
task's session in the same lane. When the lane's next task starts, Avoozl
deletes the lane's session files older than the previous task, so the
previous task stays readable until then. A harness signed in through its
default home, such as a Claude.ai login, does not see that login in a lane
home; leave `home` out of its definition. `homeFiles` copies named config
files, never a credential, from your home into each lane home.

`avoozl lanes` lists each lane with its role, state, task, and how to open
its session:

```sh
avoozl lanes
```

When you close a lane's chat, the lane pauses and **Needs you** shows a row
for it. The task it ran starts again on another free lane. Press **Resume**,
or run `avoozl lane resume worker-2`, and the next tick opens a new chat for
that lane.

### Kiro Crew setup

Worker and reviewer chats need nothing more. Each brief names this Avoozl's
Node binary, CLI file and assigned worktree. The chat reports from that
worktree with `avoozl runner report`, so it needs neither `avoozl` on its
`PATH` nor MCP sharing. Two other steps in Kiro Crew are each done once, when
you need them:

1. Share the MCP server, for a chat that calls `plans_report` itself, such as
   one working a task through the `avoozl-work` skill. Kiro Crew names the
   calling chat only to MCP servers it shares. Open **MCP Management**, find
   `avoozl:avoozl`, turn on sharing, and press **Approve sharing**. Then
   restart the gateway from **Settings › About › Restart gateway**. Without
   this, `plans_report` refuses those chats. A shared server runs outside the
   chat sandbox, with your access.
2. Set the chat folder, for responder chats that answer discussions. They
   open in the chat folder **Avoozl** › _repository ID_, and the tick opens
   none until its project directory is set. **Needs you** names the folder;
   set its project directory to the checkout in the sidebar.

## Workers and verification

With the loop on, each pass of the tick starts a worker session for each
ready task that has a free worker lane, in its own worktree. The worker runs
as a Kiro Crew chat or as a process harness such as Claude Code or Codex. See
[Agents and the CLI](agents.md#roles-and-models) for choosing one. Sessions
run on this machine.

When a session reports done, Avoozl runs the checks itself on the exact commit
in a clean worktree, with no model call. It then integrates the commit and
releases the tasks that waited on it. A repository with no checks is judged
by its reviewers alone.

Implementation, integration, and acceptance are separate steps, and each keeps
its own record. Avoozl never replaces a worker only because its activity went
quiet. It checks the durable session and delivery records first.

### Steering a running task

Open **In flight** to find the active attempt for a task. For a Kiro Crew
session, open its chat and send your guidance there. For a process session,
read the log and use **Send message**. Avoozl queues the message and resumes
that session with it after the current turn exits.

Use the worker's session to clarify the current task. To change the scope,
order, or acceptance criteria for later work, revise the spec and get the new
revision approved. See [Approval](github-workflow.md#7-approval).

### Time boxes and continues

Autopilot bounds unattended work by wall-clock time, not by model credits.
**Settings › Autopilot › Run limits** writes these settings:

```json
{
  "delivery": {
    "timeboxMinutes": 240,
    "continueMinutes": 2,
    "continueMaxMinutes": 30,
    "continueAttempts": 3,
    "stallMinutes": 30,
    "waitMaxHours": 72,
    "quotaRetryMinutes": 60,
    "runGateRemindMinutes": 60,
    "runTasks": 8
  }
}
```

`timeboxMinutes` starts when a worker attempt starts. When it expires, Avoozl
pauses automatic handling and puts the task in **Needs you**. It leaves the
session and worktree intact, so you can inspect the work, let the session
finish, or close it and retry. A progress report does not extend this absolute
time box.

`continueMinutes` is how long Avoozl waits after a worker's turn ends with no
final report before it asks the same session to continue. The delay doubles
after each continue, up to `continueMaxMinutes`, which must be at least
`continueMinutes`. A new report resets the delay. After `continueAttempts`
continues with no progress, Avoozl asks you to decide.

`stallMinutes` is how long a running worker may go with no new report or
commit before In flight shows No recent progress. `waitMaxHours` is the
furthest ahead a worker may set a timed wait. `quotaRetryMinutes` is how long
Avoozl waits after a worker hits its usage quota when the harness gives no
reset time. `runGateRemindMinutes` is how long a labeled pull request may
wait at the run gate for **Run anyway** before Avoozl notifies you once more
and marks its Needs you row Overdue. `runTasks` is the most serial tasks one
worker may take together and land as one pull request, from 1 to 20; `1`
turns serial runs off, and `delivery.repositories.<id>.runTasks` overrides it
for one repository.

A file that sets `checkInMinutes` or `missedCheckIns` is refused with a
message that names `continueMinutes` and `continueAttempts`.

A turn has ended when a Kiro Crew chat reads idle with no final report, or
when a process child exits with no result file and its harness definition
has `resume`. After `continueMinutes` Avoozl sends one continue to the same
session. Each later continue waits twice as long as the one before, up to
`continueMaxMinutes`, and a new report or commit starts the count again. In
flight shows the state as **Turn ended**, with the time of the next continue
and the try it is on.

A session that disappears is shown as **Session not listed** for a short
grace, then as **Session gone**. Avoozl then opens one new attempt in the
same worktree, with the approved brief and the last report. If that attempt's
session disappears too, the task goes to **Needs you** with its checkpoint:
the worktree's head commit and the last report, each with its time. Open the
session or retry the task from that row.

A worker that is running but has made no report or commit for `stallMinutes`
reads **No recent progress**. Avoozl does not replace it. Open or message
the session.

A review session gets the same time box. When it expires with no verdict,
Avoozl ends that review and opens a new one, whether or not it can read the
session, since a review changes no code. A worker is never replaced this way.

### Timed waits

A worker that must wait on something outside the repository, such as a
hardware test result, reports a timed wait from its worktree:

```sh
avoozl runner report task-1 wait --until 2026-11-24T14:00:00-06:00 --text "Check the hardware test result after 2 p.m."
```

A `process` child writes the same in its result file:

```json
{
  "state": "waiting",
  "text": "Check the hardware test result after 2 p.m.",
  "until": "2026-11-24T14:00:00-06:00"
}
```

The time needs a zone, must be in the future, and may be at most
`delivery.waitMaxHours` ahead. The reason may be at most 300 characters. Avoozl refuses
any other wait and says why. A wait ends the attempt as `waiting`, which
counts against no retry or continue bound, and the lane takes other work once
the session has ended.

The task keeps its claim branch and lease. Avoozl writes the wait into the
lease commit after the claim's own lines, and copies both lines on every
renewal until the wake:

```text
Lease parser/p-2 generation 1

Start: 0a1b2c3d4e5f60718293a4b5c6d7e8f901234567
Task: Report unknown tokens
Done: An unknown token is reported with its line and column
Wait: 2026-11-24T20:00:00Z
Reason: Check the hardware test result after 2 p.m.
```

`Wait` is in UTC. The pre-push content rules check the `Reason` line, because
the lease commit is pushed. `avoozl rebuild` reads the wait back from the
newest lease commit.

In flight shows the task as one row, **Waiting**, with its reason and wake
time. At the wake time, or when you press **Wake now** or run
`avoozl wake task-1`, the next tick opens one new attempt in the same worktree.
Its brief quotes the wait reason and the last report as data. Only a person
wakes a task: the same call over MCP or from an agent session is refused.

A wake waits while the task is held: its spec is stopped, the line is stopped,
Autopilot is off, the spec changed since the lease or is not approved, or its
spec issue is assigned to someone else. It also waits while the planner would
start nothing for the task: a label filter holds its spec, the task is
deferred or not ready, this machine's server loop does not run it, or GitHub
is not reachable this tick to drop the lease's wait lines. The row then reads
**Waiting, held** and names the hold.

### Quota limits

A worker that hits its harness's usage limit is not a failed attempt. The
attempt is recorded as a quota limit, counts against no retry, and the task
waits in In flight as **Quota limit**.

Each harness definition says how its limit looks in its output, with the
optional `quota` key. Avoozl reads the end of the child's log, and only when
the child exited with a non-zero code or no result file, or still reads as
working. A child that exited 0 with a done result is never a quota limit. The
`kirocrew` executor has no signal, so it never reads a quota limit. The
shipped definitions use these signals:

| Harness | Signal | Reset time |
| --- | --- | --- |
| `claude-code` | The final JSON object has `is_error` true and `result` matching `usage limit`, `limit reached` or `rate_limit_error` | The `\|<epoch>` suffix of `result`, when present |
| `claude-code` on Bedrock | The same object, with `result` matching `ThrottlingException`, `ServiceQuotaExceededException` or `Too many tokens` | None |
| `codex` | A `codex exec --json` event whose `error.message` or `message` matches `usage limit` or `usage_limit_reached` | None |
| `codex` on Bedrock | The same event, matching `ThrottlingException` or `ServiceQuotaExceededException` | None |
| `kirocrew` | None | None |

The patterns come from each tool's documented output and from synthetic
test fixtures. Changing a definition's `quota` key changes its hash, so you
approve it again in **Settings › Models**.

The fallback rule: set a worker fallback in **Settings › Models**
(`roles.worker.fallback`). After a limit, and once Avoozl is sure the session
ended, one fallback attempt opens in the same worktree with the approved
brief, the last report and the worktree's head commit. A fallback is used
only when its definition is approved on this machine at its current hash and
keeps the primary's sandbox. It is refused when it:

- is `kirocrew` and the primary is a process harness,
- maps the worker to a permission class other than write,
- lists a write root the primary does not,
- has no `allow` argv while the primary has one, or
- is marked unconfined and the primary is not.

The Bedrock `claude-code` definition, installed under its own name such as
`claude-code-bedrock`, is a usable fallback for `claude-code`. `codex` is not,
because it has no `allow` argv. A refused fallback is named in In flight and
in **Needs you** with the fix; the primary retries meanwhile.

A task falls back once per limit. If the fallback hits its own limit, the
primary retries. With no usable fallback, Avoozl sends the primary's session a
continue at the reset time, or `quotaRetryMinutes` after the exit when the
harness gives none, if its definition has `resume`. Otherwise it opens one new
attempt on the primary. A quota retry or fallback that makes no progress counts
against `continueAttempts`, and after that the task goes to **Needs you**.

Claude Code in print mode may wait through a limit instead of exiting. Its
row reads **Quota limit** while it runs and Avoozl leaves it alone. **Stop and
fall back** stops that child and opens the fallback once a later status read
confirms it ended. Only a person can press it.

### Stalled work

Work can stop moving while nothing fails. Avoozl shows these stalls in
**Needs you**, sends a notice for each, and writes `"outcome": "stalled"` in
the tick's receipt instead of `"ok"`:

- **A session Avoozl cannot read.** After a restart the tick starts nothing
  new until it has read every live session it opened. That hold lasts at most
  10 minutes per session. After it, the unread session keeps its own lane and
  task, other work starts, and the row names the session.
- **A claim that has not moved.** Avoozl renews its own claims' leases on a
  timer, so another runner never takes them. When a claimed task has had no
  session, report or delivery change for the repository's
  `claims.staleHours` (24 by default), the row names the task and its
  delivery state, and one notice goes out. **Release** deletes the claim
  branch and its leases, after a confirm, so the task is ready again.
- **A start whose brief may not be sent.** A brief that reads as asking for a
  force push is never sent. The task stays ready, and the row says why until
  a brief for it passes.
- **A start Kiro Crew has not opened.** Kiro Crew's `avoozl-tick` cron opens
  each chat the tick asks for. When a start still waits 20 minutes after it
  was asked for, the row names the task and role. The usual cause is an
  installed Avoozl app older than the repository's `.avoozl.json`; press Sync
  on the Avoozl app page.
- **A worker that cannot report.** Avoozl refused the worker's
  `avoozl runner report` for who sent it, or a chat's turn ended after two
  continues and it never reported. The row names the attempt and why.
  Avoozl keeps the worker, its session and its worktree, and the row clears
  once the same attempt sends a report Avoozl accepts.
- **A Kiro Crew version whose report canary failed.** When the Kiro Crew
  version changes, Avoozl opens one throwaway chat. The chat reads the
  report line in its brief and reports. Until Avoozl accepts that report,
  new Kiro Crew starts wait; `process` starts go on. A canary that does not
  report within 15 minutes fails, and a new one runs 30 minutes later. The
  canary tests only the report path, not Chrome or other tools in the
  sandbox.
- **A start whose session may have opened.** When a session opened but
  Avoozl never recorded it, as across a restart, Avoozl keeps the attempt
  and asks its host every 5 minutes. A session that turns up is bound once,
  and a review's verdict counts; no second session of that task and role
  opens meanwhile. After 6 checks with no answer the row appears, and
  **Never opened** starts it again.

The tick's receipts stay in `tick-log.jsonl` beside the workspace database.
The file rotates at 2,000 lines to `tick-log.1.jsonl`, `.2` and `.3`, which
keeps about four days of one-minute ticks.

### Review

Every task gets a reviewer before it lands. The reviewer is a separate session
that never saw the worker's reasoning. It reads the task's diff with its
callers and tests, tries to defeat the change, reruns the checks it relies on,
and reports `approved` or `changes-requested` with ranked findings. Its prompt
is `prompts/reviewer.md`.

```json
{
  "delivery": {
    "reviewRounds": 3,
    "repositories": {
      "docs-site": {
        "reviewers": []
      }
    }
  }
}
```

The reviewer marks each finding blocking or not by its kind. A `defect` is
blocking: the change is wrong, insecure, or leaves an acceptance line without
a test. Anything else is an `observation`, posted on the task's review
comment as a follow-up; it never sends the task back. Every worker brief
carries the same bar in its Acceptance section, with the edge cases a
reviewer tries, and asks the worker to check each kind before it reports
done.

On `changes-requested` the worker gets the blocking findings. It fixes each one or
answers it in its done report, and the reviewer then judges each finding
against the new commit: `fixed`, `unchanged`, or `withdrawn` when the answer
shows it was not a defect. After `reviewRounds` rounds (default 3) with a
defect still open, the task waits in **Needs you** with the open findings and
does not land. A review round spends no `retries`.

A reviewer turn that ends without a verdict is asked to check in and never
counts as approval. `reviewers: []` turns review off for the workspace or, under
`repositories`, for one repository. A `reviewers` list replaces the default
reviewer with review roles of your own, each with an `id`, `focus`, `agent`
and `distinctFrom` rule.

### Busy repositories

Patches that wait together fall behind a base that keeps moving, and each
one then needs a merge and another round of checks. Avoozl keeps that queue
short. When a repository holds `landingQueueLimit` finished patches that wait
on checks, review or landing, it starts no new work there. Its ready leaves
stay in **Ready** and show why they wait. Other repositories keep starting
work, and the tick starts again in the busy one when a patch lands.

```json
{
  "delivery": {
    "landingQueueLimit": 3
  }
}
```

The default is 3, and 0 turns the limit off. A repository's check runs go to
the patch nearest landing first: a run on a head that landing merged the base
into, then the patch with the most approvals on its commit, then the oldest
run. `avoozl take` is your own order and ignores the limit.
[Workflow 12.3](github-workflow.md#12-ready-tasks) holds the rule.

### Taking a task by hand

`avoozl take TASK` holds one task for you while the tick runs the rest. It
prints the task's worktree and the report command:

```sh
avoozl take 1.2
avoozl runner report 1.2 done
```

Commit in the worktree, then report, and Avoozl runs the checks.
`avoozl take TASK --release` gives the task back. It refuses while the
worktree has uncommitted changes, unless you add `--discard` to drop them.

### Each epic's next step

One runner serves every epic in a workspace from shared worker and reviewer lanes, with no driver chat per epic. Each tick gives every unfinished epic one **Next** line:

- an action the tick took, such as `Started the worker for Task a4.`;
- a wait, with the event it awaits and when Avoozl looks again;
- a decision, with the person who owns it.

`avoozl status` lists the lines under `epics`, `plans_github epics_next` returns them, and the epic's progress view shows its line.

```json
{
  "epic": "rewrite",
  "title": "Rewrite",
  "landed": 3,
  "total": 4,
  "next": {
    "kind": "wait",
    "text": "Waiting for the worker on Task a4.",
    "event": "the worker's report on Task a4",
    "recheckAt": "2026-12-02T00:01:00.000Z"
  }
}
```

When every task has landed and the integration branch head is green and accepted, the line says `Ready for your merge` and names the head, and Avoozl sends one notice for it. Avoozl never merges the branch: approve the head in Needs you, then merge it on GitHub.

Once you merge it, by pull request (squash or merge) or by a push, the next tick sees the merge and the epic has no line again. A branch deleted after its merged pull request still counts as merged.

### Serial runs

A runner can claim a ready task together with the serial tasks after it and give them to one worker. The run lands as one pull request with every tick. [Workflow 23](github-workflow.md#23-serial-runs) holds the rules.

The worker's brief lists the members in order. The worker finishes each member as one commit that also ticks its box, then reports it by the member's ID:

```sh
avoozl runner report p-1 done --token TOKEN
avoozl runner report p-2 done --token TOKEN
```

Avoozl refuses a member's report when its commit lacks that member's tick or an earlier member's, or when the worktree has uncommitted changes. Each report starts the time box again. The last member's report is the run's done report, so one review reads the whole diff and a change request sends the whole run back to the same worker. Review rounds count once for the run.

A `blocked` report on a member that has no commit yet shortens the run to the members before it, and they land. Any other `blocked` report holds the whole run.

Avoozl holds a run in **Needs you** when a member's text changed since the claim, a member was ticked on the done branch outside the run, or a member holds its own claim branch. The run's pull request is titled `Land p-1 to p-3: Spec title`, and its body lists each member. **In flight** shows the run as one row with the number of members done. Feedback on the pull request, or on the spec issue naming any member, goes to the run's worker.

## Landing

Avoozl pushes and merges only after the checks pass on the exact head it
lands. It never force pushes, uses `--admin`, or bypasses a required check or
review. Each repository's `landing` setting picks how:

- `off` pushes nothing. The verified commit waits in **Needs you**. This is the
  default until setup writes another.
- `direct` lands it in merge batches on the base branch.
- `pr` pushes the task branch, opens or reuses one pull request, and waits
  for its required checks and reviews on that head. `landing.pr` says whether
  it opens as a draft and who merges it (see below).

The task's box is ticked before its checks run: in the landing commit with
`direct`, and in a commit of its own on top of the work with `pr`, so the
pull request carries the tick. A spec kept in another repository is ticked
there once the work lands. After a task lands, Avoozl deletes the claim branch
it created and its leases. Until its tick is on the done branch, the claim
stays and the tick tries again.

### How pull requests land

`landing.pr` says how Avoozl opens a `pr` repository's pull requests, and who
merges them. Set it for the workspace at the top of `.avoozl.json`
(`"landing": {"pr": "ready"}`), or for one repository in
`github.repositories.<owner/repo>.landing`, which wins. Settings shows the
workspace's in **Settings › Autopilot**, and a
repository's on its **Landing** tab, where unset uses the workspace's. Only a
person changes it; agents, MCP and the tick cannot. It is the only setting for
who merges.

| `landing.pr` | Opens as | Who merges |
| --- | --- | --- |
| `draft` (default) | Draft | A person, after marking it ready |
| `ready` | Ready for review | A person |
| `auto` | Ready for review | Avoozl, once checks pass on the exact head |

With `draft`:

1. **Draft.** **Needs you** has one row for it. A person releases it: click **Ready for
   review** on GitHub, or press **Approve** on the row. Avoozl sees a GitHub
   click on its next read of the pull request, which it makes anyway, so it
   costs no extra GitHub call. **Approve** calls
   `markPullRequestReadyForReview` and only marks it ready. A later push does
   not make it a draft again. A required check that fails on a draft still
   goes back to the worker.
2. Then it goes on as with `ready`.

With `draft` and `ready`:

1. **Ready to merge.** Avoozl waits for the required checks and reviews on the
   exact head. Then **Needs you** has one row for it.
2. **Merge.** A person merges it on GitHub, and Avoozl records that merge. Or
   the person presses **Merge** on the row: the next tick checks that exact
   head again and merges it, guarded by the head. If the head moved, nothing
   merges.

With `auto`, Avoozl merges the pull request itself from the tick once the
required checks and reviews pass on the exact head.

In every mode a draft is never merged, never auto-merged and never batched
while it is a draft. Pull request landing never makes a merge batch, and
Avoozl never arms GitHub auto-merge. **Approve** and **Merge** are on the
page, at the command line (`avoozl landing ready|merge`) and in
`plans_control`.

A pull request closed without merging leaves the landing queue. Its task
stays claimed, and **Needs you** offers **Delete claim branch**, after the
high-risk confirm, to make the task ready again.

GitHub does not let anyone approve their own pull request, and Avoozl opens
pull requests as the owner. So **Ready for review** is the release signal, not
a review approval. The base branch's own review rule applies unchanged.

The GitHub checks named in the repository's **Required checks** setting (the
**Landing** tab of its **Edit** dialog in **Settings › Repository setup**) are
separate from the repository's own checks. The same tab sets the **Merge
method**, `landing.method`: `squash` (the default) or `merge`.

When the base moves, only the task at the head of the landing queue merges it
in and runs its checks again. A task behind the head keeps its checked commit,
and a task checked later joins the queue as it is. Each merges the base in
when it reaches the head, so one base move costs one new round of checks.

### Early review

Early review opens a task's pull request at the worker's first checkpoint, so
coworkers can read the work while the task is in flight. It is off by default
and applies only to a repository that lands in `pr` mode.

```json
{
  "github": {
    "repositories": {
      "owner/repo": {
        "landing": {
          "pr": "ready",
          "earlyReview": true
        }
      }
    }
  }
}
```

Set `landing.earlyReview` for the workspace at the top of `.avoozl.json`, or
for one repository, which wins. **Settings › Autopilot** shows the workspace's
as **Open the pull request early**, and a repository's **Landing** tab shows
its own. Only a person changes it. Settings disables the toggle in a
repository that does not land by pull request. See the
[glossary](glossary.md#draft-early-review) for why `draft` in `landing.pr` and
the early review pull request are different things.

A worker reports a checkpoint when a part of the work is ready to look at.
Committing alone is not a checkpoint, and the worker never pushes.

| Worker | Reports a checkpoint with |
| --- | --- |
| Chat | `plans_report` with `kind` `checkpoint`, or `avoozl runner report TASK checkpoint --commit SHA --checkpoint FILE` |
| `process` child | `{"state": "checkpoint", "checkpoint": {...}}` in `.avoozl/result.json` |

`FILE` and the `checkpoint` object hold what is ready to inspect, what is
still underway and the positions of the task's acceptance bullets the
checkpoint covers.

```json
{
  "ready": "The tokenizer reports unknown tokens with their line and column.",
  "underway": "Recovery after an unknown token.",
  "criteria": [
    1
  ]
}
```

A checkpoint does not end the attempt. Avoozl refuses one when the repository
has no early review, when the task's delivery is not running, when the commit
is not in the task's history from its start commit, when the commit is the
last checkpoint's, or when a criterion is not a position of the acceptance. A
`process` child is resumed after its checkpoint is taken.

Each tick, a runner that holds the task's newest lease takes the newest
pending checkpoint. A burst of checkpoints costs one push and one pull
request write.

1. Avoozl checks the pull request's title and body under the content rules.
2. It pushes the commit to the claim branch as a fast-forward, after the
   privacy scan and the content rules pass over what the remote lacks.
3. It opens one draft pull request to the repository's base branch, or edits
   the body of the one it opened.

A checkpoint that fails a check pushes nothing, opens nothing and edits
nothing, and the pull request stays at the last checkpoint that passed. The
worker gets one message at its next safe turn naming each file and line or
commit and the rule, never the matched text. The task's drawer lists each
checkpoint with its commit and state, and a refused one with its rules.

The body says what is ready, what is underway and the approved acceptance,
with the lines the checkpoint covers marked `Ready`. It ends with one hidden
`<!-- avoozl:posted -->` marker, and a person's text after the marker stays on
every edit.

```markdown
Early review of `parser/p-2`: Report unknown tokens.
Checkpoint 2, commit 3f2a1c9d0e7b. The task is in progress.

Ready to inspect:
The tokenizer reports unknown tokens with their line and column.

Still underway:
Recovery after an unknown token.

Review against the approved acceptance:
- Ready: An unknown token is reported with its line and column
- Underway: Parsing continues after an unknown token

Comments by writers reach the task's worker.
<!-- avoozl:posted -->
```

Comments on the pull request reach the task's worker under the
[feedback routing rules](github-workflow.md#21-feedback-routing). A review
written on a checkpoint's commit names that checkpoint. While the task is in
flight, Avoozl never marks the pull request ready, merges it or queues it for
landing. A person who closes it ends early review for the task: Avoozl keeps
pushing checkpoints to the claim branch, opens no other pull request, and the
task shows who closed it.

When the task is done and verified, the same pull request lands. Avoozl pushes
the verified commit as a fast-forward and rewrites the body to say the task is
done. Then `landing.pr` decides the rest.

| `landing.pr` | The early review pull request at done |
| --- | --- |
| `draft` | Stays a draft until a person releases it |
| `ready` | Avoozl marks it ready, and a person merges it |
| `auto` | Avoozl marks it ready, and merges it guarded by the head |

Landing counts a required check only from a run on the exact head that began
after the pull request left draft. A check GitHub reports as skipped from a
draft push counts as not run, so the pull request waits for the run that
leaving draft starts.

A repository that does not want full CI on each checkpoint guards its jobs on
the draft state and listens for the ready event.

```yaml
on:
  pull_request:
    types: [opened, synchronize, reopened, ready_for_review]
jobs:
  test:
    if: github.event.pull_request.draft == false
    runs-on: ubuntu-latest
```

A repository without the guard runs its CI on each checkpoint. A check that
fails on an early review push does not go back to the worker while the task is
in flight, because Avoozl's own checks run when the worker reports done.

### Merge batches

With `landing` set to `direct`, Avoozl stacks waiting tasks on the current base
in a landing worktree, checks that exact candidate, and fast-forwards the base
on the remote. Waiting tasks are local refs, and only the base branch is
pushed. A moved base means a new candidate and new checks.

When the checks fail, Avoozl runs them again, finds the task that broke the
batch, lands the tasks before it, and sends it back. That task lands alone
next time. With `landing.mergeBatch` at `auto`, the default, the batch size
starts at 1, grows by one while batches land with more tasks waiting, halves
after a failure, and stays under a ceiling set by the recent failure rate. A
number from 1 to 16 fixes the size instead. Avoozl adds no trailer or
attribution to a landing commit; its subject is `Land <task>`. A landing
pull request for one task is titled `Land <task>: <title>`, and its merge
commit takes that title.

A repository whose checks enforce a commit-message format can set
`landing.commitPrefix`, such as `"chore: "`. Every subject Avoozl writes there
then starts with it: landing commits, the merge-forward commit, tick commits,
the merge into an integration branch, and landing pull request titles. With no
prefix, Avoozl keeps its own subjects (`Land KEY`, `Merge main into BRANCH`,
`Tick IDS`). The commit Avoozl makes from a process worker's changes,
`Avoozl task ID, attempt N`, does not carry the prefix.

### Conflicts

When the base moves and a merge conflicts, or the checks fail, the task goes
back to its worker chat. After the repository's `conflicts.maxAttempts` rounds
(default 2) it goes to **Needs you**. [Stop the line](flow.md#stop-the-line)
pauses the queue.

## Investigate first

A task that should be understood before it is fixed names a findings file in
its done bullets, such as `findings/loader.md`. The worker writes that file
before the fix, as the `avoozl-investigate` skill says, and the reviewer tries
to prove it wrong. Avoozl has no setting for this.
