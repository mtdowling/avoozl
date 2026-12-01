---
repo: avoozl
category: Planning
---

# Executors, harnesses and roles

## Requirements

### Introduction

Avoozl runs one agent session per task, on the agent, model and harness
its role names. This spec covers unattended workers, the executor seam,
harness definitions, the supervisor pass, finishing, and role prompts.

#### Requirement 46: One session per task

1. Each ready leaf SHALL get its own worker session and worktree. An
   agent MAY group its own work inside one task.
2. Checks and review SHALL run on the task's own head commit.
3. Every task SHALL keep its own ID, done bullets, commit and timing.

#### Requirement 53: Agent and model per session

1. Review roles SHALL keep their own `agent` and `model` (design §5.2).
2. Each role's session (`worker`, `reviewer`, `responder`, `checkDecide`,
   `assist`) SHALL come from its row of the `roles` table (Settings ›
   Models, Requirement 98.5), then Kiro Crew's default agent and `auto`.
4. Under a review role's `distinctFrom: model` (Requirement 36), the
   `worker` row SHALL name the writer's model, not `auto`, and Avoozl SHALL
   never run that review on the writer's model.
5. Every session binding SHALL record the model asked for, and the model
   Kiro Crew reports it ran on, when it reports one.
6. The In flight view SHALL show the model of each running session.

#### Requirement 88: Unattended worker basics

1. The Kiro Crew cron that opened a lane chat SHALL set the chat's trust
   mode again every tick, because a gateway restart loses it.
2. A worker SHALL report by CLI from its worktree, matched to the task by
   worktree path and the brief's report token, so a report needs neither
   MCP sharing nor the gateway's session identity.
3. A local worker chat SHALL open with `project: false` and the worktree
   path in its brief.
4. WHEN Kiro Crew reports a worker chat gone THEN Avoozl SHALL restart
   the task once on a free lane, same worktree and brief, last report
   quoted as data; the closed lane SHALL wait for a person's Resume, and a
   second vanish SHALL go to Needs you. Going quiet or an expired activity
   lease SHALL NOT replace a chat.
5. `lanes.local`, default 3, SHALL be a machine file setting (R6.3).
6. Prepare SHALL use the approved `scripts/worktree` helper
   (`createWorktree`, `src/app/git/git.ts`). Avoozl SHALL remove a task's
   worktree and local branch once it lands, and keep them otherwise.

#### Requirement 93: Any harness runs the work; one executor seam

1. Avoozl SHALL start and drive every agent session through one executor
   interface (`src/app/executors/executors.ts`): `start(role, task,
   worktree, brief, model, permission class)` returns a session ID;
   `send(session ID, text)` returns accepted or refused; `status(session
   ID)` returns `working`, `idle`, `exited <code>` or `gone`; optional
   `stop(session ID)` stops it, and optional `usage(session ID)` returns
   tokens and cost when the harness has them.
2. Avoozl SHALL ship two executors: `kirocrew` holds the Kiro Crew session
   calls, with folders and project directories as its private detail;
   `process` runs an agent CLI as a child in the task worktree (R95).
3. The tick SHALL stay a pure planner that writes session requests naming
   an executor, and each executor SHALL take only its own.
4. The interface SHALL carry no Kiro Crew word.
5. A request that names no executor SHALL use `kirocrew`. A role's harness
   saved in Settings › Models SHALL pick `process` for it.

#### Requirement 94: Harness definition files

1. Each harness SHALL be one JSON file in the machine config, outside any
   repository: name, `start` and `resume` argv, write and read-only
   permission values, how to pass the model, and where to read cost (a
   file or an output field) if it has one.
2. Every command SHALL be an argv list of strings with named placeholders
   (`{worktree}`, `{brief_file}`, `{model}`, `{session}`); loading SHALL
   refuse a shell string, a placeholder next to shell text, or an unknown one.
3. A definition SHALL be approved by hash (`avoozl harness`,
   `harness.approve`) like the worktree helper (R83.4), and a changed file
   SHALL not run until its new hash is approved.
4. A write role SHALL use the harness's workspace-write sandbox, write
   roots the task folder, temp and the repository's cache directories
   (`sandbox.writeRoots`, such as sccache's); a read-only role its
   read-only mode.
4a. The worktree's git directory is in the main checkout (`git rev-parse
    --git-common-dir`), outside those roots, so a confined child cannot
    commit. The child SHALL only edit. Avoozl SHALL commit in the worktree
    from the changed files after the child exits and check the diff as
    Verify does (R86.6); it never trusts a worker's commit.
4b. Loading SHALL refuse, naming it, any argv value containing
    `bypassPermissions` or `danger-full-access` or a `--dangerously-` flag;
    a test SHALL see each refused. 4d is the one exception.
4c. Each repository SHALL have an allow-list for unattended children
    (`sandbox.allowCommands`: its build and test commands), passed to the
    harness's allow setting so a child does not stall on a prompt. An
    entry allowing `git push`, in any form, SHALL be refused.
4d. A harness whose sandbox cannot nest in Avoozl's (on macOS a nested
    `sandbox-exec` fails with `sandbox_apply: Operation not permitted`)
    MAY set `permission.write` to exactly `danger-full-access`. Avoozl
    SHALL start such a child only inside its own sandbox with 4's write
    roots, and refuse it with no Avoozl sandbox active, opt-in (5) or not.
    Every other place and value of 4b, `permission.read` included, stays
    refused.
5. A harness that cannot confine writes to the worktree SHALL be refused for
   write roles unless the owner opts in for that machine
   (`harness-unconfined.json`, at the definition's current hash).
7. Adding a harness SHALL need only its definition file.

#### Requirement 95: The supervisor pass in each tick

1. Each `avoozl tick` SHALL run the supervisor pass, which owns every
   `process` child's session id, pid, start time, exit code and log file
   in machine state. An overlapping pass SHALL skip (machine-server MS2.3).
2. The pass SHALL take only `process` requests, start each child detached
   in its worktree with the approved definition, and record `status` from
   the child's state.
3. Whatever runs `avoozl tick` runs the pass: the app's cron on a Kiro Crew
   machine, elsewhere a launchd, systemd or cron timer or a driver chat
   (machine-server MS4). Nothing else starts children.
4. A later pass SHALL find each child again by pid and start time, read
   its exit file once it ends, resume it on a queued message with the same
   session id, and record one it cannot find as `gone` (R88.4 applies).
5. Every child SHALL get `AVOOZL_CHILD=1` with its session ID.
6. A `process` child's read and write roots SHALL exclude the workspace
   database, GitHub and other credentials and the Kiro Crew home, with
   network off or limited to what the repository names. A harness that
   cannot do this SHALL be refused for unattended roles unless the owner
   opts in for that machine.
7. A `kirocrew` chat SHALL get no such sandbox: it runs as the owner, with
   the owner's files, and the docs SHALL say so plainly.

#### Requirement 96: One way to finish

1. A `process` child SHALL finish by writing `.avoozl/result.json` in its
   task folder (`{"state": "done" | "blocked", "text": "..."}`, at most
   8 KB) and exiting; the pass SHALL read the exit code and file and
   record the result. The brief SHALL say so as its last step.
2. A `kirocrew` chat and a person SHALL finish with `avoozl runner report
   TASK done|blocked` (text for `blocked`), the CLI report of R88.2.
3. Avoozl SHALL match a result to its session by the pass's record or the
   worktree, make or read the commit in the worktree itself (R94.4a), and
   treat the result text as data.
4. No result file, an unreadable one, or `done` with a non-zero exit
   SHALL be `exited <code>`, on the retry path (Requirement 8).
5. `avoozl take`, `avoozl next` and `avoozl runner report` SHALL stay as
   the manual path for a person.

#### Requirement 97: Role prompts as files

1. Each role's prompt SHALL live in `prompts/<role>.md`: `worker`,
   `reviewer`, `responder`, `check-decide` and `assist`.
2. `npm run build:hosts` SHALL generate the host files, Kiro Crew agent
   files included, from `prompts/` and `roles.json`, and a check SHALL fail
   when a generated file differs from its source.
3. Every role SHALL run on either executor.

## Design

#### 4.10 Agent and model per session

Every session runs on this machine, on its role's executor (§4.28). The
crew snapshot (`src/app/tick/crews.ts`) lists the Kiro Crew instances the
app backend last read, so a binding on a silent crew is not waited on.

| # | Fact | Evidence |
| --- | --- | --- |
| F75 | The tick opens every Kiro Crew session with `ctx.open_session(title, folder_id=, ...)`. | `hosts/kirocrew/executors/kirocrew.py`; Kiro Crew `cron_script_context.py` `open_session` |
| F83 | A worker finds its checkout through its Kiro Crew folder `Avoozl/<repository id>`, which exists only on this machine. The content-rules pre-push hook is installed per worktree on this machine. | `src/app/executors/kirocrew.ts`; §4.9 |

A role's executor is the task's `session.harness` pin, then the role's
saved harness, then the repository's `executor` (default `kirocrew`). A
missing key or `auto` keeps the role's default. The binding records
`agent`, `model` and `sessionReason`.

#### 4.28 Any harness runs the work

`kirocrew` drives Kiro Crew through `hosts/kirocrew/crons/tick.py`.
`process` hands requests to the supervisor pass (`supervisor.ts`), which
starts children detached so they outlive the tick. A harness definition
(`harness-definitions.ts`) passes nothing through a shell; `resume` takes
the same argv form as `start`:

```json
{
  "name": "example-cli",
  "start": [
    "example-cli",
    "--cwd",
    "{worktree}",
    "--model",
    "{model}",
    "--prompt-file",
    "{brief_file}",
    "--sandbox",
    "{permission}"
  ],
  "permission": {
    "write": "workspace-write",
    "read": "read-only"
  },
  "writeRoots": [
    "{worktree}",
    "{tmp}",
    "{repository_cache_dirs}"
  ],
  "allow": [
    "{repository_allow_commands}"
  ],
  "cost": {
    "from": "output",
    "field": "total_cost_usd"
  }
}
```

R94.4d is for Codex on macOS; the allow-list is `harness-allow.ts`. A
child runs as the owner, so only the sandbox keeps the database,
credentials and Kiro Crew home from it, hence the result file. Avoozl
never stages a path under `.avoozl/`, whatever `.gitignore` says, and
refuses to land a worker commit holding one (`commitWorkerChanges`,
`refuseAvoozlPaths`). `prompts/skills/` holds the skills, built into Kiro
Crew skills too; `npm run check:hosts` fails on drift.

**Roles table** (R98.5 to R98.8). One `roles` object in `.avoozl.json`
holds each role's settings (`agents/role-table.ts`):

| Role | Fields | Runs |
| --- | --- | --- |
| `worker` | `harness`, `agent`, `model` | one task in its worktree |
| `reviewer` | `harness` | the task's head, read-only |
| `responder` | `harness` | one reply the GitHub policy names (`github-respond.ts`) |
| `checkDecide` | `harness`, `model` | a plugin check's decide call, offline in a snapshot |
| `assist` | `harness` | the standalone page's Open chat |

`validateRoles` refuses, by name, a role outside the table and a field the
role does not take. Every reader goes through `resolveRoles`: `chatModel`,
`roleHarness` and the delivery policy's worker agent and model. Settings ›
Models uses `models.settings.get` and `models.settings.update`.
`delivery.reviewers[]` keep their own `agent` and `model`, because each
review role is a per-repository list entry with its own id and focus.

Settings › Autopilot's Off and Autopilot picker goes through
`delivery.settings.update`: Autopilot sends `turnOn` and `loop`, writing
`delivery` and this machine's `loop` (`writeMachineLoop`, `tick/loop.ts`,
after `validateLoop`); Off sends `loop: null`. Needs you adds one
`needs-human` row, reason `autopilot-off`, while tasks are ready and
`machineLoop` is null.

Unless `serve.enabled` is `false`, each tick keeps the standalone page (the
`standalone-web` spec) up on `127.0.0.1` only, signed in by a one-time
owner link from `avoozl link`.

## Tasks

### Phase 46: Name the executor seam

- [x] `46.1` Executor interface: start, send, status, optional stop and usage [R93.1, R93.4] (§4.28)
  - Contract tests cover the calls and status values; the boundary test runs at P56.
- [x] `46.2` The `kirocrew` executor holds today's session calls from `tick.py`, after 46.1 [R93.2] (§4.28)
  - Folder and project handling moves in from callers outside `tick.py` too; behavior coverage kept.
- [x] `46.3` The tick writes session requests that name an executor; each executor takes only its own, after 46.2 [R93.3, R93.4] (§4.28)
  - Planner requests carry no Kiro Crew folder, project or agent-file details.
- [x] `46.4` Role prompts in `prompts/<role>.md`; agent files built from them, after 46.1 [R97.1, R97.2] (§4.28)
  - Runtime prompt readers use the prompt files, not generated agent JSON.
- [x] `avoozl-p56` P56 Proof: the seam is named and nothing else changed, after 46.1, 46.2, 46.3, 46.4 [R93, R97] (§4.28)
  - Setup: main before and after the change.
  - Action: run the existing suite and a boundary test that fails on any code path outside the `kirocrew` executor naming a Kiro Crew folder, project or agent file; open one worker through the executor on a scratch repository.
  - Expected: the suite passes with its behavior coverage kept; the worker opens and reports as before; no code outside the executor names a Kiro Crew folder or agent file.
  - Failure means: the seam leaks Kiro Crew details or changed behavior.
  - Next decision: start Phase 40 on the seam.
- [x] `40.7` Lanes: 3 on this Mac by default, after avoozl-p56 [R88.5]
  - A fourth ready task waits.
- [x] `40.4` Prepare with the worktree helper and clean up after landing, after avoozl-p56 [R88.6]
  - First caller of `createWorktree`.
- [x] `40.3` Trust mode set at open and again every tick, after avoozl-p56 [R88.1]
  - A fake Kiro Crew drops trust on restart; the next tick sets it again, once per chat.
- [x] `40.2` Report by CLI, matched by worktree and token, after avoozl-p56 [R88.2, R88.3, R96.4]
  - Tests cover wrong tokens and worktrees, and reporting without MCP sharing.
- [x] `40.6` One automatic resume for a vanished chat, after 40.2 [R88.4]
  - Tests cover each criterion of R88.4.
- [x] `40.1` Worker brief edits and reports only, after avoozl-p56 [R96]
  - The brief drops push, PR, auto-merge, merge and comment steps; chats and people may commit locally; HEAD is read from the worktree, never a report. A prompt test enforces it.
- [x] `40.5` Verify: warm checks off the tick, per-check timeouts, declared and protected paths, after 40.1
  - Checks run as their own job in the task worktree; a timeout fails with its reason; a file outside declared paths is refused; a protected path goes to Needs you.
- [x] `41.2` Per-base landing queue with brief integration locks, after 40.5
  - Preserve order on Stop the line; checks run outside the integration lock, which guards only ref movement and push. A test shows a concurrent base move cannot land an unchecked candidate.
- [x] `41.3` Direct portions and bounded landing trains, after 41.2
  - Select exact verified portions, merge and check the current base, and guard the fast-forward. Up to four tasks per train; bisect failures. Merge declared append-only union paths only in the landing worktree. Check outgoing data before every push; never force push.
- [x] `41.6` The In flight page for the loop, after 41.3
  - In flight lists the running sessions and their tasks; screenshots for the owner.
- [x] `41.5` Prepare from spec working heads and merge landed bases back, after 41.3
  - Generalize RC16 from epic-only integration; Prepare and qualified-ref resolution agree on the exact spec base. Merge the landed target back with a merge commit; preserve verified but unlanded portions and unfinished task refs.
- [x] `41.4` Conflicts go back to the same chat, bounded, after 41.3
  - The conflicted file list in the brief; `conflicts.maxAttempts` rounds (default 2), then Needs you.
- [x] `41.1` Schedule spec drivers with repository-wide path holds, after 40.5
  - Use unblock ranking and current spec authority. A dependency releases its successors once its tick reaches the base branch.

### Phase 47: Supervisor and the process executor with Claude Code

- [x] `47.1` Harness definition files: argv lists, placeholders, hash approval, after avoozl-p56 [R94.1, R94.2, R94.3] (§4.28)
  - Tests cover each criterion of R94.1 to R94.3.
- [x] `47.2` Permission classes, write roots and the skip-flag refusal, after 47.1 [R94.4, R94.4b, R94.5] (§4.28)
  - Tests cover each criterion of R94.4, R94.4b and R94.5; the per-machine opt-in is person-only.
- [x] `47.11` Avoozl's worker commit never stages a path under `.avoozl/`, and landing refuses a worker commit that holds one [R94.4a, R96.1, R96.3] (§4.28)
  - Whatever the repository's .gitignore says. 47.7 commits through `commitWorkerChanges` (`src/app/git/git.ts`); `integrateRun` refuses a branch whose commits touch `.avoozl/` with the paths named; tests in `src/app/test/worker-commit.test.ts`.
- [x] `47.8` Per-repository command allow-list; `git push` never allowed, after 47.2 [R94.4c] (§4.28)
  - Tests cover each criterion of R94.4c.
- [x] `47.10` Sandbox keeps the database, credentials and Kiro Crew home out of reach, network off or restricted, after 47.2 [R95.6, R95.7] (§4.28)
  - A child cannot read the workspace database or credentials; docs and Settings call the Kiro Crew chat's person-only refusal a speed bump.
- [x] `47.3` `avoozl supervisor`: one per machine, owns pid, exit code and log; started by the app backend, after 47.1 [R95.1, R95.2, R95.3, R95.4] (§4.28)
  - Finds its children again after a restart; a missing one is `gone`.
- [x] `47.4` The `process` executor and the Claude Code definition, after 47.2, 47.3 [R93.2, R93.5] (§4.28)
  - The `process` executor starts a Claude Code child from its approved definition file.
- [x] `47.7` Avoozl commits after the child exits, after 47.4 [R94.4a] (§4.28)
  - Tests cover each criterion of R94.4a.
- [x] `47.5` Child marker; the CLI refuses person-only commands in a child, after 47.3 [R95.5] (§4.28)
  - Refused even with `--as-person`.
- [x] `47.6` Finish: exit code plus `.avoozl/result.json` read by the supervisor; `runner report` for chats, after 47.4 [R96.1, R96.2, R96.3, R96.4] (§4.28)
  - Tests cover each criterion of R96.1 to R96.4.
- [x] `avoozl-p57` P57 Proof: a Claude Code chain runs under the supervisor and survives faults, after 47.1, 47.2, 47.3, 47.4, 47.5, 47.6, 47.7, 47.8, 47.10, 47.11 [R93, R94, R95, R96] (§4.28)
  - Setup: a scratch repository with a bare remote, a 3-task chain, the Claude Code definition approved, the `process` executor.
  - Action: (1) run the chain; (2) fail one check so the task gets one feedback round by resume; (3) kill one child mid-task; (4) restart the app backend mid-run; (5) run a person-only command from a child with `--as-person`.
  - Expected: (1) all 3 tasks finish with an exit code and a result file, and Avoozl commits each one; (2) the resume argv delivers the feedback and the task passes; (3) the killed child is `exited` or `gone` and its task recovers on the retry path; (4) the supervisor keeps or finds its children and nothing runs twice; (5) refused.
  - Also record (not verified before): the permission and sandbox values Claude Code accepts; that writes outside the write roots, the git directory included, are refused; that the database and credentials cannot be read; whether `--max-budget-usd` binds on a plan login; and whether the app backend may keep a detached long-lived child.
  - Failure means: a child escapes the worktree, a restart loses or doubles a child, or a person-only command runs in a child.
  - Next decision: make `process` the default for Avoozl's own repository, or keep `kirocrew`.

### Phase 48: A second harness by definition file only

- [x] `48.1` A Codex definition file, after avoozl-p57 [R94.1, R94.4] (§4.28)
  - Its start and resume argv, permission values and cost source.
- [x] `48.2` Inner sandbox off only under Avoozl's sandbox, after 48.1 [R94.4b, R94.4d] (§4.28)
  - `examples/harnesses/codex.json` uses it. Tests: refused without the Avoozl sandbox, allowed with it, every other bypass value still refused.
- [x] `avoozl-p58` P58 Proof: Codex runs a task from its definition file alone, after 48.1, 48.2 [R94.7] (§4.28)
  - Setup: the Phase 47 scratch repository; the Codex definition approved by hash; the source tree at a recorded commit.
  - Action: run one task and one feedback round on Codex.
  - Expected: the child exits with a valid `.avoozl/result.json`, Avoozl commits its changes and the task finishes; `git diff --stat` of every source file against the recorded commit is empty, and the proof fails if any source file changed.
  - Also record (not verified before): the permission and sandbox values Codex accepts, and that its writes stay in the worktree.
  - Failure means: the seam still needs code per harness.
  - Next decision: fix the seam so the next harness needs no code.

### Phase 49: Every role on any executor

- [x] `49.1` Every role runs on `process`, after avoozl-p57 [R97.3, R94.4] (§4.28)
  - Read-only roles get the read-only class.
- [x] `avoozl-p59` P59 Proof: each role runs on either executor, after 49.1 [R97] (§4.28)
  - Setup: a scratch workspace; each role pinned once to `kirocrew` and once to `process`.
  - Action: run each role once per executor.
  - Expected: the same result kinds from both; a read-only role cannot write.
  - Failure means: a role still depends on Kiro Crew.
  - Next decision: move that role's Kiro Crew detail into the executor.

### Phase 50: One page for every session

- [x] `50.1` In flight for `process` sessions: status, log tail, cost, copyable attach command, after avoozl-p57 (§4.28)
  - In flight for `process` sessions: status, log tail, cost, copyable attach command
- [x] `50.2` Send message queues a `send`, after 50.1 (§4.28)
  - Send message queues a `send`
- [x] `50.3` Settings › Models picks harness and model per role, after avoozl-p57 (§4.28)
  - Settings › Models picks harness and model per role
- [x] `50.4` One `roles` table for harness, agent and model; Settings › Models is the only place to pick them, after 50.3 (§4.28)
  - `resolveRoles` in `repository-settings.ts` reads the `roles` table; `roles` is in the config schema.
- [x] `avoozl-p60` P60 Proof: a process session is watched and steered from the Avoozl page, after 50.1, 50.2, 50.3 (§4.28)
  - Setup: one `process` session on a scratch repository.
  - Action: open In flight, copy the attach command, send a message, change the role's harness.
  - Expected: status, log tail and cost show; the message reaches the child through `send`; the next task of that role uses the new harness; screenshots at 390 and 1280 px, light and dark.
  - Failure means: a process session needs another UI.
  - Next decision: approve the screenshots.

### Phase 51: Headless workers

Requirements 95.3, 98.4 (design §4.28). The base for the pull-based worker
mode of Phase 43.

- [x] `51.1` The supervisor under launchd or systemd, running the tick too, after avoozl-p57 [R95.3] (§4.28)
  - The supervisor under launchd or systemd, running the tick too
- [x] `51.2` CLI only: `avoozl status` and `avoozl runner status --json`, after 51.1 (§4.28)
  - CLI only: `avoozl status` and `avoozl runner status --json`
- [x] `avoozl-p61` P61 Proof: a headless machine runs tasks with the CLI only, after 51.1, 51.2 [R95] (§4.28)
  - Setup: a machine without Kiro Crew's page, the supervisor under launchd.
  - Action: run two tasks; reboot the supervisor; read status.
  - Expected: both tasks finish; the supervisor comes back and finds its state; `runner status --json` reports both.
  - Failure means: a headless worker needs the page or a person.
  - Next decision: build Phase 43 on it.

### Phase 52: The manual path stays

- [x] `52.1` `next`, `take` and `runner report` keep working for a person, after avoozl-p56 [R96.4] (§4.28)
  - One test per command from a plain shell.
- [x] `avoozl-p62` P62 Proof: a person finishes a task by hand, after 52.1 [R96.4] (§4.28)
  - Setup: a scratch workspace with one ready task.
  - Action: `avoozl next`, `avoozl take`, edit and commit, `avoozl runner report TASK done`.
  - Expected: the task lands as if a worker did it.
  - Failure means: the manual path broke.
  - Next decision: fix it before removing anything else.
