---
repo: avoozl
category: Planning
---

# Plugins, security follow-ups and release

## Requirements

### Introduction

This spec covers Avoozl's open-source release, how plugins are declared,
approved, run and checked for updates, the security follow-ups from the PR 29
audit, and the gates a public release must pass. Plugins carry private
integrations so the public repository never names them; content rules a
plugin ships are in [avoozl-content](avoozl-content.md).

#### Requirement 24: Open-source release

1. A clean machine with Kiro Crew, Node, Git, and optionally `gh` SHALL install
   the app and complete the local workflow from public documentation.
2. The release SHALL contain no private names, company-internal tool names,
   absolute paths, credentials, personal plans, or transcripts
   (Requirement 34.10).
3. Installing Avoozl SHALL start no work: with no `loop` in the machine's
   config, the tick reads and caches but starts nothing.
4. Third-party licenses SHALL be audited and listed in
   `THIRD_PARTY_NOTICES.md`.
5. Only `AVOOZL_*` variables and the `avoozl` command SHALL work. A
   configuration file with an unknown top-level key SHALL fail to load,
   naming the file and the key.

#### Requirement 34: Plugin loading and trust

Design §4.8.

1. A plugin SHALL be a package, local folder, or pinned git commit outside
   the Avoozl source tree. Avoozl SHALL load a plugin only when a `plugins`
   entry declares it, either in `.avoozl.json` (shared, reviewed in Git) or
   in the machine-local Avoozl settings (`plugins.json`, this machine only,
   never committed).
2. A `plugins` entry SHALL name the plugin `id`, exactly one of `package` (an
   installed package name), `path` (a local folder), or `git` (34.12), the
   contract version it expects, and an optional non-secret `config`. It
   SHALL NOT hold a credential; a plugin SHALL read credentials from the
   environment by a name `config` gives.
3. Each plugin SHALL ship a manifest, `avoozl-plugin.json`, naming its `id`,
   `version`, `contract` version, the parts it provides (`rules`,
   `credentials`, `checks`, `context`), and its entry module when a part
   needs code. Any other part is refused. The ids `local` and `github`
   SHALL be refused.
4. Before a plugin's first load, and again whenever its version or content
   hash changes, Avoozl SHALL show its id, version, parts, location, and
   content hash, and SHALL load it only after it is approved in Settings,
   the CLI or `plans_plugin_admin`. The approval SHALL be stored on this
   machine, not in Git. The tick SHALL NOT approve a plugin.
5. Avoozl SHALL run each plugin's code in its own local child process that
   talks to Avoozl only over stdio. Avoozl SHALL give it no port. A plugin
   SHALL NOT open a network listener; one that does SHALL be stopped and
   marked broken. Outbound calls to the plugin's own system are allowed.
6. Avoozl SHALL validate every plugin reply against the contract schema and
   SHALL treat reply text as untrusted data in every brief and view.
7. WHEN a plugin is missing, unapproved, crashes, times out, returns an
   invalid reply, or expects an unsupported contract version THEN Avoozl
   SHALL mark that plugin unavailable, SHALL show the reason on it, and
   SHALL finish the tick for everything else. The next tick SHALL try again.
8. The plugin contract SHALL be versioned by one integer. Avoozl SHALL list
   the contract versions it supports and SHALL refuse to load a plugin whose
   version it does not support. Changes inside one version SHALL be additive.
9. Settings SHALL list every declared plugin with its parts, version,
   approval state, and health, and SHALL offer approve, disable, and remove.
10. Private and company-internal integrations SHALL live outside the public
    Avoozl repository and plug in only through this seam. Public Avoozl
    files (code, tests, fixtures, docs, and this spec) SHALL NOT name any
    company-internal tool. The release leak scan (Requirement 24.2) SHALL
    cover plugin docs and test fixtures.
11. Tests SHALL use only fake plugins kept in the test tree.
12. A `plugins` entry MAY name a git source instead of `package` or `path`:
    `git` (a repository URL or local repository path), `ref` (a tag, branch,
    or full commit), and an optional `subdir` (the plugin's folder inside the
    repository). Exactly one of `package`, `path`, or `git` SHALL be given.
13. A person's Add or Update action in Settings or the CLI SHALL resolve
    `ref` to a full commit and store that commit on this machine. Avoozl
    SHALL fetch only that commit, shallow, with the person's own git and
    credentials, with git hooks off, without submodules, and without running
    any package install or install script. The tick SHALL never fetch,
    clone, or resolve a ref. Only Add and Update SHALL fetch plugin files.
14. The approval of a git plugin SHALL bind to its commit as well as its
    version and content hash. WHEN Update resolves `ref` to a different
    commit THEN the plugin SHALL need a new approval before it loads.
15. Avoozl SHALL refuse a git source whose URL carries credentials, whose
    `subdir` leaves the repository, whose commit has no plugin manifest, or
    whose plugin declares dependencies it does not ship. Refusals, logs, and
    views SHALL NOT show a credential.
16. Settings > Plugins SHALL offer Design a plugin, which opens a chat
    seeded with the shipped `avoozl-plugin` skill to plan a plugin and write
    its files, and Plugin guide, which shows the plugin guide in the
    full-file reader. The chat SHALL NOT approve a plugin.
17. At most once a day per plugin, and when a person chooses Check now,
    Avoozl SHALL check whether something newer than this machine's copy
    exists, outside any tick: for a git plugin with `git ls-remote` (a
    branch's newest commit, a higher release tag, or a moved tag), for a
    package with the registry's dist-tags, and for a folder by its content
    hash against the approval. The check SHALL NOT fetch, unpack, install,
    or approve anything, and SHALL NOT send a credential in a URL. WHEN
    something is newer THEN Settings SHALL show it on the plugin and Needs
    you SHALL hold one row for that plugin; a check that fails SHALL show
    on the plugin only. A machine setting, on by default and changed only
    by a person, SHALL turn the check off.

#### Requirement 83: Security follow-ups from the PR 29 audit

Design §6.12.

1. The CLI SHALL run every operation for whoever runs it, an agent
   session and a supervisor child included, and Activity SHALL name the
   call `cli` (Requirement 56.2b).
2. The docs SHALL say plainly that the app token stops other local users,
   not code running as the user. A draft request to Kiro Crew for passing
   the proxy secret by descriptor or a 0600 file SHALL be kept in
   `docs/kirocrew-requests/`.
3. A new `.avoozl` folder SHALL be 0700 and a new database 0600, set before
   the database opens. Backups SHALL be 0600. An existing workspace SHALL be
   tightened on open.
4. `docs/checks.md` SHALL name the repository-owned code that runs on its
   own. `scripts/worktree` SHALL run only when the repository's
   `worktreeHelper` equals its SHA-256 hash; otherwise the refusal SHALL
   show the hash.
5. A repository MAY set `checksEnv`, a list of variable names. Check
   processes SHALL then get only those, the basics needed to start, and
   never the gateway credentials.
6. A local-folder plugin SHALL be hashed again just before it starts and
   SHALL be refused if the hash changed since approval.

## Design

#### 4.8 Plugins and loading

A plugin adds content rules, GitHub credentials, checks or context from
outside Avoozl. A package plugin is installed into Avoozl's plugin folder by
**Add plugin** in Settings, never during a tick.

```json
{
  "plugins": [
    {
      "id": "example-rules",
      "path": "../avoozl-example-rules",
      "contract": 1,
      "config": {
        "tokenEnv": "EXAMPLE_TOKEN"
      }
    }
  ]
}
```

`plugins.json` sits beside the global Avoozl config. A private integration
whose name must not appear in a public repository is declared there. `config`
is plain data passed to the plugin.

**Git sources** (`src/app/plugins/plugin-git.ts`):

```json
{
  "id": "example-rules",
  "git": "https://git.example.com/team/rules-plugin.git",
  "ref": "v1.4.0",
  "subdir": "plugin",
  "contract": 1
}
```

Add or Update resolves `ref` with `git ls-remote` and stores the pin in
machine-local settings. The fetch uses the person's credential helpers,
`fetch --depth 1`, no tags, LFS downloads off, and checks that the fetched
commit equals the pin. The `.git` folder is then removed, so the plugin
folder is plain files, and the tick reads only that folder. Avoozl runs no
`npm install`. Besides the refusals in R34.15, a value starting with `-` or
naming a `transport::` helper is refused.

**Update checks** (`src/app/plugins/plugin-updates.ts`, R34.17). A timer in
the process that runs the tick passes once an hour and checks each plugin
whose last result is a day old. A git plugin gets one `git ls-remote` with
a 15-second limit; a package gets one GET of the registry's
`/-/package/<name>/dist-tags`. Results are cached in store meta
`pluginUpdates`. The Needs you row is `plugin-update:<id>`. **Check now**
is `plugin.updates.check`, and `"updateChecks": false` in `plugins.json`
turns the timer off.

**Manifest.** Each plugin ships `avoozl-plugin.json`:

```json
{
  "id": "example-rules",
  "version": "1.2.0",
  "contract": 1,
  "provides": [
    "rules"
  ],
  "entry": "index.mjs"
}
```

`rules` and `credentials` run as code in a plugin child; `checks` are check
definitions that run as checks; `context` is data. The manifest `id` must
equal the entry's `id`.

**Consent.** The content hash is a SHA-256 over the package's files.
`.avoozl.json` cannot approve a plugin.

**Running.** Each approved plugin is its own Node child speaking JSON
messages over stdio. Avoozl lists the child's listening sockets after start
and after every call (`lsof`, `/proc`, or `netstat`); a child it cannot
check counts as listening. Each call has a 20-second limit inside the
tick's budget (§4.5). The fake plugins live under
`src/app/test/fixtures/plugins/`.

#### 6.12 Security follow-ups

**S4, CLI calls.** `localOrRequest` in `src/app/cli/cli.ts` runs every
operation with `{local: true}` and turns `--yes` into the input's
`confirm: true`. `agentSession` (`src/app/mcp/mcp-policy.ts`) still tells a
Kiro Crew agent session (`KIROCREW_SPAWNED=1` or `KIRO_SESSION_ID`) apart,
for GitHub posting and the credential helper.

**S5, file modes.** `Store` creates `.avoozl` and `.avoozl/local` 0700 and the
database 0600 before SQLite opens it, and `tightenWorkspace` chmods existing
ones (and `-wal`, `-shm`) on open. A database named by `--db` outside
`.avoozl` leaves its folder alone. `privateFile` serves backup and export.
Node sets no modes on Windows, so there the files keep their folder's access.

**S6, worktree helper.** Creating a worktree hashes `scripts/worktree`; a
mismatch is a 409 that shows the hash. The approval lives with the
repository, beside the `checks` that already run repository code.

**S7, plugin re-hash.** A plugin session runs `contentHash` on a local plugin
folder just before its child starts.

**S8, checks env.** Every check's environment is `checkEnvironment(env,
allow)` in `src/app/git/git.ts`: the start-up names plus `checksEnv`, even
when `checksEnv` is absent, and never the push or GitHub credentials or
`AVOOZL_TASK`, `AVOOZL_SPEC` and `AVOOZL_START`. A task's check run sets
those three over it with `taskEnv` in `src/app/delivery/check-runs.ts`: the
task's ID, its spec's path, and the start commit its claim's newest lease
names, else the merge base the path check diffs from.

| Choice | Why |
| --- | --- |
| Gate on Avoozl's own child marker | Nothing for the person to set up; a terminal is unaffected |
| Approval stored with the repository | Whoever edits `checks` already runs code there |
| Allowlist always on | A check never holds a token it was not given |

shortcut: S4 is a speed bump and S7 leaves a small window between the hash and
the child's read; upgrade S4 with the upstream request, S7 by copying first.

### 13. Open-source release gates

All must pass before a public release (task `7.6`):

1. README and `docs/getting-started.md` start from installing Avoozl.
2. With no `loop` in the machine file, the tick starts no work.
3. Public repositories work.
4. Every TCP listener binds loopback (`127.0.0.1`), and the page backends
   check their caller (§4.7).
5. No private names, internal systems (including any company-internal tool a
   private plugin serves), absolute paths, credentials, personal plans, or
   transcripts in the tree, history included
   (`scripts/check/release-scan.ts --tree --history`).
6. Third-party licenses of bundled code are audited, with notices in
   `THIRD_PARTY_NOTICES.md`.
7. Spec and research documents with machine-local paths stay out of the
   packages or use relative names; receipts under `docs/evidence/` are
   regenerated, not edited (AGENTS.md).
8. Only `AVOOZL_*` and the `avoozl` command work, and an unknown settings key
   fails to load, naming the file and key.
9. A fresh clone builds clean, and `npm test` and `git diff --check` pass.
10. The app package installs with `kirocrew app install` and passes P15.
11. The npm package and a signed GitHub release are published.

## Tasks

### Phase 7: Release preparation

- [x] `7.1` Rewrite README and docs around installing the Kiro Crew app; no host-era instructions. [R24.1] (§13)
  - Rewrite README and docs around installing the Kiro Crew app; no host-era instructions.
- [x] `7.3` License audit of bundled third-party code with notices. [R24.4] (§13)
  - License audit of bundled third-party code with notices.
- [x] `7.4` Secret, private-name, company-internal-tool-name, and absolute-path scans over the tree and history [R24.2, R34.10] (§13)
  - Keep specs and research with machine-local paths out of the release or rewrite them; regenerate receipts instead of editing them.
- [x] `7.5` Verify compatibility surfaces: `plans_*`, `AVOOZL_*`, `AICOMMANDER_*`, `NUPP_WORKSPACE_*`, and the `aicommander` command. [R24.5]
  - Verify compatibility surfaces: `plans_*`, `AVOOZL_*`, `AICOMMANDER_*`, `NUPP_WORKSPACE_*`, and the `aicommander` command.
- [x] `avoozl-p15` P15 Proof: open-source installation on a clean machine [R24] (**MANUAL**)
  - Setup: a fresh machine or user account with Kiro Crew, Node, and Git only; no `gh`.
  - Action: follow the public README to install the app, create a workspace, and run P4 and P5's flow; then install `gh` and run P7 on a public repository.
  - Expected: local delivery completes with no GitHub; GitHub features report unavailable until `gh` or a token exists, then work; no step needs private context.
  - Failure means: the release depends on this machine's setup.
  - Next decision: fix the docs or packaging before publishing.
  - A receipt under docs/evidence/ records the setup, the action, what was observed, and the verdict.

### Phase 8: Plugins

- [x] `8.6` Plugin loading [R34.1–R34.9, R34.11] (§4.8)
  - After 8.1. Tests cover each criterion of R34.1-R34.9 and R34.11, plus: validation per §4.4; Settings **Add plugin**; no approval by example installation; a warning before saving a `plugins` entry into a public repository's `.avoozl.json`; a failed plugin parks its tasks as "needs you". Move 8.1's fake route behind the loader.
  - Git sources [R34.12–R34.15]: fetch into `<plugins>/git/<id>/<commit>/`; Settings **Add from git** shows the resolved commit before approval. Tests use local `file://` repositories only. (§4.8)
- [x] `8.8` Private integration boundary, with 8.6 [R34.10, R34.11, R24.2] (§4.8, §13)
  - A public guide to writing a route or tracker plugin that uses only the fake plugins as examples; the fake route and fake tracker live under `test/fixtures/plugins/`; extend the 7.4 scan to plugin docs and fixtures so no company-internal tool name lands in the public tree.
- [x] `8.9` Plugin update checks, after 8.6 [R34.17] (§4.8)
  - A quiet "couldn't check"; tests cover a moved branch, a newer tag, nothing newer, a failure, the setting off, and that nothing is fetched.
- [x] `8.2` Discussions answering, behind its own proof.
  - The responder answers GitHub Discussions the repository policy names.

### Phase 37: Security follow-ups

- [x] `37.1` CLI refuses person-only operations in an agent session [R83.1, R83.2] (§6.12)
  - The CLI refuses person-only operations in an agent session unless --as-person is given.
  - `agentSession`, `cliRefusal`, `--as-person`; `src/app/cli/test/cli-person-only.test.ts`.
- [x] `37.2` Private folder, database, backups and exports [R83.3] (§6.12)
  - Exports are private files too. `Store`, `privateFile`; `src/app/test/security-audit.test.ts`.
- [x] `37.3` Name repository-owned code; approve the worktree helper's hash [R83.4] (§6.12)
  - `docs/checks.md`; `worktreeHelper` in `git.ts` and repository settings; same test file.
- [x] `37.4` Hash a local plugin again before it starts [R83.6] (§6.12)
  - `pluginHost`; `src/app/plugins/test/plugins.test.ts`.
- [x] `37.5` Opt-in `checksEnv` allowlist [R83.5] (§6.12)
  - `repositoryEnvironment`, `commandEvidence`, repository settings; same test file as 37.2.

### Release publication

- [ ] `7.6` Publish the npm package, the app package and a signed GitHub release (§13) (**MANUAL**)
  - The report links to both published packages and the signed release.
