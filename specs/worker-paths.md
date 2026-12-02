---
repo: avoozl
category: Planning
---

# One way to run a worker

## Requirements

### Introduction

A ready task reaches an agent through one dispatcher, the tick, and one of
two executors: `kirocrew` (a Kiro Crew chat) or `process` (a child the
supervisor starts). Each executor has one way to finish, and every session
runs on the machine that drives its spec. This builds on
[avoozl](avoozl.md) Requirements 93 and 96. The other roles are in
[without-kirocrew](without-kirocrew.md), the page without Kiro Crew in
[standalone-web](standalone-web.md), and lane limits in avoozl
Requirement 6.3.

#### Requirement WP1: One dispatcher

1. The tick SHALL be the only dispatcher. It SHALL run only in
   `avoozl tick`, from any timer (the Kiro Crew cron, launchd, systemd,
   cron or a driver chat), with the same code and the same result for the
   same workspace state.
2. `delivery.runner` SHALL accept only `tick` and `crew-mode`.
   `"runner": "tick"` SHALL load and be ignored. Any other value SHALL be
   refused, naming the key.
3. With `"runner": "crew-mode"` the file SHALL load, the tick SHALL start
   no task in that workspace, and one Needs you item SHALL say the setting
   is not supported and offer **Let the tick run it**. Only a person SHALL
   choose it, and it SHALL remove the key.
4. A source test SHALL fail when any module but the tick's planner writes
   a `worker` session request for a ready task, apart from the manual take
   of WP2.

#### Requirement WP2: A person can take a task by hand

1. `avoozl take TASK` from the local command line SHALL work with the tick
   as the dispatcher. It SHALL bind the task to a manual take, prepare its
   worktree, and print the worktree path and the report command. The tick
   SHALL NOT start a session for a taken task.
2. `avoozl take` SHALL refuse, with the reason, a task that is not ready,
   has a running session, or is held by Stop the line.
3. `avoozl runner report TASK done|blocked` from the task's worktree, with
   no token, SHALL finish a manual take. Avoozl SHALL read the commit from
   the worktree and run the checks itself.
4. `avoozl take TASK --release` SHALL give the task back, and SHALL refuse
   a worktree with uncommitted changes unless `--discard` is given.
5. `avoozl next` SHALL stay a read of the ready, running, waiting, Needs
   you and done lists.
7. A take over MCP or from an agent session SHALL be refused.

#### Requirement WP3: Every kind of task runs on both executors

1. For each executor (`kirocrew`, `process`) and task kind (single task,
   landing or feedback round), Avoozl SHALL give a brief the session can
   follow to the end, or decline the pair in code with a stated reason. No
   brief SHALL name a tool or command the session cannot use.
5. One table in code SHALL hold each pair's brief or reason. A test SHALL
   fail on a missing pair, and SHALL run each brief through a fake executor
   of its kind to a recorded result.

#### Requirement WP4: One way to finish per executor

1. A `kirocrew` worker SHALL finish, or report a block or question, only
   with `avoozl runner report` from the worktree bound to its attempt. A
   `process` worker SHALL do so only with the result file. No worker brief
   SHALL name `plans_report` or any other MCP tool as the way to finish.
3. The report command in a brief SHALL run without `node` or `avoozl` on
   the session's `PATH`, as the command the running Avoozl resolves for
   itself. A test SHALL run it in a shell with an empty `PATH`.
4. A worker's brief SHALL NOT tell it to push, open or edit a pull request,
   or turn on auto-merge (Requirement 86.3).
5. `plans_report` SHALL stay for the other roles and for an MCP client
   Avoozl did not start.

#### Requirement WP5: No remote route

1. Every task SHALL run on the driver's own machine, on its own executors.
2. Avoozl SHALL hand no task to another machine.

#### Requirement WP6: Every session runs on this machine

1. Avoozl SHALL start a session only on its own machine. No setting, pin,
   command or operation SHALL start, send to or stop a session on another
   Kiro Crew instance. A read-only link to an existing chat on another Crew
   may name that Crew (direct-links D2).
2. Avoozl SHALL NOT wait on a session binding whose Kiro Crew stopped
   answering.
3. The roles table's agent, model and harness (Requirement 53) and this
   machine's lane limit SHALL apply to every worker session.

#### Requirement WP8: One meaning for each word

1. "Crew Mode" SHALL NOT appear on the page, in the CLI help, in
   `README.md` or in `docs/*.md`.
2. "Runner" SHALL NOT name a mode or a machine. `avoozl runner report`
   keeps its name.
3. A test over the page's strings, the help table and those documents SHALL
   fail on "Crew Mode", "runner mode", "remote crew" and "conductor",
   skipping `docs/research/` and `docs/evidence/`.

## Design

`WP` numbers are in [Requirements](#requirements); `R` numbers and `§`
sections without a `D` are in [avoozl](avoozl.md).

### D1. The shape

A task runs one of two ways, on this machine:

1. The tick starts a Kiro Crew chat. The chat edits and commits in its
   bound worktree and runs `avoozl runner report` from there.
2. The tick starts a `process` child. The child edits and writes
   `.avoozl/result.json`, and Avoozl commits.

A person's manual take finishes with the CLI and no token. Verification,
landing and acceptance stay with Avoozl (R86.2).

### D3. The pair table

One frozen table, `WORKER_BRIEFS` in `src/app/workers/worker-briefs.ts`,
maps executor and task kind to a brief builder, or to a reason and the kind
that runs instead. Delivery reads it through `briefCell` and picks no steps
with its own conditionals.

| Kind | `kirocrew` | `process` |
| --- | --- | --- |
| Single task | `localSteps` with the CLI report | `processSteps` |
| Landing or feedback round | A message to the same chat: commit and report done again | `resume` with the message: write the result file, Avoozl commits |

The table's test also searches the `process` column for "commit", "push"
and "runner report".

### D5. The report command

The report line is `<node> <cli> runner report …`, with the Node binary from
`process.execPath` and the running CLI's path, both quoted for a shell. The
installed app's CLI copy under `hosts/kirocrew/bin/lib` resolves the same
way. `src/app/workers/test/report-command.test.ts` holds the empty-`PATH`
test.

### D6. Manual take

`manualTake` in `src/app/workers/manual-take.ts` is called only from the
`runner.take` operation, which refuses any caller but the person at this
machine's command line. So the binding's `conductor` is always `cli`,
which `matchTakeReport` (`src/app/workers/report-match.ts`) requires.

The ready query leaves out every task with a live worker session
(`busyTaskIds`, `src/app/delivery/delivery.ts`), and a take is one.
Release closes the binding and leaves the worktree.

### D7. The held workspace

A `crew-mode` workspace would otherwise start chats nobody asked for. While
the key is set, delivery reads as held (`crewModeHeld`). **Let the tick run
it** removes the key through the settings writer with the file's hash, as
other settings saves do. `nextView` (`src/app/workers/runner.ts`) serves
`avoozl next`.

### D9. Sessions run on this machine

The crew snapshot (`src/app/tick/crews.ts`) holds `local` and the Kiro Crew
instances the app backend last read, so WP6.2 can tell a crew that stopped
answering. Roles resolve through `roleRun` (`src/app/agents/role-table.ts`).

## Tasks

Tests use isolated workspaces and state folders, real git with a bare
remote, and fake executors, as [AGENTS.md](../AGENTS.md) requires.

### Phase 1: Every kind of task on both executors

- [x] `wp-1.1` The pair table, and briefs chosen by executor [WP3.1, WP3.5] (§D3)
  - The table test of WP3.5 and the `process` search of §D3 pass.
- [x] `wp-1.4` A report command that needs no `PATH`, and no MCP tool in a worker's brief, after wp-1.1 [WP4.1, WP4.3, WP4.5] (§D5)
  - The empty-`PATH` test passes against the source checkout and the built app package.
  - No `kirocrew` worker brief in the pair table holds `plans_`; `plans_report` from an MCP client Avoozl did not start still works.

- [x] `wp-p1` Proof: every pair of executor and task kind reaches a result, after wp-1.1, wp-1.4 [WP3, WP4] (§D3, §D5) (**MANUAL**)
  - Setup: an isolated workspace and a scratch repository with a bare remote; one single task and one task whose first landing fails, run once with every role on `kirocrew` and once on `process` with an approved Claude Code definition. The owner runs the `process` half from his own terminal.
  - Action: (1) run the tick until every task lands or waits; (2) read each session's brief from its record.
  - Expected: (1) every task lands on both executors; (2) no brief names an MCP tool or a bare `avoozl`, and no `process` brief asks for a commit; MCP sharing for `avoozl:avoozl` is off for the whole `kirocrew` run.
  - Expected result observed; receipt under `docs/evidence/`.
  - Failure means: `process` is not a full choice, or a worker needs MCP sharing.

### Phase 2: The manual path

- [x] `wp-2.1` A person takes a task with the tick on [WP2.1, WP2.2, WP2.3, WP2.4, WP2.5, WP2.7] (§D6)
  - With the tick on, tests cover each criterion it builds; a taken task stays unstarted across three ticks.
- [x] `wp-2.2` One dispatcher, and the workspaces that set `crew-mode` held, after wp-2.1, wp-p1 [WP1.1, WP1.2, WP1.3, WP1.4] (§D7)
  - Tests cover each criterion it builds; a `crew-mode` workspace starts nothing across three ticks, and after **Let the tick run it** the next tick starts work.
  - The operation is refused from MCP and from an agent session, and a stale hash is refused.
  - The WP1.4 test fails on a planted second dispatcher; the schema parity test passes.

- [x] `wp-p2` Proof: a person finishes a task by hand while the tick runs the rest, after wp-2.2 [WP1, WP2] (§D6, §D7)
  - Setup: an isolated workspace with a scratch clone, without `delivery.runner`, with two ready tasks and a fake `kirocrew` executor.
  - Action: (1) take one task from the command line; (2) run three ticks; (3) commit in the taken worktree and run `avoozl runner report TASK done`; (4) take a third task and release it.
  - Expected: (1) the take prints the worktree and the report command; (2) the tick starts the other task only; (3) Avoozl runs the checks on the commit and lands it; (4) the released task is ready again and the next tick starts it.
  - Expected result observed; receipt under `docs/evidence/`.
  - Failure means: the manual path needs a setting, or a take and the tick can both start one task.

### Phase 3: Names

- [x] `wp-5.2` One meaning for each word [WP8] (§D1)
  - The WP8.3 test passes and fails on a planted "Crew Mode"; `node scripts/check/spec-lint.ts` reports 0 errors.

- [x] `wp-p4` Proof: one dispatcher, two executors, no remote route, after wp-p1, wp-p2, wp-5.2 [WP1 to WP8] (§D1)
  - Setup: the repository at the commit that lands wp-5.2.
  - Action: (1) run the WP1.4 source test and the pair table's test; (2) list every operation that writes a `worker` session request; (3) search every worker brief the pair table builds for "push", "pull request" and "auto-merge".
  - Expected: (1) both pass; (2) the list is the tick's planner and the manual take; (3) nothing is found.
  - Expected result observed; receipt under `docs/evidence/`.
  - Failure means: a second route to an agent is in the code.
