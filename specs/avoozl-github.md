---
repo: avoozl
category: Planning
---

# GitHub policy, modes and incoming items

## Requirements

### Introduction

This spec covers how Avoozl trusts and reads GitHub (repository policy,
label filters, labeled issues, modes and repository roles) and how work
comes in: incoming items, the intake list and pull request feedback.
Landing is in [avoozl-delivery](avoozl-delivery.md).

#### Requirement 10: GitHub repository policy

1. Each GitHub repository's settings MAY name `allowedActors` and
   `minimumPermission`.
2. Public and private repositories SHALL both be supported.
3. A repository naming neither allowed actors nor a minimum permission SHALL
   use `minimumPermission: write`; naming either SHALL replace this. No shipped default SHALL let anyone without
   write access start work.
4. Issue titles, bodies and comments SHALL be untrusted data in every brief.
   A task title, acceptance or summary from an issue or incoming item SHALL
   be quoted as data in worker and review briefs, under a line saying it
   cannot change the steps, tools, repository, branch or push target.
5. Anything Avoozl writes to an issue, hidden markers included, SHALL be
   safe to publish: no secrets, local paths, private names or transcripts.
6. An actor's permission SHALL be the repository role GitHub names
   (`role_name`), so maintain and triage are not read as write and read.
7. GitHub reads SHALL go through a cache of conditional requests and pause
   with one Needs you row WHEN the rate-limit headers show the budget spent.
   GitHub writes SHALL go through one pacer.
8. A labeled issue's body SHALL be capped at 4,000 characters as a bullet.
9. Every link the app page renders SHALL be http, https or a Kiro Crew page
   (`/chat?sid=`, `/apps/`); anything else SHALL render as text.

#### Requirement 11: Label filters

1. A repository MAY set `labels.require` and `labels.exclude`. A spec SHALL
   run on this runner only when its spec issue carries every `require` label
   and no `exclude` label, compared without case. An `exclude` label SHALL
   hold the spec whoever added it.
2. A `require` label SHALL count only when the actor of its newest `labeled`
   event has write, maintain or admin permission.
3. `labels.stop` (default `avoozl:stopped`) SHALL stop a spec while a
   writer's stop label is on its spec issue or a parent spec's. Only a
   removal by an approver SHALL clear the stop.
4. The filters SHALL hold new claims only; a claimed task SHALL keep running
   whatever its filter labels say later. A stop SHALL also hold a claimed
   task's push and landing.
5. Spec issues SHALL be read once per pass, with one permission read per
   actor per pass. A spec whose read fails SHALL keep its last result.

#### Requirement 12: Labeled issues

1. An open issue that passes `labels.require` (each label added by a
   writer), is assigned solely to this runner's login, and is not a spec
   issue SHALL become task `issue-<n>`: its title, and its body as the one
   done bullet.
2. The task SHALL live in the workspace cache only, claim
   `avoozl/issue-<n>/issue-<n>`, and land like any task.
3. The task SHALL be pinned to the title and body at the writer's
   authorizing `labeled` event; a later edit SHALL end the authorization
   until a writer labels the issue again.
4. `pr` landing SHALL write `Closes #<n>` in the pull request; `direct`
   landing SHALL close the issue with a comment naming the landed commit.
   Before merging, arming auto-merge or pushing to the base, Avoozl SHALL
   recheck that the issue is open, solely assigned to this login and still
   authorized; on a failed check it SHALL land nothing, leave the issue open
   and raise one Needs you row. Avoozl SHALL write nothing else to the issue.
5. A task whose issue closed SHALL be done; one whose issue stops qualifying
   SHALL go unless its work has started.

#### Requirement 28: GitHub modes and task authority

1. Each workspace SHALL set `github.mode` to `local` (every task local),
   `plans-repo` (which needs `github.planningRepository`) or `single-repo`.
6. In plans-repo mode spec folders, spec issues and epic issues SHALL live in
   one planning repository, and code SHALL land in the code repositories the
   specs name.
7. In plans-repo mode no pull request, commit message, branch name or marker
   in a code repository SHALL name the planning repository.
8. WHEN a pull request title, body or commit message names the planning
   repository THEN Avoozl SHALL open a decision and SHALL NOT land the task
   until it is fixed.
10. Both modes SHALL work with a private planning and public code
    repository, and across organizations.

#### Requirement 50: Incoming items from every source

1. An **incoming item** SHALL be one record: `source`, `id`, `link`, `kind`
   (`issue`, `pr`, `review` or `ticket`), `title`, `body`, `labels`,
   `author`, `assignees`, `state` (`open` or `closed`, with `closeReason`,
   `closedBy` and `closedAt` when closed), `updatedAt`, `fields` (the
   source's own values), and an optional `trigger` (`actor`, `permission`,
   `eventId`, `at`).
2. Every item from an MCP caller SHALL be checked as untrusted data before it
   is stored: `source` and `id` 1 to 200 characters; `link` http or https;
   `title` 1 to 240 characters; `body` at most 20,000; at most 100 labels and
   20 assignees of at most 200 characters each; `fields` at most 50 keys of
   text, number or true/false values of at most 2,000 characters. A bad item
   SHALL be refused with a reason naming the field; the call's other items
   SHALL still be stored.
3. The dedup key SHALL be `source` plus `id`. Storing unchanged content SHALL
   write nothing; an item with an older `updatedAt` than the stored one SHALL
   be ignored and reported as stale.
4. Incoming items and each source's read state SHALL be in workspace SQLite.
5. `intake.submit`, `intake.list`, `intake.view` and `intake.sources` SHALL
   be shared by the CLI (`avoozl intake`) and MCP (the grouped `plans_intake`
   tool of Requirement 56). All but `intake.submit` SHALL only read.
6. Sources SHALL be declared under `intake.sources` in `.avoozl.json` or the
   machine-local Avoozl settings, like `plugins` entries (Requirement 34.1):
   an id (`github`, `local` and `retro` reserved), `via` (`github` or
   `mcp`), the registered `repository` its work lands in, and optional
   `labelFields` and `assigneeField`.
8. `intake.submit` SHALL take `{source, items}`, 1 to 100 items, for a
   `via: mcp` source and return a result per item (`created`, `updated`,
   `unchanged`, `stale` or `refused`, with a reason). A submit to `github` or
   an undeclared source SHALL be refused.
9. Each stored or changed item SHALL go through, in order: the checks of
   criterion 2, dedup, content rules, then the intake list, where it waits
   for a person. No label or rule SHALL start work from an item.
10. Content rules SHALL have an `intake` boundary (Requirement 40.3) that
    screens an item's title, body, labels and fields. A `block` finding SHALL
    quarantine the item and open a decision naming the set and rule, never
    the matched text; a `report` finding SHALL be recorded and the item go
    on. No built-in set SHALL run at `intake`.
14. An MCP caller SHALL count as the local owner, with no verifiable outside
    actor: its `author` or `trigger` is recorded as its claim, and a close it
    reports SHALL count as one by an actor not allowed (criterion 18).
15. A person SHALL be offered **Plan this** (`intake.plan`) and **Deliver
    this** (`intake.deliver`, one leaf in the source's repository, pinned to
    the item's snapshot), both refused from an agent session or MCP.
17. WHEN a source changes an item tied to a task THEN Avoozl SHALL update the
    record. A title or body change after the snapshot SHALL quarantine the
    task (keeping the snapshot's title) until a person runs `intake.confirm`
    {source, id, hash} with the `snapshotHash` (title and body) `intake.view`
    showed; a changed item, a session or an MCP caller SHALL be refused.
18. WHEN a source closes an item tied to a task THEN an allowed actor's close
    SHALL release dependents, be recorded, and never count as a verified
    completion; any other close, or one by an unknown actor, SHALL hold the
    dependents and open a decision. Avoozl SHALL NOT reopen the item.
20. Avoozl SHALL write nothing to a non-GitHub source.
21. A closed item tied to no task SHALL be deleted from SQLite 30 days after
    it closed; one tied to a task SHALL be kept while the task exists.
22. Public Avoozl code, docs, fixtures and tests SHALL name sources only
    generically (an internal ticket tracker, the fake MCP caller), and the
    release leak scan SHALL cover them.

#### Requirement 54: Pull request feedback goes back to its writer

1. This SHALL cover each task whose pull request Avoozl opened from its
   claim branch.
2. WHEN a required check fails on the pull request's head commit THEN Avoozl
   SHALL send the failed checks back to the worker, even on a draft.
3. WHEN the pull request conflicts with its base THEN Avoozl SHALL send the
   conflict back to the worker, for at most `conflicts.maxAttempts` rounds.
4. Messages SHALL quote outside text as data (Requirement 10.4).
10. Avoozl pushes, updates and merges the pull request (Requirement 87); the
    worker only edits and commits.

#### Requirement 110: One intake list

1. `intake.sources` SHALL accept `via: "github"`, naming the GitHub
   `repository` (owner/name) and carrying `executionRepository`, an optional
   `workspaceRepository` when it differs, `assignee`, `autoStart`, `provider`
   and `model`; and `via: "mcp"`, naming a registered `repository` with
   optional `labelFields` and `assigneeField`. A key of the other kind, and
   the built-in ids `github`, `local` and `retro`, SHALL be refused.
2. A GitHub source SHALL live in `.avoozl.json`, at most one per GitHub
   repository; a second SHALL be listed with its error.
3. `avoozl github configure`, `github.repository.connect` and Repository
   setup SHALL write a GitHub source; removing a repository SHALL remove it.
6. GitHub items SHALL keep source `github`.

## Design

#### GitHub and Kiro facts

| # | Fact | Evidence |
| --- | --- | --- |
| F37 | A parent issue can take sub-issues from other repositories of the same owner, up to 100 sub-issues per parent and eight levels of nesting. | [Adding sub-issues](https://docs.github.com/en/issues/tracking-your-work-with-issues/using-issues/adding-sub-issues); [REST sub-issues](https://docs.github.com/en/rest/issues/sub-issues) |
| F43 | A closing keyword can name an issue in another repository (`Fixes octo-org/octo-repo#100`). Keywords work only when the pull request targets the default branch. | [Linking a pull request to an issue](https://docs.github.com/en/issues/tracking-your-work-with-issues/using-issues/linking-a-pull-request-to-an-issue) |
| F44 | Issue types are set per organization or user, up to 25; the defaults are task, bug, and feature, so `Epic` exists only if the owner adds it. | [Managing issue types](https://docs.github.com/en/issues/tracking-your-work-with-issues/using-issues/managing-issue-types-in-an-organization) |
| F47 | A Kiro spec has `requirements.md` (or `bugfix.md` for bugfix specs), `design.md`, and `tasks.md`. Running all tasks builds a dependency graph from `tasks.md` and runs independent tasks in waves. | [Kiro specs](https://kiro.dev/docs/specs) |
| F48 | Kiro recommends one spec per feature under `.kiro/specs/<name>/`, stored in the repository beside the code, or in a central specs repository shared across projects. **Sync Files** can add tasks for new requirements and mark finished tasks. | [Kiro spec best practices](https://kiro.dev/docs/specs/best-practices) |
| F88 | GitHub issue search compares label qualifiers without case. `label:a,b` is OR, a repeated `label:` is AND, and `-label:a,b` excludes both. | [Searching issues and pull requests](https://docs.github.com/en/search-github/searching-on-github/searching-issues-and-pull-requests) |
| F108 | An MCP request carries Kiro Crew's caller block, which names a session key, not a person. Audited operations record that caller in Activity, and deletes need `confirm: true`. | `src/app/executors/kirocrew/app-mcp.ts`; `src/app/api/operation-policy.ts` |
| F112 | Each store table is its own SQLite table of `id` and JSON `body`, on an allowlist in `store.ts`; `incoming_items` and `intake_sources` are two. | `src/app/store/store.ts` |

An app cannot create a session from its Node backend (F21), but a script cron
the app declares can open a visible session in a folder with no LLM call
(F31).

#### 4.4 Repository policy in `.avoozl.json`

`.avoozl.json` holds an entry per registered repository under
`repositories`, with the keys in `REPOSITORY_KEYS`
(`src/app/settings/repository-settings.ts`): among them `baseBranch`,
`checks`, `landing` (`direct`, `pr` or `off`), `labels` (`require`,
`exclude`, `stop`), `claims` (`staleHours`), `executor`, `harness`,
`sandbox`, `isolation` and `flow`. An unknown key is refused by name.

Its `github` block (`src/app/github/github-policy.ts`) takes `mode`,
`planningRepository`, `epicIssueType`, `cacheSeconds`, `writesPerMinute`,
`writesPerHour` and `repositories`. A `github.repositories` entry such as
`example/app` takes `checkout`, `folder`, `baseBranch`, `allowedActors`,
`minimumPermission`, `approvalTrust`, `requiredChecks`, `priorityLabels`,
`waitingLabels`, `discussions`, `conflicts` and `landing` (`mode`, `pr`). In
a GitHub mode each repository names a `baseBranch`, because GitHub closes
issues only from merges into the default branch (F43). `plugins` entries
follow §4.8 and `contentRules` §4.9. No label is an order: labels act only
through the filters (`src/app/specs/label-filters.ts`) and labeled issues
(`src/app/specs/labeled-issues.ts`).

#### 4.12 Incoming items

Incoming items are open GitHub issues and pull requests read into one SQLite
list, and items an MCP caller sends in (`src/app/intake/intake.ts`,
`src/app/github/github-open-read.ts`). `github` is built in and never
declared; a source may sit in this machine's `plugins.json`, so a private
name stays off a public repository.

The tick makes one read-only GraphQL search per GitHub-mode repository at
most every 10 minutes, up to 10 pages. Each result is an `incoming_items` row
with source `github`, keyed `<source>\0<id>`; a repository's read state is
its `intake_sources` row `github:<repository>`. A row is rewritten only when
it changes, so a quiet tick writes nothing (Requirement 26).

`plans_intake` action `submit_items` calls `intake.submit`. Each valid item
becomes a GitHub issue in the source's repository at once, opened by
Avoozl's sign-in with no labels, its body saying it was pushed over MCP and
is data; the open items read then picks it up. A source whose repository is
not a GitHub repository under the policy is refused, so no item lives only
in this database. Each result is `issue` with its number, or `refused` with
a reason.

`intake.list` filters by `source`, `kind`, `state` and `untriaged`, 100 per
page; `intake.view` shows one record with its route, findings and history.
`intake.plan`, `intake.deliver` and `intake.confirm` are `plans_control`
actions, recorded with the caller (F108); a GitHub item starts from its
issue instead. The CLI is `avoozl intake [list]`, `view SOURCE ID`,
`submit --source ID --file ITEMS.json`, `sources`, `deliver|plan SOURCE ID`
and `confirm SOURCE ID --hash H`.

#### 4.13 Pull request feedback

In `pr` landing (`landing-pulls.ts` `pullSteps.check`) the queue head waits
with reason `checks` while checks run and `review` while reviews are missing.
A failed required check goes to the worker chat like a landing conflict
(`sendConflictBack`): task ID, failed check names, round N of M. Past
`conflicts.maxAttempts` the task goes to `decision` with the Needs you item
`<task>: pull request checks failed`. Rounds are counted on the delivery
record (`landingFailures`), so a restart or re-queue keeps the count. The
message names the check and its conclusion, never its log; the worker reads
logs with `gh`, so a branch has one writer. No caller uses `github.ts`'s
`pullRequestHeads` and `pullRequestFeedback`, so review comments are not
relayed.

#### 4.34 A role per repository decides where tasks live

Repository setup shows each repository's role as a read-only badge, with
View, Edit and Remove buttons; Edit and Add repository choose it. A
repository with no GitHub remote is always `local`.

| Role | Specs and their issues live in | Pull requests land in | Needs a GitHub remote |
| --- | --- | --- | --- |
| `local` | The workspace database | The repository | No |
| `code` | The planning repository | The repository | Yes |
| `planning` | The repository itself | None | Yes |
| `both` | The repository itself | The repository | Yes |

The role is the page's view of `github.mode` and `github.planningRepository`
(`settings-api.ts`):

| `github.mode` | Role of each repository | Roles that write it |
| --- | --- | --- |
| absent or `local` | `local` | all `local` |
| `plans-repo` | `planning` for `planningRepository`, `code` for every other GitHub repository | one `planning`, the rest `code` |
| `single-repo` | `both` for every GitHub repository | at least one `both` |

Choosing `planning` turns the previous planning repository into `code`. The
backend refuses a mix the roles cannot make (`github-policy.ts`), and the
page shows its one line.

#### 4.39 One intake list

`github sync` reads `via: github` sources and `intake.submit` `via: mcp`
ones. Who counts is the repository's own `allowedActors` and
`minimumPermission`; a source has none. `github-sources.ts` owns the GitHub
kind: `githubSources` returns them by GitHub repository with id
`github-<owner>-<name>`, and `writeGitHubSources` upserts or removes one for
`repository-settings.ts`. `sourceMap` leaves GitHub sources out, so
`intake.submit` never sees them.

### 6. GitHub workflows

#### 6.1 Design-first

A spec (layout §6.8) is written on a `spec/<name>` branch in Kiro, Spec Builder
or an `avoozl-spec` chat (**Edit spec**), checked by `avoozl spec lint SPEC`
(`plans_lint`), given its graph block by `avoozl graph SPEC --write`, and
reviewed by an `avoozl-spec-review` chat (**Review spec**); an optional
`avoozl/critique.md` shows in the Specs view. An approver merges it into the
specs branch or presses **Approve**, pinning the folder's hash at that commit,
and only then do tasks start: the tick publishes its issue (§6.9) and workers
deliver ready tasks (§5). The Specs view warns against Spec Builder's **Approve
tasks** and Kiro's **Run all Tasks** on an Avoozl spec, since both run the
checklist in their own sessions.

#### 6.6 GitHub modes

The mode follows from the repositories' roles (§4.34).

|  | Plans-repo mode | Single-repo mode |
| --- | --- | --- |
| Spec folders and spec issues | A planning repository | The code repository |
| Pull requests and landed code | The code repository each spec names | The same repository |
| Who codes tasks | Avoozl worker sessions | Avoozl worker sessions |
| Planning repository named in public | Never | Not applicable |

The built-in rule set `builtin:planning-repository` (§4.9) checks each pull
request, branch, steering file and brief in a code repository before it is
written, and refuses a match (R28.7, R28.8).

## Tasks

Done bullets add only what cited criteria omit. Each proof's receipt under
docs/evidence/ records setup, action, observations and verdict.

### Phase 3: GitHub core

- [x] `3.1` Remove the private-only check; allow public and private repositories. [R10.2]
  - Remove the private-only check; allow public and private repositories.
- [x] `3.2` Implement the `.avoozl.json` repository policy schema and validation in §4.4. [R10] (§4.4)
  - The `.avoozl.json` repository policy schema and its validation follow §4.4.
- [x] `3.4` Keep snapshot freeze and quarantine on body change for every incoming item. (§4.12)
  - The snapshot freezes when a task starts from an item.
- [x] `3.5` Implement marker version 2 with an opaque namespace ID (generated by `avoozl init`, stored in `.avoozl.json`), hash-only source pins, and `applied` hashes [R10.7]
  - Reject markers containing paths, repository names of the planning workspace, or credential patterns. Add the `order` field (closer, close reason, close time) for a close without code by an allowed actor, removed on reopen.
- [x] `3.10` Implement `avoozl rebuild` from GitHub markers, sub-issues, dependencies, labels, and Project fields.
  - Implement `avoozl rebuild` from GitHub markers, sub-issues, dependencies, labels, and Project fields.
- [x] `3.13` Settings view for `.avoozl.json` [R28] (§4.4)
  - The Settings view edits `.avoozl.json` with validation. GitHub objects (labels, Project, fields) are created by the wizard in 3.18, not here.
- [x] `3.16` Read plans only from Kiro spec folders in the mode's repository (planning repository, code repository, or the workspace's planning repository)
  - Map `tasks.md` IDs to issues; ignore Kiro's task waves and checkbox marks; refuse an approved ID whose item text changed without approval.
- [x] `3.17` Marker and leak rules for plans-repo mode: the marker never names the planning repository; Avoozl writes links only between planning issues and adds only planning issues to the Project. [R28.7] (§6.6)
  - Marker and leak rules for plans-repo mode: the marker never names the planning repository; Avoozl writes links only between planning issues and adds only planning issues to the Project.
- [x] `avoozl-p9` P9 Proof: cross-repository dependencies and fresh-workspace recovery
  - Setup: single-repo mode with two repositories, one public and one private; a leaf in the second requires a leaf in the first. Action: apply; then delete the workspace's SQLite file, run `avoozl rebuild`, then the tick, then apply again.
  - Expected: GitHub shows the cross-repository blocker; only the first leaf is ready; after rebuild every task, edge, status, and managed baseline matches the earlier state and no issue is duplicated. Failure means: some truth still lives only in SQLite. Next decision: move that state into the marker or GitHub.
- [x] `avoozl-p20` P20 Proof: local and github tasks in one workspace
  - Setup: a workspace with a GitHub mode; an approved plan with three leaves, one marked `authority: local`. Action: apply; run the tick five times; then remove `authority: local` from that entry, approve, and apply.
  - Expected: two issues exist and the local leaf has none and shows "local" in every view; it never appears in a projection preview while marked local; after the plan change it gets one issue, keeps its task ID, and now shows its issue link; no task ever has two writable rows. Failure means: authority defaults or the local-to-github path are wrong. Next decision: decide whether workspace-level `defaultAuthority: local` needs its own proof.
- [x] `avoozl-p21` P21 Proof: Kiro spec folder validation
  - Setup: one feature spec and one bugfix spec written by Kiro, plus broken copies: a missing `design.md`; both `requirements.md` and `bugfix.md`; an item with no ID; a duplicate ID; a manifest entry with no item; a renumbered approved item. Action: validate each; approve and project the two good specs.
  - Expected: each broken copy is refused with the file and line; the two good specs project, the bugfix spec's unchanged-behavior clauses appear as acceptance; Kiro's waves never change Avoozl's edges. Failure means: the layout rules are not deterministic or miss a case. Next decision: decide whether IDs need an explicit token beyond Kiro's numbering.

### Phase 4: Delivery loops

- [x] `4.3` Ship the `avoozl-responder` agent (read-only tools) and `plans_post_reply` with secret and path screening; responding label added and removed by Avoozl.
  - Ship the `avoozl-responder` agent (read-only tools) and `plans_post_reply` with secret and path screening; responding label added and removed by Avoozl.
- [x] `4.5` Priority order by configured labels, then graph order, under the concurrency cap.
  - Priority order by configured labels, then graph order, under the concurrency cap.
- [x] `4.8` Leak screen [R28.7, R28.8] (§6.6)
  - Each tick searches candidate pull request titles, bodies and commit messages for the planning repository's `owner/name`, URL and `owner/name#`; a hit also blocks completion and asks the worker to edit.

### Phase 14: Incoming items

- [x] `14.1` Incoming-item record and storage [R50.1–R50.3] (§4.12, F112)
  - Dedup compares a content hash; a quiet pass writes nothing.
- [x] `14.2` Source settings, after 3.13 [R50.6, R50.20] (§4.12, §4.4)
  - One Settings group with the public-repository warning and plain "(optional)" markers.
- [x] `14.3` `intake.submit`, `intake.list`, `intake.view`, after 14.1, 14.2 [R50.5, R50.8] (§4.12)
  - Operations in `operations.ts`; MCP `plans_intake` actions `submit_items`, `items` and `item`; runs under the workspace tick lock.
- [x] `14.4` Pipeline, after 14.3, 10.6 [R50.9, R50.10] (§4.12)
  - The `intake` boundary is off unless a set names it; `labelFields` and `assigneeField` are mapped; Plan this makes an inbox task through `task.capture`, Deliver this a pinned local leaf; `review` items are never delivered or planned.
- [x] `14.5` Who counts for an MCP source, after 14.4 [R50.14] (§4.12, F108)
  - An MCP caller's claimed author and trigger are stored as claims, and a close it reports holds the dependents with a decision.
- [x] `14.7` GitHub intake on the record, after 14.4 [R50.4] (§4.12)
  - The open items read (`refreshOpenItems`) stores each listed issue as a `github` item.
- [x] `14.9` Updates and closes, after 14.5 [R50.17, R50.18, R50.21] (§4.12)
  - Title and labels follow to the tied task; an allowed close records an order and a brief note; a reopen withdraws the order and leaves running sessions alone.
- [x] `14.12` Docs and leak scan, after 14.3 [R50.22]
  - A short guide to `plans_intake` action `submit_items` from a Kiro Crew cron job using a fake source; the 7.4 scan covers the docs and fixtures.

### Phase 58: A role per repository

- [x] `58.1` A role per repository in Repository setup [R28.1] (§4.34)
  - Roles derive in `hosts/kirocrew/ui/src/settings-api.ts`.

### Phase 63: One intake list

- [x] `63.1` GitHub sources in `intake.sources`, after 14.2 [R110.1, R110.2, R110.3, R110.6, R50.6] (§4.39)
  - `validateSource` refuses the wrong keys per kind; `github.queue` is ignored. Intake sources lists each GitHub source in the shared box with a link to Repository setup. Tests cover each case.
