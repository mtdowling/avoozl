# Flow

Flow settings control how work moves once delivery is on: what a broken check
pauses and what verification protects. They live under `flow` in
`.avoozl.json`, and a repository's own `flow` block overrides them.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="https://github.com/mtdowling/avoozl/releases/download/docs-screenshots/settings-flow-desktop-dark.png">
  <img alt="Settings, Flow tab: timing, pause on a broken check and local checks first" src="https://github.com/mtdowling/avoozl/releases/download/docs-screenshots/settings-flow-desktop-light.png" width="800">
</picture>

```json
{
  "flow": {
    "stopTheLine": {
      "scope": "dependents"
    },
    "verify": {
      "checkTimeoutSeconds": 1200
    }
  }
}
```

**Settings › Flow** edits the same settings, and `avoozl flow` prints where
the time went.

## Timing

Timing is always on. It records each task's time per stage. It keeps no
prompts or text. `avoozl flow` also shows three waits, each timed from its
own record: `check-wait` from a check run's queue time to its start,
`review-wait` from a review request to its session opening, and `start-wait`
from a worker start request to its session opening. Time nothing covers is
`unattributed`, never a guess. Its `waiting` list ages every wait still
open, so a review nobody opened shows even when no task finishes, and
`specs` times each spec from its first approval until every task in it
finished. The tick drops a lane chat's tool calls from before the task's
worker was bound, including ones stored before Avoozl stopped reading them. See [Telemetry](telemetry.md) for what is kept, for how
long, and how to send it to an OpenTelemetry backend.

## Stop the line

When a check that passed on a repository's landing branch fails on a later
commit, and again on one rerun, new work in scope waits and a fix task goes
first. Running sessions keep going. Work resumes when the check passes on the
branch head, or when a person presses **Run anyway**.

The branch's checks run in the repository's detached check runner, after any
task's own check runs, so the tick never waits on a suite. The tick asks for
each run it needs and judges the branch head on the first tick after the runs
finish.

`stopTheLine.scope` sets what waits: `dependents` (the default), `repo`, or
`all`. **Settings › Flow** shows it as **Pause on a broken check**.

### Pulling the line by hand

The red **Stop the line** icon in the heading of **In flight** opens a dialog
with two choices:

- **Stop the line** stops new work for everything, one repository, one spec,
  or one task, with a one-line reason. Running sessions keep going. A person
  can pull it, and so can an agent through MCP.
- **Stop all agents** stops new work everywhere and also stops every running
  chat Avoozl opened. The page, `avoozl flow stop --full` and
  `plans_control` action `stop_all` pull it.

A stopped line shows a banner on every page until someone presses
**Resume**, or an agent calls `plans_control` action `resume_stop`. The
command line does the same:

```sh
avoozl flow stop --scope repo --repository code --reason "main is red"
avoozl flow resume STOP_ID
avoozl flow run-anyway STOP_ID --confirm
```

## Verification

Avoozl holds a worker's commit that changes a protected path. The built-in
protected paths are `.github/workflows/**` and `scripts/worktree`, and
`verify.protectedPaths` adds globs of your own:

```json
{
  "flow": {
    "verify": {
      "protectedPaths": [
        "deploy/**"
      ],
      "checkTimeouts": {
        "test": 3600
      }
    }
  }
}
```

`avoozl verify allow TASK --reason TEXT` lets one held commit's protected
paths land. `verify.checkTimeoutSeconds` (default 1200) bounds each check,
and `verify.checkTimeouts` sets one check's own timeout by its name.

## Local checks first

`localChecksFirst` (default `true`) is shown in **Settings › Flow** as
**Require a local pass before push**. Avoozl stores the value but does not
act on it: every commit runs the repository's checks before it lands either
way, as [Repository checks and isolation](checks.md) describes.

## Insights

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="https://github.com/mtdowling/avoozl/releases/download/docs-screenshots/insights-desktop-dark.png">
  <img alt="The Insights view: the waiting strip, tasks finished per day and lead time per task" src="https://github.com/mtdowling/avoozl/releases/download/docs-screenshots/insights-desktop-light.png" width="800">
</picture>

Insights is the page's home and reads only what Avoozl already keeps. It
calls no GitHub API. `avoozl insights` prints the same numbers:

```text
$ avoozl insights --days 30
Needs you 2 · In flight 1 · Ready 3 · Main passing · Autopilot on

Last 30 days
Finished tasks: 12
Lead time: median 3.5 h, 85th percentile 12 h over 12 tasks
```

It goes on with time per stage, review rounds and rework. On the page, the
spec list shows each spec's progress.

Each bar chart shows a bar's value above it and its label (the day, or the
task ID) under it; past 12 bars every k-th one is labeled. Hover or tap a
bar for its day or its task's title. Lead time draws the median as a dashed
line.

| Chart | Source |
| --- | --- |
| Tasks finished per day | `avoozl.tasks.finished` points |
| Lead time per task | `avoozl.task.lead_time` points |
| Time per stage | finished `avoozl.stage.*` spans |
| Review rounds | `review` spans per task |
| Rework | finished tasks with more than one attempt, and first-pass results |

The telemetry rows live in the workspace database. Filters in the nav narrow
every chart to one spec, one repository, and the last 7, 30 or 90 days, as
`--spec`, `--repo` and `--days` do. The main check state is the line watch's
last read of each repository's landing branch: passing, line stopped, or not
read yet.

## Retros

A retro is a session that follows the `avoozl-retro` skill. Press **Run a
retro** in Insights, or ask an agent session for one. Avoozl also starts one
by itself when the pace alert fires, and after every
`delivery.retroEveryTasks` landed tasks (default 10, `0` turns the count
off), with the `avoozl flow` numbers in its brief. At most one runs at a
time, and its saved report shows in **Needs you** for a day. It runs as the
`avoozl-retro` agent, whose reads (`plans_retro`) and save
(`plans_save_retro`) are pre-approved, so no call waits on a person. A retro
that has saved no report 30 minutes after it started shows in **Needs you**
until it saves.
The skill reads `avoozl insights` and `avoozl flow`, names the biggest
slowdown with its numbers, and proposes up to three changes, each a settings
change or a spec change. It saves its report through `retro.save` as
`.avoozl/local/retros/<YYYY-MM-DD-HHMM>-<scope>.md` (UTC) and changes nothing
else. You decide and make each change. Insights lists the saved reports
newest first and opens each in the file reader.

```sh
avoozl retro list
avoozl retro read NAME
```

## Pace alert

The tick reads the last 10 finished tasks at most every 10 minutes. When their
median lead time passes `delivery.paceLeadMinutes` (default 120), their p90
lead time reaches 240 minutes, or their first-pass rate is 50% or less,
Avoozl sends one notice and adds one **Needs you** row. Both name the slowest
stage from `avoozl flow` (its `slowest` field), waits included: the stage
with the most time, with its median and its share of lead time. The alert
also starts a retro. The row stays while the pace does, and so does
`"outcome": "slow"` in the tick's receipt. A later breach notifies again once
the pace has recovered. Avoozl's own repository sets `paceLeadMinutes` to 90.

```json [.avoozl.json]
{
  "delivery": {
    "paceLeadMinutes": 120,
    "retroEveryTasks": 10
  }
}
```
