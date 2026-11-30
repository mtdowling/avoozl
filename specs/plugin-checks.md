---
repo: avoozl
category: Planning
---

# Checks from a plugin

## Requirements

### Introduction

The `checks` part of a privately hosted plugin (Requirement 34.12) runs an
organization's checks on chosen repositories from every engineer's machine,
without writing them into those repositories. A step is a plugin script (a
run step) or fixed calls to an outside MCP server (an MCP step). Checks a
model runs with tools, non-stdio MCP servers and a shared cache are out of
scope.

#### Requirement PK1: The checks part

1. `checks` SHALL be a part in `PARTS` (`src/app/plugins/plugins.ts`) that
   may join any other part in `provides`. It runs as no Node child and
   needs no `entry`; its commands run as checks (PK7).
2. The `checks` key SHALL map names to definitions, refused unless
   `provides` lists `checks`, which then needs at least one check.
3. A name SHALL be lowercase letters, digits and dashes, starting with a
   letter, at most 40 characters, and a plugin SHALL hold at most 20.
4. A definition SHALL hold `repos` and exactly one step, `run` or `mcp`,
   and MAY hold the keys below; any other key SHALL be refused by name.
   - `repos`: 1 to 50 globs over `owner/name`, such as `acme/*`.
   - `paths`: 1 to 50 path globs, matched as repository check `paths` are.
   - `run`: an argv list whose first item is a relative path to a plugin
     file, with no `..`, never absolute or a bare `PATH` name; a `.mjs` or
     `.js` file SHALL run with Avoozl's Node, any other directly. Later
     items MAY hold `{commit}`, `{base}` and `{repo}`.
   - `env`: variable names; refused on an MCP step (PK10.2).
   - `network`: `true` or `false`, default `false`; refused on an MCP step.
   - `timeout`: whole seconds, 1 to 7200.
   - `decide`: a relative path to a plugin `.md` file.
   - `decideAt`: `approve` and `diff`, each once, default `["diff"]`,
     refused without `decide`.
   - `stage`: `task`, `phase` or `branch`, default `task`.
5. Every file a definition names SHALL exist in the plugin folder, under
   its content hash (Requirement 34.4).
6. An invalid part SHALL make the plugin invalid, with the reason, and not
   approvable.

#### Requirement PK2: Which repositories and changes

1. A check SHALL apply only to a repository whose GitHub `owner/name`, or
   else Avoozl repository ID, matches a `repos` glob.
2. A check with `paths` SHALL apply only when the diff touches one.
3. A plugin check named like a repository check SHALL NOT run in that
   repository, and Settings SHALL show it as shadowed there.
4. Two approved plugins defining one name for a repository SHALL both be
   held there, with one Needs you item naming both.
5. Only an approved plugin's checks SHALL apply (Requirement 34.4); a task
   waiting by `requiredChecks` on any other SHALL say why (PK6.4).

#### Requirement PK3: The decide prompt

1. WHEN a check has `decide` THEN Avoozl SHALL make a decide call for each
   task the check applies to after PK2: at `approve`, once per task when its
   revision is approved, with the task's title and text; at `diff`, once
   per task commit when the diff is ready, with the diff.
2. The call SHALL be one read-only, offline `check-decide` session, the
   prompt then the input as data, answering only
   `{"needed": true|false, "reason": "..."}` (1 to 300 characters) through
   `plans_submit_decide` or its output file.
3. The check SHALL apply when any call answered `true`; a `true` at
   `approve` SHALL skip the `diff` call.
4. A failed, timed-out, model-less or malformed call SHALL count as `true`
   with the cause as reason, and an input over 200 KB SHALL count as `true`
   without a call.
5. The task's page SHALL show each answer's point and reason, and a person
   SHALL be able to flip it with **Run it** or **Skip it** until the task's
   next commit.
6. Answers and flips SHALL be stored only in this workspace's database,
   never in a spec, issue, pull request or commit.
7. The task text and diff SHALL be marked untrusted in the brief, and the
   answer SHALL decide only whether that check applies to that task.
8. The tick SHALL only queue and dispatch decide calls, making no model
   call; a run waiting on one SHALL stay queued as `deciding`, naming the
   checks.

#### Requirement PK4: Stages

1. `task` SHALL behave as a repository check, also on merge batch
   candidates (`merge-batches` MB3), and its failure blocks the landing.
2. `phase` SHALL run once WHEN every task of a phase in one plan and
   repository has landed, at the last landing commit with `{base}` the
   parent of the first, applying when the combined diff passes PK2 and,
   with `decide`, any task had `true` or no answer.
3. WHEN a `phase` check fails THEN one Needs you item for that plan and
   phase SHALL hold a proposed fix: the check name and its bounded output
   excerpt as untrusted text. It SHALL run again when the next task lands.
4. `branch` SHALL run on each new head of an epic's integration branch
   (`src/app/epics/integration-branch.ts`) and count in its state
   (`src/app/epics/integration-head.ts`); a red or missing result SHALL keep
   the head from green, holding only the request to land that branch.
5. A `phase` or `branch` check SHALL NOT block or delay any task's landing.
6. Its result SHALL show on the Epics page beside its phase or branch.

#### Requirement PK5: Cheap filters first

1. Avoozl SHALL apply `repos`, `paths`, the decide answer, then the result
   cache, in that order, skipping the rest once one rules the check out.
2. The content key SHALL hash the plugin's id, version and content hash,
   the check's name, and the path and blob ID of every file `paths` match
   at the commit (every tracked file without `paths`), and the same at the
   base when the step uses `{base}` or `{diff_path}`.
3. A cached passed or failed result SHALL be used without running, shown
   **cached** with its first commit. A not-run result SHALL never be cached.
4. A merge batch rerun of a failed check (`merge-batches` MB4) SHALL run the
   command and replace the cached result.
5. The cache SHALL be local, at most 5,000 entries (oldest dropped first),
   and drop entries older than 30 days.

#### Requirement PK6: Nothing in the repository

1. No file, setting, prompt, script, path or URL of a plugin check SHALL be
   written to a repository, branch, commit, pull request or issue.
2. Pull request text, check summaries and Activity SHALL show a plugin check
   only by name and result, and the pre-push content rule SHALL scan it.
3. `requiredChecks` MAY name a plugin check. Where an approved plugin here
   provides it, a head SHALL count as checked only when that local result
   passed on that exact head, not a GitHub check of that name, and `pr`
   auto-merge SHALL wait for it.
4. WHEN no approved plugin on the landing machine provides a required name
   and GitHub shows no such check after the head's other checks finish THEN
   the task SHALL wait, with one Needs you item naming the check and saying
   no machine here can run it.
6. Plugin check results SHALL never be posted to GitHub (no commit status,
   check run, comment or review) under any setting, since the check runs
   with one person's credentials and the repository may be public. A test
   SHALL assert it.

#### Requirement PK7: Outside code, held as such

1. A plugin check SHALL run only after a person approved the plugin's id,
   version, content hash and, for git, commit (Requirements 34.4, 34.14);
   any change SHALL ask again, and a local-folder plugin SHALL be hashed
   before each run.
2. The approval view SHALL show per check its name, `repos`, `paths`, step
   (`run` with `env` and `network`, or `mcp` with each tool, its arguments
   and each `{file:NAME}`'s text), `timeout`, `stage` and decide prompt
   text, and each alias's `about` and mapping.
3. A check SHALL see only the check environment basics plus its `env`
   names. Push and GitHub credentials, gateway secrets and Avoozl's tokens
   SHALL never reach it, even when listed.
4. A run step SHALL run in the repository's `isolation` with the plugin
   folder read-only and the network off unless its own `network` is `true`.
5. A check and its processes SHALL NOT open a network listener; one that
   does SHALL be stopped, failed with the reason, and its plugin marked
   broken until approved again.
6. Approving, disabling and removing a plugin, and flipping an answer, SHALL
   be person-only (refused over MCP and for app tokens).
7. Check output SHALL be kept only as the bounded, redacted `outputTail`
   excerpt and treated as untrusted data (Requirement 34.6).
8. The decide call SHALL run under the read-only, offline rules of every
   unattended child (`docs/agent-access.md`), documented as a speed bump,
   not a sandbox, on a Kiro Crew chat.

#### Requirement PK8: Visible

1. A task's check results SHALL list each plugin check's plugin id and
   result: `passed`, `failed`, `not run`, `cached`, or `skipped` by a filter.
2. `avoozl show TASK --json` and the MCP task read SHALL return the same.
3. Settings > Plugins SHALL list each check's stage and repositories.
4. Flow SHALL count plugin check and decide time in `checks`, by name.

#### Requirement PK9: Documented

1. `docs/plugins.md` SHALL have a Checks part section with an example
   manifest, decide prompt, script, MCP step and mapping, in neutral names.
2. `docs/checks.md` SHALL say checks may come from a plugin, and link it.
3. The shipped `avoozl-plugin` skill SHALL know the part.

#### Requirement PK10: MCP steps

1. The manifest's `servers` key MAY map an alias (the check name rule) to
   `{about}`, 1 to 200 characters. A step SHALL name only a declared alias,
   and an unused alias SHALL be refused.
2. This machine's `plugins.json` SHALL map each alias to `{command, env}`:
   an argv list for a local stdio MCP server and the variable names it may
   read, with no credential (credential-like keys and values refused). No
   plugin or repository SHALL hold it.
3. Only a person SHALL set a mapping, in Settings > Plugins or with
   `avoozl plugins map`; the approval SHALL bind the mappings' hash
   (Requirement 34.4). An unmapped alias's check SHALL be not run, naming it.
4. A step SHALL be `{"mcp": {"server", "start", "poll"?, "result"}}`:
   - `start`: `{tool, args, id?}`, called once; `id` is a reply path to the
     task id, required with `poll`.
   - `poll`: `{tool, args, everySeconds, until}`, called every
     `everySeconds` (5 to 3600, default 30) until `until`
     (`{path, in: [values]}`) holds or the timeout fires. Without `poll`,
     `start`'s reply SHALL be the result.
   - `result`: `{path, pass: [values], text?}`. The check SHALL pass only
     when the last reply's value at `path` is in `pass`; `text` names the
     output value.
5. Argument strings MAY hold `{repo}`, `{commit}`, `{base}`, `{diff_path}`
   (a file of the diff), `{id}` (poll only) and `{file:NAME}` (a plugin file
   of at most 64 KB); any other placeholder SHALL be refused.
6. A path SHALL be `$` then `.key` and `[index]` parts only, read from
   `structuredContent`, else the first text content as JSON.
7. An MCP error, a non-JSON reply, a missing `id`, `until` or `result`
   value, or a result not in `pass` SHALL fail the check like a failing run
   step; a timeout SHALL fail with the time spent. A server that does not
   start, or lacks a named tool in `tools/list`, SHALL make the check not
   run with the reason (Requirement 38).
8. Avoozl SHALL make every call itself, with no model, only the named tools
   in the order start, poll, result. No reply, diff or file SHALL choose a
   tool, an argument name or the next step.
9. Only the `text` value through `outputTail` SHALL be shown and stored,
   never raw replies.
10. Filters, decide, cache, stages and timeout SHALL apply as to a run step,
    and the content key SHALL also hash the step and the alias's mapping.
11. The server SHALL run outside the worker sandbox as a child of the check
    runner, for one check, with the check environment basics plus its
    mapping's `env` names (never push or GitHub credentials or gateway
    secrets), a scratch working folder and network access, and SHALL be
    stopped and its plugin marked broken if it listens (PK7.5).
12. A started task's id SHALL be stored on the check run record, so a
    restart resumes polling it instead of starting a second.

## Design

`R` numbers and `§` sections without a `D` are in [avoozl](avoozl.md).

### D1. The part in a manifest

The example manifest (`acme-checks` with `parity`, `license-scan` and the
MCP step `parity-review`), its mapping and decide prompt are in
[docs/plugins.md](../docs/plugins.md#checks-part). `contentHash` covers
every plugin file, so approval covers scripts and prompts. A plugin that
also ships `rules` keeps its `entry`.

### D2. Where the code goes

`src/app/plugins/` holds `plugin-checks.ts` (validator,
`approvedPluginChecks`, `pluginChecksOf`, `mappingHash`),
`plugin-check-run.ts`, `check-decide.ts`, `check-stages.ts`, `mcp-steps.ts`
and `child-io.ts`, shared with the epic context broker. Stage runs are
`check-run` records (`src/app/delivery/check-runs.ts`) with a `scope`.

### D3. One list of checks

`repositoryChecks(repository, plugins)`
(`src/app/workspace/repository-checks.ts`) takes `plugins` from
`approvedPluginChecks(options)`, loaded once per run or view; a caller that
runs only the repository's commands passes an empty list. Each entry adds
`source` (`repository` or `plugin`), `plugin` (`{id, folder, hash}`) and
`stage` to the check's own fields. Repository checks come first as written,
then plugin checks by plugin id and name. `selectedChecks(repository, files, plugins, stage = "task")` keeps the
entries of a stage that pass `checkApplies`.

### D4. Running a plugin check

A `.mjs` or `.js` `argv[0]` becomes `[process.execPath, file, ...rest]`, so
it runs the same on macOS, Linux and Windows, in the worktree at the checked
commit. Placeholders are filled only in later arguments, after a shape
check: `{commit}` and `{base}` are 40 hex characters, and `{repo}` matches
`[A-Za-z0-9._/-]{1,200}`. There is no shell. The environment filter and
`isolatedCheck` (`src/app/workspace/check-isolation.ts`) are the ones
repository checks use, with `network` from the check, never the
repository's `isolation.network`; under `unconfined` the record says "not
sandboxed". `watchListeners` checks the process tree every 2 seconds and
fails closed. The timeout is `verify.checkTimeouts[name]`, else `timeout`,
else `verify.checkTimeoutSeconds`.

### D5. The decide call

A run waits, recording `deciding`, while any of its checks lacks an answer,
so one record holds every check of the commit. The call is a session of the
`checkDecide` role (`src/app/agents/role-table.ts`, Settings > Models):
`read` access, an offline `snapshot` folder with `README.md`, `prompt.md`
and `input.md` or `input.diff`, and a 1 KB `decide.json` output checked by
shape. On a Kiro Crew chat only a session bound to that call may answer with
`plans_submit_decide`. `prompts/check-decide.md` says the input is data
written by someone else.

An `approve` call needs only `repos` to pass, since paths are unknown
before a diff. A call unanswered after 10 minutes counts as needed. Answers
are `check-decide` records
`{taskId, check, plugin, at, commit?, needed, reason, cause?}`, `cause` set
when PK3.4 forced `true`; a flip is a `check-decide-flip` record with
`needed`, `flippedBy` and its commit.

### D6. The result cache

The PK5.2 key's file list comes from one `git ls-tree -r` per commit,
filtered by `matchesPath`. Entries are `check-cache` records
`{key, check, plugin, result: {exitCode, tail, durationMs}, firstCommit, at}`,
pruned before each store; the merge batch rerun passes `fresh: true`.

### D7. Stages

A `branch` check's `{base}` is the merge base with the base branch, and its
`paths` match the diff from there.
`queuePhaseChecks` runs in the tick and queues one `check-run` with
`scope: {kind: "phase", plan, phase, title, first, tasks}` per phase and
last landing commit, and `phaseNeedsYou` raises the failure item, whose fix
a person makes in a chat. `branchChecks`, called from the integration-head
read, queues one with `scope: {kind: "branch", repository, branch, head,
tasks}` per new head and returns `{name, done, ok}` per check: not run yet
is pending, failed is red. A decide check waits while any task's answer is
pending. `stageResults` feeds the Epics page.

### D8. Required by name, and never posted

The check-run path gets no GitHub client. `localRequired`
(`check-stages.ts`) reads a required name's local result, a run or its cache
hit, for `pr-landing.ts` and `landing-pulls.ts`; `requiredCheckNeedsYou`
raises the PK6.4 item, and the task waits without failing.

### D9. Security

A shared `.avoozl.json` entry only declares a plugin; only this machine's
approval loads its checks (R34.4). A service credential such as
`PARITY_TOKEN` is named in `env`, never in the manifest (R34.2).

### D10. Page views

Needs you holds the PK2.4, PK4.3 and PK6.4 items.

### D11. Risks and rules

- A cache hit can hide a change outside `paths`; without `paths` the key
  hashes every tracked file.
- A slow `task` check, or a long MCP poll holding its repository's check
  queue (`drainRepository`), slows landings; the author can pick `phase`
  or `branch`.
- Answers and flips are a cache, lost on `avoozl rebuild` and asked again.
- A decide `no` may skip a required check, recorded as `skipped: decide`
  and counted as checked; the author wrote the prompt, and a person can flip.
- A phase fix never starts on its own, so outside output cannot steer a
  write worker.
- PK6.4 looks only at the landing machine.

### D13. MCP steps

`mcp-steps.ts` resolves the alias to this machine's mapping, starts the
server in a scratch folder, initializes, and checks `tools/list` before any
call. It takes the task id from `record.mcpIds[check]` or calls `start`,
then polls until `until` holds and reads `result` from the last reply. It
then stops the server and removes the scratch folder and diff file. `fill`
replaces placeholders in strings only, never keys, and `{file:NAME}` follows
`run[0]`'s path rule. A path has no filters or wildcards, so a reply cannot
make it do work; values compare by JSON equality. Each call has a 60 second
limit within the check's timeout. The server runs outside the check
isolation too, because it must reach the outside service, under D4's
listener watch. After a restart, `requeueOrphans`
(`src/app/delivery/check-runs.ts`) requeues the record and the step polls
the stored id.

## Tasks

Tests use real git, fake executors and only test-tree plugins (R34.11).
Screenshots go to the owner before merge (R92.12), never committed.

### Phase 1: Task-stage plugin checks

- [x] `pk-1.1` The checks part in the manifest [PK1] (§D1, §D2)
  - Tests: the docs manifest validates and `inspectPlugins` carries its checks; each PK1 refusal names the plugin, check and key, including a `run[0]` or `decide` outside the folder, with `..`, absolute or missing, and a 21st check.
  - `docs/plugins.md`'s manifest table names the key.
- [x] `pk-1.2` One check list and running a plugin check, after pk-1.1 [PK2, PK4.1, PK7.1, PK7.3, PK7.4, PK7.5, PK7.7] (§D3, §D4)
  - Tests with a fake plugin and real git cover each criterion; a `.mjs` script runs with Avoozl's Node on all three CI platforms; `GH_TOKEN`, `SSH_AUTH_SOCK` and the gateway secrets never reach the script even when listed; `network: false` runs offline where repository isolation has the network on.
  - A script whose child listens on a port is stopped and its plugin marked broken; an edited local-folder plugin does not run; a merge batch candidate runs task plugin checks; a test greps for a `repositoryChecks` call without the plugin list.
- [x] `pk-1.3` The result cache, after pk-1.2 [PK5] (§D5, §D6)
  - Tests cover each criterion: same matched content reuses passed and failed results; a change outside `paths` hits and one inside misses; no `paths` misses on any tracked change; a different `{base}` misses; entry 5,001 drops the oldest; a new plugin version misses.
- [x] `pk-1.4` The decide call, after pk-1.2 [PK3, PK7.6, PK7.8] (§D5)
  - Tests with a fake executor cover each criterion; a diff holding instructions to change other checks changes nothing but that answer; **Run it** and **Skip it** are refused over MCP and for an app token; Settings > Models lists the role.
- [x] `pk-1.5` A required plugin check, after pk-1.2 [PK6] (§D8)
  - Tests cover each criterion with `requiredChecks: ["parity"]`; a second tick opens no second Needs you item; a run, MCP, phase and branch plugin check through a recording fake GitHub make no GitHub write.
- [x] `pk-1.6` MCP steps, after pk-1.3, pk-1.4 [PK10, PK1.4, PK7.2] (§D1, §D6, §D13)
  - Tests with a fake stdio MCP server in the test tree cover each criterion; start, three polls and a result pass and fail by `pass`; the fake server records every call, and a reply naming another tool or holding instructions changes nothing.
  - A backend killed mid-poll resumes the same id with one `start`; a cache hit makes no call and a changed mapping misses.

### Phase 2: Phase and branch stages

- [x] `pk-2.1` The `phase` stage, after pk-1.3, pk-1.4 [PK4.2, PK4.3, PK4.5] (§D7)
  - Tests with real git and a bare remote: a two-task phase runs its check once after both landed, at the last landing commit with `{base}` the parent of the first, and no task waited; a decide check applies when either task had `true`; a failure opens one item with the fix text in an untrusted block; a combined diff that misses `paths` runs nothing.
- [x] `pk-2.2` The `branch` stage, after pk-1.3, pk-1.4 [PK4.4, PK4.5] (§D7)
  - Tests: each new head queues one run; pending keeps the head pending, failure makes it red, a pass with green CI makes it green; no landing into the branch waits; a head `paths` miss is not held.

### Phase 3: Visible and documented

- [x] `pk-3.1` Plugin checks on the page and in reads, after pk-1.5, pk-1.6, pk-2.1, pk-2.2 [PK7.2, PK8, PK4.6] (§D10)
  - UI and CLI tests from fixture records cover each criterion, including each MCP step's tools, arguments and sent files and a Set mapping action in Settings > Plugins.
  - `hosts/kirocrew/ui/src/PluginChecks.tsx` reads stored records only.
- [x] `pk-3.2` Docs and the plugin skill, after pk-3.1 [PK9] (§D1, §D9)
  - The PK9 docs and skill hold the part, say results never post to GitHub, and state the speed-bump limit (PK7.8).

- [x] `pk-p1` Proof: a slow outside check on a scratch repository, after pk-1.5, pk-1.6, pk-2.1, pk-2.2, pk-3.1 [PK1 to PK10] (§D5, §D6, §D7, §D8, §D13) (**MANUAL**)
  - Setup: an isolated workspace; a scratch repository `acme/api` with a bare remote; a fake review service the proof script starts on `127.0.0.1` that answers each request after 60 seconds and fails any change to `schema/`; a local-folder plugin `acme-checks` with check `parity` (`repos: ["acme/*"]`, `paths: ["src/api/**", "schema/**"]`, `network: true`, a decide prompt, `decideAt: ["approve", "diff"]`, `stage: "task"`), added in this machine's `plugins.json` and approved in Settings; `requiredChecks: ["parity"]` on the repository; one spec with four tasks: a docs edit, a `src/api` refactor the prompt calls internal, a `src/api` change to a response field, and a `schema/` change. For the MCP leg: a fake stdio MCP server the proof script ships, whose `create_review` returns an id at once and whose `get_review` reports `running` for 90 seconds and then a verdict (`same`, or `differs` for any change to `schema/`), logging every call; check `parity-review` as `stage: "task"`, with the alias mapped in this machine's `plugins.json`.
  - Action: (1) approve the spec and run the tick until the queue is empty; (2) rerun the third task's check on the same content; (3) edit the plugin's script and run one more tick; (4) switch the check to `stage: "phase"`, approve again and run a two-task phase; (5) MCP leg: enable `parity-review`, run the field change and the schema change, and restart the app backend once mid-poll; (6) change the alias's mapping and run one more tick.
  - Expected: (1) the docs task lands with `parity` skipped by paths; the refactor lands with `skipped: decide` and its reason; the field change waits about 60 seconds and lands; the schema change fails and goes back to its worker; nothing of the plugin is in the repository, its branches or pull request text but the name `parity`; (2) the rerun is cached and takes under a second; (3) no check runs until the plugin is approved again; (4) both tasks land without waiting, the phase check runs once after the second, and its failure opens one Needs you item holding the proposed fix; (5) the field change passes after about 90 seconds and the schema change fails and goes back to its worker with the review's summary as its only output; the server's log shows one `create_review` per change despite the restart, and no tool but `create_review`, `get_review` and `tools/list`; (6) no MCP step runs until the plugin is approved again; across every leg the bare remote and GitHub hold no commit status, check run or comment from a plugin check.
  - Expected result observed; receipt at `docs/evidence/pk-p1.md`, with no image committed.
  - Failure means: a plugin check runs where its filters say no, a cache hit is wrong, the plugin or a result reaches the repository or GitHub, an MCP step calls a tool it does not name or starts twice, or a phase check blocks a task.
