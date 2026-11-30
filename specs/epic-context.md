---
repo: avoozl
category: Planning
---

# Epic context for the owner's own work

## Requirements

### Introduction

**Epic context** is the extra skills, read folders and MCP servers Avoozl
gives a worker session doing the person's own approved spec work. Two
machine-only sources supply it: an `epicContext` block in this machine's
config, and the plugin part `context` from this machine's `plugins.json`.
Nothing in a spec, issue, pull request or repository file can turn it on.

It builds on [avoozl](avoozl.md) Requirements 114 (approvals are commits),
40 (content rules) and 34 (plugin approval by hash),
[plugin-credentials](plugin-credentials.md) PC2 (machine-only parts) and
[plugin-checks](plugin-checks.md) PK10 (MCP servers by alias, mapped with
environment variable names). Workers get no GitHub token (PC6), and context
is never a shared hosted service.

#### Requirement EC1: The two tests

1. A session SHALL get epic context only WHEN both tests pass for its task
   when it starts or resumes:
   - **approved**: the task is in the `tasks.md` of a spec revision approved
     on the specs branch. An intake task (ID starting `intake-`), and any
     task made outside a spec, SHALL fail.
   - **approver**: the approving commit is by an allowed approver, read with
     `approvalCommits` and `approverCheck` (`src/app/git/git-approvals.ts`).
2. WHEN either test fails THEN the session SHALL start with its normal
   sandbox, exactly as with no context source.
3. A test that cannot be read (a git error) SHALL count as failed.
4. The tests SHALL read only Avoozl's records and git. No `tasks.md` fact,
   no text in a spec, issue, pull request or comment, and no repository file
   SHALL change the result.
5. `tasks.md` SHALL have no fact for epic context; a test SHALL check that
   lint refuses `$context` and `$epicContext`.
6. The tests SHALL run again on every resume; a resume that fails one SHALL
   get its normal sandbox, and Activity SHALL name the failing test.
7. A message from a login that does not count under the repository's
   `allowedActors` and `minimumPermission` SHALL NOT reach a session that
   holds epic context. A queued message names its author in `from`. Avoozl
   SHALL stop such a session and start the follow-up as a new session with
   its normal sandbox and no epic context.

#### Requirement EC2: The machine block

1. This machine's `config.json` SHALL accept
   `epicContext: {repos, reads?, mcp?, contentSets?}`, refusing other keys
   by name:
   - `repos` (required): 1 to 50 `owner/name` or `owner/*` names, compared
     without case, or registered repository IDs.
   - `reads`: up to 20 folders, absolute or under `~/`.
   - `mcp`: up to 10 servers by alias (PK10's rule), each
     `{about, command, env?}`: `about` 1 to 200 characters, `command` an
     argv list, `env` the variable names the server may read.
   - `contentSets`: up to 20 content rule set IDs (EC9.3).
2. `.avoozl.json` and a layered workspace config SHALL refuse
   `epicContext`, naming the file and key.
3. Only a person SHALL change it, in Settings > Epic context or with
   `avoozl context set`; MCP tools and agent sessions SHALL be refused.
4. The block SHALL hold no credential value; a credential-like key or
   `command` item SHALL be refused.

#### Requirement EC3: The context plugin part

1. `context` SHALL be a data part in `PARTS` (`src/app/plugins/plugins.ts`);
   a plugin of only data parts SHALL have no `entry`.
2. A manifest SHALL hold
   `context: {repos, skills?, reads?, ask?, mcp?, contentSets?}` only when
   `provides` lists it, refusing other keys by name:
   - `repos`: as EC2.1, required.
   - `skills`: a plugin folder of up to 20 folders, each with one `SKILL.md`
     of at most 64 KB whose front matter has `name` (the folder name) and
     `description` (1 to 300 characters).
   - `reads`: up to 20 `{id, about, path}`; `path` MAY hold `{ask:NAME}`
     and SHALL be absolute or under `~/` once filled.
   - `ask`: `NAME` to a question of 1 to 200 characters. Every
     `{ask:NAME}` SHALL name a key, and every key SHALL be used.
   - `mcp`: a plugin `.json` file (default `mcp/servers.json`) mapping each
     alias to `{about, command}`, `command` an argv list starting with a
     program name or a path inside the plugin, with no `env` or credential.
   - `contentSets`: content rule set IDs (EC9.3).
3. A `context` part SHALL count only from a plugin declared in this
   machine's `plugins.json` and approved here. One `.avoozl.json` declares
   SHALL be ignored, shown as "context ignored: declared in .avoozl.json" in
   Settings > Plugins, and its other parts SHALL still work.
4. A `command` that is one shell string SHALL be refused.

#### Requirement EC4: Approving a context part

1. The approval view, the Add plugin preview and the Settings > Plugins row
   SHALL list `repos`; each skill's name, description and `SKILL.md` hash;
   each read's `about` and path as written and as filled; each ask and
   answer; each alias's `about`, `command` and mapping; and `contentSets`.
2. Each `ask` SHALL be answered once on this machine, in Settings > Plugins
   or `avoozl plugins answer ID NAME VALUE`, and stored in `plugins.json`.
   Until all are answered the part SHALL give nothing, and one Needs you
   item SHALL name the plugin and the open questions.
3. Each alias SHALL get this machine's mapping in `plugins.json`, as PK10
   holds it: `{env, command?}`, the variable names and an optional
   replacement `command`, with no credential value. Until all are mapped the
   part SHALL give nothing. A server's own sign-in (its token file) SHALL
   stay its own.
4. The approval SHALL bind the content hash, the answers and the mappings;
   WHEN any changes THEN the part SHALL give nothing until approved again.
5. Answering, mapping and approving SHALL be person-only.

#### Requirement EC5: What a session gets

1. A passing session's context SHALL be the union of every source whose
   `repos` names the task's repository. A repository with no GitHub remote
   SHALL match only by its registered ID.
2. An MCP alias two sources give SHALL be given by neither, with one Needs
   you item naming both. Reads and skills SHALL merge without repeats.
3. A read SHALL be left out, with its reason, when it is, holds or is inside
   a sandbox-denied path (`sandboxSecretPaths`,
   `src/app/executors/sandbox.ts`), Avoozl's config or state folder, or the
   home folder itself.
4. A read missing at session start SHALL be left out and named in the
   session record.
5. Only the `worker` role SHALL get epic context (D11.2).

#### Requirement EC6: Reads and skills in a process session

1. Each read SHALL be added read-only.
2. Avoozl SHALL copy each approved skill folder into a session context
   folder outside the task folder after checking each file's hash against
   the approval, and add it read-only. A skill with a changed file SHALL be
   left out.
3. The brief SHALL list each skill's name, description and `SKILL.md` path,
   each read's `about` and path, and each MCP alias, under an "Epic context"
   heading that says this is the person's epic context, and tell the worker
   to read a skill before work it covers.
4. The session context folder SHALL be removed when the session ends.

#### Requirement EC7: MCP servers through a relay

1. A harness definition MAY hold `context.mcp`: argv added to `start` and
   `resume` that loads one MCP config file, `{context_mcp}`. A harness
   without it SHALL get no MCP servers, and the session record SHALL say so.
2. Avoozl SHALL write `{context_mcp}` with one stdio server per alias, each
   Avoozl's MCP relay with the session's socket, token and alias, and no
   environment value.
3. The relay SHALL connect to a Unix socket in its own `0700` folder. A
   broker Avoozl starts per session, outside the sandbox, SHALL check the
   token and alias, start the real server and pipe the two.
4. The real server SHALL run outside every sandbox with the check
   environment basics plus its mapping's `env` names, in a scratch folder,
   as PK10 runs a check's server. One that opens a network listener SHALL be
   stopped and its plugin marked broken (PK7.5).
5. Each server SHALL stop when its session ends. Activity SHALL record each
   tool call's alias, tool name, time, bytes and error, never arguments or
   replies.
6. MCP replies SHALL be untrusted data (Requirement 34).

#### Requirement EC8: Kiro Crew chat workers

1. A passing `kirocrew` worker SHALL get the skills and reads in its brief
   (EC6.3) and no MCP servers; the task row SHALL say "Epic context (brief
   only)".
2. The docs SHALL say plainly that a chat runs as the person, outside
   Avoozl's sandbox, so the tests decide only what Avoozl tells it, not what
   it can reach, and Avoozl can neither add an MCP server to one chat nor
   hold it to the listed folders.
3. A failing chat worker's brief SHALL have no epic context section.

#### Requirement EC9: Visible, and kept out of what leaves the machine

1. A task whose last session got epic context SHALL show an **Epic
   context** chip on its row and drawer, naming the sources.
2. At each start and resume where a source names the task's repository,
   Activity SHALL record each test with its result and reason, and the
   skill names, read IDs and aliases given and left out, never a read's
   contents, an MCP argument or an environment value.
3. The context brief SHALL pass the repository's content rules plus every
   giving source's `contentSets` at `brief`, and the task's diff and GitHub
   writes SHALL pass those sets at `diff` and `github`. A blocked brief
   SHALL give no context.
4. Settings > Epic context SHALL show this machine's context as a form
   (repos, folders to read, tools, content rule sets), each machine
   plugin's part read-only with its state, and the last ten context
   sessions with their tests. The form SHALL check each field before Save,
   show each problem by its field, and refuse a folder missing here.
5. `avoozl show TASK --json` and the MCP task read SHALL return the last
   session's tests and what was given, without any read's contents.

#### Requirement EC10: Security

1. The design SHALL state each threat and what stops it (D8).
2. Each stop SHALL have a test.
3. A session without epic context SHALL have the same sandbox, brief and
   harness argv, byte for byte, as one with no context source, checked by a
   test.

#### Requirement EC11: Tests, the live proof and the docs

1. Unit tests SHALL check each EC1 test failing alone, each EC2 and EC3
   refusal, the approval hash binding, the merge and alias conflict, each
   read refusal, the relay's socket and stop, and EC10.3.
2. A live proof (ec-p1) on scratch repositories with a fake MCP server SHALL
   show context given to an approved spec task and withheld from an intake
   task and a repository that tries to turn it on.
3. `docs/plugins.md` SHALL have a Context part section, and
   `docs/epic-context.md` SHALL describe the tests, the machine block, the
   relay, the Kiro Crew limits and the threats; the shipped `avoozl-plugin`
   skill SHALL know the part.
4. Examples SHALL use only `acme/*`, `research` and `team-context`.

## Design

`epicContextGate` decides, `sessionContext` gathers and `processContext`
adds the result to the start, all in `src/app/workers/epic-context.ts`.
Sample config is in [docs/epic-context.md](../docs/epic-context.md) and
[docs/plugins.md](../docs/plugins.md).

### D2. The two tests

`epicContextGate(store, {taskId}, deps)` returns `given` and a `tests` list
of `{name, passed, why?}`.

| Test | Reads | Passes when |
| --- | --- | --- |
| `approved` | the task's plan row and its approval receipt's hash; the task ID | the plan is `approved`, the revision with that hash is on the specs branch (`approvalBase`), the task ID is in that revision's `tasks.md`, and the ID does not start with `intake-` |
| `approver` | the approval commit found by `approvalCommits(root, {ref, specs: [spec]})` | `approverOf(root)` allows that commit's author |

Every test runs even after one fails, so Activity names them all. Approval
commits are cached per checkout, spec and hash, so a resume costs no git
log.

#### Comments after the start

The send path in `src/app/executors/process.ts` reads a message's
`from: {login}` with `authorCounts`, as the review gate does. For an author
who does not count, the follow-up's request says `epicContext: false`,
whatever the tests say, and Activity records an `epic-context.comment` row.

### D3. The machine block

`validateEpicContext` (`src/app/context/epic-context-config.ts`, with field
checks in `context-shape.ts`) runs from `src/app/settings/host-config.ts`;
`src/host-config.schema.json` holds the schema, and `assertNoMachineKeys`
(`src/app/landing/landing-config.ts`) refuses the key elsewhere. The
operation `context.machine.set` (`src/app/ops/context.ts`) checks read
folders exist. The CLI is `avoozl context set --json '{...}'`, `--remove`
and `avoozl context show` (`src/app/commands/context.ts`).

### D4. The context part

`validateManifest` reads the part with `readContextPart`
(`src/app/context/plugin-context.ts`). A `command` path is resolved against
the plugin folder and must stay inside it; a program name is looked up on
`PATH` at server start. Each skill file is hashed at validation so the
session copy can be checked, and a link inside a skill folder is refused.
`contextSources(options)` returns the approved machine plugins with every
ask answered and alias mapped.

### D5. Approval, asks and mappings

In `plugins.json`, answers live under `context` by plugin, and mappings
under `mcp` by plugin and alias, PK10's store. `contextHash(settings, id)`
is the SHA-256 of the canonical answers and mappings, bound beside the
content hash; a mismatch reads as `changed`. `contextView` feeds the EC4.1
lists and the state: approved, needs answers, needs mapping, ignored, or
the plugin's own.

### D6. A process session

`sessionContext(sources, repository, places)` returns
`{sources, reads, skills, servers, contentSets, left, conflicts}`, and
`contextNeedsYou` raises the Needs you rows. Reads join `readable`. Skills
are copied, after the hash check, into a fresh `avoozl-context-*` folder
under the temp folder with mode `0444`, which joins `readable` and which the
supervisor removes when the child exits.

#### MCP relay

The relay (`src/app/executors/context-relay.ts`) connects to `mcp.sock` in
its own folder under the temp folder, sends the token and alias, then pipes
its standard streams. The broker (`src/app/executors/context-broker.ts`, run
by `context-broker-main.ts`) is a detached process per session that the
supervisor starts, because the tick exits long before the child does. It
reads only each request's method and tool name and each reply's size and
error, appending one line per call to `context-calls.jsonl`, which becomes
`epic-context.call` Activity rows.

A server the harness CLI started would run in the CLI's sandbox, where the
worker's tools could read its sign-in. The harness `context` key
(`src/app/executors/harness-definitions.ts`) passes the `start` argv checks,
and only the supervisor fills `{context_mcp}`.

### D7. Kiro Crew chat workers

`chatBrief` runs the same gate before the start request is stored. A chat
gets no MCP server because Kiro Crew has no per-chat MCP setting.

### D8. Security review

| Threat | What stops it | Test |
| --- | --- | --- |
| A repository file turns context on (`.avoozl.json` `epicContext`, a repository-declared `context` plugin, a `$context` fact) | `epicContext` is read only from `config.json`; a repo-declared part is ignored; lint refuses unknown facts | EC2.2, EC3.3, EC1.5 |
| A spec's text, an issue or a pull request asks for context | The gate reads no prose (EC1.4) | a spec whose text asks for it gets none |
| A stranger's issue or pull request reaches a context session | `approved` fails for intake tasks; a comment that does not count is never sent to a context session (EC1.7) | each alone |
| An edit to an approved spec | a new revision needs a new approval commit by an approver; the old approval does not match the new hash | `approved` fails on a task added after approval |
| A non-approver's commit on main | `approverCheck` refuses its author | `approver` fails |
| A plugin widens access in an update | a new content hash, answer or mapping needs approval again (EC4.4) | a changed plugin gives nothing |
| A plugin reads a secret folder | reads inside `sandboxSecretPaths`, Avoozl's folders or home itself are left out (EC5.3) | each path left out |
| A plugin carries a credential | servers.json holds no `env`; credential-like keys and command items are refused; sign-ins come from this machine's mapping | each refused |
| An MCP server hands the worker its sign-in | the server runs outside the sandbox; the worker gets only its replies | the child's environment holds no mapped name |
| An MCP server listens on the network | the listener check stops it and marks the plugin broken | PK7.5's test, on a broker server |
| Context leaks out in a commit or a GitHub write | content rules at `diff` and `github`, plus the source's `contentSets` (Requirement 40) | a diff with a set's term is blocked |
| Context leaks out through an MCP call | the worker can send any text it read to a mapped server. The person chose the server; Activity records each call's size | none: accepted (D11.4) |
| A Kiro Crew chat ignores the list | not stoppable; documented (EC8.2) | docs |

An epic-context worker reaches what a normal session reaches, plus the
listed reads and skills read-only and the listed servers' tools. A
prompt-injected worker on the person's own approved task can move what it
reads into its diff, which reaches GitHub only through content rules and its
repository's landing rules.

### D9. Visible

`recordContext` keeps each task's last session under the store's
`epicContext` meta, which `contextChip` (`src/app/context/context-record.ts`)
reads. A repository no source names writes no `epic-context.session` row.
Settings > Epic context (`hosts/kirocrew/ui/src/EpicContextSettings.tsx`)
opens with **Extra context for your work**, or with no block "None set.
Workers get only the task and the repo." Tools take the command one argument
per box. Save sends `context.machine.set`; **View as JSON** shows the block
read-only; plugin parts and recent sessions come from `context.get`.

### D11. Design choices

1. **Skills are listed in the brief**, which works on every harness and chat.
2. **Only the `worker` role gets context.** The verifier and reviewer judge
   the diff without it, so a claim only the context supports gets a second
   look.
3. **Any allowed approver** passes `approver`, not only this person.
4. **Context sent out through MCP calls is accepted.** Content rules cannot
   read MCP arguments without storing them; the person chose and mapped each
   server, and Activity records only sizes.
5. **A repository with no GitHub remote** matches its ID, never a path.
6. **The machine block has no skills.** Skills come only from a plugin, so
   each is hashed and approved. Checks get no context.

### D12. Risks

- A skill the worker writes to its own task folder is not context and
  reaches nothing.
- A read folder holding a git checkout can hold hooks; it is read-only, and
  nothing Avoozl runs uses it as a work tree.

## Tasks

Tests use fake GitHub, executors and MCP servers. Screen changes go to the
owner as phone and desktop, light and dark screenshots before merge, never
committed.

### Phase 1: The gate and the two sources

- [x] `ec-1.1` The two tests and their record [EC1.1, EC1.2, EC1.3, EC1.4, EC1.5] (§D2)
  - Tests with real git cover each criterion; a task added to `tasks.md` after approval fails `approved`; spec text, an issue body and a `.avoozl.json` key that ask for context change nothing.
- [x] `ec-1.2` The machine `epicContext` block [EC2] (§D3)
  - Tests cover each criterion, including each limit and a missing `repos`; `avoozl context set` and `show` work from a terminal; the schema matches.
- [x] `ec-1.3` The `context` plugin part [EC3] (§D4)
  - Tests: a `team-context` manifest with skills, reads, asks and `mcp/servers.json` loads; each EC3 refusal names its key; `contextSources` returns only approved machine plugins; a part `.avoozl.json` declares is marked ignored while its other parts work.
- [x] `ec-1.4` Asks, MCP mappings and the approval hash, after `ec-1.3` [EC4] (§D5)
  - Tests cover each criterion; `readPluginSettings` keeps `context` through plugin edits; the approval view shows each EC4.1 item.

### Phase 2: The session

- [x] `ec-2.1` Gathering a session's context, after `ec-1.2`, `ec-1.4` [EC5] (§D6)
  - Tests cover each criterion of EC5.
- [x] `ec-2.2` Reads, skills and the brief in a process session, after `ec-1.1`, `ec-2.1` [EC6, EC1.6, EC10.3] (§D6)
  - Tests with a fake harness cover each criterion; the folder is removed when the child exits; a failing or sourceless session's argv, sandbox input, brief and environment are byte for byte the same.
- [x] `ec-2.3` The MCP relay and the harness `context` key, after `ec-2.2` [EC7] (§D6)
  - Tests with a fake MCP server cover each criterion; the broker's socket is `0600` and refuses a wrong token and an alias the session was not given; the worker child's environment holds no mapped name.
  - `examples/harnesses/claude-code.json` has the `context` key.
- [x] `ec-2.5` Kiro Crew chat workers, after `ec-1.1`, `ec-2.1` [EC8] (§D7)
  - Tests with a fake `kirocrew` executor: a passing chat's brief names its skills and reads and no MCP server, recorded "brief only"; a failing chat's brief has no epic context section and is byte for byte the same.
- [x] `ec-2.6` A comment that does not count never reaches a context session, after `ec-2.2` [EC1.7] (§D2)
  - Tests with the fake GitHub: a non-counting author's message is not sent, the session stops, and the follow-up runs without context; a counted author's message is sent.
- [x] `ec-2.7` The chip, Activity, Settings > Epic context and the reads, after `ec-2.2`, `ec-2.5` [EC9] (§D9)
  - Tests cover each criterion; a repository no source names writes no row; the form's empty state shows.

### Phase 3: Proof and docs

- [x] `ec-p1` Proof: context reaches the owner's own spec task and nothing else, after `ec-2.3`, `ec-2.6`, `ec-2.7` [EC1, EC7, EC9, EC11.2] (§D2, §D6, §D8) (**MANUAL**)
  - Setup: an isolated Avoozl home and workspace; scratch repositories `acme/widgets` and `acme/tools` with bare remotes and a fake GitHub; the example `team-context` plugin with two skills (one with a marker phrase), a read `{ask:notesRoot}/widgets` holding one note file, and a fake stdio MCP server `research` whose one tool echoes a marker and records its environment names; an `acme-terms` content set; a harness with the `context` key.
  - Action: (1) add, answer, map and approve the plugin; (2) approve a one-task spec on `acme/widgets`; let its task run with a brief that asks it to read the note, use the marker skill and call `research`; (3) make an intake task and a commit to `acme/tools` that adds `epicContext` to `.avoozl.json` and declares the plugin there, and let each run; (4) queue a message to the context task's session from a login without write access; (5) ask the context task for a change that writes an `acme-terms` term; (6) edit `servers.json`; (7) list the listeners after the sessions.
  - Expected: (1) the approval view lists both skills, the read, and the `research` alias with its command and env name; (2) the spec task's session reads the note file, quotes the marker skill's phrase and calls `research` once; Activity shows the passed tests and the given items, and the task row shows **Epic context**; (3) the fake server's environment holds the marker variable and the worker's does not; (4) the intake task and the repository that names `epicContext` or declares the plugin in `.avoozl.json` each get none, and Activity names the failing test or the refusal; (5) a message from a login without write access to the context task's session starts a new session without context; (6) a diff with an `acme-terms` term is blocked; (7) editing `servers.json` turns the plugin `changed` and the next session gets nothing; (8) a listing of TCP listeners shows no new listener of the sessions.
  - Expected result observed; receipt at `docs/evidence/ec-p1.md`, with no image committed.
  - Failure means: the gate or a source lets context reach work that is not the owner's own, or the relay leaks the server's sign-in.
- [x] `ec-3.1` Docs, the example plugin and the plugin skill, after `ec-p1` [EC8.2, EC11.3, EC11.4] (§D3, §D4, §D7, §D8)
  - The EC11.3 docs hold the `team-context` manifest, a `servers.json`, the asks and the mapping; `docs/person-only.md` lists the person-only context operations; `examples/plugins/team-context/` loads and matches the docs.
