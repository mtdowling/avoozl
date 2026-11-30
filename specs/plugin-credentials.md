---
repo: avoozl
category: Planning
---

# GitHub sign-in from a plugin

## Requirements

### Introduction

The `credentials` plugin part signs Avoozl in through an organization's
GitHub App, one short-lived token per job, which the provider can narrow,
audit and refuse; without one, `gh` or `env` signs in. Other hosts, plugin
fetches (Requirement 34.13) and agents' own sign-in are out of scope.

#### Requirement PC1: The credentials part

1. `credentials` SHALL be a part in `PARTS` (`src/app/plugins/plugins.ts`),
   code kind `credentials`, listable in `provides` with any other part.
2. Its manifest key, `credentials: {entry, hosts, owners?}`, SHALL be refused
   unless `provides` lists it, and refuse other keys by name. `entry` is a
   `.mjs` or `.js` plugin file, no `..` or absolute path; `hosts` lists 1 to
   10 distinct lowercase GitHub hosts with optional `:port`; `owners` lists 1
   to 100 owners distinct without case, and without it all owners are claimed.
3. The entry SHALL run in its own plugin child
   (`src/app/plugins/plugin-child.ts`, Requirement 34.5), apart from any
   `rules` child, so the token process runs no other part's code.
4. It SHALL export `credentials.token(params, {config})`, called with
   `{repository, owner, permissions, purpose}`: `owner/name` or `null` for an
   owner-wide job (PC4.6), the owner, the permission set and the job's name.
5. The reply SHALL be `{token, expiresAt, login, granted}`, optionally with
   `person` (PC10.4), validated by `src/app/plugins/plugin-contract.ts`
   (PC11.3) before use; any other shape SHALL fail the call (PC7).
6. A refusal SHALL be a thrown error, its message shown as the reason,
   redacted (PC11.4) and cut to 500 characters.
7. A token call SHALL time out after 20 seconds. Any process calling GitHub
   SHALL start the child on its first call and keep it, unbound to a tick's
   session, until the process ends or the child is stopped (PC11.6).

#### Requirement PC2: Installing is the configuration

1. No setting SHALL turn a plugin on. Once approved here, it SHALL claim its
   `hosts` for its `owners`, or every owner; others use the built-in (PC3.2).
2. Only this machine's `plugins.json` SHALL declare one. A `.avoozl.json`
   entry providing `credentials` SHALL make it invalid, never approvable,
   naming the file and key (such as `.avoozl.json plugins.0`), and Add
   plugin SHALL refuse the repository scope.
3. The approval view, Add plugin preview and Settings > Plugins row SHALL
   say "`<plugin>` will sign Avoozl in to `<host>`" (and "for `<owners>`"),
   and that every GitHub call there uses its tokens.
4. A `changed` plugin SHALL keep its claims, unused and without fallback
   (PC7.2) until approved again; a never-approved one SHALL claim nothing.
5. WHEN several plugins claim one owner on one host THEN Avoozl SHALL use
   none and call GitHub for no work of that owner, raising one Needs you
   item that names them with **Use this one** per plugin.
6. The pick SHALL live only in `plugins.json`, keyed by host, holding the
   plugin's id, applying only to a clash, dropped when that plugin goes.
7. Removing or disabling a plugin, or approving a version that drops an
   owner, SHALL move each unclaimed owner to the built-in from the next call.

#### Requirement PC3: The built-in providers

1. `gh` (`gh auth token --hostname <host>`) and `env` (`AVOOZL_GITHUB_TOKEN`)
   SHALL be providers with the plugin's call and reply.
2. An unclaimed owner SHALL use `env` when `AVOOZL_GITHUB_TOKEN` is set and
   not blank, else `gh`, with no setting to choose.
3. Avoozl SHALL NOT read `GH_TOKEN` or `GITHUB_TOKEN` itself; `gh` does.
4. A built-in SHALL reply `granted: "all"`, `expiresAt: null`, and the login
   from one `GET /user` per token.
5. A missing, signed-out or silent `gh` SHALL refuse with "Run
   `gh auth login`, or set AVOOZL_GITHUB_TOKEN."

#### Requirement PC4: Each job names its permissions

1. One table, `JOBS` in `src/app/github/github-jobs.ts`, SHALL hold each
   job's name, description, permission set and `risk` (PC13), and no other
   code SHALL list them.
2. Permission sets SHALL use GitHub's fine-grained names (`metadata`,
   `contents`, `pull_requests`, `issues`, `checks`, `statuses`, `actions`,
   `workflows`, `discussions`, `administration`, `variables` and others),
   each `read` or `write` (`workflows` only `write`).
3. Every GitHub API and network git call to a claimed host SHALL run in
   exactly one job; one outside any SHALL fail before it is sent, named.
4. A request SHALL map, by REST method and path or GraphQL query, to the
   permission it needs, and fail before it is sent when its job lacks it,
   naming the request, job and permission.
5. A test SHALL check every operation entry and tick step reaching GitHub
   names a job in the table, and every job is named somewhere.
6. An owner-wide job SHALL ask with `repository: null` and the `owner`.
7. A landing push changing `.github/workflows/` SHALL run as
   `land-workflows`, adding `workflows: write`; any other as `land`.

#### Requirement PC5: The token cache

1. Tokens SHALL be cached only in the asking process's memory, keyed by
   provider, host, repository (or owner) and permission set.
2. A token SHALL serve until 5 minutes before `expiresAt`, or one hour when
   `expiresAt` is `null`.
3. One request per key SHALL be in flight, shared by waiting callers.
4. On a 401 Avoozl SHALL drop the token, ask once more and retry once; a
   second 401 SHALL fail the job (PC7).
5. A token SHALL NOT be written to disk, SQLite, `plugins.json`, logs,
   Activity, a Needs you item, an error, a brief or a child's environment.
6. A token SHALL be sent only on its own repository's, or owner's, calls.

#### Requirement PC6: Git uses the same provider

1. Every network git call (`push`, `fetch`, `ls-remote`, `clone`) to GitHub
   SHALL go through `remoteGit` (`src/app/git/git.ts`), which adds for that
   command a helper list clearing configured helpers and naming
   `avoozl credential`, plus `credential.useHttpPath=true`; a test SHALL
   fail on one elsewhere in `src/app` but `src/app/plugins/plugin-git.ts`.
2. It SHALL rewrite the host's SSH remotes (`git@<host>:`,
   `ssh://git@<host>/`) to https for that command.
3. Job, repository and workspace SHALL reach the helper in that command's
   environment only; the token never in git's environment, args or config.
4. The helper SHALL answer `get` only for `https` (or `http` to loopback),
   the repository's host and a `path` naming it, else answer nothing and
   fail, and SHALL ignore `store` and `erase`.
5. The helper SHALL get its token itself, in its own process, by the same
   provider choice and job table (PC2 to PC4).
6. Workers, checks, plugin checks and their children SHALL never get a token
   or the helper: `sandboxEnv` empties `credential.helper`, and
   `withoutPushCredentials` and `checkEnvironment` drop
   `AVOOZL_CREDENTIAL_` and GitHub token names.
7. The helper SHALL refuse under agent session markers, which the guide
   SHALL call a speed bump on a Kiro Crew chat; the sandbox, hiding plugin
   settings and folders and `gh`'s config, is the barrier.

#### Requirement PC7: Failure never falls back

1. WHEN an owner's provider errors, times out, refuses, replies invalidly,
   or is a changed, missing or broken claim THEN the call SHALL fail.
2. A claimed owner SHALL never fall back to `env` or `gh`; only a person's
   remove, disable, approval or pick (PC2.5 to PC2.7) SHALL replace a claim.
3. A failure SHALL raise one Needs you item per provider, host, owner and
   job with the reason, cleared by the next success for that key.
4. The work SHALL wait as for a GitHub outage: a landing retries next tick,
   no write is counted, nothing is recorded as done.
5. Pages SHALL keep their stored reads after a failed job.

#### Requirement PC8: Only a person

1. Adding, approving, disabling and removing a plugin SHALL be person-only
   (`changesPlugins` in `src/app/ops/plugins.ts`).
2. Picking a claiming plugin SHALL be person-only, refused over MCP and for
   app tokens.
3. No tick, agent, example installation or plugin SHALL add, approve or
   pick a credentials plugin.
4. A `high` job SHALL run only from a person's confirmed action, failing as
   person-only over MCP, for app tokens, from agents and from the tick,
   before any token is asked for.

#### Requirement PC9: Counted and shown per login

1. Rate state, the rate-limit pause and call counts SHALL be per token
   login, so one login's limit never holds another's calls.
2. The write pacer SHALL count per token login.
3. The response cache SHALL key by provider and token login, not the token.
4. Settings > GitHub SHALL show per host one line per provider in use, such
   as "acme, acme-labs: signed in through acme-github as acme-bot[bot]
   (per-job permissions)" or "Everything else: signed in with gh as
   octo-dev (full access)", and the newest token's life ("no expiry").
5. The GitHub calls table SHALL show calls per token login.
6. Activity SHALL record a token state change per host, scope and job (a
   first token; a new provider, login or `granted`; a loss on refusal) with
   provider, host, job, repository, login, `granted` and `expiresAt`, never
   the token; a fresh token from one source adds no row.

#### Requirement PC10: Who GitHub shows

1. Approvals SHALL stay commits on main by an allowed author email
   (Requirement 114), whoever pushed them.
2. Avoozl's commits SHALL take author and committer from git config, never
   from a provider, token, `login` or `person`.
3. The guide SHALL say writes with a plugin's token show its login.
4. The person login, apart from the token login, SHALL be only the API-side
   identity (assignee, rights checks, approvals). Each place using it (D12)
   SHALL use `person`, or wait with one Needs you item saying the provider
   names none. For `gh` and `env` the two are equal.
5. The token login SHALL only be shown, counted and used to recognize
   Avoozl's own writes, never to decide approvals or grants.

#### Requirement PC11: Security

1. A credentials plugin SHALL meet every plugin code rule (Requirements
   34.4, 34.14), with its local folder re-hashed before each start.
2. The design SHALL give a threat model with a tested defense per threat
   (D13).
3. A reply SHALL be refused unless `token` is 1 to 8,192 characters of
   `A-Z a-z 0-9 _ . - ~ + / =`; `expiresAt` is `null` or 60 seconds to 24
   hours ahead; `login` matches GitHub's login rule with optional `[bot]`;
   `person` matches it without; and `granted` is `"all"` or a permission set.
4. Every held token and `SECRET_VALUE` pattern (`plugins.ts`) SHALL become
   `[redacted]` in provider text before it is shown or stored.
5. A narrower `granted` SHALL refuse, naming what is missing; `"all"` or
   broader SHALL be used and shown as "broader than asked" in Settings.
6. A child whose plugin turns `changed`, disabled or removed SHALL stop, its
   tokens dropped, before the next call.
7. A token SHALL travel only over `https`, or `http` to loopback.

#### Requirement PC12: Documented

1. `docs/plugins.md` SHALL have a Credentials part section with a manifest,
   a fake `token.mjs`, the call and reply, the job table, failure, and
   PC6.7's speed-bump note.
2. `docs/github.md` SHALL say how Avoozl signs in per owner and that only
   `plugins.json` declares a credentials plugin.
3. The shipped `avoozl-plugin` skill SHALL know the part.
4. Examples SHALL use neutral names, such as `acme-github`.

#### Requirement PC13: High-risk jobs ask first

1. `claim-delete`, which deletes a stale claim branch another runner may
   hold, SHALL be `high` risk, and every other job `low`.
2. Before any provider is asked for a `high` job's token, the page SHALL
   show one confirm in the shared modal naming repository, action and exact
   permissions, with **Allow** and **Cancel**.
4. **Allow** SHALL let that step, repository and permission set ask once,
   within 10 minutes, against a hash of what the page showed that is
   refused when the job table or target changed.
5. **Cancel** SHALL skip the step and write nothing.
6. `avoozl claim delete` SHALL show the same text and ask on a terminal or
   take `--yes`, refusing with neither; `--yes` SHALL be refused in an agent
   session.
7. A `low` job SHALL run with no confirm.
9. A test SHALL check every `high` job reaches GitHub only through the
   confirm and no `low` job does.

## Design

### D1. The part in a manifest

The example manifest, `token.mjs` and job table are in
[docs/plugins.md](../docs/plugins.md#credentials-part). A `rules` part runs
apart, from the top-level `entry`.

### D3. Choosing a provider for an owner

The host is `github.com` unless `AVOOZL_GIT_URL` or `GITHUB_API_URL` names
another, port included. On a cache miss `chooseProvider` counts a claim while
`approved`, or once approved and now `changed`, `missing` or broken, and
`credentialsPick` settles a clash. `gh` runs through `execFile` with a
5-second limit; built-ins reply with `person` as login.

### D4. The credentials child

`CredentialChild` (`src/app/github/github-credentials.ts`) holds one child
per plugin per process through `PluginProcess`, outside any tick's budget. A
local folder is re-hashed before a cache miss over 10 minutes after the last
hash, and a crashed child restarts at most once a minute.

### D5. The call and the reply

`credentialsReplies.token(reply, asked)` throws `ContractError` on a bad
reply; a space or line break in a token could add lines to git's credential
reply (D9). `granted` values may be `read`, `write` or `admin`.

### D6. Jobs and their permissions

Every repository job holds `metadata: read`, which GitHub gives every
installation token, and a written permission omits its read. `withJob` keeps
the job in an `AsyncLocalStorage`; operation entries hold `github: "<job>"`
or `null` for the dispatcher, tick steps use `under(source, job, step)`, and
a second job at one site uses `asJob`. `restNeeds` and `graphqlNeeds` map
requests to permissions (a `POST` to `/repos/{owner}/{repo}/issues` needs
`issues: write`). The guard runs in production, so a missing binding shows
instead of falling to full access.

### D7. High-risk jobs and the confirm

The page reads `confirmStep({job, target, action})`, returning
`{permissions, permissionsText, permissionsHash}`, the hash a SHA-256 of
`{job, target, permissions}`. **Allow** calls the person-only
`github.job.confirm`, which checks the hash against `JOBS` and returns grant
ids, `{id, job, target, permissionsHash, at}` held by the stepping process
(`Grants`). `claim-delete` runs from **Delete claim branch** on a
closed-unmerged pull request's Needs you row, and the CLI asks
`Allow? [y/N]` (`src/app/cli/confirm-high-risk.ts`).

### D8. The client and the token cache

`GitHubClient({credentials})` takes `credentials.token({repository, owner,
job})`; tests pass `fixedCredentials(token, login)`. The cache key is
`provider|host|repository-or-owner|sorted permissions`. The provider is
asked before the response cache, so a refused job reads no cached answers,
and the token is never a field of the client.

### D9. Git

`remoteGit` adds:

```text
-c credential.helper=
-c credential.helper=!<node> <cli> credential
-c credential.useHttpPath=true
-c url.<git url>/.insteadOf=git@<host>:
-c url.<git url>/.insteadOf=ssh://git@<host>/
```

with `AVOOZL_CREDENTIAL_JOB`, `_REPOSITORY`, `_WORKSPACE` and
`GIT_TERMINAL_PROMPT=0`. `<node> <cli>` is absolute and quoted, and
`insteadOf` keeps `origin` by name. `avoozl credential get`
(`src/app/github/credential-helper.ts`) accepts `path` with or without
`.git`, so a redirect, submodule or second remote fails, and prints
`username=x-access-token` and `password=<token>`, unseen by hooks and
process listings. It refuses a high job, since only the parent holds
grants. A slow provider should cache, since each command calls it.

### D10. Failure

A failed call raises the outage error (503). Needs you reads, for example,
"acme-github refused `respond` on acme/api: <reason>".

### D11. Counting and Settings

`RateState` keeps per-login usage in the `githubRate` meta's `logins`, and
`bin/gh-counted` calls stay under the `gh` login. `github.settings.get`
returns per host and provider
`{provider, owners, login, person, granted, broader, expiresAt, error}`.

### D12. Who GitHub shows

`currentUser()` returns the token login (a plugin's with no call), which
`github-sync.ts` uses for own writes. `personOf(github)` reads `person`, and
`recordNoPerson` raises PC10.4's item. `personLogin` in `operations.ts`,
`pr-landing.ts`, `spec-assignee.ts`, `spec-publication.ts` and
`labeled-issues.ts` use the person login.

### D13. Security

| Threat | Defense | Test |
| --- | --- | --- |
| Token for the wrong repository | Sent only on its repository's calls (PC5.6); the helper checks `path` | Fake GitHub logs which token hit which repository |
| Token broader than asked | The guard limits Avoozl's calls; a token's real permissions are unreadable, so broader is shown, not refused | `granted: "all"` shows the mark |
| Token or secret in error text | Redaction and the 500-character cap | An error holding the token and a `ghp_` value stores `[redacted]` |
| Line break in the token | Character rule (D5) | A reply with `\n` is refused |
| Lying `login` | Only shown, counted, and used to spot own writes | A login equal to the person's changes no approval or grant |
| Lying `person` | The provider already holds write tokens; `person` adds nothing, never a commit's author | Commit author and committer follow git config |
| Hang or flood | 20-second limit, line cap, one call per key | A slow fake times out with a Needs you item |
| Listener, or a changed folder | Listen guard; re-hash; a change stops the child | As other plugin tests |
| Token in a child | No token in any environment; the helper only on `remoteGit` | Worker and pre-push hook environments hold no token |
| Agent mints a token | Markers refuse the helper and `--yes`; the sandbox hides `plugins.json`, plugin folders and `gh`'s config, network off | Marker test; sandbox path test |
| A repository chooses the sign-in | A `.avoozl.json` credentials plugin is invalid | Refused naming `.avoozl.json plugins.0` |
| A plugin claims more owners than meant | `owners` shows on approval; others use `env` or `gh` | An unlisted owner's call never reaches the plugin |

Nothing guards against an approved provider misusing its tokens outside
Avoozl. Under `gh`, SSH checkouts push over https and need its `workflow`
scope to push workflow changes.

## Tasks

Tests use real git, a fake GitHub and test-tree plugins (R34.11), with no
real token. Screenshots go to the owner before merge, never committed.

### Phase 1: Providers, jobs and the client

- [x] `pc-1.1` The credentials part and its reply [PC1.1 to PC1.6, PC2.2, PC11.3] (§D1, §D3, §D5)
  - Tests: the docs manifest validates and `inspectPlugins` carries `credentials.hosts`; each PC1.2 refusal names its key, including an uppercase host, 11 hosts, an empty `owners`, a duplicate owner in any case and 101 owners; a `.avoozl.json` credentials plugin is `invalid` as PC2.2 says, and `avoozl check` reports it with the file and key.
  - The child loads the entry for kind `credentials` only, in a child of its own; `credentialsReplies.token` refuses each PC11.3 breach (a token with a space or line break, 8,193 characters, `expiresAt` 30 seconds or 25 hours away, a login with a space, `person` with `[bot]`, an unknown key) and a narrower `granted`, and marks `"all"` and broader replies `broader`.
- [x] `pc-1.2` Choosing a provider per owner; `gh` and `env` built in, after pc-1.1 [PC1.7, PC2.1, PC2.4 to PC2.7, PC3, PC7.2, PC11.1, PC11.6] (§D3, §D4)
  - Tests with fake plugins and a fake `gh` on `PATH` cover each criterion; `gh` never blocks the event loop; with `owners: ["acme"]` a plugin serves `acme/api` while `octo/tools` uses `gh`; a changed plugin refuses for its owners and `gh` is never run for them; two plugins with disjoint `owners` do not clash.
  - The credentials child outlives a tick session, restarts after a crash at most once a minute, and stops when its local folder's hash changes; `credentialsPick` is read and written in `readPluginSettings` and `writePluginSettings`.
- [x] `pc-1.3` The job table and the request guard [PC4] (§D6)
  - `JOBS` holds each job with `risk`, its permission names checked against GitHub's "Permissions required for GitHub Apps" page in a comment beside the table; tests cover each criterion; every GitHub suite that uses a fake `fetch` passes with the guard on; the app backend's queues wrap their runners in `withJob`.
- [x] `pc-1.4` The client asks per job; the token cache; failure, after pc-1.2, pc-1.3 [PC5, PC7, PC11.4, PC11.5, PC11.7] (§D8, §D10)
  - Tests with a fake `fetch` and a recording fake provider cover each criterion; a token minted for `acme/api` is never sent on an `acme/web` call; a refusal, a timeout and a bad reply each fail with status 503 and call no other provider; a search of store rows, logs, Activity, errors and child environments finds no fake token.

### Phase 2: High-risk jobs ask first

- [x] `pc-2.1` Grants and the confirm, after pc-1.4 [PC13, PC8.4] (§D7)
  - Tests cover each criterion with `gh`, `env` and a plugin provider; `github.job.confirm` is refused over MCP and for an app token; a grant serves one step once and expires after 10 minutes; a stale `permissionsHash` is refused; Cancel makes no fake GitHub write; a UI test shows the modal's repository, action and permissions.

### Phase 3: Git

- [x] `pc-3.1` One network git function and the helper, after pc-1.4 [PC6] (§D9)
  - Tests with real git and a fake smart-HTTP remote on `127.0.0.1` checking Basic auth cover each criterion: push and fetch use the provider's token for that repository, owner and job, and an unlisted owner's repository uses `gh`'s; an SSH `origin` is rewritten and its remote-tracking ref updates.
  - A pre-push hook writes its environment to a file that holds no token; the filtered environments hold no helper or token; nothing in `src/app` names `gh auth git-credential`; the helper refuses a high job.

### Phase 4: Who, how much, and where it shows

- [x] `pc-4.1` The token login and the person login, after pc-1.4 [PC10] (§D12)
  - Tests: with a plugin, `currentUser()` makes no `GET /user`; each D12 place uses `personOf` and waits without `person`; with `gh` both logins match; a `login` equal to the person's changes no approval or grant; a commit pushed with a plugin token keeps git config's author and committer, and an approval counts by author email.
- [x] `pc-4.2` Counting and pacing per login, after pc-1.4 [PC9.1 to PC9.3, PC9.6] (§D11)
  - Tests: a limit on `acme-bot[bot]` holds its calls and not `octo-dev`'s; the pacer counts per login; a new token for one login hits the response cache; `githubRate` per-login entries merge across processes; a first token writes one Activity row and five more ticks write none, while a new login or a refusal writes one.
- [x] `pc-4.3` Settings and the pick, after pc-1.2, pc-2.1, pc-4.2 [PC2.3, PC2.5, PC2.6, PC8.1 to PC8.3, PC9.4, PC9.5] (§D3, §D11)
  - UI tests from fixtures show the PC2.3 line, the clash item's **Use this one**, and D11's sign-in lines with remaining life, **broader than asked** jobs and a login column; `plugin.credentials.pick` (`src/app/ops/plugins.ts`) is refused over MCP and for an app token.
- [x] `pc-4.4` Docs and the plugin skill, after pc-3.1, pc-4.1, pc-4.3 [PC12] (§D1, §D6, §D7, §D9)
  - The PC12 docs hold the manifest, `token.mjs`, the call and reply, the job table with risk, the confirm and failure without fallback; `docs/github.md` also says writes show the token login and commits keep the person's git author and committer; `docs/person-only.md` names the helper's limits.

- [x] `pc-p1` Proof: per-job tokens, a refusal and a push through the helper, after pc-2.1, pc-3.1, pc-4.1, pc-4.3 [PC1 to PC13] (§D3, §D6, §D7, §D9, §D10) (**MANUAL**)
  - Setup: an isolated workspace and a throwaway Avoozl home; a fake GitHub the proof script starts on `127.0.0.1`, serving the REST calls a spec and a landing make for two private repositories, `acme/api` and `octo/tools`, plus smart-HTTP git for their bare remotes through `git http-backend`. It mints installation-style tokens at `POST /app/installations/1/access_tokens` with the asked `repositories` and `permissions`, enforces each token's permissions on every endpoint and git push, and logs every request with its token id, permission set and job header. `GITHUB_API_URL` and `AVOOZL_GIT_URL` point at it. A local-folder plugin `acme-github` from the proof's fixtures claims the fake host with `owners: ["acme"]`, mints through the fake GitHub, and returns `login: "acme-bot[bot]"` and `person: "acme-dev"`. A fake `gh` first on `PATH` logs any run and prints a token the fake GitHub accepts only for `octo/tools`. Both repositories land `direct`, and `acme/api`'s checkout's `origin` is written in the SSH form. The plugin is added in this machine's `plugins.json` and approved with **Approve** in a throwaway `avoozl serve` page's Settings > Plugins; a copy of its entry is also put in the workspace's `.avoozl.json` under another id.
  - Action: (1) approve a two-task spec on `acme/api` and a one-task spec on `octo/tools`, and run the tick until all three tasks land; (2) edit the plugin's `token.mjs` and run one more tick; (3) approve it again in Settings > Plugins, add a second claiming copy `acme-github-two` and approve it, run one tick, then press **Use this one: acme-github**; (4) remove both plugins with **Remove** in Settings > Plugins, set `AVOOZL_GITHUB_TOKEN` to a token the fake GitHub accepts, and run one tick.
  - Expected: (1) the `.avoozl.json` copy shows as invalid naming `.avoozl.json plugins.0` and claims nothing; the fake GitHub's log shows separate token requests for `check-in`, `spec-issues` and `land` with the job table's permission sets, each token used only on `acme/api`, and the landing push authenticated through the helper over the rewritten https URL; `octo/tools` is read and landed with `gh`'s token, and the fake `gh` log shows runs only for it; every commit on both remotes has the person's git author and committer; the pre-push hook's environment file and every worker environment hold no token; Settings > GitHub > GitHub calls shows "acme: signed in through acme-github as acme-bot[bot] (per-job permissions)" with a remaining life and "everything else: signed in with gh"; (2) every GitHub call for `acme` refuses with "approve acme-github again" and the fake `gh` log shows no run for `acme`, while `octo/tools` still reads with `gh`; (3) the clash item appears with **Use this one** for each plugin, no GitHub call is made until the pick, and work resumes after it; (4) Settings > GitHub > GitHub calls shows "every owner: signed in with env (full access)", and the tick reads and lands with that token.
  - Expected result observed; receipt at `docs/evidence/pc-p1-credentials.md`, with no image committed.
  - Failure means: any call goes out without a job, a token reaches another repository, a worker, a hook or a store, the fake `gh` runs for an owner a plugin claims, the `.avoozl.json` copy claims anything, a commit's author or committer differs from git config, or a refusal records work as done.
