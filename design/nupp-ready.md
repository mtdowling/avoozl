# Nupp readiness

The skills learn what a repository like Nupp needs: a third spec format,
projection of specs that merged long ago, per-repository settings, landing
through a rebase merge queue and a fifth skill that sets a repository up.
Each change comes from the plan review of the switch to minimal Avoozl,
or from the landing of minimal Avoozl on `main`.

## Requirements

- R1. spec-to-issues SHALL read a third format, list form: a Markdown
  file under `specs/` whose `## Tasks` section is a list of nested
  checkbox items that each start with a backtick slug. The slug is the
  task ID, nesting is grouping, a group's children run in order unless
  the group ends in `(**PARALLEL**)`, a leaf's plain detail bullets are
  its acceptance, and a `(**MANUAL**)` leaf becomes an issue no session
  picks up.
- R2. spec-to-issues SHALL project a list form spec that merged long ago,
  through a projection PR. It SHALL make no issue for a task whose box is
  ticked or that has a merged PR on `avoozl/SPEC/ID` or `avoozl/SPEC/ID-N`,
  and SHALL hold the issue of a task with such an open PR until that PR
  closes. The graph comment SHALL list both. The work loop SHALL close a
  held issue when its old PR merges and free it when the PR closes
  unmerged.
- R3. A repository SHALL be able to tell lenses to read the head's CI
  results instead of running the checks.
- R4. The work loop SHALL land through a base whose merge queue or
  ruleset merges by rebase: no merge commit that resolves a conflict
  reaches the base, and no session rebases or force pushes.
- R5. A claim SHALL count as fresh from the newest of its PR head's commit
  date and its PR's `updatedAt`, which a push or a plan tick moves, and
  SHALL never go stale while its PR sits in a merge queue.
- R6. The work loop SHALL read open issues only, and page when more than
  100 are open.
- R7. The largest chunk SHALL be a repository setting, `CHUNK_MAX`.
- R8. A task PR's body SHALL say `Closes #N` for its issue.
- R9. A lens SHALL post body-only reviews, so no lens opens a thread that
  a repository requiring conversation resolution would block on.
- R10. The red base step SHALL run only for a failing check that the
  base's rules require.
- R11. Every repository setting SHALL live in one place, a
  `## Avoozl settings` section of the repository's AGENTS.md, with a
  default for each key. `STALE_HOURS` and `LENS_CHECKS` SHALL be settings
  too.
- R12. A fifth skill, repo-setup, SHALL set a repository up for minimal
  Avoozl: the ruleset, the `Minimal` workflow for any default branch, the
  `merge_group` lens gate on a merge queue repository, the labels and the
  AGENTS.md settings section. A second run SHALL write nothing. It SHALL
  stop for a person's yes before a one-way change unless its caller says
  the owner approved it for that repository.
- R13. The README SHALL describe list form, projection, the settings and
  repo-setup.
- R14. A PR that carries several specs SHALL get one graph comment per
  spec, each with its own one-way door list.
- R15. A re-sync SHALL keep the loop label the spec's issues already
  carry.
- R16. A work-loop session SHALL take every ready issue in the same spec
  group that it will build, parallel siblings included, into one PR, up
  to `CHUNK_MAX` tasks. A `(**PARALLEL**)` mark or a missing `Depends on:`
  path allows side-by-side work and never forces separate PRs.
- R17. A repository setting, `SMALL_PR_LINES`, SHALL set a small-PR
  floor: a PR whose diff is under it takes in a ready sibling before it
  asks for CI.
- R18. spec-to-issues SHALL settle the list form details that three
  parses of Nupp's specs read differently or found unstated: the JSON
  title, a closed unmerged old PR, a leaf with several old PRs, an empty
  `skipped` list, the key and label order, continuation lines and
  indented headings.
- R19. A small spec SHALL land as one PR: one session claims every task
  issue of the spec into one draft PR, builds each task as commits with
  local tests only, marks the PR ready once every task is done, and the
  PR lands after one lens round and one CI run with `Closes #N` for every
  issue. Each task keeps its own issue. A repository setting, `SPEC_PR`,
  SHALL choose it for specs of at most `CHUNK_MAX` tasks by default, and
  a line in the spec SHALL override it.
- R20. The code and doors lenses SHALL check every task issue a PR's body
  names.

## Design

### List form

A Markdown file under `specs/` with a `## Tasks` section whose items are
checkboxes that start with a backtick slug. Its `SPEC` is the file name
without `.md`, such as `nupp-native-runtime` for
`specs/todo/runtime/nupp-native-runtime/nupp-native-runtime.md`.

```markdown
## Tasks

- [ ] `union-design` Define how the SDK represents an unknown variant
  - The design gives the generated type and an example decoded value.
- [ ] `union-build` Implement the design and fixtures (**PARALLEL**)
  - [ ] `union-generator` Generate the union type
    - The generated decoder keeps an unknown variant's name and value.
  - [ ] `union-fixtures` Add compatibility fixtures
    - The fixtures hold one known variant and one unknown variant.
- [ ] `union-accept` Test the decoder against both fixtures
  - The compatibility test passes for both variants.
```

- Nesting follows the indent: an item belongs to the nearest item above
  it with a smaller indent. An item is a group when checkbox items sit
  under it, and a leaf otherwise. Each leaf is one issue, with the slug
  as its ID and `[slug] Title` as its title. Groups make no issue.
- A leaf's plain bullets, at any depth under it, are its acceptance, one
  line each in file order. A line that continues a bullet joins it with
  single spaces. A `- Door: one-way: <why>` bullet marks the leaf
  one-way and is not an acceptance line.
- The tags `(**PARALLEL**)`, `(**MANUAL**)` and `(**CI-SPEED**)` sit at
  the end of a title, in any order, each at most once. They are not
  title text. `CI-SPEED` changes nothing.
- Headings, prose and fenced blocks inside `## Tasks` but outside an
  item change nothing.
- Order: top-level items and the children of a group without
  `(**PARALLEL**)` run in order. The first waits on what its parent
  waits on, nothing at the top, and each next one waits on
  `done(previous)`. Every child of a `(**PARALLEL**)` group waits on what
  the group waits on. `done(leaf)` is the leaf. `done(group)` is
  `done(last child)` for an ordered group and the union of its
  children's `done` for a parallel one. A leaf's `depends_on` lists those
  leaves once each, in file order. In the example, `union-accept` waits
  on `union-generator` and `union-fixtures`.
- A `(**MANUAL**)` leaf is an issue with `"manual": true` and the
  `needs-human` label. A person does the task and closes the issue. The
  tasks after it wait on it through blocked-by links.
- A box is ` ` (open) or `x` or `X` (ticked). The skill reads boxes only
  for projection.
- The Mermaid node name is the slug with each character other than a
  letter, digit or `_` replaced by `_`.
- No chunks: each leaf is its own issue.
- Refusals: a leaf with no acceptance line, a group with a plain bullet,
  a checkbox item with no backtick slug, a duplicate slug, a box other
  than ` `, `x` or `X`, a `Depends on:` bullet, `(**PARALLEL**)` on a
  leaf, `(**MANUAL**)` or `(**CI-SPEED**)` on a group, and two slugs with
  the same Mermaid node name.

### Projection

A list form spec that merged before it had a graph gets one through a
projection PR. The PR changes only the spec's front matter, adding
`projected: true`, so the usual graph comment, `spec/graph` status and
design lens apply. It merges like any spec PR, and the create step then
runs as usual. Every later graph, create and re-sync of a spec with
`projected: true` repeats the old PR read below, so a skipped task never
looks new.

The old PR read lists every PR into `BASE` once, paged, and keeps those
whose head is `avoozl/SPEC/ID` or `avoozl/SPEC/ID-N` with `N` digits. A
head matches the longest slug it can, so `avoozl/SPEC/union-2` belongs to
a leaf `union-2` when one exists and to `union` otherwise. For each leaf:

- **Skipped**, no issue: its box is ticked, or every leaf under a ticked
  group, or such a PR merged. The graph's `"skipped"` list names each one
  with its `"reason"`, `ticked` or `merged`, and its `"pr"`.
- **Held**: no merged PR, but such a PR is open. The issue is made with
  `"old_pr": N`, a body line `Old PR: #N works this task.` and the marker
  `<!-- old-pr: N -->`. Work-loop sessions read that PR's state with one
  `gh pr view N --json state,mergeCommit` per held issue per turn. They
  never claim the issue while the PR is open. When it merged they close
  the issue. When it closed unmerged they remove the line and the
  marker, and the issue is ready like any other.
- A skipped leaf leaves every `depends_on`: each leaf that named it names
  what the skipped leaf depended on instead, until no skipped ID is left,
  once each, in file order.

Between the graph and the merge an old PR may land. The create step then
skips its task too and names it in its closing comment. Any other
difference stops the create step, as it does today.

Shortcut: an old PR that landed several tasks from the first task's
branch skips only that first task. Tick the other boxes in the projection
PR.

### Several specs in one PR

A PR that changes several spec files, such as a branch merge, gets one
graph comment per spec, each with its own JSON, Mermaid diagram and
one-way door list. The skill posts `spec/graph` once every spec has a
comment whose blobs match the head. The create step reads, for each spec,
the newest comment that names it.

A re-sync takes `LABEL` from the spec's existing issues when they all
carry one loop label, and uses the runner's `LABEL` only for a spec with
no issues.

### Sets of sibling issues

Separate PRs for small parallel siblings waste CI: each pays a full run.
So a session builds a group's ready siblings in one PR, a set.

- A group is a design doc's or a Kiro spec's whole task list, or a list
  form leaf's parent item. A top-level list form leaf belongs to the
  spec's top level. A list form entry has `"group"`, its parent's slug,
  when it has a parent, and its issue body has `<!-- group:SLUG -->`.
  Issues with `spec:none` form no group.
- After it claims its pick, the session takes in each other ready issue
  of the same spec and group, in pick order, while the set holds at most
  `CHUNK_MAX` tasks (a chunk issue counts its tasks). A one-PR spec, as
  [One PR per spec](#one-pr-per-spec) says, takes the whole spec instead. It takes one in by
  creating `task/<m>` at its own lease commit, through the API, so a 422
  means another session has it and it is left out. The PR body gets a
  `<!-- task-issue: M -->` marker, a `Closes #M` line and a plan entry
  for each member.
- Each member ref is a claim like any other: no other session takes the
  issue. It stays until the holder releases it; a session that drops a
  member before its first push deletes that ref and removes the member
  from the body. A member's freshness and takeover follow the PR whose
  body names it.
- `SMALL_PR_LINES`, default 100, is the floor. Before the session marks
  the PR ready and requests lenses, it reads the PR's `additions` and
  `deletions`. When their sum is under the floor and a sibling has become
  ready, it takes that sibling in and builds it first. With no ready
  sibling it goes on: the floor never waits on a blocked one.

### One PR per spec

A spec of a few tasks in one area lands best as one PR: one lens round
and one CI run for the whole spec, where per-task PRs pay one each.

- A spec line before `## Tasks`, on its own, `PRs: one` or `PRs: split`,
  chooses the mode for that spec. Without it, the `SPEC_PR` setting
  chooses: `auto` (default) means one PR when the spec makes at most
  `CHUNK_MAX` tasks (a chunk counts its tasks) and split above, and `off`
  means split. A split spec keeps chunks and sets.
- spec-to-issues writes the result as the graph JSON's top-level
  `"prs"`, `one` or `split`, and in a one-PR spec writes
  `<!-- spec-pr:one -->` in every issue body. Each task keeps its own
  issue.
- A session that picks an issue with that marker claims every open issue
  of the spec, blocked or not, into one draft PR, each by a create-only
  `task/<m>` ref at its lease commit as a set does. A 422 on any member
  means another session holds part of the spec: the session releases the
  refs it made and picks again. Blockers inside the spec don't hold the
  claim, since the PR builds the tasks in dependency order. Blockers
  outside it do.
- While the PR is a draft, the session commits each task, runs only the
  focused test command AGENTS.md names (the full checks when it names
  none), pushes as checkpoints and ticks the plan. The plan tick moves `updatedAt`, so the claim stays fresh
  with no CI run.
- Once every task is done, it runs the full checks, marks the PR ready,
  requests the lenses once on that head and turns on auto-merge. The body
  has `Closes #N` and a `task-issue` marker for every issue.
- A repository that uses the mode needs CI that skips draft PRs and runs
  on `ready_for_review`, or each checkpoint push pays a CI run.
  repo-setup says so in its plan.

### List form details

Three fresh parses of Nupp's two largest specs gave the same JSON, but
each named rules they had to guess. The skill settles them:

- The JSON `title` has no `[slug]`; only the issue title adds it.
- A leaf whose old PRs all closed unmerged is ordinary.
- A leaf with several merged old PRs names the highest number in
  `"pr"`. One with several open ones names the highest in `"old_pr"`.
- A projected graph always has `"skipped"`, `[]` when nothing is
  skipped. Other graphs have no `"skipped"`.
- Keys come in this order: `id`, `title`, `depends_on`, `tasks`, `door`,
  `door_reason`, `manual`, `old_pr`, `group`, `notes`, `acceptance`,
  `labels`. At the top: `spec`, `path`, `format`, `prs`, `blobs`,
  `skipped`, `issues`. Labels come in this order: `LABEL`, `spec:SPEC`,
  `one-way-door`, `needs-human`.
- A continuation line is a line that is not a bullet or a checkbox item
  and is indented deeper than the `- ` of the bullet above it.
- A heading line, at any indent, is never item text and ends the bullet
  above it.

### Settings

AGENTS.md holds the settings section. A key or a section that is missing
takes the default. A value from the session's seed wins over the file.

```markdown
## Avoozl settings

Work-loop sessions merge the base into a branch and never rebase or force
push it.

- `STALE_HOURS`: 6
- `CHUNK_MAX`: 8
- `LENS_CHECKS`: run
- `SMALL_PR_LINES`: 100
- `SPEC_PR`: auto
```

`LENS_CHECKS: ci` makes a lens read the head's CI results instead of
running the checks. Only the code lens then runs focused commands from
AGENTS.md, and only when it needs evidence for a finding.

### Landing by rebase

The loop reads `BASE`'s rules once per session with
`gh api repos/REPO/rules/branches/BASE`. A merge queue rule whose
`merge_method` is `REBASE`, or a pull request rule that allows only
`rebase`, makes it a rebase base. A probe on unprotected branches showed
that a rebase merge drops an empty commit and a clean merge commit
(#1607), and refuses a branch whose merge commit resolves a conflict
(#1606).

- The lease and clean merges stay as they are.
- On a conflict, the session makes `task/N-K`, the next unused `K` from
  2, from `origin/BASE`, cherry-picks its own commits except the lease
  and merge commits, resolves there, pushes it, opens a PR with the same
  body and closes the old PR with a marked comment that names the new
  one. `task/N` stays as the claim. A `task/N-K` branch is not a claim,
  since claims are `task/<digits>` only.
- The task's PR is the open PR whose body has `task-issue: N`, whatever
  its branch. Freshness, Tidy, Resume and takeover all use it.
- A rebase base gets no stacks.
- The merge command follows the rules. With a merge queue, the session
  runs `gh pr merge PR --auto` with no method flag. Otherwise it passes
  the first method the pull request rule allows, in the order `--squash`,
  `--rebase`, `--merge`, or `--squash` when no rule names one.

### The repo-setup skill

`skill/repo-setup/` holds the skill and two workflow files it copies:
`minimal.yml` and `lens-gate.yml`. The skill first prints a plan, with no
write: each write it would make, and which are one-way. A second run on a
repository it set up plans nothing. Then it applies the plan in this
order, so no PR waits on a status nothing posts yet:

1. Labels: `LABEL`, `hold`, `needs-human`, `stale` and `one-way-door`.
2. One setup PR into the default branch with `.github/workflows/minimal.yml`,
   on a queue repository `.github/workflows/lens-gate.yml`, and the
   AGENTS.md settings section. It lands through the work loop's PR rules.
3. The ruleset on the default branch: a PR, squash only (or the queue's
   method), no force push and no deletion, and the CI checks the caller
   names plus `lens/design`, `lens/code`, `lens/doors` and `spec/graph`.
   The skill saves the current ruleset JSON outside Git as the undo,
   writes, then reads it back and compares.

Every ruleset and workflow write is one-way: the skill stops for a
person's yes before it, unless its caller says the owner approved setup
for that repository.

- `minimal.yml` runs on PRs into the repository's default branch, read
  from the event, so one file fits every repository. A spec file is a
  `.md` file under `design/` or `specs/`, or a file under `.kiro/specs/`.
- `lens-gate.yml` runs on `merge_group` only. Each of its four jobs,
  named `lens/design`, `lens/code`, `lens/doors` and `spec/graph`, fails
  at once when the event is anything else, and otherwise passes only
  when the queued PR's head has that status as `success`. It reads the PR number from
  `github.event.merge_group.head_ref` (`pr-<N>-`) and needs only
  `statuses: read` and `pull-requests: read`.
- On a queue repository the four contexts join the ruleset only after
  two tests pass with the requirement still off: a queued PR with all
  four statuses gets four passing check runs on its group commit, and a
  queued PR with one lens pending gets a failing run of that name on its
  group commit within a minute. Undo is to drop the contexts from the
  ruleset.

## Tasks

### T1 Read list form specs (R1)

Depends on: none
Chunk: spec-format
Door: one-way: adds list form and the graph's `"format": "list"` and `"manual"`.

- `skill/spec-to-issues/SKILL.md` has a `## Read a list form spec`
  section with every rule in the design's "List form", including the
  order rules and the refusals.
- `skill/spec-to-issues/examples/list.md` is a list form example with an
  ordered group, a `(**PARALLEL**)` group and a `(**MANUAL**)` leaf.
- A manual issue has `"manual": true` and the `needs-human` label in the
  graph JSON.

### T2 Cap chunks by the setting (R7)

Depends on: T1
Chunk: spec-format

- `skill/spec-to-issues/SKILL.md` caps a chunk and a Kiro group split at
  `CHUNK_MAX` from the AGENTS.md settings at the spec's head, default 8.
- `skill/rules.md` and `skill/issue-writer/SKILL.md` say `CHUNK_MAX`
  where they say 8 tasks.

### T3 Graph several specs and keep their label (R14) (R15)

Depends on: T2
Chunk: spec-format

- `skill/spec-to-issues/SKILL.md` says a PR with several specs gets one
  graph comment per spec, each with its own one-way door list, and when
  to post `spec/graph`.
- Its create step reads the newest comment for each spec.
- Its re-sync takes `LABEL` from the spec's existing issues, as the
  design's "Several specs in one PR" says.

### T4 Project a merged spec (R2)

Depends on: T3
Door: one-way: adds `projected: true`, graph `skipped`/`old_pr`, and `old-pr`.

Other repositories' spec files carry the front matter key, and issues
carry the marker, so neither can change once used. The new surface is
the front matter key `projected: true`, the graph JSON's `skipped` and
`old_pr` fields and the issue marker `<!-- old-pr: N -->`.

- `skill/spec-to-issues/SKILL.md` has a `## Project a merged spec`
  section: the projection PR, the old PR read with the longest slug
  match, skipped and held leaves, and the rewrite of `depends_on` around
  a skipped leaf.
- The graph comment lists the skipped and held tasks under the diagram,
  and the create step skips a task whose old PR merged after the graph.
- A held issue's body has the old PR line and the marker.
- Every graph, create and re-sync of a spec with `projected: true`
  repeats the old PR read.

### T5 Make the loop ready for a rebase queue (R4)

Depends on: none
Chunk: loop

- `skill/work-loop/SKILL.md` reads `BASE`'s rules once per session and
  says what makes a rebase base.
- On a conflict on a rebase base it follows the design's `task/N-K`
  rule, with no rebase and no force push, and logs the new PR.
- It says the task's PR is the open PR whose body has `task-issue: N`,
  whatever its branch, and uses it in Tidy, Resume, stale claims and
  takeover.
- It says a rebase base gets no stacks, and picks the merge command as
  the design's "Landing by rebase" says: `gh pr merge PR --auto` with no
  method flag on a queue, else the first allowed of `--squash`,
  `--rebase` and `--merge`.

### T6 Hold and free old PR issues in the loop (R2)

Depends on: T5
Chunk: loop

- `skill/work-loop/SKILL.md`'s ready rule refuses an issue whose
  `old-pr` marker names an open PR, read with one `gh pr view` per held
  issue per turn.
- Its Tidy step closes such an issue when the PR merged, with a comment
  naming the PR and its merge commit, and removes the line and the marker
  when the PR closed unmerged.
- The markers table lists `<!-- old-pr: N -->`.

### T7 Count freshness from the PR (R5) (R7) (R11)

Depends on: T6
Chunk: loop

- The state query reads each PR's `updatedAt` and
  `mergeQueueEntry { state }`.
- Stale claims count from the newer of the PR head's commit date and the
  PR's `updatedAt`, and never mark a PR with a merge queue entry.
- "Push at least every `STALE_HOURS / 2` hours" becomes "push or tick
  the plan", and `STALE_HOURS` comes from the AGENTS.md settings.
- The ready rules' chunk line says `CHUNK_MAX` where it says 8 tasks.

### T8 Read open issues only (R6)

Depends on: T7
Chunk: loop

- The state query reads `states: [OPEN]` with `pageInfo`, and the skill
  says to page with `after` while `hasNextPage` is true.
- The stop rule, the ready rule and Tidy work from open issues and
  `blockedBy` states alone.

### T9 Close the issue from the PR body (R8)

Depends on: T8
Chunk: loop

- The draft PR body in `skill/work-loop/SKILL.md` has `Closes #N`.

### T10 Red base only for required checks (R10)

Depends on: T9
Chunk: loop

- The red base step runs only when a context that `BASE`'s rules require
  fails on `BASE`'s newest commit. Other failing checks don't stop work.
- The state query reads the base commit's contexts.

### T11 Pick lenses for list form paths (R1)

Depends on: T10
Chunk: loop

- `skill/work-loop/SKILL.md`'s Lenses section picks `design` for a `.md`
  file under `design/` or `specs/` and a file under `.kiro/specs/`.

### T12 Let lenses read CI (R3) (R9) (R11)

Depends on: T4, T11

- `skill/lens-review/SKILL.md` step 1 runs the checks only with
  `LENS_CHECKS: run`, and with `ci` reads the head's CI results. Only the
  code lens then runs focused commands, and only for evidence.
- The skill says a lens posts body-only reviews and opens no line
  threads, and picks `design` for the same paths as T11.
- `skill/lens-review/briefs/design.md` checks a list form graph: order
  from nesting, no coverage rule when the spec has no `## Requirements`,
  and the skipped and held lists against the live PRs.

### T13 Add the settings section to AGENTS.md (R11)

Depends on: none
Door: one-way: adds three setting keys, which Nupp sets to 12, 4 and `ci`.

Other repositories write the keys in their own AGENTS.md, so a rename
breaks them. The keys are `STALE_HOURS`, `CHUNK_MAX` and `LENS_CHECKS`.

- `AGENTS.md` has a `## Avoozl settings` section with the merge rule
  line and the three keys at their defaults.
- The section says a missing key or section takes the default, and a
  value from a session's seed wins over the file.

### T14 Run the Minimal workflow on any default branch (R12)

Depends on: none

- `.github/workflows/minimal.yml` runs on PRs into the repository's
  default branch, read from the event, with no branch name in the file.
- It counts a `.md` file under `design/` or `specs/`, or a file under
  `.kiro/specs/`, as a spec file.

### T15 Add the repo-setup skill (R12)

Depends on: T13, T14
Door: one-way: a new skill that changes rulesets and workflows in other repos.

- `skill/repo-setup/SKILL.md` and `skill/repo-setup/agents/openai.yaml`
  follow the other skills' form.
- `skill/repo-setup/minimal.yml` equals `.github/workflows/minimal.yml`,
  and `skill/repo-setup/lens-gate.yml` runs on `merge_group` only, with
  four jobs, `lens/design`, `lens/code`, `lens/doors` and `spec/graph`,
  that fail on any other event.
- `AGENTS.md`'s opening names the skills by their `skill/` folders,
  repo-setup included.
- The skill has the plan step and the three apply steps in the design's
  order, saves and reads back the ruleset, stops for a yes before a
  one-way write unless the caller says the owner approved it, and adds
  the four gate contexts on a queue repository only after the two queue
  tests pass.
- Its plan step on mtdowling/avoozl at `main`, posted on the PR, plans no
  write.

### T16 Describe the changes in the README (R13) (R11)

Depends on: T4, T11, T12, T15

- `README.md` describes list form and projection under
  `## Spec formats`, the settings in a `## Settings` section, and
  repo-setup in the skills table and `## Install the skills`.
- The markers table has `<!-- old-pr: N -->`, and the labels table's
  `stale` row says what counts as fresh after T7.

### T17 Settle the list form details (R18)

Depends on: none

- `skill/spec-to-issues/SKILL.md` states each rule in the design's "List
  form details": the JSON title, closed unmerged and several old PRs, the
  `skipped` list, the key and label order, continuation lines and
  headings.
- Its projected JSON example follows that key order.

### T18 Give list form leaves a group (R16)

Depends on: T17
Door: one-way: adds the graph's `"group"` field and the `<!-- group:SLUG -->` marker.

Work-loop sessions read the marker to build sets, and issues keep it once
made, so neither can change later.

- `skill/spec-to-issues/SKILL.md` gives each list form entry with a
  parent `"group"`, its parent's slug, and writes `<!-- group:SLUG -->`
  in the issue body.
- It says a design doc's or Kiro spec's whole task list is one group, and
  that a top-level list form leaf has no `"group"`.

### T19 Build sibling sets in the loop (R16) (R17)

Depends on: T5, T18
Door: one-way: a PR body may name several issues with `task-issue` markers.

The `Minimal` workflow's close job and every session's Tidy step read the
markers, so the shape can't change once sets land.

- `skill/work-loop/SKILL.md` has a `## Sets` section: after a claim, take
  in each other ready issue of the same spec and group, in pick order, up
  to `CHUNK_MAX` tasks, each by a create-only `task/<m>` ref at the lease
  commit, with a 422 leaving it out.
- The PR body gets one `task-issue` marker, one `Closes #M` line and one
  plan entry per member, and the skill says how to release a member.
- "Hold at most one claim" becomes "hold the claims of at most one PR".
- Before marking a PR ready, a PR with `additions + deletions` under
  `SMALL_PR_LINES` takes in a sibling that became ready, and never waits
  on a blocked one.
- It says that `(**PARALLEL**)` and the lack of a `Depends on:` path
  allow side-by-side work and never force separate PRs, and that a
  member's freshness and takeover follow the PR whose body names it.

### T20 Add the small-PR floor and spec PR settings (R17) (R19)

Depends on: T15, T16, T23
Door: one-way: adds the `SMALL_PR_LINES` and `SPEC_PR` setting keys.

Other repositories write the keys in their own AGENTS.md, so a rename
breaks them. Nupp will set both.

- `AGENTS.md`'s `## Avoozl settings` section lists `SMALL_PR_LINES: 100`
  and `SPEC_PR: auto`.
- `skill/repo-setup/SKILL.md` writes both keys with the others, and its
  plan says that a repository using one PR per spec needs CI that skips
  draft PRs and runs on `ready_for_review`.
- `README.md`'s `## Settings` section describes both keys, and the README
  describes sets and one PR per spec.

### T21 Check every member issue in the lenses (R20)

Depends on: T12

- `skill/lens-review/SKILL.md` step 2 reads every issue the PR body names
  with a `task-issue` marker, and the code lens checks each one's
  acceptance.
- `skill/lens-review/briefs/doors.md` and `skill/doors.md` pass a surface
  that any member issue names.

### T22 Choose one PR per spec in the graph (R19)

Depends on: T18
Door: one-way: adds the `PRs:` spec line, graph `"prs"` and `spec-pr:one`.

Specs in other repositories carry the line, and issues keep the marker
once made, so none can change later.

- `skill/spec-to-issues/SKILL.md` reads a `PRs: one` or `PRs: split` line
  before `## Tasks` in any format, resolves `SPEC_PR` as the design's
  "One PR per spec" says, and writes the top-level `"prs"` field.
- In a one-PR spec every issue body has `<!-- spec-pr:one -->`.

### T23 Land a one-PR spec in the loop (R19)

Depends on: T19, T22, T24

- `skill/work-loop/SKILL.md` has a `## One PR per spec` section: the
  whole-spec claim with its 422 release, blockers inside the spec that
  don't hold the claim, draft commits with only the focused tests, plan
  ticks as the heartbeat, and the ready mark, one lens round and
  auto-merge once every task is done.
- The PR body has `Closes #N` and a `task-issue` marker for every issue.

### T24 Skip CI on draft PRs (R19)

Depends on: none

- `.github/workflows/test.yml` runs on `ready_for_review` too, and skips
  its test matrix while the PR is a draft.
- A draft PR shows no passing `test (...)` context, so a skipped run
  can't satisfy the ruleset: the matrix is skipped before it expands, as
  a covered PR's is today.
- A ready PR still runs the matrix on every push, and a push to `main`
  still runs it.
