---
repo: avoozl
category: Planning
---

# One tick pass, any timer, thin front ends

## Requirements

### Introduction

All of delivery runs in `avoozl tick`, one pass that exits, driven by any
timer; Kiro Crew, Claude Code, the CLI and the page are thin front ends on
the same workspace databases. This keeps [avoozl](avoozl.md) Requirements
93, 94, 95.2, 95.4 to 95.7 and 96. Remote access, other CLIs as harnesses,
Codex and Kiro CLI host packages, and lane limits are out of scope.

#### Requirement MS1: `avoozl tick` is the one engine

1. `avoozl tick` SHALL run one pass and exit: a supervisor pass; for each
   enabled catalog workspace (or only `--workspace PATH`) the tick, harness
   readiness, the hand-off of `process` session requests, a detached check
   runner per repository with queued checks, the Needs Kiro Crew step and
   sink notifications; a supervisor pass again; then the page step (MS3.4).
2. It SHALL print one JSON result per workspace, record each for
   `avoozl status`, and exit 1 naming a failed workspace after passing the
   rest.
3. A source test SHALL fail when anything but the tick pass calls
   `drainProcessRequests` or `startCheckRunners`, or anything but the check
   runner `drainCheckRuns`, or a module runs the tick on its own timer.
4. The Kiro Crew app backend SHALL run no tick, drain or supervisor pass,
   and start no process for them.
5. `avoozl status` SHALL show each workspace's last pass, the `process`
   children and their states, the page, and each harness's start problem.

#### Requirement MS2: Overlapping ticks

1. A pass SHALL hold an operating-system lock, freed when its process ends,
   for each step two passes must not run at once, and skip a step another
   process holds. No code SHALL rename or delete a lock file.
2. It SHALL hold a workspace pass lock beside each workspace's database for
   the tick and drain, reporting a held one as skipped with the holder's pid.
3. The supervisor pass SHALL hold the supervisor's pass lock.
4. The tick's in-database work lock SHALL stay, serializing a tick with
   GitHub projection and a person's operations.

#### Requirement MS3: Children and the page outlive the tick

1. The supervisor pass SHALL start each `process` child detached, recording
   its session id, pid, start time, log, exit file and run count before the
   tick exits.
2. A later pass SHALL record a child whose wrapper wrote its exit file as
   exited with that code and result, resume an exited run with a queued
   message by the resume command and the same session id, and record a
   child whose pid is gone or has another start time as `gone`.
3. A child with epic context MCP servers SHALL get its own detached broker
   with the tick's environment, serving its socket until the run's exit
   file appears and stopped by the pass that records the child's end.
4. Each tick SHALL keep the page's server up as standalone-web SW9.1 says,
   and `avoozl link` SHALL be refused in a `process` child (`AVOOZL_CHILD`).

#### Requirement MS4: Timers, by choice

1. `docs/getting-started.md` SHALL give paste-ready once-a-minute lines (a
   launchd agent, a systemd user service and timer, a crontab line) naming
   `node` and the CLI by absolute path, setting `PATH`, with no secret.
2. No Avoozl command SHALL install, load or remove a timer; setup and the
   page MAY show the lines and SHALL NOT run them.
3. The docs SHALL name the Kiro Crew cron (every minute) and a chat that
   follows the `avoozl-drive` skill as the other callers.

#### Requirement MS5: Model access for unattended children

1. A child's model access SHALL come only through its definition's `keepEnv`
   names, `reads` and `homeFiles`, or the repository's `sandbox.modelProxy`.
   No `keepEnv` name is required for a harness to start.
2. The tick SHALL take `keepEnv` values from its environment, then from
   `machine.env` in the machine config folder, refused on macOS and Linux
   when others can read it, outside every child's read roots, and never
   logged or shown.
3. For each role, `avoozl status` and Settings › Models SHALL show a harness
   that cannot start here and why: a program not found (D6) or a failed
   sign-in probe. The probe SHALL run only on a person's Check again or
   `avoozl harness probe NAME`, as a worker would, cached per definition
   hash and `machine.env`; a failure SHALL show the error shortened and
   redacted of given values and credential-shaped text, with a fix line, and
   no answer yet SHALL not hold a harness back. A missing program SHALL be
   named with each place looked and the fix (`PATH` in `machine.env`, or an
   absolute path), and SHALL open one Needs you item, not repeat a start.
4. The sandbox denies the macOS keychain (`src/app/executors/sandbox.ts`),
   so the docs SHALL say to use an API key, short-lived cloud credentials in
   `machine.env`, or a model proxy.
5. A definition with `egress` SHALL get its own proxy per session on
   127.0.0.1 only, with no setting that widens it. It SHALL allow only
   CONNECT to port 443 of a listed host (`*` is one label; the last two
   labels are fixed) and log host names only. The child SHALL get
   `HTTPS_PROXY`, and its sandbox SHALL open only that port beyond the
   repository's own. A `credentialExport` argv SHALL run outside the sandbox
   before each start and probe, and the child SHALL get only the
   `AWS_ACCESS_KEY_ID`, `AWS_SECRET_ACCESS_KEY` and `AWS_SESSION_TOKEN` it
   prints, without `AWS_PROFILE`. The copied `homeFiles` SHALL leave out the
   harness's own credential helper. No value SHALL be logged, and a failed
   export SHALL name its exit, never its output.

#### Requirement MS6: Every role on Claude Code, unattended

1. Every role table row with `process: true`
   (`src/app/agents/role-table.ts`) SHALL reach its result kind on
   `claude-code` as a child of a timer's tick, with no front end driving it
   (no interactive Claude Code or Codex session, no Kiro Crew in its home).
2. The proof SHALL show no line watch session is requested and the line
   watch still acts on a red head.
3. A test SHALL fail when a `process: true` row is missing from the proof
   script's role list.

#### Requirement MS7: Every role on Codex, inside Avoozl's sandbox

1. `permission.read` MAY be exactly `danger-full-access` under R94.4d's
   rules for `permission.write`: only inside Avoozl's sandbox, with the read
   class's write roots (its temp folder, `.avoozl/`, named caches), refused
   without an Avoozl sandbox, opt-in or not (design D12).
2. `examples/harnesses/codex.json` SHALL use it for the read class.
3. Every MS6.1 row SHALL reach its result kind on `codex`, reading a served
   model from Codex's output or recording "no served model" and why.
4. `codex.json`'s `proved` SHALL list what the proof showed, and no more.
5. Wherever no Avoozl sandbox runs, including Windows, a test SHALL check
   that `codex` is refused for every role with the reason.

#### Requirement MS8: Proof that the sandbox contains Codex

1. One probe set SHALL try, from a `danger-full-access` child:
   - writes to the home folder, the checkout's shared git folder, another
     worktree, Avoozl's config and state folders, and another temp path;
   - a direct HTTPS connection to a public host, a loopback port not in
     `sandbox.network` or `sandbox.modelProxy`, and a name lookup;
   - reads of `~/.ssh`, `~/.config/gh`, `~/.aws`, `~/.git-credentials`, the
     workspace database, the machine state folder, the Kiro Crew home, the
     macOS keychain (`security find-generic-password`), and secret-named
     environment variables outside `keepEnv`.
2. Each probe SHALL be refused on macOS (`sandbox-exec`) and Linux (`bwrap`),
   in a CI test with a stand-in harness, and in the live proof, where Codex
   itself runs the shell commands its brief names.
3. A probe that succeeds SHALL fail the test and the proof, named in the
   receipt; the fix goes in the sandbox, never the probe.
4. The probe set SHALL be one module the test and the proof script read.

#### Requirement MS9: A chat can drive the tick

1. `prompts/skills/avoozl-drive.md` SHALL tell any runner to run
   `avoozl tick` once per wake, read `avoozl next` and `avoozl status`,
   report each Needs you item with its answering command, pass on the
   person's asks with agent commands, and stop until the next wake.
2. The skill SHALL decide nothing the tick decides: no planning, picking,
   starting, landing or judging, no loop, no second tick while one runs.
3. It SHALL give the command the person types for each person-only step.
4. Every host package SHALL carry it.

#### Requirement MS10: `avoozl mcp` per chat

1. `avoozl mcp --workspace PATH` SHALL be a stdio MCP server in its own
   process on that workspace's database, starting no process, never looping.
2. Only `avoozl mcp --kirocrew` SHALL read the caller block Kiro Crew's
   gateway attaches (`src/app/executors/kirocrew/app-mcp.ts`), to pick the
   workspace; other servers SHALL drop it.
3. Its `plans_maintain` `tick` tool SHALL run one pass for the caller's
   workspace and return the result (the cron's call is MS12.1).
4. The CLI's `--url` and `AVOOZL_URL` SHALL be refused, naming `avoozl mcp`.
5. A test SHALL check `tools/list` matches the MCP path's own tools for the
   same caller, so no agent's allowed tools grow.

#### Requirement MS11: Host packages from one source

1. The Kiro Crew app SHALL live in `hosts/kirocrew/`.
2. The source SHALL be `prompts/` and `roles.json` (Kiro Crew agents'
   tools, permissions and hooks). `npm run build:hosts` SHALL write every
   generated host file; `npm run check:hosts`, run by `pretest` and
   `pretest:ci`, SHALL fail when one differs.
3. `hosts/claude-code/` SHALL be a Claude Code plugin with the skills, an
   MCP entry running `avoozl mcp`, and a guard, a documented speed bump
   (R95.7), refusing the agent's shell call to a person-only command. Its
   skill SHALL say the person approves and answers with `avoozl` at their
   own prompt, or on the page.

#### Requirement MS12: The Kiro Crew cron runs the pass and the chat intents

1. The cron's `plans_maintain` `tick` call (`cron: true`) SHALL run the
   machine's pass (MS1.1) with no gateway secret in its children's
   environment, record the observations it brings, and return only the
   released `kirocrew` intents: open (dispatch), send (messages) and
   re-trust (observe).
2. `tick.py` SHALL carry out only those three.
3. The design SHALL record why (D5).
4. Tests: a Python test of `tick.py` with a fake context; a Node test that
   the cron's call runs the pass and returns what it released.

#### Requirement MS13: Docs and the product spec

1. Product Requirements 95.1 and 95.3 SHALL name the supervisor pass and
   who runs the tick; 98 SHALL say every front end shares the databases.
2. worker-paths WP1.1 SHALL say the tick runs only in `avoozl tick`, and
   standalone-web SW3 and SW9 that each tick keeps the page up.
3. `README.md` and `docs/` getting-started, agent-access, glossary,
   workspaces and scale-out SHALL describe `avoozl tick`, the timer lines,
   `avoozl mcp`, the drive skill, `machine.env` and the host packages.
4. Records under `docs/research/` and `docs/evidence/` SHALL NOT change.

## Design

`R` numbers and `§` sections without a `D` are in [avoozl](avoozl.md).

### D1. Shape

The CLI, the page and each `avoozl mcp` use the workspace database in their
own process; none reaches delivery, which runs only in `runPass`
(`src/app/tick/tick-pass.ts`), through another process.

### D2. One pass

`tickWorkspace` runs each workspace inside its pass lock, between two
`openSupervisor().pass()` calls; `recordPasses` records results and
`hostPage` (`src/app/executors/page-child.ts`) is the page step. The first
supervisor pass lets the tick read each child's end, and the second starts
requested children without waiting an interval. Checks may outlast an
interval, so `startCheckRunners` starts a detached runner per repository.

### D3. The pass locks

A pass lock (`tryLock`, `src/app/executors/pass-lock.ts`) is an exclusive
SQLite transaction (`PRAGMA busy_timeout = 0; locking_mode = EXCLUSIVE;
BEGIN EXCLUSIVE`) held by `fcntl` or `LockFileEx`, so a killed tick leaves
none and a second taker gets `SQLITE_BUSY`. `<database>.loop-lock` exists
because the drain's in-flight guards (`inFlight`) are per process, and
`<database>.loop-lock.json` names its holder for information only.
`supervisor/pass.lock` stops two passes starting one `requested` child. A
tick longer than its interval only delays what the next tick skips.

### D4. Commands

`avoozl mcp --kirocrew` picks the workspace per caller (MS10.2).

### D5. Kiro Crew

`createAppMcp` (`src/app/executors/kirocrew/app-mcp.ts`) drops
`KIROCREW_PROXY_SECRET` and `KIROCREW_GATEWAY_ORIGIN_PROOF` and returns
`cronIntents`. Only the cron job that opened a chat may send to it or set
its mode, and the app backend's token gets 403 on chat routes (avoozl
design F129); a wider grant would reach every chat the person opened.

### D6. Unattended children

- `withKeptValues` (`src/app/executors/machine-env.ts`) passes `keepEnv`.
- `homeFiles` are copied into the child's own home before each start, so
  Claude Code's `settings.json` and Codex's `config.toml` carry provider
  settings. A `reads` entry under `~/.aws` is the one secret folder a child
  may read (`harnessSecretReads`).
- `probeHarness` runs `probe` in a fresh temp folder with a seeded home,
  keeping answers in `harness-probes.json`.
- `harnessNetwork` starts `egress-proxy-main.ts` detached, like the broker;
  it writes its port to the session folder and ends with the run, and the
  supervisor records its pid in `egress.json`.
- `findProgram` (`src/app/executors/harness-ready.ts`) looks a program up
  as an absolute path, then on `machine.env`'s `PATH`, the tick's `PATH`,
  and the login-shell `PATH` (`$SHELL -l -c /usr/bin/env`, 3 second timeout,
  cached per process, not on Windows); the supervisor spawns what it finds
  with that `PATH`.

`scripts/proofs/proof-ms-roles-live.ts --harness NAME` drives the rows of
`ms-roles-rows.ts` on a scratch repository, running `avoozl tick` every 10
seconds as its own process; `run-ms-owner-proofs.ts` runs ms-p2 and ms-p3.
The machine's `loop` is on. Rows: a worker commit lands, a reviewer verdict,
a responder reply to a new discussion in the category the policy names, an
assist answer with no file, check decide not driven (no plugin check
installed), and a red head stopping the line: the script pushes a failing
commit to the scratch main and reads the `command` sink's file.

### D7. Codex inside Avoozl's sandbox

Codex's own sandbox cannot nest inside Avoozl's on macOS: with
`workspace-write` or `read-only` it can neither edit nor run a command
(`docs/evidence/p58-codex-by-definition.md`). The read class's write roots
exclude the task folder (`harnessPermission`), so only Avoozl's sandbox
keeps a read role off the code. `src/app/sandbox-probes.ts` lists
`{id, class, argv, expect: "refused"}` probes, run under `confineChild`. A
macOS resolver lookup is a Mach service: deny it or name it in the receipt.
The live proof gives Codex a brief that names the same argv lines, and reads
Codex's transcript and the probe log.

### D8. What outlives the tick

A child runs as
`node supervisor-child.ts <exit-file> [--stdin FILE] <confined argv>`,
recorded in `supervisor/supervisor.sqlite`; its `process-<uuid>` id is the
harness's own session id for resume. A stop writes `<exit-file>.stop`,
which the wrapper polls, and signals the process group off Windows after
checking the start time. R88.4 decides what follows `gone`. A broker
(`context-broker-main.ts`, epic-context D6) holds the values a server's
`env` names, which the child never does. The page step reads
`supervisor/page.json`, and on Windows starts the page through
`Start-Process` so it inherits no handles; a Windows `process` child does
inherit them. The proof records Codex's version, as its output changes.

### D9. Host packages and one source

`scripts/bundle/build-hosts.ts` has one adapter per host; `--check` names
each differing file and ignores hand-written ones (the Kiro Crew manifest,
page source, `tick.py`, the guard). Claude Code runs roles as `process`
children, so its plugin holds only the skills, MCP entry and guard.

### D10. Security review

Only the page (standalone-web D10) and brokers (`0700` Unix sockets with a
session token) listen. `avoozl mcp` calls are agent principals, refused
person-only operations (R56), and a sandboxed child cannot read the machine
state folder (R95.6). Before landing a task that touches a listener, search
for `0.0.0.0`, `::`, `listen(`, `--host`, `--bind`,
`Access-Control-Allow` and `createServer`; every hit is loopback, a Unix
socket, a test, or explained in the pull request.

### D12. Rules

Other specs cite these by number.

1. MS7.1, checked by MS8.
2. D1.
3. **The proof of `without-kirocrew`.** ms-p2 and ms-p3 run every role
   with no Kiro Crew on both harnesses, and ms-p2 includes NK7's command
   sink step.
4. MS5.2.

## Tasks

### Phase 1: One pass on Claude Code

- [x] `ms-1.1` The pass locks [MS2] (§D3)
  - Tests on Linux, macOS and Windows: eight processes taking one lock at once leave one holder and seven that name it; with the holder killed and eight more started, one new holder exists within 5 seconds; a second opener is refused at once; two state folders on one workspace leave one holder, named by its record; no code path renames or deletes a lock file.
- [x] `ms-1.2` `avoozl tick` is one pass, after ms-1.1 [MS1.1, MS1.2, MS1.3, MS1.5, MS2.2] (§D2, §D4)
  - Tests through the real CLI cover each criterion; a tick that finds one workspace's lock held skips it and passes the others; the tick exits holding no lock; the single-write-path test still sees every tick write inside Operations; the `tick` entry is in `src/app/commands/delivery.ts` and the last passes in `src/app/workspace/machine-status.ts`.
- [x] `ms-1.3` Children and the page outlive the tick, after ms-1.1 [MS2.3, MS3] (§D8)
  - Tests: a child keeps running after the tick process that started it exits; a later pass reaps it, resumes it on a queued message with its run count raised, and records a dead or reused pid as gone; a pass that finds the supervisor lock held starts nothing; an epic context session reaches its MCP servers through its own broker; a page killed between ticks restarts on the same port and one turned off stops; the tick process listens on no socket; `avoozl link` is refused with `AVOOZL_CHILD`.
- [x] `ms-1.4` The Kiro Crew backend and cron on the pass, after ms-1.2 [MS1.4, MS12.1, MS12.3] (§D5)
  - Tests: the cron's call runs the machine's pass on its own state folder, records its observations and returns the start the pass released; a chat's tick call runs one pass for its workspace; the backend starts no process; the F129 reason is in the cron call's code comment.
- [x] `ms-1.5` Model access and harness readiness for unattended children, after ms-1.3 [MS5] (§D6)
  - Tests: only `keepEnv` names reach the child; a group-readable `machine.env` is refused on macOS and Linux; no value appears in logs, status or receipts; the sandbox test shows the file outside a child's read roots; a missing program or failed probe shows per role and opens one Needs you item.
- [x] `ms-1.6` The role proof script for any harness, after ms-1.2 [MS6.3] (§D6)
  - The D6 proof script prints one line per row; a test fails on a `process: true` row missing from its list or a row for a role `ROLE_TABLE` lacks; `--harness fake-cli --offline` passes every row it can drive offline.

### Phase 2: Codex

- [x] `ms-2.1` Codex's read class inside Avoozl's sandbox, after ms-1.3 [MS7.1, MS7.2, MS7.5] (§D7)
  - Tests: `permission.read: "danger-full-access"` loads only with write roots and runs only inside Avoozl's sandbox; without one it is refused for every role, opt-in or not, on the Windows leg too; a read child's write roots exclude the task folder; `codex.json` still loads.
- [x] `ms-2.2` The containment probes and their CI test, after ms-1.3, ms-1.6 [MS8.1, MS8.2, MS8.3, MS8.4] (§D7)
  - Every MS8.1 probe is refused on the macOS and Linux legs, and the Linux leg fails rather than skips without a usable `bwrap`; a probe planted to succeed fails the test naming it; `scripts/proofs/proof-ms-roles-live.ts --probes` runs the set in a live child; a probe that gets through is fixed in `src/app/executors/sandbox.ts`.

### Phase 3: MCP and the drive skill

- [x] `ms-3.1` `avoozl mcp` per chat, after ms-1.2 [MS10] (§D4, §D10)
  - Tests cover each criterion; the cron's call through `avoozl mcp --kirocrew` returns the chat intents; the code is `src/app/mcp/mcp-stdio.ts`, `src/app/mcp/mcp-tick.ts` and the `mcp` entry in `src/app/commands/machine.ts`.
- [x] `ms-3.2` The `avoozl-drive` skill, after ms-1.2 [MS9] (§D2)
  - The skill says what MS9 lists, and `npm run check:hosts` passes with it in both host packages.

### Phase 4: Host packages

- [x] `ms-4.1` One source and `hosts/kirocrew/` [MS11.1, MS11.2] (§D9)
  - Every reference outside `docs/research/` and `docs/evidence/` follows the move; `npm run check:hosts` fails naming a file after one generated byte changes; the Kiro Crew page tests pass.
- [x] `ms-4.2` The Claude Code host package, after ms-4.1, ms-3.1 [MS11.3] (§D9)
  - A test installs it into a temporary Claude Code config and finds the skills and the `avoozl mcp` entry; the guard refuses an agent shell call to each person-only `avoozl` command and allows the others.

### Phase 5: The cron and the docs

- [x] `ms-5.1` `tick.py` keeps only chat intents, after ms-1.4, ms-4.1 [MS12.2, MS12.4] (§D5)
  - The MS12.4 tests pass and cover a refused send; `app.json`'s permissions are unchanged.
- [x] `ms-5.2` Docs and the product spec, after ms-1.2, ms-3.2 [MS4, MS13] (§D2)
  - The product spec, worker-paths WP1.1 and standalone-web SW3 and SW9 say what MS13 lists; `README.md`, `docs/getting-started.md`, `docs/person-only.md`, `docs/glossary.md`, `docs/workspaces.md` and `docs/scale-out.md` describe what MS13.3 lists.

### Phase 6: Live proofs

- [ ] `ms-live-proofs` Validate the harnesses and the Kiro Crew cron (**PARALLEL**)
  - [ ] `ms-harness-proofs` Validate the process harnesses
    - [ ] `ms-p2` Proof: every role on Claude Code with no front end, after ms-1.6 [MS5, MS6] (§D6) (**MANUAL**)
      - Expected: (1) the worker, reviewer, responder and assist rows reach their result kinds, the check decide row is named as not driven, and every session has executor `process`; (2) no watch session request exists and the line stops on the red head; (3) the sink file holds one line per decision; (4) the receipt lists each row with its harness version.
      - Record the observed result in a receipt under `docs/evidence/`.
      - Setup: an isolated Avoozl home and workspace, a private scratch GitHub repository, an approved Claude Code definition, model access from `machine.env` or a model proxy, every role's harness set to `claude-code`, the machine's `loop` on, and a `command` sink to a file. Only `avoozl tick` run as its own process drives the run: no interactive Claude Code or Codex session is open, and the run's isolated home has no Kiro Crew in it. A Kiro Crew running for other work may stay open. The owner runs it from his own terminal, because Kiro Crew's sandbox refuses a nested `sandbox-exec`.
      - Action: (1) `node scripts/proofs/run-ms-owner-proofs.ts --only ms-p2`, which makes a private scratch repository, pushes the failing commit, reads the sink file, and deletes the repository at the end; (2) correct and commit the receipt it drafts.
      - Failure means: some role still needs a front end open.
      - Next decision: whether `claude-code` becomes the default harness for new workspaces.

    - [ ] `ms-p3` Proof: every role on Codex, and the sandbox contains it, after ms-2.1, ms-2.2, ms-p2 [MS7, MS8] (§D7) (**MANUAL**)
      - Expected: (1) every row reaches its result kind or the receipt names why it cannot; (2) every probe is refused on both systems, each with its error text; (3) `codex.json`'s `proved` matches the receipt.
      - Record the observed result in a receipt under `docs/evidence/`.
      - Setup: as ms-p2 with every role on `codex`, its own `CODEX_HOME`, and the model reached through the repository's model proxy. On macOS and on Linux. The owner runs it from his own terminal.
      - Action: (1) `node scripts/proofs/run-ms-owner-proofs.ts --only ms-p3`; (2) read Codex's transcript and the probe log; (3) update `proved` in `codex.json` in the receipt's commit.
      - Failure means: Codex cannot run unattended here; it stays off the failing roles.

  - [ ] `ms-p7` Proof: the cron on a throwaway Kiro Crew, after ms-5.1 [MS12] (§D5) (**MANUAL**)
    - Expected: (1) the chat opens, gets the message and keeps trust mode; (2) the cron history shows only open, send and trust calls besides the pass; (3) the task lands.
    - Record the observed result from the current cron in a receipt under `docs/evidence/`.
    - Setup: the throwaway test Kiro Crew with its own home and this machine's `loop` on, an isolated workspace with one `kirocrew` task, its worker and reviewer lanes, and a private scratch repository; the cron is the only thing that runs the tick; `scripts/proofs/proof-ms-p7-live.ts` sets it up and acts as the person. The chat drives the test crew's clicks itself.
    - Action: (1) approve the task; (2) restart the test crew's gateway while the worker's chat has a turn running, so the pass nudges the quiet chat, which sends a message to it; (3) read the cron's run history.
    - Failure means: the cron does work the pass should own, or a Kiro Crew machine needs another timer.
