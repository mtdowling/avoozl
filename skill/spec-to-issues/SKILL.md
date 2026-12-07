---
name: spec-to-issues
description: Turn a spec into GitHub issues with blocked-by links. On the
  spec PR, post the issue graph for review. After the merge, create or
  re-sync exactly the issues that graph shows. Reads design docs with a
  `## Tasks` section and Kiro specs (`.kiro/specs/<name>/tasks.md`).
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
- `BASE`: the branch specs merge into, such as `exp/minimal`.
- `LABEL`: the label every task issue gets, such as `minimal-test`.
- `SPEC`: the spec's name. For a design doc it is the file name without
  `.md`. For a Kiro spec it is the folder name under `.kiro/specs/`.
- `PATH`: the file the tasks come from, such as `design/minimal-cut.md`
  or `.kiro/specs/skill-examples/tasks.md`.

Every issue gets `LABEL` and `spec:SPEC`. Create a missing label first with
`gh label create NAME --repo REPO --color 0E8A16`.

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
- `npm test` passes.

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
  more than 8 sub-tasks splits into issues of up to 8 sub-tasks in a row,
  each with the ID of its first sub-task, such as `K4.9`, and each waits on
  the one before. Each such issue's `"tasks"` lists only its own
  sub-tasks.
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

## Chunks

An issue normally holds one task. Up to 8 tasks may share one issue, and
then one claim and one PR, when all of these hold:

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
- The Kiro refusals above.

## Post the graph on the spec PR

1. Read the spec files at the PR head and the blob SHA of each file the
   issues come from: for a design doc the doc, and for a Kiro spec
   `tasks.md` and `requirements.md`. In a checkout of the head, use
   `git hash-object PATH`.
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
   `K1.2` becomes the node name `K1_2`.
5. Check that each blob in the comment is the head's blob, then post
   the required `spec/graph` status on the head, linked to the comment:
   `gh api repos/REPO/statuses/HEAD -f state=success -f context=spec/graph -f target_url=COMMENT_URL -f description='Graph matches the head'`.
   A push makes a new head without the status, so after a push, post
   the graph and the status again.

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
        "`npm test` passes."
      ],
      "labels": [
        "minimal-test",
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
        "minimal-test",
        "spec:minimal-cut"
      ]
    }
  ]
}
```
````

`format` is `design` or `kiro`. A chunk's entry also has `"tasks"`, the
list of its task IDs. Every entry has `"door"`, `one-way` or `two-way`,
and a one-way entry has `"door_reason"` and the `one-way-door` label. A
chunk is one-way when any of its tasks is.

Under the diagram, list every one-way door, one line each: what it is,
why it is one-way, and the issue ID that adds it. Write `No one-way
doors.` when there are none. On a re-sync, add a `Changes` list under the diagram
that names each issue to create, edit or close, with its number, and each
closed issue whose task changed.

## Create the issues after the merge

Run this once the spec PR has merged into `BASE`.

1. Read the newest graph comment on the merged PR.
2. Fetch `BASE` and parse the merged spec again by the rules above. Diff
   that result against the comment's JSON, field by field. Check each
   blob SHA too. On any difference, create nothing: post a comment on the
   merged PR with the diff and stop. A person decides whether to approve
   a new spec PR.
3. Read every issue with the label `spec:SPEC`, open or closed, in one
   query. An issue belongs to a task when its body has the marker
   `<!-- spec:PATH task:ID -->`. When any exist, follow the re-sync steps
   instead.
4. Create the issues in dependency order: an issue only after every issue
   it depends on. Among ready issues, keep file order. Create each one
   with its title, body and labels in one call:

```sh
gh issue create --repo REPO --title '[T2] Delete the driver (R2)' --body-file body.md \
  --label minimal-test --label spec:minimal-cut
gh api repos/REPO/issues/102 --jq .id
```

   The first command prints the issue's URL, which ends in its number.
   The second reads its REST `id` for step 5. Don't create issues with
   `gh api ... -F body=@FILE`: Kiro Crew's safety policy refuses that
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
```

   Write `Depends on: none` for an issue with no dependency. Write
   `Door: one-way: <door_reason>` for a one-way issue. Put `notes`
   under the `Door:` line. A chunk's body adds `## Tasks` with one
   line per task ID and title, and its marker names the first task.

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
merge, run steps 1 to 3 above, then:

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
