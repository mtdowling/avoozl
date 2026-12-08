---
name: spec-to-issues
description: Turn a spec into GitHub issues with blocked-by links. On the
  spec PR, post the issue graph for review. After the merge, create or
  re-sync exactly the issues that graph shows. Reads design docs with a
  `## Tasks` section, Kiro specs (`.kiro/specs/<name>/tasks.md`) and list
  form specs under `specs/`.
---

# Turn a spec into issues

A spec PR carries one graph comment. Reviewers approve the spec and the
graph together. After the merge, this skill creates exactly the issues in
that comment, then links each blocker.

```sh
gh pr view 42 --repo mtdowling/avoozl --json headRefName,headRefOid,files
```

Run it with `gh` signed in as a writer of the repository. Use the real
values of these names in every command:

- `REPO`: the repository, such as `mtdowling/avoozl`.
- `BASE`: the branch specs merge into, such as `main`.
- `LABEL`: the label every task issue gets, such as `task`.
- `SPEC`: the spec's name. For a design doc or a list form spec it is the
  file name without `.md`. For a Kiro spec it is the folder name under
  `.kiro/specs/`.
- `PATH`: the file the tasks come from, such as `design/minimal-cut.md`,
  `.kiro/specs/skill-examples/tasks.md` or
  `specs/todo/runtime/nupp-native-runtime/nupp-native-runtime.md`.

Every issue gets `LABEL` and `spec:SPEC`. Create a missing label first with
`gh label create NAME --repo REPO --color 0E8A16`.

`CHUNK_MAX`, the most tasks one issue holds, comes from the
`## Avoozl settings` section of AGENTS.md at the spec's head:

```sh
git show HEAD:AGENTS.md | grep -E '^- `CHUNK_MAX`:'
```

A missing key or section means 8. A value in the runner's seed wins over
the file.

## One PR or split

A spec in any format may choose how many PRs land it with a line of its
own before `## Tasks`, `PRs: one` or `PRs: split`. In a Kiro spec the
line goes in `tasks.md`. Without the line, the `SPEC_PR` setting
chooses, read from the same AGENTS.md section as `CHUNK_MAX`, with the
same default and seed rules:

- `auto`, the default: `one` when the spec makes at most `CHUNK_MAX`
  tasks, counting each task in a chunk, and `split` above.
- `off`: `split`.

Write the result as the graph JSON's top-level `"prs"`, `one` or
`split`, after `format`. In a one-PR spec every issue body has the marker
`<!-- spec-pr:one -->`, and each task keeps its own issue. A split spec
keeps its chunks.

The skill has three steps: post the graph on the spec PR, create the issues
after the merge, and re-sync after a later revision. Each step reads live
state from GitHub and the spec files. Keep nothing between runs.

## Read a design doc

A design doc is a Markdown file under `design/` with a `## Tasks` section.
Each task is a level-3 heading with a stable ID and a title, a
`Depends on:` line and one or more acceptance bullets. See the
[design doc example](examples/design.md), in which T1 and T2 run at once.

```markdown
## Tasks

### T1 Delete the gate workflows (R1)

Depends on: none

- `.github/workflows/avoozl.yml` is gone.
- `git diff --check` passes.

### T2 Delete the driver (R2)

Depends on: T1

- `src/pass.ts` is gone.
```

- The ID is `T` and a number, unique in the file. Never renumber a task.
  Give a new task the next unused number, even when it goes in the middle.
- `Depends on:` lists IDs separated by commas, or says `none`. It is the
  only order. Tasks with no path between them can run at once.
- Every bullet under the task, up to the next heading, is one acceptance
  line. Copy its text as written, backticks included, without the `- `.
  Join a bullet that wraps over several lines with single spaces.
- Other text between the heading and the bullets, except the
  `Depends on:`, `Door:` and `Chunk:` lines, becomes the issue's `notes`: one
  string, with lines joined by single spaces and paragraphs by a blank
  line.
- A task may cite requirements in its title, such as `(R2)`. The design
  lens uses the citations for coverage.
- An optional `Chunk: NAME` line joins tasks into one issue, as
  [Chunks](#chunks) says.
- A `Door: one-way: <why>` line marks a one-way door, as
  [doors.md](../doors.md) says. A task without it is two-way.

## Read a Kiro spec

A Kiro spec is a folder `.kiro/specs/SPEC/` with `requirements.md`,
`design.md` and `tasks.md`. Kiro writes `tasks.md` as a checklist with
numbered items. See the Kiro example's
[requirements.md](examples/kiro/requirements.md) and
[tasks.md](examples/kiro/tasks.md), whose task 1 is a group of two
sub-tasks.

```markdown
## Tasks

- [ ] 1. Add the path check
  - [ ] 1.1 Add `isSafePath` to `src/paths.ts`
    - Reject a path outside the root.
    - _Requirements: 1.2_
  - [ ]* 1.2 Write property tests for `isSafePath`
    - **Validates: Requirements 1.2**
- [ ] 2. Checkpoint - Ensure all tests pass
- [ ] 3. Use the check in the cleanup
  - Depends on: 1
  - _Requirements: 2.1_
```

- Read nesting from the number, not the indent. Kiro sometimes writes
  `2.` and `2.1` at the same indent. `N.` is a top-level task and `N.M` is
  its sub-task.
- IDs are `K` and the number: `K3` for task 3, `K1.2` for sub-task 1.2.
- `[ ]*` marks an optional sub-task. A box may hold ` `, `x`, `-` or `~`.
  Ignore the box: progress lives in issue state. Never edit `tasks.md`
  and never tick its boxes.
- A top-level task with sub-tasks is a group, and its sub-tasks are the
  work. The group makes one issue with ID `KN`, and its sub-tasks are that
  issue's acceptance checklist, in order. Sub-tasks run in order inside
  their group, so one PR covers them. This is the chunk rule applied to
  Kiro: a group's sub-tasks are tasks in a row in one area. A group with
  more than `CHUNK_MAX` sub-tasks splits into issues of up to `CHUNK_MAX`
  sub-tasks in a row, each with the ID of its first sub-task, such as
  `K4.9`, and each waits on the one before. Each such issue's `"tasks"`
  lists only its own sub-tasks.
- A top-level task with no sub-tasks makes one issue `KN`.
- A top-level task whose title starts with `Checkpoint` makes no issue. A
  task after it depends on what the checkpoint depended on. The work loop
  runs the checks before every push anyway.
- Order: each top-level task depends on the top-level task before it,
  which is Kiro's own meaning of the list. A details bullet
  `Depends on: 1, 3` or `Depends on: none` under a top-level task replaces
  that default, so parallel work must be written down this way. Write
  plain numbers, not `K` IDs. A `Depends on:` bullet under a sub-task is
  an error.
- `_Requirements: 1.1, 2.3_` and `**Validates: Requirements 1.1**` cite
  acceptance criteria in `requirements.md`. Criterion `2.3` is item 3 of
  the numbered list under `#### Acceptance Criteria` in
  `### Requirement 2`. A bare `2` cites every criterion of Requirement 2.
  A group's citations apply to each of its sub-tasks.
- Acceptance, in this order: the top-level task's own detail bullets, one
  line per sub-task, then one line per cited criterion, each once, in the
  order the citations first appear in the file (the group's before its
  sub-tasks'). Write a sub-task line as its ID, its title, a colon and
  its detail bullets joined with single spaces, keeping backticks:
  ``K1.1 Add `isSafePath` to `src/paths.ts`: Reject a path outside the
  root.`` A sub-task with no detail bullets is its ID and title alone,
  with no colon. Append ` (optional)` for `[ ]*`. Write a criterion line as
  `Requirement 2.3: <the criterion's text>`.
- A group's JSON entry has `"tasks"`, the list of its sub-task IDs, as a
  chunk does.
- Leave the `_Requirements:_`, `**Property ...**`, `**Validates: ...**`,
  `Depends on:` and `Door:` bullets out of the detail text. A
  `- Door: one-way: <why>` bullet under a top-level task marks its issue
  one-way.

Refuse the spec, as [Check the graph](#check-the-graph) says, when:

- `tasks.md` has no `- [ ] N. ` items, such as a plan written as
  headings.
- A citation names a criterion or requirement that `requirements.md`
  doesn't have.
- A sub-task, or a top-level task with no sub-tasks, has neither a cited
  criterion (its own or its group's) nor a detail bullet that starts with
  `Acceptance:`. Kiro's bullets are steps, so the bar comes from the
  criteria.
- `tasks.md` says the spec is retired: a `Status:` line near the top
  that says implemented, historical or retired. Create nothing for it.

Kiro renumbers tasks when a person inserts one in the middle. A renumbered
task gets a new `K` ID, so its old issue closes and a new one opens. Add
new tasks and criteria at the end.

## Read a list form spec

A list form spec is a Markdown file under `specs/` whose `## Tasks`
section is a list of checkbox items that each start with a backtick slug.
See the [list form example](examples/list.md), in which `page-check` waits
on both `page-route` and `page-feed`.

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

- Read nesting from the indent: an item belongs to the nearest item above
  it with a smaller indent. An item is a group when checkbox items sit
  under it, and a leaf otherwise.
- Each leaf makes one issue. Its slug is the ID, and its issue title is
  `[slug] Title`. The JSON `title` is the title alone, with no `[slug]`.
  Groups make no issue.
- A leaf's plain bullets, at any depth under it, are its acceptance, one
  line each in file order. Copy each as written, backticks included,
  without the `- `. Join a line that continues a bullet with single
  spaces. A continuation line is a line that is not a bullet or a
  checkbox item and is indented deeper than the `- ` of the bullet above
  it.
- A `- Door: one-way: <why>` bullet marks the leaf one-way. It is not an
  acceptance line.
- The tags `(**PARALLEL**)`, `(**MANUAL**)` and `(**CI-SPEED**)` sit at
  the end of a title, in any order, each at most once. Leave them out of
  the title text. `CI-SPEED` changes nothing.
- Headings, prose and fenced blocks inside `## Tasks` but outside an item
  change nothing. A heading line, at any indent, is never item text and
  ends the bullet above it.
- A box is ` ` (open), or `x` or `X` (ticked). The skill reads boxes only
  to project a spec that merged before it had a graph, as
  [Project a merged spec](#project-a-merged-spec) says.
- No chunks: each leaf is its own issue, whatever `CHUNK_MAX` says.

Order comes from the list alone:

- Top-level items, and the children of a group without `(**PARALLEL**)`,
  run in order. The first waits on what its parent waits on, and on
  nothing at the top. Each next one waits on `done(previous)`.
- Every child of a `(**PARALLEL**)` group waits on what the group waits
  on.
- `done(leaf)` is the leaf. `done(group)` is `done(last child)` for an
  ordered group, and the union of its children's `done` for a parallel
  one.
- A leaf's `depends_on` lists those leaves once each, in file order. In
  the snippet above, `union-generator` and `union-fixtures` each wait on
  `union-design`, and `union-accept` waits on `union-generator` and
  `union-fixtures`.

A leaf with a parent item has `"group"`, its parent's slug, so
`union-generator` and `union-fixtures` have `"group": "union-build"`. A
top-level leaf has no `"group"`: it belongs to the spec's top level. A
design doc's or a Kiro spec's whole task list is one group, so their
entries have no `"group"` either.

A `(**MANUAL**)` leaf is a task a person does. Its entry has
`"manual": true` and the `needs-human` label, so no work-loop session
picks it up. The person closes the issue, and the tasks after it wait on
it through blocked-by links.

The Mermaid node name of a leaf is its slug with each character other than
a letter, digit or `_` replaced by `_`, such as `union_design`.

Refuse the spec, as [Check the graph](#check-the-graph) says, when it has:

- a leaf with no acceptance line,
- a group with a plain bullet,
- a checkbox item with no backtick slug,
- a duplicate slug,
- a box other than ` `, `x` or `X`,
- a `Depends on:` bullet,
- `(**PARALLEL**)` on a leaf,
- `(**MANUAL**)` or `(**CI-SPEED**)` on a group, or
- two slugs with the same Mermaid node name.

## Project a merged spec

A list form spec that merged before it had a graph gets one through a
projection PR into `BASE`. The PR changes only the spec's front matter:
it adds `projected: true`, and makes the front matter when the file has
none.

```markdown
---
projected: true
---
```

The graph comment, the `spec/graph` status and the design lens then apply
as on any spec PR, and the PR merges like one. The create step then runs
as usual. Every graph, create and re-sync of a spec with `projected: true`
first repeats the old PR read below, so a task an old PR landed never
looks new.

The old PR read lists every PR into `BASE` once, paged:

```sh
gh api --paginate "repos/REPO/pulls?base=BASE&state=all&per_page=100" \
  --jq '.[] | [.number, .head.ref, .state, .merged_at // ""] | @tsv'
```

Keep the PRs whose head is `avoozl/SPEC/ID` or `avoozl/SPEC/ID-N`, with
`N` digits. A head matches the longest slug it can, so
`avoozl/SPEC/union-2` belongs to a leaf `union-2` when one exists and to
`union` otherwise. A head that matches no leaf changes nothing. Then sort
each leaf:

- **Skipped**: its box is ticked, it sits under a ticked group, or one of
  its PRs merged. It makes no issue. The graph JSON's `"skipped"` list
  names it with its `"reason"`, `ticked` or `merged`, and for `merged`
  its `"pr"`.
- **Held**: none of its PRs merged, but one is open. Its issue is made as
  usual, with `"old_pr": N` in its JSON entry, and its body names the PR,
  as step 4 of [Create the issues](#create-the-issues-after-the-merge)
  says. Work-loop sessions don't claim it while that PR is open.
- Any other leaf makes an ordinary issue, and so does a leaf whose old
  PRs all closed unmerged.

A leaf with several merged old PRs names the highest number in `"pr"`. One
with several open old PRs names the highest in `"old_pr"`. A projected
graph always has `"skipped"`, `[]` when nothing is skipped. Other graphs
have no `"skipped"`.

A skipped leaf leaves every `depends_on`. Each leaf that named it names
what the skipped leaf depended on instead, until no skipped ID is left,
once each, in file order. A projected graph's JSON looks like this:

```json
{
  "spec": "nupp-unions",
  "path": "specs/todo/nupp-unions.md",
  "format": "list",
  "prs": "one",
  "blobs": {
    "specs/todo/nupp-unions.md": "3f1c0de0a1b2c3d4e5f60718293a4b5c6d7e8f90"
  },
  "skipped": [
    {
      "id": "union-design",
      "reason": "merged",
      "pr": 812
    },
    {
      "id": "union-fixtures",
      "reason": "ticked"
    }
  ],
  "issues": [
    {
      "id": "union-generator",
      "title": "Generate the union type",
      "depends_on": [],
      "door": "two-way",
      "old_pr": 815,
      "group": "union-build",
      "acceptance": [
        "The generated decoder keeps an unknown variant's name and value."
      ],
      "labels": [
        "task",
        "spec:nupp-unions"
      ]
    },
    {
      "id": "union-accept",
      "title": "Test the decoder against both fixtures",
      "depends_on": [
        "union-generator"
      ],
      "door": "two-way",
      "acceptance": [
        "The compatibility test passes for both variants."
      ],
      "labels": [
        "task",
        "spec:nupp-unions"
      ]
    }
  ]
}
```

An old PR may land between the graph and the merge. The create step then
skips its task too, as if its reason were `merged`, rewrites the
`depends_on` around it and names it in its closing comment. Any other
difference stops the create step, as it always does.

Shortcut: an old PR that landed several tasks from the first task's
branch skips only that first task. Tick the other boxes in the projection
PR.

## Chunks

An issue normally holds one task. Up to `CHUNK_MAX` tasks may share one
issue, and then one claim and one PR, when all of these hold:

- They are in a row in the file and carry the same `Chunk: NAME` line in
  a design doc, or they are the sub-tasks of one Kiro group.
- Each depends on the one before it, and on nothing outside the chunk
  except what the first one depends on.
- No task outside the chunk depends on any of them except the last.

The chunk's issue takes the first task's ID and title, and depends on what
the first task depends on. Its JSON entry has `"tasks"`, the task IDs in
order, and its `acceptance` is each task's acceptance lines in task order.
Its body lists every task under `## Tasks`. Tasks outside the chunk that
depend on its last task depend on the chunk's issue.

## Check the graph

Before writing anything, check these. On a failure, post one comment on
the PR that names each problem with its file and line, post no graph and
stop.

- Every ID is unique in the spec.
- Every `Depends on:` ID names a task in the same spec.
- The dependencies have no loop. Walk them from each task: a task you
  reach again on the same path is a loop. Name the tasks on it.
- Every issue has at least one acceptance line.
- No Kiro sub-task has a `Depends on:` bullet.
- The Kiro and list form refusals above.

## Post the graph on the spec PR

1. Read the spec files at the PR head and the blob SHA of each file the
   issues come from: for a design doc or a list form spec the file, and
   for a Kiro spec `tasks.md` and `requirements.md`. In a checkout of the
   head, use `git hash-object PATH`. For a spec with `projected: true`,
   run the old PR read from
   [Project a merged spec](#project-a-merged-spec) too.
2. Build one JSON object with every issue in file order. `depends_on`
   lists issue IDs. Keep `notes` only when the task has notes.
3. Draw the Mermaid diagram from the JSON, never from the spec: one node
   per issue and one arrow from each `depends_on` ID to the issue that
   waits on it.
4. Post both as ONE comment with
   `gh pr comment PR --repo REPO --body-file graph.md`. When a graph
   comment from an earlier push exists, post a new one: the newest
   comment is the one that counts. Write a node label without backticks
   or double quotes, since Mermaid can't show them. A Kiro ID such as
   `K1.2` becomes the node name `K1_2`, and a list form slug becomes its
   node name.
5. Check that each blob in the comment is the head's blob, then post
   the required `spec/graph` status on the head, linked to the comment:
   `gh api repos/REPO/statuses/HEAD -f state=success -f context=spec/graph -f target_url=COMMENT_URL -f description='Graph matches the head'`.
   A push makes a new head without the status, so after a push, post
   the graph and the status again.

A PR that changes several spec files, such as a branch merge, gets one
graph comment per spec. Each has its own JSON, Mermaid diagram and
one-way door list. Post `spec/graph` once every spec has a comment whose
blobs match the head.

````markdown
<!-- spec-to-issues graph -->
<!-- minimal-agent -->
Issue graph for `design/minimal-cut.md`.

```mermaid
graph TD
  T1["T1 Delete the gate workflows"]
  T2["T2 Delete the driver"]
  T1 --> T2
```

```json
{
  "spec": "minimal-cut",
  "path": "design/minimal-cut.md",
  "format": "design",
  "prs": "one",
  "blobs": {
    "design/minimal-cut.md": "3f1c0de0a1b2c3d4e5f60718293a4b5c6d7e8f90"
  },
  "issues": [
    {
      "id": "T1",
      "title": "Delete the gate workflows (R1)",
      "depends_on": [],
      "door": "one-way",
      "door_reason": "Other repositories call avoozl-gate.yml at @v0.",
      "acceptance": [
        "`.github/workflows/avoozl.yml` is gone.",
        "`git diff --check` passes."
      ],
      "labels": [
        "task",
        "spec:minimal-cut",
        "one-way-door"
      ]
    },
    {
      "id": "T2",
      "title": "Delete the driver (R2)",
      "depends_on": [
        "T1"
      ],
      "door": "two-way",
      "acceptance": [
        "`src/pass.ts` is gone."
      ],
      "labels": [
        "task",
        "spec:minimal-cut"
      ]
    }
  ]
}
```
````

Keys come in this order, and a key an entry doesn't have is left out:
`id`, `title`, `depends_on`, `tasks`, `door`, `door_reason`, `manual`,
`old_pr`, `group`, `notes`, `acceptance`, `labels`. At the top: `spec`,
`path`, `format`, `prs`, `blobs`, `skipped`, `issues`. Labels come in this
order: `LABEL`, `spec:SPEC`, `one-way-door`, `needs-human`.

`format` is `design`, `kiro` or `list`. A chunk's entry also has
`"tasks"`, the list of its task IDs. Every entry has `"door"`, `one-way`
or `two-way`, and a one-way entry has `"door_reason"` and the
`one-way-door` label. A chunk is one-way when any of its tasks is. A
manual entry has `"manual": true` and the `needs-human` label:

```json
{
  "id": "page-check",
  "title": "Read the page on a phone",
  "depends_on": [
    "page-route",
    "page-feed"
  ],
  "door": "two-way",
  "manual": true,
  "acceptance": [
    "The page reads without sideways scrolling on a phone screen."
  ],
  "labels": [
    "task",
    "spec:list",
    "needs-human"
  ]
}
```

Under the diagram, list every one-way door, one line each: what it is,
why it is one-way, and the issue ID that adds it. Write `No one-way
doors.` when there are none. For a projected spec, also list under the
diagram each skipped task with its reason and PR, and each held task with
its old PR, one line each. On a re-sync, add a `Changes` list under the
diagram that names each issue to create, edit or close, with its number,
and each closed issue whose task changed.

## Create the issues after the merge

Run this once the spec PR has merged into `BASE`.

1. Read the newest graph comment on the merged PR that names the spec.
   A PR with several specs has one per spec: run these steps once for
   each.
2. Fetch `BASE` and parse the merged spec again by the rules above. Diff
   that result against the comment's JSON, field by field. Check each
   blob SHA too. On any difference, create nothing: post a comment on the
   merged PR with the diff and stop. A person decides whether to approve
   a new spec PR. The one exception is an old PR that merged after the
   graph, as [Project a merged spec](#project-a-merged-spec) says.
3. Read every issue with the label `spec:SPEC`, open or closed, in one
   query. An issue belongs to a task when its body has the marker
   `<!-- spec:PATH task:ID -->`. When any exist, follow the re-sync steps
   instead.
4. Create the issues in dependency order: an issue only after every issue
   it depends on. Among ready issues, keep file order. Create each one
   with its title, body and labels in one call:

```sh
gh issue create --repo REPO --title '[T2] Delete the driver (R2)' --body-file body.md \
  --label task --label spec:minimal-cut
gh api repos/REPO/issues/102 --jq .id
```

   The first command prints the issue's URL, which ends in its number.
   The second reads its REST `id` for step 5. Don't create issues with
   `gh api ... -F body=@FILE`: some harness safety policies refuse that
   shape.

   Write the body from the JSON alone, so the issue says what reviewers
   approved. `order:` is the issue's place in the JSON, from 1.

```markdown
Spec: `design/minimal-cut.md`, task `T2`.

Depends on: #101
Door: two-way

## Acceptance

- [ ] `src/pass.ts` is gone.

<!-- spec:design/minimal-cut.md task:T2 -->
<!-- order:2 -->
<!-- spec-pr:one -->
```

   Write `Depends on: none` for an issue with no dependency. Write
   `Door: one-way: <door_reason>` for a one-way issue. Put `notes`
   under the `Door:` line. A chunk's body adds `## Tasks` with one
   line per task ID and title, and its marker names the first task. A
   held issue, whose entry has `"old_pr": N`, adds the line
   `Old PR: #N works this task.` under the `Door:` line and the marker
   `<!-- old-pr: N -->` after the `order:` marker. An entry with
   `"group": "SLUG"` adds the marker `<!-- group:SLUG -->` after the
   `order:` marker and any `old-pr` marker. In a spec whose `"prs"` is
   `one`, every body ends its markers with `<!-- spec-pr:one -->`.

5. Add one blocked-by link per dependency, once both issues exist.
   `issue_id` is the blocker's REST `id` from step 4, not its number.

```sh
gh api -X POST repos/REPO/issues/102/dependencies/blocked_by -F issue_id=3812345678
```

6. Check the result in one query: each issue in the JSON has exactly one
   issue with that title, those labels and those blockers. Comment on the
   merged PR with the issue numbers in creation order, starting the
   comment with `<!-- minimal-agent -->`.

Wait about a second between writes. GitHub limits how fast one login may
create content.

## Re-sync after a revision

A revision goes through a new spec PR with its own graph comment, whose
`Changes` list compares the new graph with the live issues. After the
merge, run steps 1 to 3 above, then take `LABEL` from the spec's existing
issues when they all carry one loop label. Use the runner's `LABEL` only
for a spec with no issues. Then:

- Create an issue for each new task, in dependency order, as above.
- For each open issue whose title, acceptance, notes, door or labels
  changed,
  write its new body from the JSON as in step 4 and edit it in one call:
  `gh issue edit N --repo REPO --title 'TITLE' --body-file body.md`, plus
  `--add-label` and `--remove-label` for changed labels.
- Add each blocked-by link the new graph has and the issue lacks. Delete
  each one it no longer has with
  `gh api -X DELETE repos/REPO/issues/N/dependencies/blocked_by/BLOCKER_ID`.
- Close the open issue of each removed task as not planned:
  `gh issue close N --repo REPO --reason "not planned" --comment "Removed from the spec in #PR."`
  Start the comment with `<!-- minimal-agent -->`.
- Never reopen a closed issue, and never edit one. When a closed task's
  text changed, the graph comment's `Changes` list names it, so reviewers
  can add a new task for the new work.
- Leave unchanged issues alone. A run with nothing changed writes
  nothing.
