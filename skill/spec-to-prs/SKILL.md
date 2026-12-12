---
name: spec-to-prs
description: Lint a list form spec under `specs/`, post its task graph on
  the spec PR for review, and once the spec merges open the draft PR of
  its first phase. After a revision merges, bring the open phase PR up to
  date.
---

# Turn a spec into phase PRs

A spec PR carries one task graph section per spec, packed into as few
graph comments as fit. Reviewers approve the spec and the graph together.
After the merge, this skill claims the spec's first phase and opens its
draft PR, whose body is the phase's task checklist. No issue is made:
the spec on `BASE` is the plan, and its ticks record what landed.

The skill has three steps: post the graph on the spec PR, open the first
phase PR after the merge, and update the open phase PR after a revision.
Each step reads live state from GitHub and the spec files. Keep nothing
between runs.

A spec lives at `specs/todo/<category>/<name>.md` while it has work to
do, and moves to `specs/done/<category>/<name>.md` in its last phase's
PR. A spec under `specs/done/` makes no graph and no phase PR: skip it
in every step below.

```sh
gh pr view 42 --repo mtdowling/avoozl --json headRefName,headRefOid,files
```

Run it with `gh` signed in as a writer of the repository. Use the real
values of these names in every command:

- `REPO`: the repository, such as `mtdowling/avoozl`.
- `SCRIPTS`: the [internal scripts](../rules.md#internal-scripts)
  folder.
- `BASE`: the branch specs merge into, such as `main`.
- `CHECKOUT`: a clone of `REPO`.
- `SESSION`: the work-loop session name of the caller, such as `loop-a`.
- `SPEC`: the spec's name, its file name without `.md`.
- `PATH`: the spec file, such as `specs/todo/skills/release-notes.md`.

## Read a list form spec

A list form spec is a Markdown file under `specs/` whose `## Tasks`
section is a list of checkbox items that each start with a backtick slug.
It may also have front matter and `## Requirements` and `## Design`
sections. See the [list form example](examples/list.md), in which
`page-check` waits on both `page-route` and `page-feed`, and the
`archive-check` phase waits on every task of the spec `archive-spec`
writes.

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
- Each leaf is one task. Its slug is the ID, and the JSON `title` is its
  title with its tags left out. Groups are no task.
- A slug never changes. Give a new task a new slug. No slug is `all`.
- A leaf's title may cite requirements, such as `(R2)`. The review uses
  the citations for coverage.
- A leaf's plain bullets, at any depth under it, are its acceptance, one
  line each in file order. A continuation line is a line that is not a
  bullet or a checkbox item and is indented deeper than the `- ` of the
  bullet above it.
- A `- Door: one-way: <why>` bullet marks the leaf one-way, as
  [One-way doors](../rules.md#one-way-doors) says. It is not an
  acceptance line. A leaf without it opens no one-way door. So parses
  that agree prove only that the text reads one way: only the review
  judges whether a one-way door is missing.
- A ``- Writes spec: `PATH` `` bullet and each
  ``- Depends on spec: `NAME` `` bullet link the leaf to another spec, as
  [Child specs](#child-specs) says. They are not acceptance lines.
- The tags `(**PARALLEL**)`, `(**MANUAL**)` and `(**PHASE**)` sit at the
  end of a title, in any order, each at most once.
- Headings, prose and fenced blocks inside `## Tasks` but outside an item
  change nothing. A heading line, at any indent, is never item text and
  ends the bullet above it.
- A box is ` ` (open), or `x` or `X` (ticked). A ticked leaf, or a leaf
  under a ticked group, has landed, so the graph leaves it out. It
  leaves every `depends_on`: each leaf that named it names what it
  depended on instead, until no ticked ID is left, once each, in file
  order.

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

A leaf with a parent item has `"group"`, its parent's slug. A top-level
leaf has no `"group"`.

A `(**MANUAL**)` leaf is a task a person does, as the work loop's
[Manual tasks](../work-loop/SKILL.md#manual-tasks-and-spec-links)
section says.

The Mermaid node name of a leaf is its slug with each character other than
a letter, digit or `_` replaced by `_`, such as `union_design`.

[Check the graph](#check-the-graph) lists every shape the skill refuses.

## Phases

A phase is the work one PR lands. A spec names its phases as top-level
items that end in `(**PHASE**)`, in the order they land:

```markdown
## Tasks

- [ ] `shapes` Port the shapes (**PHASE**)
  - [ ] `shapes-types` Generate the shape types
    - The generated types compile.
- [ ] `bench` Benchmark the client (**PHASE**)
  - The benchmark report is in `docs/bench.md`.
```

- Every top-level item is a phase, or none is. A spec with none is one
  phase, `all`, that holds every task.
- A phase item may be a group or a leaf. A leaf phase is one task.
- A phase's tasks are the leaves under it. A phase is open while one of
  them is unticked, and the spec's next phase is its first open one.
- Each phase PR is `Build SPEC: TITLE`, with the phase item's title, or
  `Build SPEC` for `all`.

Split a spec into phases where a reviewer should see one coherent piece,
such as one level of a rewrite, and where the work after it builds on it
landing.

## Child specs

A leaf may write another spec, and a later leaf may wait for every task
of a spec to land:

```markdown
- [ ] `segment-design` Write the segment design spec (**PHASE**)
  - Writes spec: `specs/todo/rewrite/segment.md`
  - The spec has `## Requirements`, `## Design` and `## Tasks`.
- [ ] `segment-check` Check the landed segment (**PHASE**)
  - Depends on spec: `segment`
  - `docs/validation/segment.md` records each check and its result.
```

- ``- Writes spec: `PATH` `` names one file under `specs/todo/` that the
  leaf's phase PR adds as a list form spec. A leaf has at most one. The
  file's name without `.md` is the child spec's name. The child is a
  spec on `BASE` once that phase merges, and gets its own phase PRs.
- ``- Depends on spec: `NAME` `` names a spec under `specs/`, or the
  child of a leaf in the same spec. The leaf waits until spec `NAME` is
  under `specs/done/` on `BASE`. A leaf may have several, kept in file
  order.

A child lands only with the phase that writes it, so a leaf that waits
on a child is in a later phase than the child's writer, unless the
writer is ticked and the child already landed. Spec links are
not in the graph JSON: the diagram draws each named spec as one node.

## Check the graph

Before writing anything, check the spec with
`sh SCRIPTS/graph PATH` from the top of a checkout of the PR head. It
is the spec linter: it parses the spec by the rules above. On a refusal
it prints one `PATH:LINE: problem` line per problem and exits 1: post
those lines as one comment on the PR, post no graph and stop. This is
the one list of refusals, and `graph` refuses the spec when it has:

- no `## Tasks` section, or one with no checkbox item,
- a leaf with no acceptance line,
- a group with a plain bullet,
- a checkbox item with no backtick slug,
- a duplicate slug, or the slug `all`,
- a box other than ` `, `x` or `X`,
- a `Depends on:` bullet, other than a `Depends on spec:` bullet,
- a `Writes spec:` or `Depends on spec:` bullet that is not one
  backticked path or name,
- `(**PARALLEL**)` on a leaf,
- `(**MANUAL**)` on a group,
- `(**PHASE**)` below the top level, or a top-level item without it in
  a spec where another top-level item has it,
- two slugs, or a slug and a spec node, with the same Mermaid node name,
- a dependency loop: walk the dependencies from each task, and a task
  you reach again on the same path is a loop; name the tasks on it,
- a `Writes spec:` path outside `specs/todo/`, or one whose path or name
  another leaf already uses, or whose name a spec under `specs/` already
  uses at a path other than the bullet's own path and its place under
  `specs/done/`, since the child itself exists once its leaf lands,
- a `Depends on spec:` name that is no spec under `specs/` and no leaf's
  child,
- a waiting leaf that doesn't depend on its child's writing leaf,
  directly or through other leaves, or that sits in the writer's phase
  while the writer is unticked, when the named spec is the child of a
  leaf in the same spec, or
- a spec that depends on itself, directly or through the specs it names:
  follow each `Depends on spec:` name to that spec's file and read its
  `Depends on spec:` bullets, and a spec you reach again is a loop.

## Post the graph on the spec PR

1. Run `sh SCRIPTS/graph PATH` from the top of a checkout of the PR
   head, as [Check the graph](#check-the-graph) says. It prints the
   Mermaid diagram and the slim JSON, with the head's blob SHA, as two
   fenced blocks. The diagram draws each open task and its `depends_on`
   arrows, and each spec a `Writes spec:` or `Depends on spec:` bullet
   names as one `spec_NAME` node. The JSON is as
   [The graph JSON](#the-graph-json) says.
2. Write one section per spec under `specs/todo/` that the PR changes,
   in path order. A section starts with the line
   ``Task graph for `PATH`.``, then holds the diagram, the one-way door
   list when there is one, and last the JSON, folded in
   `<details><summary>Task graph JSON</summary>` and `</details>` with a
   blank line on each side of the fenced block, so GitHub renders it.
   Copy both blocks as `graph` printed them.
3. Pack the sections into comment bodies, in path order. Each body
   starts with `<!-- spec-to-issues graph -->` and takes the next
   section while the body stays under 60,000 characters, which leaves
   room for the tag and marker under GitHub's 65,536 limit. A section
   longer than that alone gets a body of its own, and when GitHub
   refuses it, split the spec. A spec's section is never split across
   comments.
4. Write the bodies to the PR's graph comments. List them, oldest
   first:

```sh
gh api --paginate "repos/REPO/issues/PR/comments?per_page=100" \
  --jq '.[] | select(.body | contains("<!-- spec-to-issues graph -->")) | .id'
```

   Edit the first with the first body, the second with the second, and
   so on, with `sh SCRIPTS/post REPO comment-edit ID graph-K.md`. Post
   each body left over with `sh SCRIPTS/post REPO pr-comment PR
   graph-K.md`, and delete each graph comment left over with
   `gh api -X DELETE repos/REPO/issues/comments/ID`. Each spec's JSON
   then sits in exactly one graph comment.
5. Check each section, once per spec, with
   `sh SCRIPTS/graph-check REPO PR PATH HEAD` from the top of the same
   checkout, with `HEAD` the head's full SHA. It parses the spec at
   `HEAD` with `graph` and compares the section's diagram line for line
   and its JSON, blob included, as `jq` prints it. It prints `match` and
   exits 0, or prints `mismatch` with a diff, `missing` or the refusals,
   and exits 1. The review runs it too, as part of its verdict, so no
   separate status is posted. A new commit makes a new head with new
   blobs, so on each new head, run steps 1 to 5 again before its review
   round runs: they edit the same comments.

A PR that changes several spec files gets one section per spec, each
with its own Mermaid diagram and JSON, and its one-way door list when it
has one. The review passes only once `graph-check` prints `match` for
every such spec at the head. The marker keeps its old name, since
sessions and reviews find the comments by it. One section in one
comment:

````markdown
<!-- spec-to-issues graph -->
<!-- minimal-agent -->
Task graph for `specs/todo/skills/release-notes.md`.

```mermaid
graph TD
  changelog_parse["changelog-parse Parse the changelog"]
  page_route["page-route Add the releases page"]
  changelog_parse --> page_route
```

One-way doors:

- `/releases`: readers link to it. Added by `page-route`.

<details><summary>Task graph JSON</summary>

```json
{
  "spec": "release-notes",
  "path": "specs/todo/skills/release-notes.md",
  "format": "list",
  "blobs": {
    "specs/todo/skills/release-notes.md": "3f1c0de0a1b2c3d4e5f60718293a4b5c6d7e8f90"
  },
  "phases": [
    {
      "id": "all",
      "title": "release-notes",
      "open": 2
    }
  ],
  "tasks": [
    {
      "id": "changelog-parse",
      "title": "Parse the changelog (R2)",
      "phase": "all",
      "depends_on": [],
      "door": "two-way"
    },
    {
      "id": "page-route",
      "title": "Add the releases page (R1)",
      "phase": "all",
      "depends_on": [
        "changelog-parse"
      ],
      "door": "one-way"
    }
  ]
}
```

</details>
````

### The graph JSON

The JSON holds only what a reader needs to check the graph's shape. The
spec file, pinned by its blob, holds the rest: acceptance, door reasons,
`Writes spec:` and `Depends on spec:` bullets, manual marks and front
matter.

- At the top, in this order: `spec`, `path`, `format`, `blobs`,
  `phases`, `tasks`. `format` is `list`.
- Each phase, in list order: `id`, `title` and `open`, the count of its
  unticked tasks. A landed phase stays in the list with `open` 0.
- Each open task, in this order: `id`, `title`, `phase`, `depends_on`,
  `door`, and `group` for a leaf with a parent item. `door` is `one-way`
  or `two-way`.

Two worked examples set a task list beside its graph section:
[a ticked task](examples/ticked.md) whose dependencies pass through to
a later task, and [a checkpoint](examples/child-spec.md) that waits on a
child spec's work.

Under the diagram, list every one-way door, one line each: what it is,
why it is one-way, and the task ID that adds it. Leave the list and its
`One-way doors:` line out when there are none.

## Open the first phase PR after the merge

Run this once the spec PR has merged into `BASE`, in the session that
merged it, or in the next work-loop turn, which finds the missing PR
through `ready`. A spec under `specs/todo/` never sits without an open
phase PR for longer than that.

1. Fetch `BASE` in `CHECKOUT`. The spec PR is `PR`, the newest merged
   PR that changed `PATH`: the `(#N)` that ends the subject of
   `git -C CHECKOUT log -1 --format=%s origin/BASE -- PATH`, or when the
   subject has none, the PR that
   `gh pr list --repo REPO --state merged --search COMMIT --json number`
   finds for that commit. Run
   `sh SCRIPTS/graph-check REPO PR PATH origin/BASE` from the top of
   `CHECKOUT`. It parses the spec at `BASE` and compares the result,
   blob included, with the comment's section. Unless it prints `match`,
   open the phase PR with `-` for `SESSION`, as step 2 says, add `hold`
   to it and post the [stop comment](../rules.md#comment-before-you-stop)
   with `graph-check`'s output, and stop. On `taken`, another session
   opened it first and holds it: do nothing more. A held phase is never
   claimed, so no session builds it until a person approves a new spec
   PR or removes `hold`.
2. Read the spec's first open phase from the JSON's `phases`, and claim
   it, which opens its draft PR. A session that can't take more work, or
   a caller with no work-loop session, passes `-` for `SESSION`, which
   opens the PR with no claim:

```sh
cd CHECKOUT && sh SCRIPTS/claim REPO BASE PATH PHASE SESSION
```

   It prints `claimed URL` or `opened URL`, or `taken` when another
   session opened it first. Either way the spec has its phase PR.
   Comment on the merged spec PR with the phase PR's URL.
3. The claimer builds the phase, as the work loop's
   [Build the phase](../work-loop/SKILL.md#build-the-phase) section
   says. A phase opened with no claim is claimed by the next work-loop
   session with room, from `ready`'s `claim` line.

## After a revision

A revision goes through a new spec PR, or a `fix/spec-SPEC` PR, with
its own graph section. After it merges:

1. When the spec has an open phase PR, its holder merges `origin/BASE`
   into the phase branch, writes the checklist again from
   `sh SCRIPTS/graph --checklist PHASE PATH HEAD`, and posts the body.
   A session that isn't the holder posts one marked comment on the PR
   that names the revision, and the holder does the rest at its next
   turn.
2. When the revision removed the open phase or ticked all its tasks,
   the holder closes the PR with a comment that names the revision, and
   leaves the branch. The next turn's `ready` names the next phase.
3. When the spec has no open phase PR, open one, as
   [Open the first phase PR](#open-the-first-phase-pr-after-the-merge)
   says.

A revision never unticks a landed task. New work for a landed task gets
a new task with a new slug.
