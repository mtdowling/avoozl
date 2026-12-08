---
name: spec-to-issues
description: Turn a list form spec under `specs/` into GitHub issues with
  blocked-by links. On the spec PR, post the issue graph for review. After
  the merge, create or re-sync exactly the issues that graph shows.
---

# Turn a spec into issues

A spec PR carries one graph comment. Reviewers approve the spec and the
graph together. After the merge, this skill creates exactly the issues in
that comment, then links each blocker.

The skill has three steps: post the graph on the spec PR, create the issues
after the merge, and re-sync after a later revision. Each step reads live
state from GitHub and the spec files. Keep nothing between runs.

A spec lives at `specs/todo/<category>/<name>.md` while it has work to
do, and moves to `specs/done/<category>/<name>.md` once every task has
landed. A spec under `specs/done/` makes no issues and no graph: skip it
in every step below.

```sh
gh pr view 42 --repo mtdowling/avoozl --json headRefName,headRefOid,files
```

Run it with `gh` signed in as a writer of the repository. Use the real
values of these names in every command:

- `REPO`: the repository, such as `mtdowling/avoozl`.
- `BASE`: the branch specs merge into, such as `main`.
- `LABEL`: the label every task issue gets, such as `task`.
- `SPEC`: the spec's name, its file name without `.md`.
- `PATH`: the spec file, such as `specs/todo/skills/one-spec-format.md`.

Every task issue gets `LABEL` and is a sub-issue of the spec's parent
issue, as [Parent issue](#parent-issue) says. Create a missing label
first with `gh label create NAME --repo REPO --color 0E8A16`. No label
names the spec.

## Rare paths

Read [projection.md](projection.md) when the spec's front matter has
`projected: true`. Every graph, create and re-sync step of such a spec
runs its old PR read first.

## Parent issue

Each spec has one parent issue in `REPO`, with no labels, so no work-loop
session picks it. Every task issue of the spec is one of its sub-issues,
and its title starts with `[SPEC]`. To list one spec's open tasks, read
the parent's sub-issues:

```sh
gh api --paginate "repos/REPO/issues/PARENT/sub_issues?per_page=100" \
  --jq '.[] | select(.state == "open") | [.number, .title] | @tsv'
```

The parent's title is `Spec SPEC`, and its body names the spec and ends
with the marker `<!-- spec-parent:SPEC -->`:

```markdown
Spec: `specs/todo/skills/release-notes.md`.

The spec's task issues are this issue's sub-issues.

<!-- spec-parent:release-notes -->
```

Find a spec's parent with one search for its full title, and keep the
issue whose body has the marker exactly:

```sh
gh issue list --repo REPO --state all --limit 1000 --search '"Spec SPEC" in:title' \
  --json number,title,body \
  --jq '.[] | select(.body | contains("<!-- spec-parent:SPEC -->")) | .number'
```

The work loop closes the parent once the spec has no open task. GitHub
caps a parent at 100 sub-issues, so a spec makes at most 100 issues over
its life.

Shortcut: search lags a new issue by up to a few minutes, so a run that
creates the parent uses the number `gh issue create` printed. Read the
parent through a task issue's `parent` field if search ever misses one.

## One PR or split

A spec may choose how many PRs land it with a line of its own before
`## Tasks`, `PRs: one` or `PRs: split`. Without the line, the `SPEC_PR`
setting chooses, with `CHUNK_MAX`. Read both from the
[settings](../rules.md#settings) at the spec PR's head:

```sh
git show HEAD:AGENTS.md | grep -E '^- `(CHUNK_MAX|SPEC_PR)`:'
```

- `auto`, the default: `one` when the spec makes at most `CHUNK_MAX`
  issues, and `split` above. Count the issues the graph makes, after
  skipped leaves are left out.
- `off`: `split`.

A spec with a `Writes spec:` leaf, as
[Child specs](#child-specs) says, is always `split`, whatever `SPEC_PR`
says. A one-PR spec's claim isn't held by blockers inside the spec, so
one PR would build a waiting leaf before its child spec had issues.

Write the result as the graph JSON's top-level `"prs"`, `one` or
`split`, after `format`. In a one-PR spec every issue body has the marker
`<!-- spec-pr:one -->`, and each task keeps its own issue.

## Destinations

A spec may send its task PRs to another repository, its destination,
with a `repo:` front matter key. Its issues stay in `REPO`, the tracker.

```markdown
---
repo: example/widget-sdk
share: true
---
```

- `repo: OWNER/NAME` names the destination. A spec without the key keeps
  its PRs in `REPO`.
- `share: true` lets the destination see task text. Any other value, or
  no key, keeps task text in the tracker. `share` changes nothing
  without `repo`.

For a spec with `repo`, write the graph JSON's top-level `"repo"`, the
`OWNER/NAME` string, and `"share"`, `true` for `share: true` and `false`
otherwise, after `"prs"`. A spec without `repo` has neither key, so its
graph and issues stay as they were. Each issue of a destination task
names the destination, as step 4 of
[Create the issues](#create-the-issues-after-the-merge) says. A leaf
with a `Writes spec:` bullet is a tracker task in any spec: its issue
names no destination.

## Read a list form spec

A list form spec is a Markdown file under `specs/` whose `## Tasks`
section is a list of checkbox items that each start with a backtick slug.
It may also have front matter and `## Requirements` and `## Design`
sections. See the [list form example](examples/list.md), in which
`page-check` waits on both `page-route` and `page-feed`, and
`archive-check` waits on every task of the spec `archive-spec` writes.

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
  `[SPEC] Title`, with the spec's name. The JSON `title` is the title
  alone, with no `[SPEC]`. Groups make no issue.
- A slug never changes, so a re-sync can match issues to tasks. Give a
  new task a new slug.
- A leaf's title may cite requirements, such as `(R2)`. The design lens
  uses the citations for coverage.
- A leaf's plain bullets, at any depth under it, are its acceptance, one
  line each in file order. Copy each as written, backticks included,
  without the `- `. Join a line that continues a bullet with single
  spaces. A continuation line is a line that is not a bullet or a
  checkbox item and is indented deeper than the `- ` of the bullet above
  it.
- A `- Door: one-way: <why>` bullet marks the leaf one-way, as
  [doors.md](../doors.md) says. It is not an acceptance line. A leaf
  without it is two-way. So parses that agree prove only that the text
  reads one way: a leaf whose author left out its door parses as
  two-way every time. Only the design lens judges whether each door is
  right.
- A ``- Writes spec: `PATH` `` bullet and each
  ``- Depends on spec: `NAME` `` bullet link the leaf to another spec, as
  [Child specs](#child-specs) says. They are not acceptance lines.
- The tags `(**PARALLEL**)`, `(**MANUAL**)` and `(**CI-SPEED**)` sit at
  the end of a title, in any order, each at most once. Leave them out of
  the title text. `CI-SPEED` changes nothing.
- Headings, prose and fenced blocks inside `## Tasks` but outside an item
  change nothing. A heading line, at any indent, is never item text and
  ends the bullet above it.
- A box is ` ` (open), or `x` or `X` (ticked). The skill reads boxes only
  to project a spec that merged before it had a graph, as
  [projection.md](projection.md) says.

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
top-level leaf has no `"group"`: it belongs to the spec's top level.

A `(**MANUAL**)` leaf is a task a person does. Its entry has
`"manual": true` and the `needs-human` label, so no work-loop session
picks it up. The person closes the issue, and the tasks after it wait on
it through blocked-by links.

The Mermaid node name of a leaf is its slug with each character other than
a letter, digit or `_` replaced by `_`, such as `union_design`.

[Check the graph](#check-the-graph) lists every shape the skill refuses.

## Child specs

A leaf may write another spec, and a later leaf may wait for every task
of a spec to land:

```markdown
- [ ] `segment-design` Write the segment design spec
  - Writes spec: `specs/todo/rewrite/segment.md`
  - The spec has `## Requirements`, `## Design` and `## Tasks`.
- [ ] `segment-check` Check the landed segment
  - Depends on spec: `segment`
  - `docs/validation/segment.md` records each check and its result.
```

- ``- Writes spec: `PATH` `` names one file under `specs/todo/` that the
  leaf's PR adds as a list form spec. A leaf has at most one. The file's
  name without `.md` is the child spec's name.
- ``- Depends on spec: `NAME` `` names a spec under `specs/`, or the
  child of a leaf in the same spec. A leaf may have several, kept in
  file order.

A spec's last tasks are its issues that no other issue of the spec
depends on. A spec link is a blocked-by link from each last task of a
named spec to an issue whose `needs-spec` marker names that spec. Spec
links are not in the graph JSON: the create and re-sync steps make them
from the issue markers.

## Check the graph

Before writing anything, check the spec. On a failure, post one comment
on the PR that names each problem with its file and line, post no graph
and stop. This is the one list of refusals. Refuse the spec when it has:

- no `## Tasks` section, or one with no checkbox item,
- a leaf with no acceptance line,
- a group with a plain bullet,
- a checkbox item with no backtick slug,
- a duplicate slug,
- a box other than ` `, `x` or `X`,
- a `Depends on:` bullet, other than a `Depends on spec:` bullet,
- `(**PARALLEL**)` on a leaf,
- `(**MANUAL**)` or `(**CI-SPEED**)` on a group,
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
  directly or through other leaves, when the named spec is the child of
  a leaf in the same spec,
- a spec that depends on itself, directly or through the specs it names:
  follow each `Depends on spec:` name to that spec's file and read its
  `Depends on spec:` bullets, and a spec you reach again is a loop, or
- a `PRs: one` line in a spec that has a `Writes spec:` leaf.

## Post the graph on the spec PR

1. Read the spec file at the PR head and its blob SHA. In a checkout of
   the head, use `git hash-object PATH`. For a spec with
   `projected: true`, run the old PR read from
   [projection.md](projection.md) too.
2. Build one JSON object with every issue in file order. `depends_on`
   lists issue IDs.
3. Draw the Mermaid diagram from the JSON, never from the spec: one node
   per issue, named by its slug's node name, and one arrow from each
   `depends_on` ID to the issue that waits on it. Draw each spec that a
   `writes_spec` or `depends_on_specs` names as one node,
   `spec_NAME[["spec NAME"]]`, with `NAME` the spec's name and the node
   name following the leaf rule on `spec_NAME`. Draw one arrow from the
   issue that writes it to the node, and one from the node to each issue
   that waits on it.
4. Post both as ONE comment with
   `gh pr comment PR --repo REPO --body-file graph.md`. When a graph
   comment from an earlier push exists, post a new one: the newest
   comment is the one that counts. Write a node label without backticks
   or double quotes, since Mermaid can't show them.
5. Check that each blob in the comment is the head's blob, then post
   the required `spec/graph` status on the head, linked to the comment:
   `gh api repos/REPO/statuses/HEAD -f state=success -f context=spec/graph -f target_url=COMMENT_URL -f description='Graph matches the head'`.
   A push makes a new head without the status, so after a push, post
   the graph and the status again.

A PR that changes several spec files, such as a branch merge, gets one
graph comment per spec under `specs/todo/`. Each has its own JSON,
Mermaid diagram and one-way door list. Post `spec/graph` once every such
spec has a comment whose blobs match the head.

````markdown
<!-- spec-to-issues graph -->
<!-- minimal-agent -->
Issue graph for `specs/todo/skills/release-notes.md`.

```mermaid
graph TD
  changelog_parse["changelog-parse Parse the changelog"]
  page_route["page-route Add the releases page"]
  changelog_parse --> page_route
```

```json
{
  "spec": "release-notes",
  "path": "specs/todo/skills/release-notes.md",
  "format": "list",
  "prs": "one",
  "blobs": {
    "specs/todo/skills/release-notes.md": "3f1c0de0a1b2c3d4e5f60718293a4b5c6d7e8f90"
  },
  "issues": [
    {
      "id": "changelog-parse",
      "title": "Parse the changelog (R2)",
      "depends_on": [],
      "door": "two-way",
      "acceptance": [
        "`parseChangelog` returns one entry per `## ` heading in `CHANGELOG.md`."
      ],
      "labels": [
        "task"
      ]
    },
    {
      "id": "page-route",
      "title": "Add the releases page (R1)",
      "depends_on": [
        "changelog-parse"
      ],
      "door": "one-way",
      "door_reason": "Readers link to `/releases`.",
      "acceptance": [
        "`/releases` lists each entry, newest first."
      ],
      "labels": [
        "task",
        "one-way-door"
      ]
    }
  ]
}
```
````

Keys come in this order, and a key an entry doesn't have is left out:
`id`, `title`, `depends_on`, `writes_spec`, `depends_on_specs`, `door`,
`door_reason`, `manual`, `old_pr`, `group`, `acceptance`, `labels`.
At the top: `spec`, `path`, `format`, `prs`, `repo`, `share`, `blobs`,
`skipped`, `issues`. Labels come in this order: `LABEL`, `one-way-door`,
`needs-human`.

`writes_spec` is the `Writes spec:` path, and `depends_on_specs` lists
the `Depends on spec:` names in file order. The
[Child specs](#child-specs) snippet draws this way:

```mermaid
graph TD
  segment_design["segment-design Write the segment design spec"]
  segment_check["segment-check Check the landed segment"]
  spec_segment[["spec segment"]]
  segment_design --> segment_check
  segment_design --> spec_segment
  spec_segment --> segment_check
```

`format` is `list`. Every entry has `"door"`, `one-way` or `two-way`, and
a one-way entry has `"door_reason"` and the `one-way-door` label. A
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
    "needs-human"
  ]
}
```

Under the diagram, list every one-way door, one line each: what it is, why it is
one-way, and the issue ID that adds it. Write `No one-way doors.` when there are
none. For a projected spec, also list under the diagram each skipped task with
its reason and PR, and each task that waits on an old PR with that PR, one line
each. On a re-sync, add a `Changes` list under the diagram that names each issue
to create, edit or close, with its number, and each closed issue whose task
changed.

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
   graph, as [projection.md](projection.md) says.
3. Find the spec's [parent issue](#parent-issue). When it exists, read
   every one of its sub-issues, open or closed, with the paged
   `sub_issues` call. An issue belongs to a task when its body has the
   marker `<!-- spec:PATH task:ID -->`. When any exist, follow the
   re-sync steps instead. When there is no parent, create it, with its
   title and body in one call:

```sh
gh issue create --repo REPO --title 'Spec release-notes' --body-file parent.md
```

4. Create the issues in dependency order: an issue only after every issue
   it depends on. Among ready issues, keep file order. Create each one
   with its title, body, labels and parent in one call, so no issue is
   edited after it is made. `--parent` takes the parent's number:

```sh
gh issue create --repo REPO --title '[release-notes] Add the releases page (R1)' --body-file body.md \
  --label task --label one-way-door --parent 100
gh api repos/REPO/issues/102 --jq .id
```

   The first command prints the issue's URL, which ends in its number.
   The second reads its REST `id` for step 5. Post as
   [rules.md](../rules.md#post-with-gh-subcommands) says.

   Write the body from the JSON alone, so the issue says what reviewers
   approved. This template holds every line and marker an issue can
   have, in order. Leave out each one whose note says it doesn't apply:

```markdown
Spec: `specs/todo/rewrite/unions.md`, task `union-generator`.

Depends on: #101
Writes spec: `specs/todo/rewrite/segment.md`
Depends on spec: `segment`
Door: one-way: Other packages import the generated union type.
Old PR: #815 works this task.
Repo: `example/widget-sdk`

## Acceptance

- [ ] The generated decoder keeps an unknown variant's name and value.

<!-- spec:specs/todo/rewrite/unions.md task:union-generator -->
<!-- order:2 -->
<!-- old-pr: 815 -->
<!-- group:union-build -->
<!-- writes-spec: specs/todo/rewrite/segment.md -->
<!-- needs-spec: segment -->
<!-- repo: example/widget-sdk -->
<!-- spec-pr:one -->
```

   - `Depends on:` lists the issues of the entry's `depends_on`, or says
     `Depends on: none`.
   - `Writes spec:` and its `writes-spec` marker appear only for an entry
     with `"writes_spec"`.
   - One `Depends on spec:` line and one `needs-spec` marker appear per
     name in `"depends_on_specs"`, in order.
   - `Door:` is `Door: two-way` for a two-way entry, and
     `Door: one-way: <door_reason>` for a one-way one.
   - `Old PR:` and the `old-pr` marker appear only for an entry with
     `"old_pr": N`.
   - `Repo:` and the `repo` marker appear in a graph with
     `"repo": "OWNER/NAME"`, on every issue except one whose entry has
     `"writes_spec"`.
   - One acceptance box appears per acceptance line.
   - `order:` is the issue's place in the JSON, from 1.
   - The `group` marker appears only for an entry with `"group"`.
   - `spec-pr:one` ends the markers when the graph's `"prs"` is `one`.

5. Add one blocked-by link per dependency, once both issues exist.
   `issue_id` is the blocker's REST `id` from step 4, not its number.

```sh
gh api -X POST repos/REPO/issues/102/dependencies/blocked_by -F issue_id=3812345678
```

   Then add the [spec links](#child-specs), for both orders of creation.
   Read the open issues with `LABEL` once, with their bodies and
   blockers:

   - Link each new issue with a `needs-spec: NAME` marker to the last
     tasks of spec `NAME`, read from its issues' `spec:` markers and
     blockers, when it has issues.
   - Link each open issue whose `needs-spec` marker names `SPEC` to this
     spec's last tasks.

   A spec whose issues all closed adds no link, since the waiting issue
   is already free.

6. Check the result in one query: each issue in the JSON has exactly one
   sub-issue of the parent with its task marker, and that issue has the
   `[SPEC]` title, those labels and those blockers, its
   `depends_on` issues plus its spec links. Check each open issue that
   waits on `SPEC` for its spec links too. Comment on the merged PR with
   the issue numbers in creation order, starting the comment with
   `<!-- minimal-agent -->`.

Wait about a second between writes. GitHub limits how fast one login may
create content.

## Re-sync after a revision

A revision goes through a new spec PR with its own graph comment, whose
`Changes` list compares the new graph with the live issues. After the
merge, run steps 1 to 3 above, then take `LABEL` from the spec's existing
issues when they all carry one loop label. Use the session's `LABEL` only
for a spec with no issues. Then:

- Create an issue for each new task, in dependency order, as above,
  with `--parent` naming the spec's parent issue.
- For each open issue whose title, acceptance, door, labels,
  `writes_spec`, `depends_on_specs` or graph `repo` changed,
  write its new body from the JSON as in step 4 and edit it in one call:
  `gh issue edit N --repo REPO --title 'TITLE' --body-file body.md`, plus
  `--add-label` and `--remove-label` for changed labels.
- Add each blocked-by link the new graph has and the issue lacks. Delete
  each one it no longer has with
  `gh api -X DELETE repos/REPO/issues/N/dependencies/blocked_by/BLOCKER_ID`.
  A spec link is never a link the new graph lacks: leave it to the next
  step.
- Add each missing [spec link](#child-specs), for both orders, as step 5
  of [Create the issues](#create-the-issues-after-the-merge) says. Delete
  a spec link only when its blocker is no longer a last task of its
  spec, or when the waiting issue no longer names that spec. Delete no
  other spec link.
- Close the open issue of each removed task as not planned:
  `gh issue close N --repo REPO --reason "not planned" --comment "Removed from the spec in #PR."`
  Start the comment with `<!-- minimal-agent -->`.
- Never reopen a closed issue, and never edit one. When a closed task's
  text changed, the graph comment's `Changes` list names it, so reviewers
  can add a new task for the new work.
- Leave unchanged issues alone. A run with nothing changed writes
  nothing.
