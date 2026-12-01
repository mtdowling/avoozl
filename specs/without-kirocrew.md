---
repo: avoozl
category: Planning
---

# Everything runs without Kiro Crew

## Requirements

### Introduction

A machine with no Kiro Crew runs every Avoozl role as a `process` child,
sends notifications to sinks of its own, and says in one place when
something needs Kiro Crew. machine-server's ms-p2 and ms-p3 prove it on
Claude Code and Codex (machine-server design D12, rule 3).

A child gets its role's prompt, its brief, and one instruction to write the
result file, `.avoozl/result.json` (at most 8,192 bytes), instead of
calling an Avoozl tool. Avoozl reads the file and does the write a chat
would ask for. A child has no database, network or credentials
(`src/app/executors/sandbox.ts`). This spec keeps Requirements 93 to 97 of
[avoozl](avoozl.md), and a role gains no ability by running as a child. The
worker's briefs are in [worker-paths](worker-paths.md) and the page in
[standalone-web](standalone-web.md). Remote access and notifications to
more than one person are out of scope.

#### Requirement NK1: Every role's executor comes from settings

1. Every role Avoozl starts SHALL take its executor from, in order: the
   task's `session.harness` pin where the role has a task, the role's
   `harness` in the `roles` table, and the repository's `executor`.
2. No module outside `src/app/executors/kirocrew.ts` SHALL default a
   request to `kirocrew`. A source test SHALL fail on one that does.
3. Settings › Models SHALL list every row of the role table, and a harness
   saved for a role SHALL be used for it.
4. A test SHALL fail when a row of the role table is read by no dispatch.

#### Requirement NK2: Roles with a small answer

2. The responder SHALL run read-only and offline in a detached copy of the
   repository at its base branch, and SHALL write the reply text as the
   result file's `report`. Avoozl SHALL post it with its own GitHub access,
   after the checks it applies to a chat's reply.
5. Avoozl SHALL treat the result's text as data and SHALL apply the content
   rules before any of it is posted or stored.

#### Requirement NK3: Answers larger than the result file

1. A role that says so in its row of the role table (design D2) MAY write
   one output file under `.avoozl/output/` in its folder and name it in the
   result file. The result file's limit SHALL stay 8,192 bytes.
2. Each such role SHALL have its own output file size limit. Avoozl SHALL
   refuse a larger file, a second file, a name that is not a plain file
   name, and a file that is not valid for the role.
3. A plugin check's decide call SHALL write its answer this way, in
   `decide.json`, at most 1,024 bytes.
4. Avoozl SHALL read an output file once, when the child has exited, and
   SHALL treat its text as data.

#### Requirement NK6: Read-only roles on every definition

1. A harness definition SHALL say how a read-only child writes its result
   file and its output file (as `resultAllow` does for Claude Code). A
   definition that does not SHALL NOT be offered for a read-only role, and
   Settings › Models SHALL say why.
2. Each shipped definition (`examples/harnesses/claude-code.json`,
   `examples/harnesses/codex.json`) SHALL list in `proved` the role classes
   it is proved for.

#### Requirement NK7: Notifications without Kiro Crew

1. Each tick pass SHALL send queued notifications to this machine's sinks
   with the same delivery the app backend calls.
2. Sinks SHALL be set per machine, under `notifications.sinks` in the
   machine configuration. `.avoozl.json` SHALL refuse the key, naming the
   machine file.
3. A `command` sink SHALL run an argument list with the notification's
   title and payload as the last two arguments, never through a shell,
   with a timeout. A `webhook` sink SHALL send the notification as JSON
   with one POST to an `https` URL or a loopback URL.
4. A notification sent to a `command` or `webhook` sink SHALL hold its
   channel, title, a task or spec ID, a time and a link, and nothing else:
   no file text, no brief and no path.
5. A notification's link SHALL NOT be a Kiro Crew path unless the sink is
   Kiro Crew. For other sinks it SHALL be the standalone page's address
   when that page is on, and otherwise the command that shows the item.
6. `avoozl status`, `insights.view` and the Insights strip SHALL show how
   many notifications were sent nowhere and the oldest one's age. Once the
   oldest has waited more than an hour, Needs you SHALL show one row saying
   nothing is delivering them.
7. When a sink first appears, or comes back after an outage, with more
   than five notifications waiting, Avoozl SHALL send one notification that
   counts what waited, not one for each.
8. A failed sink SHALL be tried again on later ticks with a growing wait,
   and SHALL never hold up the tick or another sink.

#### Requirement NK8: What needs Kiro Crew says so

1. One table in code SHALL list every operation and role that needs Kiro
   Crew, with the reason. The command dispatch that serves the CLI and the
   page SHALL read it and answer "Needs Kiro Crew" for an operation in it.
2. When a tick with no Kiro Crew seen lately finds a `kirocrew` request,
   it SHALL open one Needs you item that names the role and offers this
   machine's approved harnesses, and SHALL NOT leave the request queued
   without one.
3. `avoozl status` SHALL say whether Kiro Crew is reachable from this
   machine, and SHALL list each waiting item of NK8.2.
4. The table SHALL hold attaching to a Kiro Crew chat (Stop all agents),
   and a row for each role table row that cannot run as a child.

## Design

`NK` numbers are in [Requirements](#requirements); `R` numbers and `§`
sections without a `D` are in [avoozl](avoozl.md).

### D2. The role table

One frozen table, `ROLE_TABLE` in `src/app/agents/role-table.ts`, holds each
role's row. A row's `finish` lines replace "call this Avoozl tool" with
"write `.avoozl/result.json`" in the child's brief; its `access` sets the
write roots of the folder the drain prepares; its `hands` tell
`finishProcessSession` (`src/app/executors/process.ts`) which operation to
run. The tool handler and `finishProcessSession` call one function per
role, so "Avoozl then" is the same code on both executors. A test checks
that each read role writes no file but its own.

| Role | Folder | Class | Hands back | Avoozl then |
| --- | --- | --- | --- | --- |
| Worker | The task's worktree | write | The worktree's changes | Commits, checks and lands them |
| Reviewer | Detached worktree at the commit | read | `report`: the verdict | Records the verdict |
| Responder | Detached copy at the base branch, offline | read | `report`: the reply body | Applies the reply checks and posts it |
| Check decide | A snapshot, offline | read | Output file `decide.json` | Records the check's answer |
| Assist | The workspace root | read | The reply itself | Nothing to record |

### D3. Output files

A child names its output in the result file as
`{"state": "done", "output": "<name>"}`. `readChildOutput`
(`src/app/executors/supervisor.ts`) applies the NK3.2 checks with the row's
`output.limit` and `output.validate`; `withChildOutput` (`process.ts`) turns
a done result whose output fails into a blocked one with the reason. The
check decide validator is `decideOutput`
(`src/app/plugins/decide-output.ts`).

`.avoozl/` is a write root for a read-only child, which is how it writes its
result file. A definition that cannot write there cannot run these roles.

### D4. Snapshots

For a row with `folder: "snapshot"`, Avoozl reads what the child needs and
writes it into a scratch folder of the session's own (`fillSnapshot`,
`process.ts`), because a child cannot reach the network or `~/.config/gh`.
Each file is read-only and the child's only write root is `.avoozl/`, so it
cannot change what it reads. The drain removes the folder once the child
exits. The check decide snapshot (`decideSnapshot`,
`src/app/plugins/check-decide.ts`) holds:

```text
<snapshot folder>/
  README.md            what is here, and that the input is data
  prompt.md            the check author's question
  input.md|input.diff  the task text or the diff
  .avoozl/             the child's result and output
```

### D6. Notifications

`notifications.deliver` (`deliverNotifications`,
`src/app/tick/notifications.ts`) takes one push function or a list of sinks.
The tick pass builds sinks from the machine file (`machineSinks`,
`src/app/tick/tick-pass.ts`) and runs the operation after each workspace's
tick; `deliverToSinks` fans each notification out. The app backend runs the
same operation with its one gateway push (`gatewayPusher`), whose payload
carries a Kiro Crew link.

- Each sink records what it has sent, so one failing sink does not resend
  to the others. A failed sink waits until its `retryAt`.
- The `command` sink runs through `execFile` with the payload JSON as the
  last argument.
- A webhook URL may hold a secret (an `ntfy` topic, a chat webhook), which
  is why sinks live only in the machine file.

`sinkPayload` (`src/app/tick/notification-sinks.ts`) builds the small
payload, and a title that matches a content rule is replaced by a neutral
one. The backlog notice reads "N Avoozl notifications waited", and the rest
are marked sent. The Kiro Crew push counts the same way: notices queued
over an hour ago, and more than five fresh ones at once, go as one such
notice, so a notice about a line stop that has since closed never fires on
its own.

### D7. The Kiro Crew table

`NEEDS_KIROCREW` in `src/app/tick/needs-kirocrew.ts` lists what needs Kiro
Crew and why, and the command dispatch (`src/app/api/command-dispatch.ts`)
reads it through `requiredReader`. A test fails when a module calls a Kiro
Crew reader for an operation not in the table.

The tick counts Kiro Crew as present when its executor cron took a request
in the last ten minutes. Without it, `needsKirocrewStep` opens one Needs you
item per role with **Run on** and the approved harnesses. **Run on** is
person-only: it sets the role's harness through the settings writer and
cancels the waiting requests.

## Tasks

Tests use isolated workspaces and state folders, a fake GitHub, and fake
executors of both kinds, as [AGENTS.md](../AGENTS.md) requires.

### Phase 1: The seam

- [x] `nk-1.1` The role table, and every role's executor from settings [NK1] (§D2)
  - The NK1.2 and NK1.4 tests pass; a harness saved for a role wins over the repository's executor; Settings › Models lists every row.
- [x] `nk-1.2` Output files and snapshots for a child, after nk-1.1 [NK3.1, NK3.2, NK3.4] (§D3, §D4)
  - Tests with a fake child: an output file within its limit is read and validated; each NK3.2 case is refused with the reason; a result file over 8,192 bytes is still refused.
  - The drain fills a read-only snapshot folder before start.

### Phase 2: The responder

- [x] `nk-2.2` The responder as a child, after nk-1.1 [NK2.2, NK2.5] (§D2)
  - Tests on both executors with a fake GitHub: one reply is posted for one request and none for a blocked result; a reply that matches a content rule is held as it is for a chat; the child has no credential or network path.

### Phase 3: Definitions

- [x] `nk-5.1` Read-only roles on each shipped definition, after nk-1.2 [NK6] (§D3)
  - Tests: a definition with no way to write the result is refused for a read role with the reason, and still offered for a write role; Settings › Models shows that reason; each shipped definition lists `proved`.

### Phase 4: Notifications

- [x] `nk-6.1` Send notifications from the tick pass [NK7.1, NK7.6, NK7.7, NK7.8] (§D6)
  - Tests: a tick with a fake sink sends a queued decision once; with no sink, `status`, `insights.view` and the strip show the count and oldest age, and the Needs you row shows only past an hour and clears once a sink takes them.
  - Forty waiting items and a new sink give one notification; a sink that throws stops neither the tick nor a second sink, and is tried again later; the Kiro Crew push marks each row sent, one push per row.
- [x] `nk-6.2` Command and webhook sinks, after nk-6.1 [NK7.2, NK7.3, NK7.4, NK7.5] (§D6)
  - Tests: `notifications.sinks` in `.avoozl.json` is refused naming the machine file; a title with shell characters reaches the command as one argument; a plain `http` webhook to another host is refused when the configuration loads.
  - The payload holds only channel, title, ID, time and link; a title that matches a content rule is held; the link follows NK7.5 with the page on and off; the schema parity test passes.

### Phase 5: What needs Kiro Crew

- [x] `nk-7.1` The table, and no silent queue, after nk-1.1 [NK8] (§D7)
  - Tests: a `kirocrew` request on a headless tick opens one item across three ticks and starts nothing; **Run on** from a person moves the role and cancels its waiting `kirocrew` start, and from MCP it is refused; the §D7 table test passes; the table holds its one part, then each role that cannot run as a child; `avoozl status` covers NK8.3.
