---
repo: avoozl
category: Planning
---

# Specs, tasks and epics

## Requirements

### Introduction

This spec covers how Avoozl reads a spec as a task graph: the Markdown layouts,
`tasks.md` and its task IDs, refs and tags, manual tasks, parent specs and
phases, where specs are found and the branch they live on. Approval is in
[avoozl-review](avoozl-review.md).

#### Requirement 4: Specs become task graphs

1. A spec SHALL be written by a person or a chat running the `avoozl-spec`
   skill, and Avoozl SHALL read it from disk or from the specs branch.
2. Every task SHALL have a stable ID in its checklist line.
3. A task with children SHALL be a group, and one without a leaf. Only leaves
   SHALL be claimed; a group's box SHALL follow its children.
4. Waits SHALL follow list order, including the `(**PARALLEL**)` groups and
   phases in [Workflow v1](../docs/github-workflow.md#3-order).
5. WHEN a leaf has no plain sub-bullet, an ID is used twice, a tag is written
   wrong, or a linked spec does not exist THEN `avoozl spec lint` SHALL report
   it, and the same inputs SHALL give the same result.
6. No task SHALL be claimed until a commit on the specs branch approves its
   current text under Requirement 114.

#### Requirement 30: Plans come from Markdown specs

1. A spec SHALL be `<specs.path>/<name>.md` or `<specs.path>/<name>/`, both
   working in one repository, named by file stem or folder; two layouts with
   one name SHALL be refused (Requirement FS1).
2. Bugfix specs SHALL be supported the same way as feature specs.
3. Specs SHALL live in the planning repository in plans-repo mode and in the
   code repository in single-repo or local mode.
4. Lint SHALL refuse a spec with no task list (Requirement FS1).
5. Every task checklist item SHALL start with a backticked task ID. Lint SHALL
   refuse an item with no ID and any ID used twice.
6. Avoozl SHALL map checklist items to tasks only by these IDs and derive waits
   from list order (Requirement 4.4). A `$` sub-bullet SHALL be refused with its
   fix (`facts.removed-key`).
7. The `avoozl-spec` skill SHALL write specs into this layout.
9. A spec's category SHALL come only from a `category:` front-matter key in its
   single file, `requirements.md` or `bugfix.md`. Avoozl SHALL read it, never
   write it, and never infer one from a title or path; a spec without one is
   Uncategorized. Malformed front matter SHALL warn with its file and line,
   not block approval. The Specs view SHALL group specs by category.

#### Requirement 59: Parent specs and phases

Design §6.9.

1. A parent spec SHALL link each member spec with a Markdown link to
   `<specs.path>/<name>/tasks.md` in a task title. That task SHALL be a spec
   group whose children are the linked spec's phases, so its tasks wait as the
   parent's list orders them. See [linked
   specs](../docs/github-workflow.md#6-linked-specs).
2. Lint SHALL refuse a spec group whose linked folder does not exist (unless an
   earlier open task in the same list stands for it), a spec linked as a spec
   group more than once in the repository, and a spec group with sub-items of
   its own.
3. Lint SHALL refuse the front-matter keys `kind` and `epic` with the fix "link
   member specs from the parent's task titles".
5. A **phase** SHALL be a group of tasks inside one spec: the nearest `##`
   heading above its item in `tasks.md`, whose text is its title. A task under
   no heading SHALL sit under its spec as **No phase**. Phases SHALL run in
   order (Requirement 4.4) and add no other edges.
6. Avoozl SHALL NOT invent a grouping named after a file. No view, list, filter
   or brief SHALL show a raw `doc:` ID or a file path as a group.
10. The Graph SHALL drill into a spec's phases, then a phase's tasks, with Back
    stepping out one level at a time (Requirement 60).

#### Requirement 61: Manual tasks

Design §4.16.

9. A leaf whose title ends with `(**MANUAL**)` SHALL be a step a person does;
   its plain sub-bullets say what the person checks. Lint SHALL refuse the tag
   on a group and any other form of the word `manual` in parentheses or bold.
10. Avoozl SHALL never claim, check, review or land a manual leaf, or list it in
    the ready leaves a worker or the tick reads. Tasks after it SHALL wait until
    it is done.
11. Until the tasks it waits on are done, a manual leaf SHALL sit in **Blocked
    or waiting**; then in **Needs you** with the reason "Waiting for a person:
    <title>", in every view.
12. The task drawer SHALL show a manual leaf's done bullets and **Mark done**,
    a dialog offering **Done**, **Skipped** or **Refused** that records who,
    when and the choice. Done and Skipped SHALL release the tasks waiting on
    it; Refused SHALL keep them held. Skipped SHALL show on the task.
13. Marking a manual leaf done or reopening it SHALL be in the page, the CLI and
    `plans_control` (Requirement 56.2).
15. Flow timing (Requirement 43) SHALL count a manual leaf's time in Needs you
    as waiting on a person, and leave it out of first-pass rate.

#### Requirement 111: Tasks in tasks.md

Design §4.40.

1. A task SHALL be a checkbox line with an ID and a title. Each plain sub-bullet
   under a leaf SHALL be one checkable result. An item with sub-items SHALL be a
   group and SHALL have no plain sub-bullets.
2. Each task SHALL wait for the one above it in the same list. A group whose
   title ends with `(**PARALLEL**)` SHALL run its children side by side. A
   `(**MANUAL**)` leaf SHALL be done by a person, never an agent.
3. A task's phase SHALL be the `##` heading above it, and a title linking
   another spec's `tasks.md` SHALL make a spec group (Requirement 59.1).
4. `tasks.md` MAY start with front matter whose one key is `repo`, the
   repository the spec changes.
5. Lint SHALL refuse, with file and line: any `$` bullet (`facts.removed-key`,
   with its fix); a front-matter key such as `kind` or `integrationBranch`
   (`frontmatter.removed-key`); a leaf with no plain sub-bullet
   (`done.missing`); a group with one (`group.bullets`); a misspelled or
   misplaced `(**PARALLEL**)` or `(**MANUAL**)` tag; a group's box that
   disagrees with its children (`group.box`); a `Status:` line; and a folder
   that holds `avoozl/manifest.json`.
6. The revision hash SHALL cover the spec's prose and tasks, not their layout,
   and leave out checkbox marks. A changed hash SHALL need a normal approval.
7. Avoozl SHALL parse a spec once, store its revision, and parse again only when
   the revision changes.
9. The spec steering text SHALL tell agents never to write
   `avoozl/manifest.json`.

#### Requirement 115: Task IDs and refs in tasks.md are checked and linked

Design §4.43.

1. A task ID SHALL be a code span holding `[A-Za-z0-9][A-Za-z0-9._-]*`
   (`` `dl-1` ``, `` `parse` ``, `` `1.2` ``), and IDs compare exactly. An ID
   not in a code span, as `- [ ] dl-1 Open the decision` or Kiro's bare `1.`,
   SHALL be a lint error naming the line. The spec skill converts bare IDs
   to code spans.
2. A trailing `[...]` on a title SHALL be read as requirement refs and a
   trailing `(...)` as design refs, each comma-separated, and the title shown
   without them. A trailing bracket whose first entry is not ref-shaped SHALL
   stay title text. Refs are stripped for display only: the task text a lease
   records and compares keeps them.
3. A requirement ref SHALL be `R<n>` for a `Requirement <n>:` heading, or the
   heading's own ID (`DL2` for `Requirement DL2:`), with an optional `.<m>`
   for its criterion `<m>.`. A design ref SHALL be `§` and the number a
   `design.md` heading starts with (`§4.26`, `§D1`). Either list MAY name a
   fact row (`| F20 |`) of its own file. A range (`R4.1–R4.3`, `NK1 to NK3`)
   SHALL check both ends.
4. Lint SHALL refuse a ref of the wrong form, or one the spec's own requirements
   or design file does not define, naming the ref, the file it is missing from
   and the task's line.
5. The spec page SHALL show a task's refs as chips that open the file at the
   requirement, criterion or design section; in a single-file spec both kinds
   open the same file.
6. Refs and the ID's form SHALL be part of the spec text the revision hash
   reads, as all of `tasks.md` is.
7. Every spec in this repository SHALL lint clean under the ref rules.

#### Requirement FS1: Spec layouts and discovery

Design §FS1.

1. `.avoozl.json` at the root of the spec repository SHALL accept `specs.path`,
   one folder relative to that root, default `.kiro/specs`. Avoozl SHALL refuse
   a value that is absolute, names a `.` or `..` folder, or resolves through a
   symlink outside the checkout. The path names the folder; `specs.branch`
   (Requirement 117) names where it is read.
2. Listing, reading, creating, approving, ticking and reviewing SHALL use the
   resolved path. Rebuild SHALL read approvals and ticks in both layouts. Moving
   a single file between layouts SHALL keep the spec name and task IDs naming
   the same work.
3. A task list SHALL be the only required part: a subfolder's `tasks.md` or the
   `## Tasks` section of its one Markdown file; a file directly under
   `specs.path` SHALL use `## Tasks`. The section SHALL run to the next heading
   of level 2 or 1, its `###` headings SHALL be phases, and every other line
   SHALL be spec text. A `tasks.md` plus a `## Tasks` file, or two such files,
   SHALL be a lint error naming both. `requirements.md` (or `bugfix.md`) and
   `design.md` SHALL be optional, and a folder SHALL hold at most one of
   `requirements.md` and `bugfix.md`.
4. Every other Markdown file directly in the folder SHALL be spec text: hashed,
   written by Approve, read from approval commits and named to workers as
   context. Files in subfolders, non-Markdown files and symlinks SHALL NOT be.
   The 1 MB per-file limit SHALL hold, with at most 50 spec files per folder.
5. A requirement ref SHALL resolve in `requirements.md`, `bugfix.md` or a single
   file's `## Requirements`; a design ref in `design.md` or a single file's
   `## Design`. Lint SHALL refuse a ref whose source or target is missing.
6. Kiro's `requirements.md` (or `bugfix.md`) + `design.md` + `tasks.md` layout
   SHALL read, hash and lint, including a bugfix spec's Unchanged Behavior
   acceptance and the front-matter category.
7. The skills and `docs/github-workflow.md` SHALL describe the path setting, the
   one required file and other files as spec text.
8. Tests SHALL cover a custom path, both layouts in one repository, a duplicate
   spec name, a flat spec's approval and tick, rebuild from Git, a folder with
   only `tasks.md`, refs with and without a source, and path validation.
9. Every reader of the task list (parser, lint, revision hash, ticks, landing,
   rebuild, spec page) SHALL find it through one shared function
   (`src/app/specs/spec-tasks.ts`). A task that links a spec MAY target that
   spec's `tasks.md` or its single file.

#### Requirement 117: A repository names the branch its specs live on

Design §4.45.

1. `.avoozl.json` SHALL accept `specs.branch`, one branch name, default the spec
   repository's base branch. No other key SHALL say where specs live.
2. Avoozl SHALL read the spec folders from the specs branch.
3. An approval SHALL be an approver's commit on the specs branch; Approve SHALL
   commit there, and ticks SHALL be read and written there. Code SHALL still
   land on each code repository's own base branch.
4. Plans-repo mode with the specs on a branch of the planning repository SHALL
   work with this setting alone.
5. Avoozl SHALL NOT forward pull requests or code between repositories. The
   pre-push content rule runs on normal landing.
6. Tests SHALL show, in plans-repo mode with `specs.branch`: a landing ticks the
   spec on that branch, leaves the planning repository's main alone, and another
   machine reads the tick there; Approve commits on the specs branch; and an
   approver's commit there approves on the tick.

## Design

#### 4.16 Manual tasks

```markdown
- [ ] `review` Review with the team (**MANUAL**)
  - The team agreed the runtime and protocol results are good enough
```

A manual task that names `checks`, `agent`, `model` or `paths`, or has no
repository, is `spec.manual-field` (`plan-quality.ts`). Once ready it is a
`needs-human` row, reason `manual-ready` (`page-views.ts`): "This manual task
is ready." The drawer's **Manual** box is `ManualTask.tsx`; Refused is a no-go.
`task.manual.complete` and `task.manual.reopen` (`manual-tasks.ts`) back the
page, CLI and `plans_control`. Flow records the time from its last blocker
finishing to Mark done as waiting on a person (`recordSpan`).

#### 4.40 Tasks in tasks.md

`specs/order.ts` orders the tasks; `waitsOf` derives the edges.

```markdown
---
repo: app
---

## Phase 1: Config

- [ ] `cfg-1` Validate config [R1.2]
  - An unknown key is reported with its JSON path
- [ ] `cfg-2` Report and recover (**PARALLEL**)
  - [ ] `cfg-2.1` Report unknown keys
    - Each unknown key is named once
  - [ ] `cfg-2.2` Keep the last good config
    - A bad file leaves the running config in place
- [ ] `cfg-3` Sign off on the error wording (**MANUAL**)
  - The owner has read every message in `errors.md`
```

The task after a `(**PARALLEL**)` group waits for all its children; a nested
group is in order unless its own title carries the tag. Tags end the title,
after any refs, written exactly. `spec-facts.ts` turns front matter and items
into `{tasks}` for `parseSpec`, with each item's line; it reads no task fact.

**Lint codes** (errors), from `spec-facts.ts`, `spec-plans.ts`, `order.ts` and
`graph.ts`:

| Code | When |
| --- | --- |
| `facts.removed-key` | Any `$key:` sub-bullet, or a refused front-matter key such as `checks`, with its fix |
| `frontmatter.removed-key` | A `kind`, `epic`, `integrationBranch` or `integrationSync` key |
| `facts.unknown-key` | An unknown front-matter key |
| `frontmatter.repo` | No `repo` in a workspace with more than one repository |
| `parallel.size`, `parallel.leaf`, `parallel.tag` | The tag on a group of fewer than two, on a leaf, or written another way |
| `manual.tag`, `manual.group` | The manual tag written another way, or on a group |
| `link.missing`, `link.twice`, `link.children` | A spec group's link that names no folder, names one spec twice, or has sub-items |
| `graph.stale`, `graph.markers` | The graph block differs from the list, or its markers are broken |
| `spec.manifest-left` | A leftover `avoozl/manifest.json` |

**Revision hash.** `specHash` covers each prose file without a `Status:` line,
the task file without checkbox marks and front matter, and the parsed front
matter and items as one JSON text. The parsed revision is kept in SQLite.

#### 4.43 Task IDs and refs in tasks.md

`specItems` (`spec-plans.ts`) reads the first token as the ID, code span or
bare; `taskToken` (`spec-refs.ts`) writes it as a code span, as
`proposeSpecWork` does. `splitRefs` takes a trailing `(...)`, then a trailing
`[...]`, off the title when the list's first entry starts with `§` or capitals
and a digit; a tag after the refs stays at the end. A criterion belongs to the
`Requirement X:` heading above it until the next heading of the same or a
higher level. `resolveRefs` gives `task.ref-form` and `task.ref-unknown`. A
proposal carries refs as `{kind, ref, file, line}`, which approval copies onto
the task. A chip (`TaskRefs.tsx`) opens the file's tab at the marked block at
or above the ref's line.

Refs resolve in the spec's own files only, so a ref never breaks when another
spec moves. Ranges check their ends, not every member, because a criterion list
may skip numbers.

#### FS1. Spec lookup and task lists

`specs-path.ts` resolves `specs.path`, a setting of the spec repository, not
the workspace; `validateSpecs` in `layered-config.ts` checks it.
`readSpecFolder` checks both locations, rejects a duplicate and reads
each regular Markdown file directly in a subfolder. `revisionFiles(files)`
orders Kiro's files first, then the rest by name, for `specHash`. `parseSpec`
refuses no task list, two (`spec.tasks-twice`), or both prose kinds; no
`bugfix.md` means a feature spec.

**Task file.** `spec-tasks.ts` finds `tasks.md`, else the one file with a
`## Tasks` heading outside a fence. A single file's task text keeps its line
numbers: front matter, the section and link definitions stay, other lines go
blank, and headings under `## Tasks` lose one `#`, so the parser, phases,
ticks and diagnostics read it as `tasks.md`. A proposed
task goes at the section's end (`addTaskLines`). Approve writes every spec file
and removes ones the reviewed revision left out. `specTextNotes` in
`delivery.ts` names the spec's files and folder in a worker's brief.
`refSources` indexes a single file's `## Requirements` and `## Design` with its
line numbers, or the prose files; a missing source is `task.ref-file-missing`.

#### 4.45 The specs branch

`specsBranch` (`specs-branch.ts`) gives the setting, else the checkout's
repository `baseBranch`, else `main`. Spec folders are read from the spec
checkout on disk (`specHomes`); a checkout on another branch adds one line to
`homeErrors`. `applyBaseTicks`, `applyMainApprovals`, `tickPlansRepo`,
`approvalBase` and `commitApproval` take the specs branch. In plans-repo mode
the planning checkout holds `.avoozl.json` and is on the specs branch.

#### 6.8 Plan layouts

Use one file for a short spec and a subfolder to keep a split spec together. A
bare number ID (`1`, `2.14`) becomes `<name>.<token>`; any other token is used
as is. IDs are unique across the workspace. A `[x]` mark on the specs branch
completes its task (§4.41). Lint refuses an approved ID whose item text changed
without a new approval, so a task Kiro's **Sync Files** renumbers fails instead
of moving to other work.

#### 6.9 Linked specs and phases

A parent spec groups specs that land together; tasks are never issues.

```markdown
- [ ] `ctx-spec` Write the spec for [epic context]
  - `epic-context` lints clean on `spec/epic-context`
- [ ] `ctx-build` Implement [epic context]

[epic context]: ../epic-context/epic-context.md
```

`ctx-build`'s children are ready once `ctx-spec` is ticked and `epic-context` is
approved. Specs no spec group links do not wait on each other. A phase's ID is
its heading's slug, made unique within the spec by a `-2` suffix.

**GitHub.** Publication (`src/app/specs/spec-publication.ts`) makes one issue
per approved spec, in the repository that holds it, with a hidden mark line. For
a spec in an epic it also makes the epic's issue, typed `epicIssueType` when
set, and links the spec issue as its sub-issue when GitHub allows. An issue the
workspace already holds is reused, and publishing again writes nothing.

**Views.** The Graph shows one spec, an epic, or every spec, with drill-in
from a spec group to its linked spec's phases and tasks. The Specs view
filters by epic.

## Tasks

### Phase 21: Epics and phases

- [x] `21.1` Parent specs link their member specs, after Phase 3's proofs [R59.1–R59.3] (§6.9)
  - Tests cover each criterion of R59.1–R59.3; `specGroupOf` in `src/app/specs/spec-plans.ts` makes the spec group.
- [x] `21.2` Phases from the manifest and `tasks.md` headings, after 21.1 [R59.5, R59.6] (§6.9)
  - Each task gets a phase from its `phase` value, else its nearest level-2-or-lower heading, else No phase; the store keeps cross-plan epics only and tasks lose `epic`; capture and catalog paths make no `doc:` epics, and `specOf` reads the plan or source reference.
- [x] `21.3` Epic and phase reads on the page, CLI, and MCP, after 21.2 [R59.10] (§6.9)
  - An epic read gives goal, what done means, member plans with status and progress, and open decisions; plan and task reads carry epic and phase; progress is computed, never stored; reads join the grouped MCP tools (R56).
- [x] `21.5` Views use epic and phase, after 21.3 [R59.6, R59.10] (§6.9)
  - Graph levels All > Epic > Plan > Phase > task with the back stack; separate Epic and Phase filters in Graph, Delivery, and Plans; the plan left column shows its epic link and phases; the epic page; no `doc:` ID or path shown anywhere.

### Phase 22: Manual tasks

- [x] `22.1` Manual leaves in lint and the tick, after 21.1 [R61.9–R61.11, R61.13, R61.15] (§4.16)
  - Tests cover each criterion of R61.9–R61.11, R61.13 and R61.15; `manual: true`; `spec.manual-field`; left out of verification and integration; Needs you tagged Manual; `task.manual.complete` (Done or Skipped, outcome) and `task.manual.reopen` are person only and refused over MCP; Flow also skips time to fix.
- [x] `22.4` The Mark done dialog for a manual leaf, after 22.1 [R61.12] (§4.16)
  - The dialog also saves an outcome note; checked by drawing the page and looking at it.

### Phase 67: Task IDs and refs in tasks.md

- [x] `67.1` Check task IDs and link requirement and design references [R115] (§4.43)
  - Tests cover each criterion of R115; `spec-refs.ts`, `specItems` and `parseSpec` in `spec-plans.ts`, `PhaseTasks` in `PlansView.tsx`.

### Phase FS: Flexible spec folders

- [x] `fs-1` specs.path, only tasks.md required, other Markdown as spec text [FS1] (§FS1)
  - Tests cover each criterion of FS1.1–FS1.6 in `src/app/specs/test/flexible-specs.test.ts`; `specs-path.ts`, `readSpecFolder` and `revisionFiles` in `spec-plans.ts`, `resolveRefs` in `spec-refs.ts`, `git-approvals.ts`.
- [x] `fs-2` A spec in one file, its tasks under ## Tasks [FS1.3, FS1.8, FS1.9] (§FS1)
  - Tests cover each criterion of FS1.3, FS1.8 and FS1.9 in `src/app/specs/test/single-file-spec.test.ts`; a tick in the section changes no spec text and the prose does; `docs/github-workflow.md` rule 1.2 and `workflow-kit/cases/single-file-spec` cover both layouts.

### Phase 69: The specs branch

- [x] `69.1` A repository names its specs branch, after 66.1 [R117.1, R117.2, R117.3, R117.4, R117.5, R117.6] (§4.45)
  - Tests cover each criterion of R117 in `spec-ticks-landing.test.ts` and `git-approvals.test.ts`; `specs-branch.ts`, `approvalBase` in `operations.ts`, `tickPlansRepo` in `spec-ticks.ts`.
