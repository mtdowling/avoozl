---
repo: avoozl
category: Planning
---

# Flow timing, stop the line and Activity

## Requirements

### Introduction

This spec covers where task time goes and how Avoozl stops new work when
something breaks: flow timing, stop the line, local checks first and the
Andon cord. It also covers the Activity log and the task drawer's
Timeline. Checks and landing are in [avoozl-delivery](avoozl-delivery.md).

#### Requirement 43: Flow timing

1. Avoozl SHALL always record timing for every delivery attempt, with no
   off setting, in the workspace's SQLite, never a tracked file or GitHub.
2. Each attempt's wall-clock time SHALL split into stages `queued`,
   `coding`, `tests`, `commands`, `checks` (run by Avoozl), `ci-wait`,
   `review`, `rework`, `merge`, and `waiting` (on a person or task). Each
   span SHALL record stage, start, end, task, attempt, role, and source.
3. Spans SHALL come from events Avoozl already sees (readiness, starts,
   session status, `plans_report`, check and review results, GitHub
   check-run and review times, retries, landing), with no new poller,
   webhook, or listener (Requirement 26).
4. WHERE Avoozl can read a session's tool calls (a tick-opened session on
   this machine) THEN a shell call running a repository check SHALL count
   as `tests`, any other shell call `commands`, the rest `coding`.
5. WHERE it cannot THEN Avoozl SHALL use `plans_report` `progress` phase
   markers (`coding`, `tests`, `commands`, `ci-wait`), counting unmarked
   worker time as `coding`. Every span SHALL name its source, so a coarse
   number never reads as exact.
6. Timing SHALL hold only durations and stage, check, and command names:
   no prompts, transcript text, tool output, tokens, or cost. A command
   name SHALL pass the content rules (Requirement 40) before it is stored.
7. Per task and window of finished tasks, Avoozl SHALL compute lead time,
   flow efficiency (active over lead time), first-pass rate (agent tasks
   with no rework or failed attempt), time to fix (stopped to green), and
   change failure rate (landed tasks later named a culprit) for Insights
   and `avoozl insights`.
8. Timing SHALL survive gateway and backend restarts; a span open at a
   backend stop SHALL close at the next event that ends it.
9. Avoozl SHALL compute each task's waits on read from the records that
   hold their times: `check-wait` from each check run's `queuedAt` to its
   `startedAt`, `review-wait` from each review start request's
   `requestedAt` to its `completedAt`, and `start-wait` the same for each
   worker start request. Lead time no span or wait covers SHALL show as
   `unattributed` and SHALL NOT be given to any stage.
10. A task's check runs SHALL be counted from the check runner's
    `check-run` records, never from delivery verifications, which also hold
    review verdicts.
11. `flow.view` SHALL list every wait still open, whether or not any task
    finished: a queued check run, a start or review request no session
    opened, and a review session bound with no verdict, each aged from its
    own record.
12. `flow.view` SHALL give each approved spec its time from its first
    approval until every task in it finished, ready for its owner's merge;
    an unfinished spec is aged to now. A spec first approved after its work
    finished has no time.
13. The tick SHALL drop a stored tool-call span that starts before its
    attempt's binding, so stored timing is right without a rebuild.

#### Requirement 44: Stop the line

1. Avoozl SHALL stop the line WHEN a check that passed on a repository's
   landing branch fails on a later commit of it, and fails again when Avoozl
   reruns it once on that commit.
2. Avoozl SHALL stop the line WHEN a task breaks its dependents: a
   dependent's check also fails when run once on its unchanged base commit,
   or a dependent's worker reports `blocked` naming the task. A failure that
   also fails on the base SHALL NOT cost the dependent's writer an attempt.
3. A check that fails then passes on the same commit SHALL NOT stop the
   line; Avoozl SHALL record it as flaky with check name and commit.
4. The culprit SHALL be found between the last green and first red commit:
   one landed task commit there is the culprit; with more, Avoozl SHALL
   bisect in a separate worktree, never the landing checkout, up to 8 check
   runs, then record "unknown" with the range.
5. WHILE stopped THEN no new work SHALL start in `flow.stopTheLine.scope`:
   `dependents` (default; the culprit's transitive dependents, or its whole
   repository if unknown), `repo` (its repository), or `all` (the workspace).
6. WHILE stopped THEN running sessions SHALL be left alone, and the stopped
   check failing on another task's commit SHALL count as not judged
   (Requirement 38): its gate stays shut and its writer loses no attempt.
7. Each stop SHALL get one fix task, first for the repository's next free
   lane, its brief naming the check, culprit commit or range, and the last
   output lines after the content rules (Requirement 40), allowing a fix or
   a revert. A second stop for one check SHALL reuse the open fix task.
8. WHEN the stopped check passes on the landing branch head THEN Avoozl
   SHALL resume, close the stop with its time to fix, and notify once.
9. The In flight heading SHALL show a red **Line stopped** banner naming
   check, branch, culprit, fix task and state, and paused count. It SHALL
   enter **Needs you** only when the fix task asks a `question`, is
   `blocked` on a person-only step, or fails past its retry bound.
10. The owner MAY press **Run anyway** (page, CLI, `plans_control`): it
    SHALL confirm, resume while the stop stays open, and record who, when.
11. The culprit task SHALL stay landed and accepted; Avoozl SHALL NOT
    reopen or revert it by itself.

#### Requirement 45: Local checks first

1. `flow.localChecksFirst` SHALL default to `true`, shown in Settings › Flow.
2. `flow.checks.run` (MCP `plans_run_checks`) SHALL run the checks HEAD
   picks (Requirement 7.1), return each one's name, command, exit code and
   duration for that commit, and record the run in the git directory.
3. Local delivery, which pushes nothing, SHALL be unchanged (Requirement 7.1).

#### Requirement 64: Pull the Andon cord

1. The In flight heading SHALL show a **Stop the line** button opening a
   dialog with a scope and a reason; Cancel SHALL change nothing.
2. The scope SHALL be `all` (workspace), `repo`, `spec`, or `task` (a task
   and its transitive dependents), picked from lists in the dialog. A
   missing or unknown target SHALL be refused by name, recording nothing.
3. The reason SHALL be one required line of 1-200 characters; empty,
   longer, or multi-line reasons SHALL be refused.
4. The reason SHALL pass the `brief` content-rule boundary (Requirement
   40). A `block` finding SHALL refuse the pull, name the set and rule but
   never the matched text, and record nothing.
5. WHILE a pulled stop is open THEN Avoozl SHALL dispatch no new work in
   its scope, and SHALL leave running sessions alone.
6. The **Line stopped** banner (Requirement 44.9) SHALL show each pulled
   stop's puller, scope, reason, and paused count. Each open stop SHALL also
   be one Needs you row.
7. A pulled stop SHALL close only through **Resume** (one banner button,
   one CLI command, one `plans_control` action), recording who and when.
8. No passing check, integrated fix or tick SHALL close a pulled stop.
   Resume SHALL NOT change an automatic stop (Requirement 44), and Run
   anyway SHALL NOT apply to a pulled stop.
9. Agent sessions SHALL be able to pull the cord with a reason over MCP
   (`plans_session` action `stop_line`), for example on a broken base; the
   stop SHALL name the session, and the owner SHALL be notified once.
10. The CLI SHALL offer `avoozl flow stop` with a scope and a reason (or
    `--full`), and `avoozl flow resume` with the stop ID.
11. A resumed stop SHALL record its open-to-resume time as its time to fix.
12. The dialog SHALL offer **Stop the line** (new work only, criteria 1-11)
    and **Stop all agents**: a full stop pausing all like `all` and at once
    stopping every running tick-opened session, keeping worktrees and
    branches, marking each stopped attempt "Interrupted by stop", which
    SHALL NOT count toward the retry limit or be nudged.
13. The **Stop all agents** confirm SHALL warn that replies in progress are
    lost, and committed and saved files are kept.
14. A full stop SHALL be pulled from the page, the CLI or `plans_control`
    action `stop_all`, never `stop_line`. A pull that cannot reach Kiro
    Crew to stop sessions (the CLI without the app backend) SHALL be
    refused, recording nothing. A session Kiro Crew refuses to stop SHALL be
    named on the stop and left running, its attempt unmarked.
15. WHEN a full stop is resumed THEN Avoozl SHALL re-dispatch each
    interrupted task on its worktree and branch with the same agent and
    model, in a brief saying it was interrupted and its files were kept.
16. A full stop SHALL be recorded as `full`, with the sessions it stopped.

#### Requirement 71: Activity log and Activity tab

1. An `activity_log` table in the workspace's SQLite SHALL hold per row:
   time, source (`local`, `github`, `plugin`, `mcp` or `tick`), actor,
   kind, short summary, target ID and link.
2. Avoozl SHALL record on success: dispatch, a session message, stop (task
   set to Deferred), Andon pull and resume, merge, approval, archive and
   unarchive, delete, a manual task marked done or reopened, a settings
   save, plugin approval, and a model switch. A call through MCP or an
   agent session SHALL be source `mcp` with the session as actor.
3. The tick SHALL record each GitHub change it sees (closes, merged
   closing pull requests, board moves, conflicts) once, and one `tick` row
   for a failing, stalled or recovered tick.
4. A row SHALL hold only IDs and a summary Avoozl writes, at most 200
   characters: never a prompt, content-rule term, token, file contents, or
   issue or pull request title or body.
5. Avoozl SHALL screen actor, summary, target and link with the built-in
   secret and path screens and the sets covering the `activity` boundary
   (a set with no `boundaries` list covers it). A match, or a set that
   cannot check, SHALL save the row redacted: time, source, kind, summary
   "Redacted by content rules", and no actor, target or link.
6. Rows SHALL be kept 30 days by default, changed by
   `activity.retentionDays` in `.avoozl.json` (1-365) from the Activity
   tab's Keep activity field. Each tick SHALL delete older rows.
7. The page SHALL have an Activity tab: shared heading, shared filter panel
   (Source, Kind, Actor), 100 rows per page with Show more, newest first. A
   task target SHALL open the task drawer. Every GitHub thing SHALL link to
   GitHub per R92.9 (avoozl-branches), the URL built from the row's known
   GitHub repository, never free text; with no GitHub remote it is plain text.
8. One helper, `recordActivity`, SHALL add rows for all of Avoozl,
   validating and screening as in criteria 4 and 5, and SHALL never fail
   the action that called it.
9. `activity.list` (`source`, `kind`, `actor`, `limit` at most 100,
   `offset`) SHALL be `plans_view` action `activity`; recent task events
   SHALL be `plans_view` action `recent`; `activity.settings.update` SHALL
   be a `plans_settings` action.

#### Requirement 106: Task timeline

1. The task drawer's **Timeline** tab SHALL list the task's steps with
   times: row changes, each session attempt's start and status, evidence,
   delivery states, integration with its commit, unsandboxed checks.
2. The tab SHALL read stored records only, and SHALL make no GitHub call.

## Design

#### 4.11 Flow: timing and stop the line

Requirements 43 to 48. Timing follows value stream maps, flow efficiency
and DORA metrics; stop the line is the Andon cord; local checks first
shifts checks left. The `avoozl-retro` skill reads the timing and writes
retrospective reports that Insights lists. Stop the line pauses only
dispatch, because stopping a chat mid-change loses work.

##### Facts

| # | Fact | Evidence |
| --- | --- | --- |
| F90 | Kiro Crew stores each tool call as a transcript row with role `tool`, the row's `ts`, and `meta` holding `tool_call_id`, the ACP `kind` (read, edit, execute, and so on), the redacted `input`, and the MCP server and tool name when the backend sends them. | Kiro Crew `dashboard/chat_turn/tool_rows.py` |
| F91 | An app token may read `GET /api/chat/slots/<slot>` only for a slot the app owns; the answer holds the messages with their `meta`, with `limit` and an incremental `cursor=1` read. Avoozl's backend reads its tick-opened sessions this way, under the `/api/chat/slots/avoozl_*` and `/api/chat/slots/Avoozl_*` grants in `app.json`: Kiro Crew folds a session's name into its slot key case for case and matches a grant's prefix case-sensitively, and lane chats are named `Avoozl · <workspace> · …`. | Kiro Crew `dashboard/slot_ownership.py`, `dashboard/chat_api/slot_detail.py`; `src/app/executors/kirocrew/session-observer.ts` |
| F92 | No end time, duration, or exit code is stored with a tool row; only its start `ts`. A call's length is estimated as the gap to the next row. | F90 |
| F94 | A slot the app does not own answers 404 to the app token, so the owner's own chats give the app no tool rows. | Kiro Crew `slot_ownership.py` |
| F95 | GitHub check runs carry `started_at` and `completed_at`; pull request reviews carry `submitted_at`. | REST `commits/{sha}/check-runs`, `pulls/{n}/reviews` |
| F96 | Avoozl records the events timing needs: session bindings with role, attempt, `boundAt`, and `statusAt`; `plans_report` with `progress`, `done`, `blocked`, and `question`; and its own check runs. | `src/app/sessions/session-bindings.ts`, `src/app/delivery/delivery.ts`, `src/app/delivery/check-runs.ts` |

##### Timing model

`recordSpan` (`src/app/flow/flow.ts`) writes a span, one stretch of one
attempt in one stage, through the local telemetry recording API with
source `tool-calls`, `markers` or `events`, preferred in that order.
`detail` holds a check or command name (first word and subcommand).

| Stage | Starts | Ends | Source |
| --- | --- | --- | --- |
| `queued` | Task becomes ready | Its worker session is bound | events |
| `coding` | Worker bound, or a phase marker `coding` | Next span in the attempt, or `done` | tool calls, markers, or events |
| `tests` | A shell call running a repository check, or marker `tests` | Next tool row or marker | tool calls or markers |
| `commands` | Any other shell call, or marker `commands` | Next tool row or marker | tool calls or markers |
| `checks` | Avoozl starts a declared check run | The run ends | events |
| `ci-wait` | First check run requested on the pushed head | Last required check run completed (F95) | GitHub check runs |
| `review` | Review role bound, or review requested on GitHub | Verdict reported, or review `submitted_at` | events, GitHub reviews |
| `rework` | Attempt 2 or later starts after a rejection or failed verification | That attempt's `done` | events |
| `merge` | Verified, or pull request approved | Integrated, or merged | events |
| `waiting` | `question`, or `blocked` on another task or a person | The answer arrives | events |
| `check-wait` | A check run's `queuedAt` | Its `startedAt` | `check-run` record, on read |
| `review-wait` | A review start request's `requestedAt` | Its `completedAt` | session request, on read |
| `start-wait` | A worker start request's `requestedAt` | Its `completedAt` | session request, on read |
| `unattributed` | Lead time no span or wait covers | | computed on read |

A marker is stamped when Avoozl receives it. The backend reads each live
tick-opened worker with the incremental cursor beside the status read
(F91), keeping only `kind`, the command's first words, and `ts`
(`ingestToolRows`). Shortcut: one read per live session per tick; batch it
when Kiro Crew offers an app-scoped roster. `taskTiming` gives each task's
lead time, stage totals and attempts on read; `flow.view` returns the
window's timings, bottleneck stage, stops, flaky checks, and series by day
and ISO week.

##### Stops

Stops are `flow_stops` rows (`src/app/flow/flow-line.ts`). The landing
branch's checks rerun on each integrated commit. A failure on a task's base
commit sends the culprit search into the base branch's history; a
`blocked` report naming a task starts it from that task's commit. The fix
task is a leaf `<culprit-id>.fix-<n>` (`line.fix-<n>` with an unknown
culprit) in the culprit's repository. Run anyway is `avoozl flow
run-anyway` and `plans_control` action `run_anyway`.

A pulled stop is a row `{ manual: true, by, scope, target, reason,
openedAt }`; dispatch skips every task in its scope, fix tasks too.
`flow.stop` is an `execute` operation: the page and CLI pull as a person,
an agent through `plans_session` `stop_line`. `flow.resume` is the page's
Resume, `avoozl flow resume STOP_ID` and `plans_control` `resume_stop`.
The CLI pull is `avoozl flow stop --scope all|repo|spec|task [--repository
ID] [--spec ID] [--task ID] --reason TEXT`.

A full stop (`avoozl flow stop --full --reason TEXT`, or the dialog's
second choice) calls `flow.stop {full: true, reason}` and records `{
manual, full, scope: all, by, reason, sessions: [] }`. For each live
binding the tick opened (any role), the app backend, the only holder of
the app token, calls `POST /api/chat/slots/<slot>/stop`. Success marks the
binding interrupted with attempt outcome `interrupted`, which is not live;
a refusal goes in `sessions[i].error`. After Resume the next brief tells
the worker to read `git status` and `git log` first.

##### Local checks and configuration

The worker prompt tells each worker to run the checks before it reports
done; Avoozl then runs the declared checks on the reported commit (§5.2).
Each ready leaf gets its own session, worktree and commit. The `flow` key
of `.avoozl.json` holds `stopTheLine.scope`, `localChecksFirst` and
`verify.checkTimeoutSeconds` (default 1200), overridable under
`repositories.<id>.flow`; a missing key means its default (`FLOW_DEFAULTS`
in `src/app/flow/flow.ts`). There is no timing key.

#### 4.19 Activity log and Activity tab

`activity_log(seq, at, source, actor, kind, summary, target_id, link,
redacted, key UNIQUE)`, indexed by `at`. Only tick-derived rows set `key`,
so a change two ticks or processes see is written once (`INSERT OR
IGNORE`). Kinds are dotted names (`/^[a-z][a-z0-9-]*(\.[a-z0-9-]+)*$/`, at
most 64 characters), so a caller adds one without a schema change.

`recordActivity` (`src/app/store/activity-log.ts`) is called by
`recordOperation` after `operations.execute`, by `recordTickChanges`, and
others. It drops a target that is not a plain ID and a link that is not
`https:`; a read-only store records nothing. An unknown source or kind
throws, so a caller's test finds it; built-in callers wrap it. Screening
uses `secretReason` (builtin:published-secrets), `PUBLISH_RULES`, and
`check({boundary: "activity"})`, which is not opt-in. A redacted row opens
no decision and sends no notification: its write was screened at its own
boundary.

| Where | Kind | Summary (Avoozl's words, IDs only) |
| --- | --- | --- |
| `task.start`, `run.start`, `session.request` | `dispatch` | Dispatched TASK |
| `session.send` | `session.send` | Sent a message to the TASK session |
| `task.update` to Deferred | `stop` | Stopped TASK (Deferred) |
| `task.update` with an agent or model | `model.switch` | TASK set to MODEL |
| `flow.stop`, `flow.resume` | `andon.pull`, `andon.resume` | Pulled or resumed the Andon cord for SCOPE |
| `integration.merge` | `merge` | Merged TASK |
| `plan.approve` | `approve` | Approved plan PLAN |
| `task.manual.complete`, `task.manual.reopen` | `task.done`, `task.reopen` | Marked manual task TASK done, skipped or refused |
| `plan.archive`, `task.archive`, `run.archive` and their undo | `archive`, `unarchive` | Archived THING |
| `plan.delete`, `report.delete` | `delete` | Deleted THING |
| `plugin.approve` | `plugin.approve` | Approved plugin ID |
| settings updates (configuration, GitHub, flow, Autopilot, models, conversations, content-rule sets and terms, activity) | `settings.save` | Saved NAME settings |
| a tick on the base branch (`spec-ticks.ts`) | `task.ticked`, `worker.released` | TASK is done: ticked in tasks.md on BRANCH |
| an approval commit read on the tick | `plan.approved` | names the commit, with its author as actor |
| GitHub verdicts | `github.pr-merged`, `github.close`, `github.close-held` | Closing pull request merged for TASK; ACTOR closed TASK's issue; the close is held |
| Project items | `github.board-deferred`, `github.board-resumed`, `github.board-ignored`, `github.release` | Board orders and ignored moves |
| projection conflicts | `github.conflict` | FIELD on TASK was changed outside Avoozl |
| incoming items | `intake.item` | New ITEM from SOURCE |

GitHub and intake rows come from a diff of a small snapshot taken before
and after the tick (verdict states, Project item marks, the newest incoming
item, conflict fields), read with SQL where it can, so a tick with no
change parses no record and writes nothing. `pruneActivity` runs each tick;
`activity.settings.get` and `.update` read and save the retention.
`activity.list` returns `{items, total, sources, kinds, actors, counts,
retentionDays}`, each item with its `repository` (its task's, else the
workspace's only one). The tab (icon `History`) uses `ViewHeading`, the
filter panel and `ShowMore`; a row shows time, source, actor, summary and
target, and a redacted row says so. `github-links.ts` builds its links
(repository, pull request and issue numbers, commit, branch, check run,
login) from `repository`, opened through `linkHref`.

#### 4.35 Task details hold the timeline

The Timeline tab (`TaskDrawer.tsx`) shows relative times, exact on hover,
a page at a time with `ShowMore`. `taskTimeline` (`page-views.ts`) builds
it from the task row's last change, each session's start and status, each
delivery record's state, and the integration commit.

## Tasks

Proof receipts go under docs/evidence/ with the setup, the action, what was
observed, and the verdict.

### Phase 12: Flow

- [x] `12.1` Timing store and event spans [R43.1–R43.3, R43.6–R43.8] (§4.11, F96)
  - A `flow_spans` table (`task_id`, `attempt`, `role`, `stage`, `started_at`, `ended_at`, `source`, `detail`); event spans for `queued`, `review`, `rework`, `merge`, and `waiting`.
- [x] `12.2` Tool-call reader, after 12.1 [R43.4] (§4.11, F90–F94)
  - The receipt records whether tool rows carry `meta.kind` and `meta.input` from one live `GET /api/chat/slots/<slot>?cursor=1` read, settling F91 live.
- [x] `12.3` Phase markers and check durations, after 12.1 [R43.5, R45.2] (§4.11)
  - The brief asks for markers only when Avoozl cannot read the session's tool calls (Crew Mode, remote, or no read); verifier entries and `done` check lists gain `durationMs`.
- [x] `12.4` GitHub timing, after 12.1 [R43.3] (§4.11, F95)
  - Also after 3.11. `ci-wait` and GitHub `review` spans through the reads completion already makes; "CI only" failures recorded when CI fails on a commit with a local pass.
- [x] `12.5` Metrics, after 12.1 [R43.7] (§4.11)
  - Also integrations per day; computed on read by `flow.view`, CLI `avoozl flow`, and MCP `plans_view` action `flow`.
- [x] `12.6` Stop the line, after 12.1, 9.5 [R44] (§4.11)
  - Tests cover each criterion of R44; **Run anyway** is person only, and agents and plugins get 403.
- [x] `12.7` Local checks first, after 12.3, 10.4 [R45] (§4.11)
  - Also after 4.7. Briefs for pushing sessions say to run the declared checks before each push; `done` for a pushed commit is refused without a passing check list for that commit; the 10.4 pre-push hook also refuses a push with no recorded local pass and does not rerun checks.
- [x] `avoozl-p30` P30 Proof: flow with fake workers and scripted timings [R43–R45] (§4.11)
  - Setup: an isolated temporary workspace with a sample repository in the test tree, integration branch `main`, one declared check `node test/check.mjs`, an approved spec with epic `e1` holding leaves `a1`, `a2`, `a3`, `a4`, and `b1`, `c1`, `c2` (independent), and `d1` (requires `a1`); fake workers that follow a script of tool rows, phase markers, reports, and sleeps on a fake clock; a fake GitHub check-run feed for one plans-repo leaf `g1`.
  - Action: (1) run `c1` as a tick-opened worker whose script has 2 edits, `npm install`, and the check, then `done`; (2) run `b1` as a Crew Mode worker that sends phase markers only; (5) integrate `a1`'s retried commit, which breaks the check on `main`, with `c2` running and `d1` ready; (6) script a one-time failure of the check on a later commit; (7) let the fix task revert the break; (8) open a second stop and press Run anyway as the owner, then call Run anyway from an agent session; (9) push `g1` once without a local pass and once with one, and have CI fail on the passing commit; (12) restart the backend with a span open.
  - Expected: (1) `c1` shows `coding`, `commands`, and `tests` spans from tool calls, the check counted as `tests`, and no output stored; (2) `b1`'s spans come from markers and show as coarse; (5) the culprit is `a1`, the line stops, `d1` is not dispatched, `c2` keeps running, `c2`'s result for that check after its rebase is not judged and costs no attempt, a fix task is first in line, and the red banner names the check, `main`, `a1`, the fix task, and the paused count; Needs you stays empty; (6) a flaky record and no stop; (7) green on `main` resumes `d1`, records time to fix, and notifies once; `a1` stays accepted; (8) dispatch resumes with the stop still shown and who pressed it; the agent call gets 403; (9) the push without a pass is refused by the hook and the `done` is refused; the CI failure is recorded as "CI only" with a `ci-wait` span from the feed; (12) the open span closes at its next ending event, not at the restart. Lead time, flow efficiency, first-pass rate, and time to fix from `flow.view` match values computed by hand from the script.
  - Failure means: timing cannot be trusted to show where time went, or stop the line costs writers attempts or loses work.
  - Next decision: keep timing and stop the line, or drop the tool-call reader and keep markers only.

### Phase 24: Pull the Andon cord

- [x] `24.1` Pulled stops in the backend, CLI and MCP, after 12.6 [R64.2–R64.5, R64.7–R64.11] (§4.11)
  - Tests cover each criterion; `flow.resume` is person only; dispatch skips fix tasks in scope too; `flow.view` carries the pull.
- [x] `24.2` Stop the line in the In flight heading, after 24.1 [R64.1, R64.6, R64.7] (§4.11)
  - `StopLine.tsx`; the banner lives in the app shell and its Resume asks first; checked at 375 and 1280 px in light and dark.
- [x] `avoozl-p39` P39 Proof: pull the Andon cord [R64] (§4.11)
  - Setup: an isolated temporary workspace with repositories `r1` and `r2`, an approved spec `s1` with leaves `a1` and `a2` (`a2` requires `a1`) in `r1` and `b1` in `r2`, a fake terms file banning `secretword`, and fake workers.
  - Action: (1) as a person, pull with scope `task` on `a1` and reason `bad base`; tick; (2) pull with no reason, a two-line reason, scope `repo` naming `r9`, and reason `secretword here`; (3) from an agent session, pull with scope `repo` on `r2`; (4) let the stopped check pass and the fix task integrate; tick; (5) call Resume from an agent session and from the app token; (6) press Run anyway on the pulled stop; press Resume on an automatic stop; (7) press Resume as the owner on both pulled stops; tick; (8) read `flow.view`; run `avoozl flow stop` and `avoozl flow resume` from the CLI.
  - Expected: (1) `a1` and `a2` are not dispatched, `b1` is, a running session is untouched, and the banner shows the owner, the time, the scope and `bad base`; (2) each refused by field, the unknown repository named, the content rule named without the matched text, nothing recorded; (3) the stop names the session, `b1` waits, the owner is notified once; (4) both pulled stops stay open; (5) both refused with 403; (6) both refused; (7) dispatch resumes in each scope and each stop records who resumed it; (8) both pulls are listed and counted with a time to fix, and the CLI pulls and resumes the same way.
  - Failure means: a person cannot stop new work by hand, or a pulled stop resumes without a person.
  - Next decision: keep the pull as a person-only button and drop the MCP action.

### Phase 29: Activity log

- [x] `29.1` Activity table, helper and screening, after 10.4 [R71.1, R71.4, R71.5, R71.8] (§4.19)
  - Tests cover each criterion; a test fails if a secret-shaped value is saved.
- [x] `29.2` Local actions and tick events, after 29.1 [R71.2, R71.3] (§4.19)
  - `execute` records each listed operation once with its actor and source; the tick records each event once per event key.
- [x] `29.3` Retention, `activity.list` and MCP, after 29.2 [R71.6, R71.9] (§4.19)
  - `activity.settings.update` is person only; `pruneActivity` runs on every `workspace.tick`.
- [x] `29.4` Activity tab and the retention setting [R71.7] (§4.19)
  - Tests cover R71.7; the Keep activity (days) field is saved by a person.
- [x] `avoozl-p43` P43 Proof: activity log [R71] (§4.19)
  - Setup: an isolated temporary workspace with one repository, a fake GitHub in single-repo mode with a Project, an approved spec with leaves `a1` and `a2` (`a2` requires `a1`), a fake tracker plugin, and a fake terms file banning `secretword` for every boundary.
  - Action: (1) from the page press Start now on `a1`, pull the Andon cord, resume it, set `a2` to Deferred, save Flow settings, approve the plugin and change the writer model; (2) do one dispatch through MCP; (3) on the fake GitHub merge `a1`'s closing pull request, move `a2` to Deferred as an allowed actor and as another actor, set Wave by hand, and edit a managed title; tick twice; (4) add a tracker conflict and a new plugin incoming item; tick; (5) record a row whose summary holds `ghp_` plus 36 letters, and one holding `secretword`; (6) set retention to 1 day, age a row 2 days, and tick; (7) read the Activity tab and `plans_view` action `activity`, filtered by source `github`.
  - Expected: (1) one `local` row each, with the person as actor; (2) one `mcp` row naming the session; (3) one row each for the merge, the order, the ignored move, the revert and the conflict, the same after the second tick; (4) one `plugin` row each; (5) both saved redacted, and no row holds either value; (6) the old row is gone; (7) the tab and MCP show the same rows newest first, a task row opens the drawer and a GitHub row opens a new tab.
  - Failure means: something that changed the workspace leaves no row, or the log can hold a secret or a private term.
  - Next decision: record from each step instead of a snapshot diff, or keep redacted rows out of the log.

### Phase 31: Stop all agents and searchable pickers

- [x] `31.1` Stop all agents in the backend and CLI, after 24.1 [R64.12, R64.14–R64.16] (§4.11)
  - `flow.stop {full: true}` is person only (MCP refused); checks and review sessions are held while it is open; Resume turns interrupted deliveries back to `failed` so the next tick re-dispatches them.
- [x] `31.2` Stop all agents in the dialog, after 31.1, 24.2 [R64.12, R64.13] (§4.11)
  - Tests cover R64.12-64.13; the banner counts stopped chats.
- [x] `31.3` One searchable picker for tasks and specs, after 24.2
  - `Picker.tsx` combobox with ID, title and spec matching, state badges, the keys and ARIA of §8.9, and at most 50 rendered results; used in the Stop the line target, the filter panels and Start now; a test filters 5,000 tasks.

### Phase 59: Task Timeline

- [x] `59.1` Task details get a Timeline of Avoozl's task steps [R106.1, R106.2] (§4.35)
  - `taskTimeline` in `src/app/api/page-views.ts`.
