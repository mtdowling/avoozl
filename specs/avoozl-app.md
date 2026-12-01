---
repo: avoozl
category: Planning
---

# Avoozl app, page, CLI and MCP

## Requirements

### Introduction

This spec covers the Avoozl app in Kiro Crew: its shell and manifest, the
tick that dispatches work through Kiro Crew, the page and its views, and the
grouped MCP tools. Harnesses are in [avoozl-harness](avoozl-harness.md).

#### Kiro Crew and Avoozl facts

| # | Fact | Source |
| --- | --- | --- |
| F20 | A Kiro Crew app may declare a `node` backend that the gateway spawns on loopback and reverse-proxies at `/apps/<name>/api/`, plus `mcpServers`, `crons`, `agents`, and `skills`. Third-party apps run with gateway privileges after the user grants trust. | `apps/manifest_sections.py` `BackendConfig`; `apps/routes_proxy.py`; `docs/apps.md` |
| F21 | No supported API lets an app backend create a visible, project-bound Kiro Crew session. The app spawn SDK starts background agent turns with no project or working-directory argument. `session_create` has no project argument; a session inherits a project only from a folder whose `project_dir` a person set. | `apps/spawn_sdk.py`; `docs/session-control.md` (`session_create`, `chat_folder_update`) |
| F22 | Kiro Crew inbound webhooks run one LLM turn in an ephemeral session, bind loopback by default, and use Kiro Crew's own HMAC headers, not GitHub's webhook signature. | `docs/inbound-webhooks.md` |
| F27 | Kiro Crew crons can run a shell command (`command` jobs) or a Python function (`script` jobs) with no LLM call, on an interval, cron expression, or one-shot time. Commands are vetted when added and on every fire; command substitution, loops, and compound commands are refused. An app manifest can declare crons that register on enable and are removed on disable. | `docs/cron-and-scheduling.md`; `apps/manifest.py` `crons`; `docs/apps.md` |
| F28 | Kiro Crew monitor loops wake one conversation on an interval and run an agent turn each cycle in that same conversation. | `docs/monitor-loops.md` |
| F29 | No documented Kiro Crew event pushes a session's completion to an app backend. Apps can declare permitted event names, but no session-lifecycle event for third-party apps exists in the docs and manifests. | `~/.kiro/crew/apps/*/app.json`; `docs/session-control.md` |
| F30 | Apps can declare notification channels in their manifest. | `notifications.channels` in an app manifest; Avoozl's is `hosts/kirocrew/app.json` |
| F31 | Kiro Crew script crons are Python callables that run with no LLM call. Their context offers `call_tool(server, tool, args)` for MCP tools, `notify`, `list_session_folders`, `create_session_folder`, `open_session(name, folder_id, agent, model)` returning a slot key, `send_to_session(slot, message)`, and `set_session_mode(slot, mode)`. Flow control is `Skip`, `Done`, and `Report`. The default script timeout is 30 seconds and can be raised per job. | Kiro Crew `docs/cron-and-scheduling.md` |
| F32 | An app manifest cron entry may name a `script` (Python callable) as well as a `command`. | Kiro Crew `apps/manifest_sections.py` `CronEntry` |
| F33 | An app backend can opt into a gateway-signed principal claim (`signedPrincipal: true`) on every proxied request. | Kiro Crew `apps/manifest_sections.py` `BackendConfig`; `apps/routes_proxy.py` |
| F34 | Local integration (`integrateRun`) lands a ready integration under a per-repository work lock, and refuses when the integration head is not the commit the caller reviewed. | `src/app/git/git.ts` `integrateRun` |
| F35 | Avoozl signs in to GitHub per owner: the credentials plugin that claims the owner, else `AVOOZL_GITHUB_TOKEN`, else `gh`. Tokens stay in the process's memory. | `src/app/github/github-credentials.ts` |

#### Requirement 1: Kiro Crew and supervised process sessions

1. WHEN Avoozl starts work THEN it SHALL run in a Kiro Crew chat or a
   process harness the supervisor starts (Requirements 93 to 95).
2. WHEN a task has a worker THEN Avoozl SHALL link that exact session or run.
3. WHEN the app is enabled THEN no Avoozl website, Canvas page, or editor
   extension SHALL be required for any workflow in this spec.
4. IF a needed Kiro Crew capability has no supported interface THEN the
   design SHALL name it a missing handoff contract, not call a private route.

#### Requirement 20: The Avoozl app

1. The app SHALL have seven nav entries: Insights, Specs, Graph, In flight,
   Needs you, Activity, and Settings (Workspaces, Repository setup, GitHub,
   Plugins, Epic context, Content rules, Flow, Models, Autopilot).
2. For each view the design SHALL name its data, primary actions, canonical
   source, links to Kiro Crew surfaces, and what it must not duplicate.
4. All app data SHALL come from the app backend, which uses the same
   operations as the CLI and MCP.

#### Requirement 21: Activity

1. Each task SHALL record starts, session bindings, commits, check results,
   landings, conflicts, and decisions as append-only events.

#### Requirement 26: Lean on Kiro Crew for scheduling, watching, and runtime

1. Avoozl SHALL run no worker lease system or webhook receiver of its own.
   Agent children belong to the supervisor (Requirement 95).
2. All routine automation SHALL be one deterministic pass, the tick
   (`avoozl tick`, or `plans_maintain` action `tick`): it reads git and
   GitHub, recomputes readiness, claims and starts ready leaves when `loop`
   is set, and lands reported tasks.
3. In Kiro Crew the manifest's `avoozl-tick` script cron (F27) SHALL run the
   tick every 60 seconds with no LLM call; elsewhere launchd, systemd or
   cron SHALL run `avoozl tick`.
4. Two ticks in a row with no outside change SHALL write nothing.
5. The pass lock SHALL refuse a concurrent tick; a killed tick leaves none.
6. A tick SHALL finish within the cron's time limit, or stop at a safe point
   and leave the rest for the next tick.
7. Lanes checked in the tick SHALL enforce concurrency; no admission queue.
8. Worker liveness SHALL come from Kiro Crew session status or supervisor
   child records, read in the tick, with no lease.
10. Decisions and failures SHALL reach the user through the app's
    notification channels (F30), linking the session.
11. With no push on session completion (F29), the tick SHALL poll status.
12. WHEN the gateway is stopped THEN no chat work SHALL start, and the next
    tick after restart SHALL reconcile state before any new start.

#### Requirement 56: Fewer MCP tools, every action

1. MCP SHALL offer one grouped tool per thing a session acts on, with an
   `action` field its schema lists; each action SHALL call one existing
   operation with its authority class unchanged.
2. Approvals (a plan, a plugin, a harness, landing), Allow once,
   content-rule terms, Who counts and other settings, Autopilot, adding or
   removing repositories and workspaces, GitHub setup writes, Run anyway,
   Resume, Plan this and Deliver this, manual tasks and deletes SHALL be
   audited operations, each with one CLI command and an action on one of
   `plans_autopilot`, `plans_settings`, `plans_setup`, `plans_plugin_admin`,
   `plans_content_admin` and `plans_control`; no older grouped tool SHALL
   gain one, so no role's allowed tools grow. Tests SHALL fail when an
   operation has neither an MCP route nor a written reason, and SHALL check
   that an agent tool reaches each audited operation.
2a. A delete, or a step that allows one (a high-risk GitHub step), SHALL run
   only with `confirm: true` (the CLI's `--yes`) or from the owner's page
   session, which asks in the page; any other call SHALL be refused before
   anything runs, naming the flag.
2b. Each audited call SHALL write one Activity row naming the caller:
   `agent tool` (MCP), `cli` or `owner session`.
3. Only registered tools SHALL be listed or answered. A narrow tool a
   shipped agent, role prompt or brief names (such as `plans_report`,
   `plans_next`, `plans_land`) SHALL stay current, so no allowedTools grows.
   A test SHALL fail when an agent, prompt or brief names an unregistered
   tool, or a read-only role gets a grouped tool with write actions. Narrow
   reads `plans_query`, `plans_get_task`, `plans_documents` and
   `plans_get_document` SHALL cover `query`, `task.get`, `plan.table` and
   `document.get`.
4. A session MAY archive and unarchive a plan; the record SHALL name it.
5. A grouped tool with a read-only name SHALL stay read only.

#### Requirement 60: One Back history for the app page

1. The page SHALL keep one Back history. Its steps SHALL be top tabs, inner
   tabs (Settings sections, repository sub-tabs, other in-view tabs), an
   opened spec, Graph drill-in levels (the Graph's own stack, not a copy),
   and an open drawer or modal (task drawer, file viewer, repository Edit,
   Add plugin, confirm).
2. Mouse back, Alt+Left and Cmd+[ SHALL take one step (Alt+Left in a text
   field stays with it); Esc SHALL close the topmost drawer or modal.
3. Back SHALL restore scroll and selection (spec, Graph level, zoom, selected
   task), and focus to the control that opened a drawer or modal.
4. Back on a dialog with unsaved changes SHALL ask first, as Cancel does.
5. Kiro Crew gives an app page no history API (the route is bare, and
   `history.pushState` would move the host page), so Avoozl SHALL keep its
   own history and claim the button and keys only for presses from its page
   when it has a step; at the root they SHALL fall through to Kiro Crew.
6. Settings SHALL open on Workspaces each visit. Restores SHALL be instant,
   so reduced motion needs nothing more.

#### Requirement 62: The Plans page is called Specs

1. Everything a person reads on the page SHALL call Avoozl's plan a
   **spec**: nav tab and heading (**Specs**), buttons, drawer and dialog
   text, tooltips, aria labels, empty states, filters, column labels,
   notices and the operation messages the page shows.
2. These SHALL NOT change: `plans_*` MCP tools, `plan.*` and `plans.*`
   operations, CLI commands and flags, `.avoozl.json` keys, SQLite tables
   and columns, and the **Plans repository** mode and the repository it
   names. Text under `docs/research/` and `docs/evidence/` SHALL stay.
3. `hosts/kirocrew/ui/test/specs-name.test.ts` SHALL fail on any user-facing
   `plan` or `plans` in the page's source outside an allowlist naming each
   kept name of criterion 2 and each use of plan as a verb, one per phrase.

#### Requirement 73: Searchable task and spec pickers

1. Every place the page picks one task or spec SHALL use one shared
   combobox: the Stop the line scope, the filter panels, and any other.
2. Typing SHALL match ID, title and spec, ignoring case; each result SHALL
   show its state beside it.
3. Down and Up SHALL move, Enter SHALL pick the highlighted result, Esc SHALL
   close the list (a second Esc clears the text), Home and End SHALL jump.
4. The picker SHALL be a WAI-ARIA combobox with a listbox popup:
   `role="combobox"`, `aria-expanded`, `aria-controls`,
   `aria-activedescendant`, and `role="option"` with `aria-selected`.
5. The list SHALL show at most 50 results with a count of the rest; a test
   SHALL filter 5,000 tasks and see 50 shown.

#### Requirement 98: One page, in Kiro Crew or served by Avoozl

Design §4.28. All front ends (Kiro Crew, the page, the CLI, the host
packages' `avoozl mcp`) share the workspace databases and the last tick.

1. In flight SHALL show a `process` session's status, log tail, cost when
   known, and a copyable attach command.
2. **Send message** on a `process` session SHALL queue a `send`.
3. Settings › Models SHALL set a harness and a model per role.
4. A headless machine SHALL get the CLI (`avoozl status`, `avoozl runner
   status --json`) and the standalone page each tick keeps up unless
   `serve.enabled` is `false` ([standalone-web](standalone-web.md)). Avoozl
   SHALL host no other UI and serve nothing beyond `127.0.0.1`.
5. `.avoozl.json` SHALL hold one `roles` row each for `worker`, `reviewer`,
   `responder`, `checkDecide` and `assist`. Any row MAY set `harness`,
   `worker` also `agent` and `model`, `checkDecide` also `model`; a missing
   key or `auto` keeps the default. Other roles or fields SHALL be refused
   by name.
6. Only Settings › Models SHALL pick a role's harness, agent or model.
   Settings › Autopilot SHALL hold a picker of **Off** (you deliver) and
   **Autopilot** (Avoozl delivers), then every Autopilot setting with this
   machine's `loop.run` and `loop.every`. Autopilot SHALL show on only when
   the `delivery` block and this machine's `loop` are both set; Autopilot
   SHALL write both, Off SHALL remove only this machine's `loop`. The same
   switch SHALL be `avoozl autopilot on|off|status [--workspace W]` and
   `plans_autopilot` (`autopilot.set`, `autopilot.status`). While tasks are
   ready and this machine has no `loop`, Needs you SHALL show one row saying
   Autopilot is off here and how to turn it on.
8. Saving Settings › Models SHALL write `roles`.

## Design

#### 4.1 Components

The page calls the node backend through `useAppApi`; agents and skills call
the MCP server; both reach one core, which reads SQLite, Git and GitHub.

- **Core**: `src/app/api/operations.ts` and the tables in `src/app/ops/`.
- **Node backend**: `avoozl app-backend`, the default command of
  `hosts/kirocrew/bin/avoozl.mjs` (F33). **MCP server**:
  `hosts/kirocrew/bin/avoozl_mcp.py` finds `node` and runs
  `bin/avoozl.mjs mcp`; the tools live in `src/app/mcp/mcp-tools.ts`.
- **Tick cron**: `hosts/kirocrew/crons/tick.py` (F31, F32) calls the MCP
  server and session context methods and holds no other logic.
- **Agents**: `avoozl-reviewer`, `avoozl-responder`, `avoozl-check-decide`,
  plus the skills in `hosts/kirocrew/skills/`. Implementation tasks use the
  `worker` role's agent (§4.10). The standalone page is
  `src/app/serve/serve-server.ts` (§4.7).

#### 4.2 App manifest shape

`hosts/kirocrew/app.json` declares the backend as `type` `node`,
`entryPoint` `bin/avoozl.mjs`, `healthCheck` `/health` and
`signedPrincipal: true`, and the cron `avoozl-tick` with `every: 60`,
`script: "crons/tick.py:run"`, `silent: true`,
`persistent_session: false` and `timeout: 120`.
`mcpServers.avoozl` runs `python3 bin/avoozl_mcp.py`. `permissions` sets
`cron: true` and grants the backend `api` paths `/apps/avoozl/api/*`,
`/api/chat/slots/avoozl_*`, `/api/chat/slots/Avoozl_*`, `/api/reveal`,
`/api/usage/turns` and `/api/models`. The manifest also lists the skills,
the three agents, the notification channels `decision`, `failure` and
`untriaged`, the page at `/apps/avoozl`, and `node` and `git` as required
commands with `gh` optional: local work needs no GitHub (Requirement 2.2).

#### 4.5 The tick

`workspace.tick` runs one machine pass (`src/app/tick/tick-pass.ts`): each
enabled workspace's tick, then the hand-off of `process` session requests,
queued checks and notifications, inside the supervisor pass. `loop` lives
only in machine configuration; without it the tick reads and caches but
starts and lands nothing, and with it each pass starts and lands the kinds
`loop.run` names (`specs`, `epics`, `issues`; `loop.ts`).

One tick, per workspace (`src/app/tick/tick.ts`):

1. **Lock** the workspace; if held, return `{skipped: "locked"}`.
2. **Load policy**; invalid policy keeps the last valid one with a notice.
3. **Observe** the session statuses the script read.
4. **Reconcile** worker, verifier and review reports.
5. **Land** verified work (`pr` repositories by pull request, `direct` by
   push), and finish landed work whose tick or claim branch delete failed.
6. **Stop the line** (§4.11) from base failures, named causes and checks.
7. **Integration branches**: merge main into each, read its head's checks.
8. **Read GitHub**: open items (§4.12), claim branches, and spec issues'
   label filters and assignees.
9. **Hold** dispatch until each live session this cron opened is observed,
   at most 10 minutes each; one still unread keeps its lane and task, shows
   in Needs you, and makes the receipt `stalled`.
10. **Respond** to discussions the policy names.
11. **Dispatch**: claim each ready leaf on origin, return its start, and
    queue Avoozl's own check runs and plugin checks.
12. **Return intents**: sessions to open, messages to send, notifications.

While GitHub's rate limit holds calls back, no GitHub step runs; steps
reconcile from state, so the first tick after does each pending write once.
Plugin calls stop at a safe point inside a 45-second budget.

#### 4.6 Dispatch through Kiro Crew

The script cron is the only code that opens Kiro Crew sessions (F31).
`tick.py:run(ctx)` calls `plans_maintain tick` with `{cron: true}` and its
observations, raises `Skip` if skipped, restores trust on observed chats,
opens and binds each dispatch (`open_session`), sends each message
(`send_to_session`), and raises `Skip` when nothing opened, sent or failed.
Every `plans_*` tool takes `{"action": ..., "input": {...}}`.

With `cron: true` the tick runs the machine pass first and returns the
`kirocrew` starts and messages it released (`cron-intents.ts`). A gateway
restart drops a chat's trust mode, so every live worker chat gets it again
before anything new is sent (Requirement 88.1). Titles are
`avoozl:<task-id> <short title>`, with `attempt <n>` after the ID from the
second attempt, so bindings are rediscoverable (§3.3).
`plans_session {action: "bind"}` records the binding before the send, so a
crash between leaves a bound session the next tick messages. A refused
message or failed start does not end the run; its summary names what did
not get through. Kiro Crew refuses a session another cron job opened
(`not_creator`), so the opening cron alone messages it and sets its trust
mode.

#### 4.7 Security and exposure

- The node backend binds `127.0.0.1` on a gateway-assigned port, with no
  host option; every route but the health probe answers 401 without a
  valid gateway-signed principal (F33).
- The standalone page binds `127.0.0.1` only and checks every request for
  Host, method and a live session cookie, a write also for Origin,
  `Sec-Fetch-Site`, Content-Type and a CSRF header (`serve-auth.ts`).
- A sandboxed process child reaches the network only through its own
  `127.0.0.1` egress proxy to its harness definition's hosts
  (`egress-proxy.ts`), and its MCP servers through a per-session Unix
  socket broker (`context-broker.ts`). Avoozl opens no other listener.
- GitHub credentials come from F35's sources, never SQLite or
  `.avoozl.json`. Issue, comment and pull-request text is untrusted data in
  every brief, quoted in a fenced block labeled as data.
- The responder has read tools only; `plans_post_reply` screens its reply
  for secrets and machine paths (F69). Content rules (§4.9) check every
  GitHub write, push, brief and approval against the rule sets
  `.avoozl.json` names; the terms stay out of Git, and findings never log
  them. Plugins run only after their exact version and hash are approved,
  each a local child process over stdio with no port or listener (§4.8).

### 7. Kiro Crew integration map

The shipped skills (`avoozl`, `avoozl-spec`, `avoozl-work`,
`avoozl-spec-review`, `avoozl-review` and the rest) drive the MCP tools
from Kiro Crew chats. Each worker and reviewer lane has one long-lived chat
in the folder `Avoozl/<workspace>`; each new task clears it
(`reset-conversation`) and sends the brief. The backend pushes decisions
and failures, with a session link, to `POST /api/notifications/push`. Kiro,
Spec Builder or the `avoozl-spec` skill write the Kiro spec folders (§6.8).

### 8. Avoozl app user experience

The page opens on Insights (`hosts/kirocrew/ui/src/nav-api.ts`).

| View | Shows |
| --- | --- |
| **Insights** | Read only: the Needs you count, claims in flight, ready tasks and whether Autopilot is on; tasks finished per day and lead time per task, each bar labeled; task time and review rounds; saved retros |
| **Specs** | Spec folders by category, each with its graph, tasks and files; Import, Approve, Edit spec and Review spec |
| **Graph** | The task graph of a spec, an epic or all specs, with state colors and drill-in |
| **In flight** | Live sessions, claim branches, this machine's lanes, integration branches, Stop the line and Start now |
| **Needs you** | Decisions: failing checks, stopped lines, manual tasks, stale claims and anything else waiting on a person |
| **Activity** | The activity log, newest first, with filters |

A workspace is a directory with `.avoozl.json` and its SQLite file, listed
in the machine catalog; `avoozl repository configure ID --root PATH` sets a
repository's checkout, base branch and worktree root. Only the tick opens
worker and reviewer sessions, on this machine's lanes, headed like
`avoozl lane · <workspace> · worker 2`. Bindings carry a role (`worker`,
`review:<role id>`, `responder`, `assist`, `check-decide`) and attempt
number. In flight's Open opens a lane's chat or copies its command.

#### 8.7 Specs: the page's name

Inside Avoozl the record is a plan. `docs/`, the README and shipped skills
and agents also say spec; receipt and marker fields keep their names; plan
as a verb stays (**Plan this**). The guard matches `plan` and `plans`
case-blind in the page's JSX text and string literals; each allowlist entry
is one exact phrase with its reason, so a new string fails until decided.

#### 8.9 Searchable pickers

`Picker.tsx` also serves Start now and the Models settings; repositories
keep their short select. Items are `{id, title, spec?, state?}`, matched by
a lower-case substring test over a list built once per item set; an ID
starting with the text sorts first. The overflow reads "N more; type to
narrow." Tab leaves without picking. The input sets
`aria-autocomplete="list"`, and the state is a small badge by the title.

## Tasks

### Phase 1: App shell inside Kiro Crew

- [x] `1.1` Add `avoozl app-backend`: HTTP on `127.0.0.1` only, health route, every other route requires a valid gateway-signed principal and returns 401 otherwise. [R1, R20.4] (§4.1, §4.7)
  - Add `avoozl app-backend`: HTTP on `127.0.0.1` only, health route, every other route requires a valid gateway-signed principal and returns 401 otherwise.
- [x] `1.2` Add `avoozl mcp` as the app's stdio MCP server. (§4.1)
  - `avoozl mcp` serves the grouped `plans_*` tools over stdio.
- [x] `1.3` Replace `hosts/kirocrew/app.json` with the manifest in §4.2: node backend with `signedPrincipal`, `mcpServers`, script cron, notification channels, agents, skill, optional `gh`. [R1, R26.3]
  - Replace `hosts/kirocrew/app.json` with the manifest in §4.2: node backend with `signedPrincipal`, `mcpServers`, script cron, notification channels, agents, skill, optional `gh`.
- [x] `1.4` Ship `crons/tick.py:run` that calls `plans_maintain` action `tick`, opens and messages sessions from the returned intents, and raises `Skip` when there is nothing to do. [R26.2–26.5] (§4.6)
  - `crons/tick.py:run` calls `plans_maintain` action `tick`, opens and messages sessions from the returned intents, and raises `Skip` when there is nothing to do.
- [x] `1.5` Implement `workspace.tick` with the lock, policy load, and an empty intent list; prove two ticks in a row write nothing. [R26.4, R26.5] (§4.5)
  - Implement `workspace.tick` with the lock, policy load, and an empty intent list; prove two ticks in a row write nothing.
- [x] `1.6` Build the Workspace view: workspace list from the machine catalog, add or initialize workspace, repository registration, tick health. [R20] (§8)
  - Build the Workspace view: workspace list from the machine catalog, add or initialize workspace, repository registration, tick health.
- [x] `1.7` Session binding and session-title rediscovery (`avoozl:<task-id> …`). [R1.2] (§8)
  - `plans_session` actions `bind` and `rediscover` bind a slot to a task and rebuild lost bindings from session titles.
- [x] `avoozl-p1` P1 Proof: real Avoozl backend inside Kiro Crew [R1, R20.4]
  - Expected: the page loads data through `useAppApi`; the direct call gets 401; the only Avoozl listener is on `127.0.0.1`.
  - A receipt under docs/evidence/ records the setup, the action, what was observed, and the verdict.
  - Setup: clean Kiro Crew profile; install the app from a local build with `kirocrew app install`; grant trust.
  - Action: open the Avoozl page; call a backend route directly on its loopback port without the gateway; list listening sockets.
  - Failure means: the node backend or signed-principal contract does not work for third-party apps.
  - Next decision: if it fails, move the page's API onto the MCP server and decide whether a backend is needed at all.
- [x] `avoozl-p2` P2 Proof: tick script cron opens, messages, and observes sessions [R26, R1.2]
  - Expected: one session titled `avoozl:<task-id>` opens in that folder on the named agent, receives one brief, is bound before the brief is sent, and its closed status is read on the next tick.
  - A receipt under docs/evidence/ records the setup, the action, what was observed, and the verdict.
  - Setup: one registered repository with a Kiro Crew folder whose project directory the user set; a stub task that requests one dispatch.
  - Action: let the cron fire twice; close the opened session; let it fire again.
  - Failure means: script crons cannot open sessions in folders or cannot call `session_status` (MC-2).
  - Next decision: if status is unreadable, decide between asking Kiro Crew for MC-2 and having workers report liveness through `plans_report` only.
- [x] `avoozl-p3` P3 Proof: workspace picker loads real SQLite data
  - Expected: 141 W tasks across 7 epics, 130 edges, and the 3 milestones appear; the source file is unchanged byte for byte.
  - A receipt under docs/evidence/ records the setup, the action, what was observed, and the verdict.
  - Setup: a read-only copy of the Nupp database and its `.avoozl.json`.
  - Action: add the copy in the Workspace view; open Graph.
  - Failure means: the rebased schema or catalog cannot read real data.
  - Next decision: fix migration before any Phase 2 work.

### Phase 17: MCP tool groups

- [x] `17.1` Group MCP tools by object, after 2.3 [R56] (§8)
  - Tests cover each criterion of R56 over its 15 grouped tools.

### Phase 23: Specs name

- [x] `23.1` Say spec on the page, in docs and in skills [R62] (§8.7)
  - The page-source test checks user-facing `plan` and `plans` against its allowlist.
