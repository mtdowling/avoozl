---
repo: avoozl
category: Flow
---

# OpenTelemetry recording and export of task timing

## Requirements

### Introduction

Avoozl records task timing as OpenTelemetry spans and points through one
API in `src/app/telemetry/record.ts`. An always-on SQLite exporter feeds
Insights and Flow; an opt-in OTLP exporter sends the same as OTLP/HTTP JSON
from machine config (`config.json`). Logs, protobuf, gRPC and sampling are
out of scope.

#### Requirement OT1: One recording path

1. Only the recording API SHALL write the telemetry tables or call an
   exporter, and no code SHALL keep its own span or usage table.
2. The API SHALL hand each record to every exporter, SQLite first from
   database open and never turned off.
3. `span` SHALL upsert by stable key (`endedAt` unset while open), `dropSpan`
   remove by key, `point` record by stable ID, and `finishTask` record the
   root span and task-level points.
4. An equal repeat SHALL change nothing and reach no other exporter.
5. The API SHALL refuse a field or string outside the allowlist (§D8).
6. Another exporter SHALL never make a call throw or wait; a SQLite failure
   SHALL throw.

#### Requirement OT2: The local store

1. SQLite SHALL keep spans by span ID and points by ID (§D3).
2. A span's `detail` SHALL hold the stage's check or command name, never
   exported.
3. Finished traces and points over 90 days old SHALL be deleted.
4. A table over its cap (200,000 spans, 1,000,000 points) SHALL be pruned,
   oldest finished traces or points first, to 90 percent, keeping a trace
   with an open span active in the last 7 days.
5. Pruning SHALL run at open and after 500 writes, at most once in 10
   minutes, outside any write's transaction.
6. `avoozl rebuild` SHALL leave both tables empty, recreating no timing.
7. Retention and caps SHALL be fixed in code.

#### Requirement OT3: Insights reads the local store

1. Insights' finished tasks, lead time, time per stage, review rounds and
   first-pass rate (`insights.view`, `avoozl insights`) SHALL query the
   tables.
2. Flow's `listSpans` and `taskTiming` SHALL read through `listStageSpans`,
   and Flow's tests SHALL seed spans through the API.
3. Stops SHALL stay in `flow_stops`, each stop and resume also a point.
4. Flow SHALL write no timing itself, calling `finishTask` on a finished task.

#### Requirement OT4: OTLP export is off by default

1. With no `telemetry` key the OTLP exporter SHALL not register, connect or
   build a body.
2. Enabled with no endpoint, it SHALL idle, with the OT11.2 status.
3. Disabled or removed, it SHALL stop at its next pass, dropping its queue.
4. It SHALL send only what is recorded after enabling.

#### Requirement OT5: Machine config only

1. `telemetry` SHALL come only from machine config; in any `.avoozl.json` it
   SHALL be an error naming the file and the machine config path. There is
   one endpoint per machine, with no per-repository switch; a collector fans
   out.
2. Plugins SHALL NOT read, write or declare it; plugin lint SHALL refuse it.
3. The operation that writes it SHALL be person-only.
4. It SHALL take only `enabled` (boolean), `endpoint` (one OT12.1 allows,
   without user, password, query or fragment), `protocol` (`http/json`) and
   `headers` (up to 20 header names, no values).
5. No agent prompt, brief or skill SHALL say how to change it.

#### Requirement OT6: Endpoint and headers

1. The exporter SHALL read the OpenTelemetry variables
   `OTEL_EXPORTER_OTLP_ENDPOINT`, `OTEL_EXPORTER_OTLP_TRACES_ENDPOINT`,
   `OTEL_EXPORTER_OTLP_METRICS_ENDPOINT`, `OTEL_EXPORTER_OTLP_HEADERS`,
   `OTEL_EXPORTER_OTLP_PROTOCOL`, `OTEL_EXPORTER_OTLP_TIMEOUT`,
   `OTEL_SERVICE_NAME` and `OTEL_RESOURCE_ATTRIBUTES` as specified; a signal
   endpoint beats the shared one, which alone gets `/v1/<signal>` appended.
2. A set variable SHALL beat the saved endpoint and protocol. With no
   endpoint variable, the saved endpoint SHALL be the shared endpoint.
3. Only `http/json`, or no protocol, SHALL send (OT11.2 for the rest).
4. Header values SHALL come from `OTEL_EXPORTER_OTLP_HEADERS` on each start,
   never written to config, the database, a log, receipt, status or fixture.
5. A saved header name with no value SHALL stop sending (OT11.2), naming it.
6. Settings, status and the CLI SHALL show header names only, and the
   endpoint as scheme, host and port.
7. `OTEL_SERVICE_NAME` SHALL default to `avoozl`, and `service.instance.id`
   SHALL be a random per-machine ID (§D2).
8. An agent process SHALL get no `OTEL_` variable from Avoozl.

#### Requirement OT7: One trace per task

1. Each attempt SHALL record an `avoozl.stage.<stage>` span per stage, and
   `finishTask` a root `avoozl.task` from the earliest stage start to the
   finish, parent of every stage span.
2. A first root recorded with export registered SHALL queue one trace of the
   root and its stage spans.
3. The trace ID SHALL derive from repository, spec folder and task ID, and a
   span ID from the instance ID and key, so a resent trace replaces the old
   one and two machines add to one trace.
4. The root SHALL carry `avoozl.repo`, `avoozl.spec`, `avoozl.task.id`,
   `avoozl.outcome` (`landed` or `done`), `avoozl.first_pass` and
   `avoozl.attempts`.
5. A stage span SHALL carry the root's first three plus `avoozl.stage`,
   `avoozl.role`, `avoozl.attempt`, `avoozl.harness`, `avoozl.model` and
   `avoozl.source` (`tool-calls`, `markers`, `events`), omitting empty ones.
6. A task with no stage span here SHALL send nothing from here.
7. Every span SHALL have status `unset`; a slow stage is no error.

#### Requirement OT8: Metrics

1. Avoozl SHALL record and export:

   | Name | Kind | Unit | Attributes |
   | --- | --- | --- | --- |
   | `avoozl.task.lead_time` | histogram | `s` | repo, spec, outcome |
   | `avoozl.stage.duration` | histogram | `s` | repo, spec, stage, role |
   | `avoozl.tasks.finished` | sum | `{task}` | repo, spec, outcome, first_pass |
   | `avoozl.tokens` | sum | `{token}` | repo, spec, stage, role, harness, model, direction |
   | `avoozl.credits` | sum | `{credit}` | repo, spec, stage, role, harness, model |
   | `avoozl.stop_the_line.events` | sum | `{event}` | repo, scope, kind, event |

2. First-pass rate is `avoozl.tasks.finished` with `first_pass` `true` over
   all of it, computed by the backend; Avoozl SHALL send no rate.
3. Exported metrics SHALL carry no task ID, nor any attribute with more
   values than a repository, spec, stage, role, harness and model give; the
   local table keeps the task ID.
4. Metrics SHALL be delta, each point sent once.
5. A manual task SHALL count as `done` in the finished and lead time
   metrics, with no `first_pass`.
6. Each executor token (`direction` `input` or `output`) and credit row SHALL
   be recorded once by session and time, none when the executor reports
   none, at the stage of the span holding its time or `unattributed`.
7. A stop SHALL record `pulled` with `kind` `check` (Avoozl's) or `manual`,
   and a resume `resumed`, without the check name or reason.

#### Requirement OT9: What is never sent

1. Every exported attribute SHALL be built from the allowlist (§D8).
2. Avoozl SHALL NOT record or export a prompt, message, model output, diff,
   file contents, task title, done text, commit message, command line, issue
   or pull request text, or a person's name or email, nor export a check
   name, `detail` or branch name.
3. No file path SHALL be recorded; the spec folder name, refused outside
   `A-Z a-z 0-9 . _ -`, is the only path-derived value.
4. The repository SHALL be its Avoozl ID, and a string over 128 characters
   or with a control character SHALL be refused.
5. A test SHALL plant canaries in a title, done text, branch, worktree path,
   session text and token-looking string and fail when a row, body, log line
   or status holds one; another SHALL keep a `detail` canary out of bodies.

#### Requirement OT10: Best effort

1. Hooks SHALL only queue in memory; sending SHALL run on the exporter's
   timer in the tick's process, never awaited or read by delivery.
2. A request SHALL time out after `OTEL_EXPORTER_OTLP_TIMEOUT` (10 seconds,
   at most 30), one at a time.
3. The queue SHALL hold 500 items (a trace, or up to 100 points), dropping
   and counting the oldest when full.
4. Network errors, timeouts, `429`, `502`, `503` and `504` SHALL retry (1 to
   60 s jittered, or `Retry-After`), dropping and counting after 5 tries.
5. Any other status SHALL drop the batch as rejected.
6. Items unsent at exit SHALL be lost, never replayed from the tables.
7. A failing exporter SHALL NOT throw into the tick, write a Needs you item
   or notify; it SHALL show only in Settings.
8. The OTLP exporter SHALL write nothing to SQLite.

#### Requirement OT11: Settings and status

1. **Settings** SHALL have a **Telemetry** box led by **Local store**: **On,
   always**, with span and point counts, 90-day retention and both caps.
2. The status SHALL read **Recording locally ·** then **export off**,
   **export waiting for an endpoint**, **export protocol not supported**,
   **export endpoint not allowed**, **export waiting for header values**,
   **exporting**, or **export backing off** with a kind (`timeout`,
   `refused`, `tls`, `dns`, `http <status>`).
3. With export on it SHALL show the endpoint and source, protocol, header
   names and sources, sent, queued, dropped and rejected counts since start,
   and the last success.
4. It SHALL say the environment beats what is saved and holds the header
   values, and a desktop-started process may lack a shell's variables.
5. **Set up export** (**Change export** when on) SHALL step through **What is
   recorded** (kept on this computer), **Export** and **Review and save**; its
   **Save** calls `telemetry.configure` once, refusing an OT5.4 breach.
6. Labels SHALL NOT say "OpenTelemetry" or "OTel", but once in the
   protocol's help line.
7. `avoozl telemetry status` SHALL print the same; `enable` and `disable`
   SHALL set `telemetry.enabled`, keeping other keys, person-only.
8. A failure message SHALL name a criterion 2 kind, with no URL, header
   value or response body.

#### Requirement OT12: Transport and credentials

1. The exporter SHALL send only to `https`, or `http` on `localhost`,
   `127.0.0.1` or `::1`, else show **Endpoint not allowed** and send nothing.
2. It SHALL always verify certificates against the system trust store.
3. It SHALL NOT follow a redirect.
4. It SHALL log the endpoint's host and port at start, never a header, body
   or URL with user, password or query.
5. Requests SHALL carry only the `OTEL_EXPORTER_OTLP_HEADERS` headers,
   `Content-Type: application/json` and `User-Agent: avoozl/<version>`.
6. It SHALL make no other network call: no DNS lookup of any name but the
   endpoint's, no update check, and no call home.

#### Requirement OT13: Telemetry stands apart from Flow

1. `src/app/telemetry/` SHALL import nothing from `src/app/flow/`, and
   `STAGES` SHALL live in `src/app/telemetry/stages.ts`.
2. Outside itself it SHALL import only session bindings, the telemetry
   settings validator and the store, taking usage from a passed reader.
4. A `STAGES` change SHALL need nothing else, and a test SHALL fail on a
   recorded stage outside it.

#### Requirement OT14: No vendor code and no dependency

1. Avoozl SHALL add no runtime or `@opentelemetry/*` dependency.
2. It SHALL hold no code, URL or setting for one backend; docs MAY name
   Grafana, Honeycomb, Datadog and CloudWatch as examples.
3. The exporter SHALL use Node's `fetch` and `crypto` on every platform.
4. Tests SHALL check each OTLP body's structure with a fake collector.

## Design

### D2. The recording API

An exporter is `{name, onSpan?, onPoint?, onTrace?, status()}`. SQLite
writes in the caller's transaction; OTLP hooks run after commit in a
`try/catch`. A task finished while Avoozl was stopped is recorded at the next
Flow pass. `state.ts` keeps the
`crypto.randomUUID()` instance ID in `<state folder>/telemetry.json`.

### D3. The local tables

Columns follow D8's fields; spans add `span_id`, `trace_id`,
`parent_span_id`, `name`, `outcome`, `first_pass` and `attempts`, indexed by
task, trace and stage, and points add `trace_id`, indexed by name and task.
`span_id` and `id` are primary keys and `key` is unique. `trace_id`,
`name`, `task_id` and `started_at` (spans) and `name`, `kind`, `at` and
`value` (points) are `NOT NULL`. A root has no parent or stage, and a stage
row's parent is the derived root ID. `attrs` is JSON of the export fields
that have no column.

### D4. Readers and writers

`telemetryInsights` (`src/app/insights/insights.ts`) queries the tables, and
in `flow.ts` `putStop` adds stop points. Every span writer calls
`recordSpan`, which adds repository and spec: Flow's report, decision,
tool-call and sync paths, `delivery/check-runs.ts`, `plugins/check-decide.ts` and
`tasks/manual-tasks.ts`. Each app backend pass, `usage.ts` reads
`gatewayUsageTurns(slot)` into IDs `<slot>@<ts>:<name>:<direction>` and
`<slot>@<ts>:avoozl.credits`.

### D5. Retention, size and rebuild

Spans prune by trace, so each keeps its root; a trace is finished once its
root exists, aged by its newest `ended_at` (`started_at` if open).

### D6. The OTLP setting and the environment

`config.ts` returns the resolved setting, with header values kept in
`send.ts`'s closure; they come from the environment because the credentials
plugin serves only GitHub. `status` is `off`, `no-endpoint`,
`protocol`, `endpoint-not-allowed`, `bad-headers`, `missing-headers`, or
`ready` then `sending` or `backing-off`. In the tick's process a 5-second
`unref`'d timer registers or unregisters the exporter from machine config.
`validateTelemetry` (`src/app/settings/telemetry-config.ts`) sits beside
`validateServe`, `assertNoMachineKeys` covers `telemetry`, and
`telemetry.status` is `observe` with policy `notOnMcp`.

### D7. The trace

`trace_id` is the first 16 bytes of
`sha256("avoozl.trace\n" + repo + "\n" + spec + "\n" + taskId)`; a span ID
the first 8 of `sha256(instanceId + "\n" + key)`, the root's over
`"root:" + taskId`, so two machines each send a sibling root. Bodies use
decimal nanosecond strings and lowercase hex IDs, skip a span that is
unended or ends before it starts, and send `avoozl.model` only when a
stage's token points name one model. `avoozl.attempts` is the highest
`attempt` among the spans, or 1.

### D8. The allowlist

```js
const FIELDS = {
  span: ["key", "taskId", "repo", "spec", "stage", "role", "attempt",
    "harness", "source", "detail", "startedAt", "endedAt"],
  point: ["id", "name", "kind", "unit", "value", "at", "taskId", "repo",
    "spec", "stage", "role", "harness", "model", "attrs"],
  export: ["repo", "spec", "task.id", "stage", "role", "attempt", "harness",
    "model", "source", "outcome", "first_pass", "attempts", "direction",
    "scope", "kind", "event"],
};
```

Values are strings, booleans or finite numbers; role, harness and model
match `A-Za-z0-9._:/-`; callers pass `task.planId`, never a path; `detail`
passes the content rules.

### D9. Instruments

Each point is one data point. Histograms share bounds
`[30, 60, 120, 300, 600, 1800, 3600, 7200, 14400, 28800, 86400]` seconds, so
they sum across machines. Prometheus-style backends need a collector's
`deltatocumulative`, since cumulative totals would not survive a rebuild.

### D10. Queue, send and failure

A pass sends up to 20 items in one traces and one metrics request, retrying
after 1, 2, 4, 8 and 16 seconds plus up to 25 percent jitter, with `fetch`'s
`redirect: "manual"`. A timed-out request that arrived is sent twice.

### D11. Settings, CLI and status

`telemetry.status` rebuilds the endpoint from `URL` parts and `failure` from
the error's `code`. `telemetry.configure` writes only given keys, an empty
`endpoint` removing it. The Export step refuses a header entry holding `=`
or `:`, with no test span button, since the page's process may not run the
exporter; the page reads status on open and after a save, with no timer.

### D12. Security review

Private repository and spec names are exported, unhidden, since export needs
them. The exporter reads no response body and opens no socket.

### D13. Own recording API and hand-written exporter

The SDK cannot record for Avoozl: it exports only ended, immutable spans
while Flow rewrites and drops them, picks random IDs, aggregates away the
local task ID, and takes no timestamps. Its OTLP exporters would add about
13 packages, internal SDK shapes, and header, compression and retry rules
OT12 pins down. So `otlp.ts` and `send.ts` write OTLP/HTTP JSON.

### D14. Tests and the proof

Tests use a fake collector, an `http.createServer` on `127.0.0.1`, and no
real backend. Samples are in [docs/telemetry.md](../docs/telemetry.md).

## Tasks

### Phase 1: Recording API and local store

- [x] `ot-1` Store and setting (**PARALLEL**)
  - [x] `ot-1.1` Local tables and the SQLite exporter [OT2.1, OT2.2, OT2.6] (§D3)
    - Tests: a new database holds both tables empty; a span upserts by key and returns `false` on an equal repeat; a point ignores a repeat; a stage span's parent is set before its root exists
  - [x] `ot-1.2` The machine setting [OT4.1, OT4.3, OT5.1, OT5.2, OT5.4] (§D6)
    - Tests: `validateTelemetry` accepts `{"enabled": true}`, the four keys and `{}`, and refuses each OT5.4 breach and a non-object naming the key; OT5.1 and OT5.2 hold; with no key `readTelemetryConfig` returns `off`
- [x] `ot-1.3` The recording API and allowlist [OT1.1, OT1.2, OT1.3, OT1.4, OT1.5, OT1.6, OT9.1, OT9.3, OT9.4, OT13.1, OT13.2, OT13.4] (§D2, §D8)
  - Tests cover each criterion, including a spec name with a space or slash and a non-scalar; `finishTask` records D2's rows once, and a manual task as `done` with no `first_pass`

### Phase 2: Flow on the recording path

- [x] `ot-2.1` Every span writer calls the API [OT1.1, OT1.3, OT3.4] (§D4)
  - Every D4 writer calls `recordSpan`; Flow's pass calls `finishTask` once per task with a stage span here; Flow's span and timing tests pass seeded through the API
- [x] `ot-2.2` Usage and stop events as points [OT8.6, OT8.7, OT3.3] (§D4, §D9)
  - Tests: a turn row read twice records once; a point takes its span's stage or `unattributed`; a session with no usage call records none; a stop and resume give one `pulled` and one `resumed` point
- [x] `ot-2.3` Insights and Flow read the local tables [OT3.1, OT3.2] (§D4)
  - Flow's lead time, time per stage and first-pass tests pass on the table, seeded through the API
- [x] `ot-2.4` Retention and size cap [OT2.3, OT2.4, OT2.5, OT2.7] (§D5)
  - Tests with small caps cover each criterion; an old finished trace goes with its root and children

### Phase 3: OTLP exporter

- [x] `ot-3` Bodies and environment (**PARALLEL**)
  - [x] `ot-3.1` The environment and the endpoint check [OT6.1, OT6.2, OT6.3, OT6.4, OT6.5, OT6.6, OT12.1, OT12.5] (§D6)
    - Tests cover each criterion; the three loopback forms pass; `a=1,b=2` parses and a malformed pair is refused by name; `state.ts` makes the instance ID once, fresh after an unreadable file
  - [x] `ot-3.2` Trace and metric bodies [OT7.1, OT7.3, OT7.4, OT7.5, OT7.6, OT7.7, OT8.1, OT8.2, OT8.3, OT8.4, OT8.5] (§D7, §D9)
    - Tests cover each criterion: equal rebuilt bodies; equal trace IDs and different span IDs across instances; first-pass and reworked tasks differ only in `first_pass`; D9 bounds; `detail` never in a body
- [x] `ot-3.3` Queue, send and retry [OT10.2, OT10.3, OT10.4, OT10.5, OT10.6, OT10.8, OT12.2, OT12.3, OT12.4, OT12.6] (§D10)
  - Tests against the fake collector on fake timers cover each criterion: `503`, `429` with `Retry-After`, a reset and a timeout retry; `400` is rejected; `302` fails unfollowed; a 501st item drops the oldest; a canary header value never reaches the log
- [x] `ot-3.4` Register the exporter beside the tick [OT4.2, OT4.4, OT6.8, OT7.2, OT10.1, OT10.7] (§D6)
  - Tests: a fake harness gets no `OTEL_` name; on and off behave as OT4 says; a throwing or silent collector leaves a tick unchanged with no Needs you item or notification; the tick, workers, checks and landing import only the recording API

### Phase 4: Surfaces

- [x] `ot-4` Surfaces (**PARALLEL**)
  - [x] `ot-4.1` Operations and CLI [OT5.3, OT5.5, OT11.7, OT11.8] (§D6, §D11)
    - `src/app/ops/telemetry.ts` and three `src/app/commands/` entries; tests: `telemetry.configure` is refused over MCP and for an app token, no MCP tool names telemetry, `enable` keeps other keys, a valueless header gives `missing-headers`, and no prompt under `prompts/` or `.kiro/` names the setting
  - [x] `ot-4.2` The Telemetry box in Settings [OT11.1, OT11.2, OT11.3, OT11.4, OT11.5, OT11.6] (§D11)
    - UI tests cover each criterion; phone and desktop, light and dark screenshots are shown to the owner in chat

### Phase 5: Docs and proof

- [x] `ot-5.1` Docs [OT6.1, OT8.4, OT9.2, OT12.1, OT14.2] (§D5, §D12, §D13)
  - `docs/telemetry.md` opens with the setting and variables, then covers local records and retention, exports, never-sent data, transport, delta metrics, lost unsent items and example backends; `docs/README.md`, `docs/flow.md` and `docs/glossary.md` link or define it; docs link and JSON tests pass
- [x] `ot-5.2` Canary and credential tests [OT9.2, OT9.5, OT6.4, OT12.4] (§D8, §D12)
  - The OT9.5 tests pass with the state file searched too; a canary header value is absent from the log, state file, status, errors and every table
- [x] `ot-p1` Proof: a fake collector receives a scratch-repository task [OT4.1, OT3.1, OT7.2, OT8.1, OT10.1, OT11.2, OT2.6] (§D14)
  - `scripts/proofs/ot-p1.ts` makes a scratch repository with a bare remote, seeds a two-task spec as an approved plan, and lands both tasks by direct landing, with a scripted worker commit standing in for the harness, first with telemetry off and then with it enabled in a temporary machine config and `OTEL_EXPORTER_OTLP_ENDPOINT` set to a fake collector on `127.0.0.1`
  - With it off, the collector received nothing and `taskTiming` for each task reads from `telemetry_spans`
  - With it on, the collector received one trace for each task with a root and its stage spans, the metrics for both tasks, and no canary; the root's times equal the stored spans'
  - With the collector holding its reply open, a third task lands before the collector answers; after the collector answers `503`, `telemetry.status`, which `avoozl telemetry status` calls, says `backing-off` in the process that runs the exporter
  - `avoozl rebuild` on an empty database leaves both tables empty and the instance ID unchanged
  - A receipt under `docs/evidence/` records the run, written only after the checks pass
