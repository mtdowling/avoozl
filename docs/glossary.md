# Glossary

Each word here has one meaning, and a word that is not listed has its ordinary
meaning. Words that look alike are set apart below.

## Take, principal

| Word | Means | Where you see it |
| ---- | ----- | ---------------- |
| take | Hold one item so nothing else works on it: a person takes a ready task by hand, or an executor takes a queued request. | `avoozl take TASK`, `executor.kirocrew.take` |
| principal | The signed identity a request carries to the app backend. | `principalAllows`, `verifyPrincipal` |

## Review

"Review" alone names nothing, so use the full name.

| Name | Means | Setting |
| ---- | ----- | ------- |
| spec review | An agent with the `avoozl-spec-review` skill reads a draft spec and posts findings. It edits nothing. | |
| code review | Reviewer chats that read a task's commit before it merges, and the approvals the base branch's review rule on GitHub requires. | `delivery.reviewers` |
| changed tasks | Tasks whose design text changed since they were approved. Needs you lists them as "N tasks in SPEC changed: check them". | |

## Draft, early review

"Draft" names one setting only. The in-flight pull request has its own name.

| Name | Means | Setting |
| ---- | ----- | ------- |
| draft pull request | A done task's pull request under `landing.pr` `draft`. It waits for a person to mark it ready and merge it. | `landing.pr` |
| early review | A repository opts in to open a task's pull request while the task is in flight, in `pr` mode only ([Workflow 22](github-workflow.md#22-early-review)). | `landing.earlyReview` |
| checkpoint | A commit the worker reports as worth looking at, with what is ready, what is still underway and which acceptance criteria it covers. Making a commit does not make a checkpoint. In a Needs you row for a stalled worker, the checkpoint is the worktree's head commit and the last report, each with its time. | |
| turn ended | A worker's turn finished with no final report: a Kiro Crew chat reads idle, or a process child exited with no result file and a definition that has `resume`. | `continueMinutes`, `continueAttempts` |
| continue | The message Avoozl sends to the same session after a turn ended. Each later one waits twice as long, up to `continueMaxMinutes`. | `continueMinutes`, `continueMaxMinutes` |
| fallback harness | The harness that takes over a task in the same worktree after the primary hits its usage limit. It must be approved on this machine and keep the primary's sandbox. | `roles.worker.fallback` |
| early review pull request | The one pull request a task under early review opens at its first checkpoint. It stays a GitHub draft while the task is in flight, and becomes the task's landing pull request when the task is done. | |

## Other terms

- **trust list**: the people or permission whose reviews and discussions count:
  `allowedActors`, `minimumPermission`. Set once, on the **GitHub** tab of the
  repository's Edit dialog in **Settings › Repository setup**.
- **base branch**: the branch work lands on. Set once, on the **Landing** tab
  of the same dialog.
- **lane**: one long-lived worker or reviewer session on a machine, reused
  task after task (`lanes.local`, `lanes.reviewers`). A lane is not a
  worktree: each task still works in its own worktree
  ([Lanes](delivery.md#lanes)).
- **required checks**: GitHub check names a pull request must pass
  (`requiredChecks`). A repository's own check commands
  (`repositories.<id>.checks`) are a different thing.
- **OTLP**: the OpenTelemetry protocol, the JSON body a backend or collector
  takes at `/v1/traces` and `/v1/metrics` ([Telemetry](telemetry.md)).
- **exporter**: where recorded timing goes. The SQLite exporter writes
  Avoozl's own tables; the OTLP exporter sends to an endpoint.
- **mode**: the workspace's `github.mode`: `local` (Local only),
  `plans-repo` or `single-repo` ([GitHub modes](github.md#github-modes)).
- **tick**: one pass of `avoozl tick` over this machine's workspaces: it
  plans, starts and checks agents, lands what passed, and exits. **timer**:
  whatever runs the tick on a schedule: launchd, systemd, cron, the Kiro Crew
  cron, or a chat that follows the `avoozl-drive` skill
  ([Getting started](getting-started.md#run-the-tick-on-a-timer)).
- **supervisor pass**: the step of each tick that starts `process` agents and
  later reaps or resumes them by their recorded process and session. An agent
  outlives the tick that started it.
- **`machine.env`**: the owner-only file in this machine's Avoozl config
  folder that holds the model keys a `process` agent's harness names in
  `keepEnv`.
- **host package**: the files one front end installs, generated from
  `prompts/` and `roles.json`: the Kiro Crew app (`hosts/kirocrew/`) and the
  Claude Code plugin (`hosts/claude-code/`).
- **execution label**: a label in a repository's `labels.execute` that a
  writer adds to an issue or a pull request to hand it to this runner
  ([Workflow 11](github-workflow.md#11-labeled-issues-and-pull-requests)).
- **labeled pull request**: an open pull request that the execution labels
  and the runner's sole assignment make one task, `pr-<number>`.
- **authorized head**: the commit a labeled pull request's head branch held
  at the `labeled` event that authorized it.
- **serial run**: a ready leaf and the serial leaves that follow it under
  the same phase or untagged group, claimed with one lease, worked by one
  worker and landed as one pull request with every tick
  ([Workflow 23](github-workflow.md#23-serial-runs)).
- **run member**: one task of a serial run. The run's lease names each
  member after the first in a `Member:` block.
- **run surface**: the files that decide what runs on this machine or in CI,
  such as CI workflows, `.avoozl.json`, git hooks and package manifests. A
  labeled pull request that changes one holds until a person runs it anyway.
